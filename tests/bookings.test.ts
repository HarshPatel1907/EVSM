import { beforeEach, describe, expect, it } from 'vitest';
import { MIN, NEXON, T0, book, hold, is, portId, setup, signUp, wallet, type Driver, type World } from './helpers.ts';

let w: World, a: Driver, b: Driver;
beforeEach(async () => {
  w = await setup();
  a = await signUp(w, '9876543210', { money: 500_000 });
  b = await signUp(w, '9876543211', { money: 500_000 });
});
const get = async (d: Driver, id: number) => (await d.agent.get(`/api/bookings/${id}`).expect(200)).body;

describe('booking a slot', () => {
  it('charges the estimate and confirms', async () => {
    const x = await book(w, a, 60);
    // 60 kW for an hour is more than the 45 kWh battery, so the estimate stops at a full battery: 45 x 21.
    expect(x).toMatchObject({ status: 'confirmed', amountPaise: 94_500, paymentMethod: 'wallet' });
    expect(await wallet(a)).toBe(500_000 - 94_500);
  });
  it('gives a contested slot to exactly one driver', async () => {
    const r = await Promise.all([hold(w, a, 60), hold(w, b, 60), hold(w, b, 90), hold(w, a, 30)]);
    expect(await w.ctx.db.all('SELECT 1 FROM slots GROUP BY port_id, slot_at HAVING COUNT(*) > 1')).toEqual([]);
    expect(r.some((x) => x.status === 201)).toBe(true);
  });
  it('blocks any overlap and suggests other times', async () => {
    await book(w, a, 60, 60);
    const r = await hold(w, b, 90, 60).then(is(409));
    expect(r.body.code).toBe('SLOT_TAKEN');
    expect(r.body.alternatives.length).toBeGreaterThan(0);
    const alt = r.body.alternatives[0];
    await b.agent.post('/api/bookings').send({ portId: alt.portId, vehicleId: b.vehicleId, startAt: alt.startAt, minutes: 60 }).expect(201);
  });
  it('allows back-to-back bookings', async () => {
    await book(w, a, 60, 60);
    await hold(w, b, 120, 30).then(is(201));
    await hold(w, b, 30, 30).then(is(201));
  });
  it('a losing attempt keeps the hold the driver already had', async () => {
    await book(w, a, 60);
    const mine = (await hold(w, b, 180).then(is(201))).body;
    await hold(w, b, 60).then(is(409));
    expect((await get(b, mine.id)).status).toBe('pending_payment');
  });
  it('lets a driver hold only one unpaid slot', async () => {
    const one = (await hold(w, a, 60).then(is(201))).body;
    await hold(w, a, 180).then(is(201));
    expect((await get(a, one.id)).status).toBe('expired');
    await hold(w, b, 60).then(is(201));
  });
  it.each([
    ['in the past', -30, 60, 'SLOT_PAST'], ['off the half hour', 45.5, 60, 'BAD_SLOT'],
    ['too far ahead', 7 * 1440, 60, 'TOO_FAR'], ['for an odd length', 60, 45, 'BAD_DURATION'],
  ])('refuses a slot %s', async (_n, at, len, code) => {
    expect((await hold(w, a, at, len)).body.code).toBe(code);
  });
  it('sells only what is left of the current half hour', async () => {
    w.go(15);
    const x = await book(w, a, 0, 30);
    expect(x.amountPaise).toBe(31_500); // 60 kW for 15 minutes at 21.
    w.go(6);
    expect((await hold(w, b, 0, 30, 'DEMQ12')).body.code).toBe('SLOT_PAST');
  });
  it('checks connector, opening hours, service state and vehicle clashes', async () => {
    expect((await hold(w, a, 60, 60, 'DEMQ24').then(is(409))).body.code).toBe('CONNECTOR_MISMATCH');
    expect((await hold(w, a, 13 * 60, 60, 'DEMQ41').then(is(409))).body.code).toBe('STATION_CLOSED');
    expect((await hold(w, a, 12.5 * 60, 60, 'DEMQ41').then(is(409))).body.code).toBe('STATION_CLOSED');
    await hold(w, a, 12 * 60, 60, 'DEMQ41').then(is(201));
    expect((await hold(w, a, 60, 60, 'DEMQ62').then(is(409))).body.code).toBe('PORT_OFFLINE');
    await book(w, a, 60);
    expect((await hold(w, a, 90, 60, 'DEMQ21').then(is(409))).body.code).toBe('VEHICLE_BUSY');
  });
  it('lets a fleet book two vehicles at once', async () => {
    const v2 = (await a.agent.post('/api/vehicles').send({ ...NEXON, regNo: 'GJ05CD0001' })).body.id;
    await book(w, a, 60);
    await a.agent.post('/api/bookings').send({ portId: await portId(w, 'DEMQ12'), vehicleId: v2, startAt: T0 + 60 * MIN, minutes: 60 }).expect(201);
  });
  it('will not book with somebody else\'s vehicle', async () => {
    await a.agent.post('/api/bookings').send({ portId: await portId(w, 'DEMQ11'), vehicleId: b.vehicleId, startAt: T0 + 60 * MIN, minutes: 60 }).expect(404);
  });
});

