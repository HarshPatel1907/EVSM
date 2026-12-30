import pg from 'pg';
import request, { type Response } from 'supertest';
import { expect } from 'vitest';
import { createApp } from '../server/app.ts';
import { Chargers } from '../server/chargers.ts';
import { loadConfig, type Config } from '../server/config.ts';
import { migrate, openDb, type DB } from '../server/db.ts';
import type { Ctx } from '../server/lib.ts';
import { seedDemo } from '../server/seed.ts';

export const MIN = 60_000;
/** Monday 4 January 2027, 10:00 in India. */
export const T0 = Date.UTC(2027, 0, 4, 4, 30);

/**
 * Each test file has its own database, emptied before every test. It runs inside the test process, or on a real server
 * when TEST_DATABASE_URL is set, which is the only way to see several connections compete.
 */
let shared: Promise<DB> | undefined;
async function connect(): Promise<DB> {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) return openDb('memory://');
  const name = `zapstation_test_${process.env.VITEST_POOL_ID ?? 1}`, admin = new pg.Client(server);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(server);
  url.pathname = `/${name}`;
  return openDb(url.toString());
}
export async function emptyDb(): Promise<DB> {
  const db = await (shared ??= connect());
  await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  return db;
}

export async function setup(over: Partial<Config> = {}, fetchStub?: typeof fetch) {
  let t = T0;
  const config = { ...loadConfig({}), simSpeed: 1, ...over };
  const ctx: Ctx = {
    db: await emptyDb(), config, now: () => t, fetch: fetchStub ?? (() => { throw new Error('no network in tests'); }),
    chargers: new Chargers({ call: 300, start: 400, stop: 300 }),
  };
  if (config.demo) await seedDemo(ctx);
  const app = createApp(ctx);
  return { ctx, app, go: (min: number) => { t += min * MIN; }, now: () => t };
}
export type World = Awaited<ReturnType<typeof setup>>;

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

export const portId = async (w: World, code: string) => (await w.ctx.db.get<{ id: number }>('SELECT id FROM ports WHERE code = ?', code))!.id;
export const wallet = async (d: Driver) => (await d.agent.get('/api/wallet').expect(200)).body.balancePaise as number;
export const hold = async (w: World, d: Driver, inMin: number, minutes = 60, code = 'DEMQ11') =>
  d.agent.post('/api/bookings').send({ portId: await portId(w, code), vehicleId: d.vehicleId, startAt: T0 + inMin * MIN, minutes });
/** hold(...).then(is(409)) */
export const is = (status: number) => (r: Response) => { expect(r.status, JSON.stringify(r.body)).toBe(status); return r; };
export async function book(w: World, d: Driver, inMin: number, minutes = 60, code = 'DEMQ11') {
  const b = (await hold(w, d, inMin, minutes, code).then(is(201))).body;
  return (await d.agent.post(`/api/bookings/${b.id}/pay`).send({ method: 'wallet' }).expect(200)).body.booking;
}
