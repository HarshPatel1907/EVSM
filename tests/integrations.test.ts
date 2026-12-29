import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '../server/db.ts';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.ts';
import { MIN, NEXON, T0, book, hold, portId, setup, signUp, wallet, type Driver, type World } from './helpers.ts';

/** A minimal OCPP 1.6 charger. */
class FakeCharger {
  tx = 0; meter = 1000; refuse = false; silent = false; private n = 0;
  private replies = new Map<string, (v: any) => void>();
  constructor(public ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m[0] === 3) { this.replies.get(m[1])?.(m[2]); return; }
      if (m[0] !== 2 || this.silent) return;
      ws.send(JSON.stringify([3, m[1], { status: this.refuse ? 'Rejected' : 'Accepted' }]));
      if (this.refuse) return;
      if (m[2] === 'RemoteStartTransaction') {
        void this.send('StartTransaction', { connectorId: m[3].connectorId, idTag: m[3].idTag, meterStart: this.meter, timestamp: '' }).then((r) => { this.tx = r.transactionId; });
      } else if (m[2] === 'RemoteStopTransaction') void this.send('StopTransaction', { transactionId: m[3].transactionId, meterStop: this.meter, timestamp: '', reason: 'Remote' });
    });
  }
  send(action: string, payload: object): Promise<any> {
    const id = String(++this.n);
    return new Promise((r) => { this.replies.set(id, r); this.ws.send(JSON.stringify([2, id, action, payload])); });
  }
  use(wh: number, kw = 50) {
    this.meter += wh;
    return this.send('MeterValues', { connectorId: 1, transactionId: this.tx, meterValue: [{ timestamp: '', sampledValue: [
      { value: String(this.meter) }, { value: String(kw), measurand: 'Power.Active.Import', unit: 'kW' }] }] });
  }
}
const settleAsync = () => new Promise((r) => setTimeout(r, 40));