describe('paying', () => {
  it('releases an unpaid slot after ten minutes', async () => {
    const x = (await hold(w, a, 60)).body;
    w.go(10);
    expect((await a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'wallet' }).expect(410)).body.code).toBe('HOLD_EXPIRED');
    await hold(w, b, 60).then(is(201));
    expect(await wallet(a)).toBe(500_000);
  });
  it('charges once however many times pay is tapped', async () => {
    const x = (await hold(w, a, 60)).body;
    await Promise.all([1, 2, 3].map(() => a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'wallet' }).expect(200)));
    expect(await wallet(a)).toBe(500_000 - x.amountPaise);
  });
  it('says how much a short wallet needs', async () => {
    const c = await signUp(w, '9876543212', { money: 10_000 });
    const x = (await hold(w, c, 60)).body;
    const r = await c.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'wallet' }).expect(402);
    expect(r.body).toMatchObject({ code: 'INSUFFICIENT_FUNDS', shortPaise: x.amountPaise - 10_000 });
  });
  it('keeps the slot after a declined card, so the driver can retry', async () => {
    const x = (await hold(w, a, 60)).body;
    const order = async () => (await a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'gateway' }).expect(200)).body.order;
    await a.agent.post(`/api/payments/${(await order()).paymentId}/demo`).send({ success: false }).expect(402);
    expect((await get(a, x.id)).status).toBe('pending_payment');
    await a.agent.post(`/api/payments/${(await order()).paymentId}/demo`).send({ success: true }).expect(200);
    expect(await get(a, x.id)).toMatchObject({ status: 'confirmed', paymentMethod: 'gateway' });
    expect(await wallet(a)).toBe(500_000);
  });
  it('a late payment still gets the slot if nobody took it', async () => {
    const x = (await hold(w, a, 60)).body;
    const { order } = (await a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'gateway' })).body;
    w.go(11);
    const r = await a.agent.post(`/api/payments/${order.paymentId}/demo`).send({ success: true }).expect(200);
    expect(r.body.outcome).toBe('booking');
    await hold(w, b, 60).then(is(409));
  });
  it('a late payment goes to the wallet if the slot is gone, once', async () => {
    const x = (await hold(w, a, 60)).body;
    const { order } = (await a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'gateway' })).body;
    w.go(11);
    await book(w, b, 60);
    for (let i = 0; i < 2; i++) {
      const r = await a.agent.post(`/api/payments/${order.paymentId}/demo`).send({ success: true }).expect(200);
      expect(r.body.outcome).toBe('wallet');
    }
    expect(await wallet(a)).toBe(500_000 + x.amountPaise);
  });
  it('returns a card payment made after paying from the wallet', async () => {
    const x = (await hold(w, a, 60)).body;
    const { order } = (await a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'gateway' })).body;
    await a.agent.post(`/api/bookings/${x.id}/pay`).send({ method: 'wallet' }).expect(200);
    await a.agent.post(`/api/payments/${order.paymentId}/demo`).send({ success: true }).expect(200);
    expect(await wallet(a)).toBe(500_000);
  });
  it.each([0, 5_000, 1_000_100, 10_050, -10_000])('refuses a top-up of %i paise', async (amountPaise) => {
    await a.agent.post('/api/wallet/topup').send({ amountPaise }).expect(400);
  });
});

