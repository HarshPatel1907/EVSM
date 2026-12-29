import request from 'supertest';
import { createApp } from '../server/app.ts';
import { Chargers } from '../server/chargers.ts';
import { loadConfig, type Config } from '../server/config.ts';
import { openDb } from '../server/db.ts';
import type { Ctx } from '../server/lib.ts';
import { seedDemo } from '../server/seed.ts';

export const MIN = 60_000;
/** Monday 4 January 2027, 10:00 in India. */
export const T0 = Date.UTC(2027, 0, 4, 4, 30);

export function setup(over: Partial<Config> = {}, fetchStub?: typeof fetch) {
  let t = T0;
  const config = { ...loadConfig({}), simSpeed: 1, ...over };
  const ctx: Ctx = {
    db: openDb(':memory:'), config, now: () => t, fetch: fetchStub ?? (() => { throw new Error('no network in tests'); }),
    chargers: new Chargers({ call: 300, start: 400, stop: 300 }),
  };
  if (config.demo) seedDemo(ctx);
  const app = createApp(ctx);
  return { ctx, app, go: (min: number) => { t += min * MIN; }, now: () => t };
}
export type World = ReturnType<typeof setup>;

export const NEXON = { name: 'Tata Nexon EV', regNo: 'GJ01AB1234', connectors: ['CCS2', 'TYPE2'], batteryKwh: 45, acKw: 7.2, dcKw: 60 };

export async function signUp(w: World, phone: string, opts: { vehicle?: object | null; money?: number } = {}) {
  const agent = request.agent(w.app);
  const s = await agent.post('/api/auth/signup').send({ phone, name: 'Harsh Patel', password: 'charging1' }).expect(200);
  const v = await agent.post('/api/auth/verify').send({ phone, purpose: 'signup', code: s.body.demoCode }).expect(200);
  let vehicleId = 0;
  if (opts.vehicle !== null) vehicleId = (await agent.post('/api/vehicles').send(opts.vehicle ?? NEXON).expect(201)).body.id;
  if (opts.money) {
    const o = await agent.post('/api/wallet/topup').send({ amountPaise: opts.money }).expect(200);
    await agent.post(`/api/payments/${o.body.order.paymentId}/demo`).send({ success: true }).expect(200);
  }
  return { agent, vehicleId, userId: v.body.user.id as number };
}
export type Driver = Awaited<ReturnType<typeof signUp>>;

export const portId = (w: World, code: string) => (w.ctx.db.prepare('SELECT id FROM ports WHERE code = ?').get(code) as { id: number }).id;
export const wallet = async (d: Driver) => (await d.agent.get('/api/wallet').expect(200)).body.balancePaise as number;
export const hold = (w: World, d: Driver, inMin: number, minutes = 60, code = 'DEMQ11') =>
  d.agent.post('/api/bookings').send({ portId: portId(w, code), vehicleId: d.vehicleId, startAt: T0 + inMin * MIN, minutes });
export async function book(w: World, d: Driver, inMin: number, minutes = 60, code = 'DEMQ11') {
  const b = (await hold(w, d, inMin, minutes, code).expect(201)).body;
  return (await d.agent.post(`/api/bookings/${b.id}/pay`).send({ method: 'wallet' }).expect(200)).body.booking;
}