describe('real chargers over OCPP', () => {
  let w: World, d: Driver, server: Server, admin: Driver, port: any, sockets: WebSocket[] = [];
  const connect = async (id: string, key: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ocpp/${id}`, 'ocpp1.6', { headers: { authorization: `Basic ${Buffer.from(`${id}:${key}`).toString('base64')}` } });
    sockets.push(ws);
    await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
    return new FakeCharger(ws);
  };
  beforeEach(async () => {
    w = setup({ adminPhones: ['9000000000'] });
    server = createServer(createApp(w.ctx));
    w.ctx.chargers.attach(server, w.ctx);
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    admin = await signUp(w, '9000000000', { vehicle: null });
    d = await signUp(w, '9876543210', { money: 500_000 });
    port = (await admin.agent.post('/api/admin/stations/1/ports').send({ label: 'Port 9', connector: 'CCS2', powerKw: 50, tariffPaise: 2000, ocppId: 'AMD-001' }).expect(201)).body;
  });
  afterEach(() => { sockets.forEach((s) => s.terminate()); sockets = []; server.close(); });
  const start = (id: number) => d.agent.post(`/api/bookings/${id}/start`).send({ code: port.code, soc: 20 });

  it('refuses a wrong key', async () => {
    await expect(connect('AMD-001', 'wrong')).rejects.toThrow(/401/);
    await expect(connect('NOPE', port.ocppKey)).rejects.toThrow(/401/);
  });
  it('bills what the charger measured', async () => {
    const c = await connect('AMD-001', port.ocppKey);
    expect((await c.send('BootNotification', { chargePointVendor: 'X', chargePointModel: 'Y' })).status).toBe('Accepted');
    const b = await book(w, d, 0, 60, port.code);
    expect((await start(b.id).expect(200)).body.status).toBe('charging');
    await settleAsync();
    w.go(10);
    await c.use(8_000);
    const live = (await d.agent.get(`/api/bookings/${b.id}`)).body;
    expect(live.session).toMatchObject({ energyWh: 8_000, powerKw: 50, costPaise: 16_000 });
    c.meter += 500;
    const done = (await d.agent.post(`/api/bookings/${b.id}/stop`).expect(200)).body;
    expect(done.session).toMatchObject({ energyWh: 8_500, costPaise: 17_000, stopReason: 'stopped_by_driver' });
    expect(await wallet(d)).toBe(500_000 - 17_000);
  });
  it('stops the charger when the prepaid amount is used up', async () => {
    const c = await connect('AMD-001', port.ocppKey);
    const b = await book(w, d, 0, 30, port.code);
    await start(b.id).expect(200);
    await settleAsync();
    await c.use(30_000);
    await settleAsync();
    const done = (await d.agent.get(`/api/bookings/${b.id}`)).body;
    expect(done).toMatchObject({ status: 'completed', refundPaise: 0, session: { stopReason: 'prepaid_used', costPaise: b.amountPaise } });
  });
  it('handles unplugging at the charger', async () => {
    const c = await connect('AMD-001', port.ocppKey);
    const b = await book(w, d, 0, 30, port.code);
    await start(b.id).expect(200);
    await settleAsync();
    await c.send('StopTransaction', { transactionId: c.tx, meterStop: c.meter + 100, timestamp: '', reason: 'EVDisconnected' });
    expect((await d.agent.get(`/api/bookings/${b.id}`)).body.session.stopReason).toBe('unplugged');
  });
  it.each(['refuse', 'silent'] as const)('a charger that will %s leaves the booking usable and refundable', async (mode) => {
    const c = await connect('AMD-001', port.ocppKey);
    const b = await book(w, d, 0, 60, port.code);
    c[mode] = true;
    expect((await start(b.id).expect(503)).body.code).toBe('CHARGER_NOT_RESPONDING');
    c[mode] = false;
    await start(b.id).expect(200);
    await settleAsync();
    c.silent = true;
    expect((await d.agent.post(`/api/bookings/${b.id}/stop`).expect(503)).body.message).toMatch(/stop button/);
  });
  it('keeps a session through a dropped connection, and closes it if the charger never returns', async () => {
    const c = await connect('AMD-001', port.ocppKey);
    const b = await book(w, d, 0, 30, port.code);
    await start(b.id).expect(200);
    await settleAsync();
    await c.use(5_000);
    c.ws.terminate();
    await settleAsync();
    w.go(5);
    const s = (await d.agent.get(`/api/bookings/${b.id}`)).body;
    expect(s.status).toBe('charging');
    expect(s.session.stale).toBe(true);
    w.go(40);
    expect((await d.agent.get(`/api/bookings/${b.id}`)).body).toMatchObject({ status: 'completed', session: { stopReason: 'charger_lost', costPaise: 10_000 } });
  });
  it('shows the port offline when disconnected, and rejects unknown start requests', async () => {
    const status = async () => (await d.agent.get('/api/stations/1')).body.ports.find((p: any) => p.label === 'Port 9').status;
    expect(await status()).toBe('offline');
    const c = await connect('AMD-001', port.ocppKey);
    expect(await status()).toBe('free');
    await c.send('StatusNotification', { connectorId: 1, status: 'Faulted', errorCode: 'GroundFailure' });
    expect(await status()).toBe('offline');
    expect((await c.send('StartTransaction', { connectorId: 1, idTag: 'STRANGER', meterStart: 0, timestamp: '' })).idTagInfo.status).toBe('Invalid');
    expect((await c.send('Authorize', { idTag: 'STRANGER' })).idTagInfo.status).toBe('Invalid');
  });
  it('one charger cannot end another charger\'s session', async () => {
    const c = await connect('AMD-001', port.ocppKey);
    const other = (await admin.agent.post('/api/admin/stations/2/ports').send({ label: 'Port 9', connector: 'CCS2', powerKw: 50, tariffPaise: 2000, ocppId: 'AMD-002' }).expect(201)).body;
    const c2 = await connect('AMD-002', other.ocppKey);
    const b = await book(w, d, 0, 30, port.code);
    await start(b.id).expect(200);
    await settleAsync();
    await c2.send('StopTransaction', { transactionId: c.tx, meterStop: 99_999_999, timestamp: '' });
    expect((await d.agent.get(`/api/bookings/${b.id}`)).body.status).toBe('charging');
  });
});

describe('live mode with Razorpay and MSG91', () => {
  const KEY = 'secret', HOOK = 'hooksecret';
  let w: World, d: Driver, sms: string[], payment: any, orders: any[], smsOk: boolean;
  beforeEach(async () => {
    sms = []; orders = []; smsOk = true; payment = { status: 'captured' };
    const stub = (async (url: string, init: RequestInit) => {
      const u = new URL(url), json = (o: unknown) => new Response(JSON.stringify(o));
      if (u.hostname === 'sms.test') { sms.push(u.searchParams.get('otp')!); return json({ type: smsOk ? 'success' : 'error' }); }
      if (u.pathname === '/v1/orders') { const o = { id: `order_${orders.length + 1}`, ...JSON.parse(String(init.body)) }; orders.push(o); return json(o); }
      if (u.pathname.endsWith('/capture')) { payment.status = 'captured'; return json({ ...payment }); }
      return json({ ...payment });
    }) as unknown as typeof fetch;
    w = setup({
      demo: false, razorpay: { keyId: 'k', keySecret: KEY, webhookSecret: HOOK, api: 'https://rz.test' },
      msg91: { authKey: 'a', templateId: 't', api: 'https://sms.test' },
    }, stub);
    // Live mode has no sample stations and no simulated chargers, so add one directly.
    w.ctx.db.prepare("INSERT INTO stations (id, name, address, city, lat, lng, operator, created_at) VALUES (1, 'S', 'A', 'C', 23, 72, 'O', 0)").run();
    w.ctx.db.prepare("INSERT INTO ports (station_id, label, connector, power_kw, tariff_paise, code) VALUES (1, 'Port 1', 'CCS2', 60, 2000, 'LIVE22')").run();
    const agent = request.agent(w.app);
    const r = await agent.post('/api/auth/signup').send({ phone: '9876543210', name: 'Harsh', password: 'charging1' }).expect(200);
    expect(r.body).toEqual({}); // The code only ever goes to the phone.
    const v = await agent.post('/api/auth/verify').send({ phone: '9876543210', purpose: 'signup', code: sms[0] }).expect(200);
    d = { agent, vehicleId: (await agent.post('/api/vehicles').send(NEXON)).body.id, userId: v.body.user.id };
  });
  const sign = (order: string, pay: string) => createHmac('sha256', KEY).update(`${order}|${pay}`).digest('hex');
  const begin = async () => {
    const b = (await hold(w, d, 60, 30, 'LIVE22').expect(201)).body;
    const { order } = (await d.agent.post(`/api/bookings/${b.id}/pay`).send({ method: 'gateway' }).expect(200)).body;
    payment = { ...payment, order_id: order.orderId, amount: order.amountPaise };
    return { b, order };
  };
  const status = async (id: number) => (await d.agent.get(`/api/bookings/${id}`)).body.status;

  it('confirms a signed payment and captures an authorised one', async () => {
    const { b, order } = await begin();
    payment.status = 'authorized';
    await d.agent.post(`/api/payments/${order.paymentId}/razorpay`).send({ paymentId: 'pay_1', signature: sign(order.orderId, 'pay_1') }).expect(200);
    expect(await status(b.id)).toBe('confirmed');
  });
  it('rejects a forged signature, a wrong amount and the demo shortcut', async () => {
    const { b, order } = await begin();
    await d.agent.post(`/api/payments/${order.paymentId}/razorpay`).send({ paymentId: 'pay_1', signature: 'f'.repeat(64) }).expect(400);
    payment.amount = 100;
    await d.agent.post(`/api/payments/${order.paymentId}/razorpay`).send({ paymentId: 'pay_1', signature: sign(order.orderId, 'pay_1') }).expect(400);
    await d.agent.post(`/api/payments/${order.paymentId}/demo`).send({ success: true }).expect(400);
    expect(await status(b.id)).toBe('pending_payment');
  });
  it('the webhook confirms a driver who lost signal, and repeats change nothing', async () => {
    const { b, order } = await begin();
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_9', order_id: order.orderId, amount: order.amountPaise } } } });
    const hook = (sig: string) => request(w.app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig).send(body);
    await hook('bad').expect(400);
    const sig = createHmac('sha256', HOOK).update(body).digest('hex');
    await hook(sig).expect(200);
    await hook(sig).expect(200);
    expect(await status(b.id)).toBe('confirmed');
    expect(await wallet(d)).toBe(0);
  });
  it('never simulates a charge in live mode', async () => {
    const { b, order } = await begin();
    await d.agent.post(`/api/payments/${order.paymentId}/razorpay`).send({ paymentId: 'pay_1', signature: sign(order.orderId, 'pay_1') }).expect(200);
    w.go(60);
    await d.agent.post(`/api/bookings/${b.id}/start`).send({ code: 'LIVE22', soc: 20 }).expect(503);
  });
  it('says so when the text message cannot be sent', async () => {
    smsOk = false;
    w.go(1);
    expect((await d.agent.post('/api/auth/otp').send({ phone: '9876543210', purpose: 'login' }).expect(502)).body.code).toBe('SMS_FAILED');
  });
});

describe('operator console', () => {
  let w: World, admin: Driver, d: Driver;
  beforeEach(async () => {
    w = setup({ adminPhones: ['9000000000'] });
    admin = await signUp(w, '9000000000', { vehicle: null });
    d = await signUp(w, '9876543210', { money: 500_000 });
  });
  const S = { name: 'New Hub', address: 'Prahlad Nagar Road', city: 'Ahmedabad', lat: 23.01, lng: 72.51, operator: 'Hub', openMin: null, closeMin: null, amenities: ['wifi'] };
  it('adds a station and port that drivers can book', async () => {
    const s = (await admin.agent.post('/api/admin/stations').send(S).expect(201)).body;
    const p = (await admin.agent.post(`/api/admin/stations/${s.id}/ports`).send({ label: 'Port 1', connector: 'CCS2', powerKw: 60, tariffPaise: 1800 }).expect(201)).body;
    await book(w, d, 60, 60, p.code);
    expect((await admin.agent.get(`/api/admin/ports/${p.id}/qr.svg`).expect(200)).body.toString()).toContain('<svg');
    expect((await admin.agent.get('/api/admin/bookings')).body[0].station).toBe('New Hub');
  });
  it('checks what it is given', async () => {
    expect((await admin.agent.post('/api/admin/stations').send({ ...S, lat: 72.5, lng: 23 }).expect(400)).body.field).toBe('lat');
    await admin.agent.post('/api/admin/stations').send({ ...S, openMin: 600, closeMin: 600 }).expect(400);
    await admin.agent.post('/api/admin/stations').send({ ...S, openMin: 600 }).expect(400);
  });
  it('keeps a station photo, and refuses what is not one', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
    const put = (who: Driver, body: Buffer, type = 'image/png') => who.agent.put('/api/admin/stations/1/photo').set('Content-Type', type).send(body);
    await put(d, png).expect(403);
    await put(admin, Buffer.from('<svg onload="alert(1)"></svg>'), 'image/png').expect(400);
    await put(admin, Buffer.concat([png, Buffer.alloc(1_000_000)])).expect(413);
    const { photo } = (await put(admin, png).expect(200)).body;
    expect((await d.agent.get('/api/stations/1')).body.photo).toBe(photo);
    const r = await d.agent.get(photo).expect(200);
    expect([r.headers['content-type'], r.headers['x-content-type-options'], r.body.length]).toEqual(['image/png', 'nosniff', png.length]);
    expect((await put(admin, Buffer.concat([png, Buffer.from('x')]))).body.photo).not.toBe(photo);
    await admin.agent.delete('/api/admin/stations/1/photo').expect(200);
    await d.agent.get(photo).expect(404);
    expect((await d.agent.get('/api/stations/1')).body.photo).toBeNull();
  });
  it('tells booked drivers when a port is taken out of service, and lets them move or leave free', async () => {
    const b = await book(w, d, 20 * 60 / 20 * 1, 60);
    const p = (await admin.agent.get('/api/admin/stations')).body.flatMap((s: any) => s.ports).find((x: any) => x.id === portId(w, 'DEMQ11'));
    await admin.agent.put(`/api/admin/ports/${p.id}`).send({ label: p.label, connector: p.connector, powerKw: p.powerKw, tariffPaise: p.tariffPaise, inService: false }).expect(200);
    w.go(45); // Inside the late window, but the fault makes it free.
    expect((await d.agent.get('/api/notifications')).body.some((n: any) => n.title === 'Your port is out of service')).toBe(true);
    const moved = (await d.agent.post(`/api/bookings/${b.id}/reschedule`).send({ startAt: T0 + 60 * MIN, portId: portId(w, 'DEMQ12') }).expect(200)).body;
    expect(moved).toMatchObject({ fault: false, port: { label: 'Port 2' } });
  });
  it('answers a support request', async () => {
    await d.agent.post('/api/tickets').send({ subject: 'Refund', message: 'too short' }).expect(400);
    await d.agent.post('/api/tickets').send({ subject: 'Refund', message: 'Where is my refund please?' }).expect(201);
    const t = (await admin.agent.get('/api/admin/tickets')).body[0];
    await admin.agent.post(`/api/admin/tickets/${t.id}/reply`).send({ reply: 'It is in your wallet.' }).expect(200);
    expect((await d.agent.get('/api/tickets')).body[0]).toMatchObject({ status: 'resolved', reply: 'It is in your wallet.' });
  });
});

describe('an older database', () => {
  it('gets the newer columns when it is opened', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'zap-')), 'old.db');
    const old = new Database(path);
    old.exec(`CREATE TABLE stations (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO stations VALUES (1, 'Kept');
      CREATE TABLE bookings (id INTEGER PRIMARY KEY, ref TEXT, user_id INTEGER, start_at INTEGER, status TEXT); INSERT INTO bookings (id, ref) VALUES (1, 'ZSOLD');`);
    old.close();
    for (let i = 0; i < 2; i++) { // The second time there is nothing left to add.
      const db = openDb(path);
      expect(db.prepare('SELECT name, photo FROM stations').get()).toEqual({ name: 'Kept', photo: null });
      expect(db.prepare('SELECT ref, remind FROM bookings').get()).toEqual({ ref: 'ZSOLD', remind: 1 });
      db.close();
    }
  });
});