describe('changing plans', () => {
  it('refunds in full with 30 minutes to go, and keeps a fee after that', async () => {
    const x = await book(w, a, 60);
    w.go(30);
    expect((await a.agent.post(`/api/bookings/${x.id}/cancel`).expect(200)).body).toMatchObject({ status: 'cancelled', feePaise: 0 });
    expect(await wallet(a)).toBe(500_000);
    const y = await book(w, b, 60);
    w.go(1);
    expect((await b.agent.post(`/api/bookings/${y.id}/cancel`).expect(200)).body.feePaise).toBe(5_000);
    await b.agent.post(`/api/bookings/${y.id}/cancel`).expect(200);
    expect(await wallet(b)).toBe(495_000);
    await hold(w, a, 60).then(is(201));
  });
  it('releases the slot when nobody arrives', async () => {
    const x = await book(w, a, 60);
    w.go(74);
    expect((await get(a, x.id)).status).toBe('confirmed');
    w.go(1);
    expect(await get(a, x.id)).toMatchObject({ status: 'no_show', feePaise: 5_000 });
    expect(await wallet(a)).toBe(495_000);
    await hold(w, b, 60, 30).then(is(201)); // The rest of that half hour is sold again.
  });
  it('gives a "right now" booking time to arrive', async () => {
    w.go(15);
    const x = await book(w, a, 0, 60);
    w.go(14);
    expect((await get(a, x.id)).status).toBe('confirmed');
    w.go(1);
    expect((await get(a, x.id)).status).toBe('no_show');
  });
  it('moves a booking, frees the old time and keeps the price', async () => {
    const x = await book(w, a, 60);
    await book(w, b, 180);
    const taken = await a.agent.post(`/api/bookings/${x.id}/reschedule`).send({ startAt: T0 + 180 * MIN }).expect(409);
    expect(taken.body.code).toBe('SLOT_TAKEN');
    expect((await get(a, x.id)).startAt).toBe(T0 + 60 * MIN);
    await hold(w, b, 60).then(is(409)); // A failed move must not give up the original slot.
    const moved = (await a.agent.post(`/api/bookings/${x.id}/reschedule`).send({ startAt: T0 + 90 * MIN }).expect(200)).body;
    expect(moved).toMatchObject({ startAt: T0 + 90 * MIN, amountPaise: x.amountPaise });
    await hold(w, b, 60, 30).then(is(201));
  });
  it('will not move a booking in the last half hour or to another connector', async () => {
    const x = await book(w, a, 60);
    await a.agent.post(`/api/bookings/${x.id}/reschedule`).send({ startAt: T0 + 120 * MIN, portId: await portId(w, 'DEMQ13') }).expect(400);
    w.go(31);
    expect((await a.agent.post(`/api/bookings/${x.id}/reschedule`).send({ startAt: T0 + 120 * MIN }).expect(409)).body.code).toBe('TOO_LATE');
  });
  it('reminds once, 30 minutes before', async () => {
    await book(w, a, 60);
    const reminders = async () => (await a.agent.get('/api/notifications')).body.filter((n: any) => n.title.startsWith('Charging at')).length;
    w.go(29);
    expect(await reminders()).toBe(0);
    w.go(1);
    expect(await reminders()).toBe(1);
    w.go(5);
    expect(await reminders()).toBe(1);
  });
  it('sends no reminder when the driver turned it off', async () => {
    const h = (await a.agent.post('/api/bookings').send({ portId: await portId(w, 'DEMQ11'), vehicleId: a.vehicleId, startAt: T0 + 60 * MIN, minutes: 60, remind: false }).expect(201)).body;
    await a.agent.post(`/api/bookings/${h.id}/pay`).send({ method: 'wallet' }).expect(200);
    w.go(35);
    expect((await a.agent.get('/api/notifications')).body.some((n: any) => n.title.startsWith('Charging at'))).toBe(false);
  });
});

describe('charging', () => {
  const code = 'ZS-DEMQ11';
  it('bills the energy used and returns the rest', async () => {
    const x = await book(w, a, 60);
    w.go(60);
    await a.agent.post(`/api/bookings/${x.id}/scan`).send({ code: 'https://zap.example/q/zs-demq11' }).expect(200);
    expect((await a.agent.post(`/api/bookings/${x.id}/start`).send({ code, soc: 20 }).expect(200)).body.status).toBe('charging');
    w.go(15);
    const live = await get(a, x.id);
    expect(live.session.energyWh).toBeCloseTo(15_000, 0);
    expect(live.session.soc).toBeCloseTo(53.3, 1);
    const done = (await a.agent.post(`/api/bookings/${x.id}/stop`).expect(200)).body;
    expect(done).toMatchObject({ status: 'completed', refundPaise: 94_500 - 31_500 });
    expect(await wallet(a)).toBe(500_000 - 31_500);
    await a.agent.post(`/api/bookings/${x.id}/stop`).expect(200); // Stopping twice is harmless.
    expect(await wallet(a)).toBe(500_000 - 31_500);
  });
  it('stops by itself when the battery is full', async () => {
    const x = await book(w, a, 60, 120);
    w.go(60);
    await a.agent.post(`/api/bookings/${x.id}/start`).send({ code, soc: 70 }).expect(200);
    w.go(110);
    const d = await get(a, x.id);
    expect(d.session).toMatchObject({ soc: 100, stopReason: 'battery_full' });
    expect(d.session.energyWh).toBeCloseTo(13_500, 0);
    expect(d.session.seconds).toBeLessThan(110 * 60);
  });
  it('stops at the end of the slot and never bills more than was paid', async () => {
    const x = await book(w, a, 60, 30);
    w.go(60);
    await a.agent.post(`/api/bookings/${x.id}/start`).send({ code, soc: 5 }).expect(200);
    w.go(200);
    const d = await get(a, x.id);
    expect(d.status).toBe('completed');
    expect(d.session.costPaise).toBeLessThanOrEqual(x.amountPaise);
  });
  it('explains every wrong scan', async () => {
    const x = await book(w, a, 60);
    const scan = async (c: string) => (await a.agent.post(`/api/bookings/${x.id}/scan`).send({ code: c })).body.code;
    expect(await scan(code)).toBe('TOO_EARLY');
    w.go(55);
    expect(await scan('upi://pay?pa=x')).toBe('CODE_UNKNOWN');
    expect(await scan('')).toBe('INVALID');
    expect(await scan('ZS-DEMQ12')).toBe('WRONG_PORT');
    expect(await scan('ZS-DEMQ21')).toBe('WRONG_STATION');
    await a.agent.post(`/api/bookings/${x.id}/scan`).send({ code }).expect(200);
    const v2 = (await a.agent.post('/api/vehicles').send({ ...NEXON, regNo: 'GJ05CD0001' })).body.id;
    const y = (await a.agent.post('/api/bookings').send({ portId: await portId(w, 'DEMQ12'), vehicleId: v2, startAt: T0 + 60 * MIN, minutes: 60 })).body;
    await a.agent.post(`/api/bookings/${y.id}/pay`).send({ method: 'wallet' }).expect(200);
    const r = await a.agent.post(`/api/bookings/${x.id}/scan`).send({ code: 'ZS-DEMQ12' });
    expect(r.body).toMatchObject({ code: 'WRONG_BOOKING', bookingId: y.id });
  });
  it('makes an early driver wait while the port is in use', async () => {
    const first = await book(w, a, 0, 60);
    const next = await book(w, b, 60, 60);
    await a.agent.post(`/api/bookings/${first.id}/start`).send({ code, soc: 0 }).expect(200);
    w.go(51);
    expect((await b.agent.post(`/api/bookings/${next.id}/scan`).send({ code })).body.code).toBe('PORT_BUSY');
    await a.agent.post(`/api/bookings/${first.id}/stop`).expect(200);
    await b.agent.post(`/api/bookings/${next.id}/scan`).send({ code }).expect(200);
  });
  it('refunds in full when the port goes out of service', async () => {
    const x = await book(w, a, 60);
    w.go(55);
    await w.ctx.db.run('UPDATE ports SET in_service = 0 WHERE code = ?', 'DEMQ11');
    expect((await a.agent.post(`/api/bookings/${x.id}/start`).send({ code, soc: 10 }).expect(503)).body.code).toBe('CHARGER_NOT_RESPONDING');
    expect((await get(a, x.id)).can).toMatchObject({ freeCancel: true, cancel: true });
    w.go(66); // Even if they give up without cancelling.
    expect((await get(a, x.id)).status).toBe('cancelled');
    expect(await wallet(a)).toBe(500_000);
  });
  it('one session per booking when start is tapped twice', async () => {
    const x = await book(w, a, 0, 30);
    const r = await Promise.all([1, 2].map(() => a.agent.post(`/api/bookings/${x.id}/start`).send({ code, soc: 10 })));
    expect(r.map((y) => y.status).sort()).toEqual([200, 409]);
  });
  it('issues a receipt, a review and a report', async () => {
    const x = await book(w, a, 0, 30);
    await a.agent.get(`/api/bookings/${x.id}/receipt.pdf`).expect(409);
    await a.agent.post(`/api/bookings/${x.id}/review`).send({ rating: 5 }).expect(409);
    const ics = await a.agent.get(`/api/bookings/${x.id}/calendar.ics`).expect(200);
    expect(ics.text).toContain('DTSTART:20270104T043000Z');
    await a.agent.post(`/api/bookings/${x.id}/start`).send({ code, soc: 10 }).expect(200);
    w.go(10);
    await a.agent.post(`/api/bookings/${x.id}/stop`).expect(200);
    const pdf = await a.agent.get(`/api/bookings/${x.id}/receipt.pdf`).expect(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    await a.agent.post(`/api/bookings/${x.id}/review`).send({ rating: 9 }).expect(400);
    await a.agent.post(`/api/bookings/${x.id}/review`).send({ rating: 4, comment: 'Quick' }).expect(200);
    await a.agent.post(`/api/bookings/${x.id}/review`).send({ rating: 5, comment: 'Quicker' }).expect(200);
    const s = (await a.agent.get('/api/stations/1')).body;
    expect(s.reviews.filter((r: any) => r.name === 'Harsh P.')).toHaveLength(1);
    const csv = (await a.agent.get('/api/reports.csv').expect(200)).text;
    expect(csv.split('\r\n')[1]).toContain('"GJ01AB1234","EV Port, Jawahar Chowk","10.00","10","210.00"');
  });
});

describe('finding a station', () => {
  const list = async (q: string) => (await a.agent.get(`/api/stations?${q}`).expect(200)).body;
  it('sorts by distance, searches and filters', async () => {
    const near = await list('lat=23.0236&lng=72.5714');
    expect(near[0].name).toBe('Riverfront Fast Charge');
    expect(near[0].distanceKm).toBe(0);
    expect((await list('q=jalaram'))[0].name).toBe('EV Port, Jawahar Chowk');
    expect(await list('q=zzz')).toEqual([]);
    expect((await list('connectors=LECCS')).map((s: any) => s.name)).toEqual(['Vastrapur Lake Parking']);
    expect((await list('lat=23.0236&lng=72.5714&maxKm=2')).length).toBeLessThan(near.length);
    expect((await list('amenities=wifi,covered')).map((s: any) => s.name)).toEqual(['SG Highway Hub']);
    // This station has a CCS2 port at 60 kW and a Type 2 at 22 kW, but no Type 2 at 60 kW.
    expect((await list('connectors=TYPE2&minKw=50'))).toEqual([]);
  });
  it('shows occupied ports, closed stations and saved places', async () => {
    await book(w, a, 0, 60, 'DEMQ51');
    const nav = (await list('q=navrangpura'))[0];
    expect(nav).toMatchObject({ status: 'limited', freePorts: 1, totalPorts: 2 });
    expect(nav.plugs).toEqual([{ connector: 'CCS2', free: 0, busy: 1, offline: 0 }, { connector: 'TYPE2', free: 1, busy: 0, offline: 0 }]);
    expect((await list('q=maninagar station'))[0].plugs[1]).toEqual({ connector: 'CCS2', free: 0, busy: 0, offline: 1 });
    await a.agent.put('/api/stations/5/favourite').expect(200);
    expect((await list('saved=1')).map((s: any) => s.id)).toEqual([5]);
    w.go(14 * 60);
    const shut = (await list('q=vastrapur'))[0];
    expect(shut.status).toBe('closed');
    expect(shut.plugs.every((p: any) => p.free === 0)).toBe(true);
  });
});
