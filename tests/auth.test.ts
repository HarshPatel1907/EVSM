import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../server/config.ts';
import { NEXON, book, setup, signUp, wallet, type World } from './helpers.ts';

let w: World;
beforeEach(async () => { w = await setup(); });
const post = (path: string, body: object) => request(w.app).post(`/api${path}`).send(body);

describe('sign up and log in', () => {
  it('needs the code before an account exists', async () => {
    await post('/auth/signup', { phone: '+91 98765 43210', name: 'Harsh', password: 'charging1' }).expect(200);
    await post('/auth/login', { phone: '9876543210', password: 'charging1' }).expect(401);
    await post('/auth/verify', { phone: '9876543210', purpose: 'signup', code: '000000' }).expect(400);
  });
  it.each(['12345', '1234567890', '+1 415 555 0100', ''])('rejects the number %s', async (phone) => {
    const r = await post('/auth/signup', { phone, name: 'Harsh', password: 'charging1' }).expect(400);
    expect(r.body).toMatchObject({ code: 'BAD_PHONE', field: 'phone' });
  });
  it('rejects a short password and a bad email', async () => {
    expect((await post('/auth/signup', { phone: '9876543210', name: 'Harsh', password: 'short' }).expect(400)).body.field).toBe('password');
    expect((await post('/auth/signup', { phone: '9876543210', name: 'Harsh', password: 'charging1', email: 'nope' }).expect(400)).body.field).toBe('email');
  });
  it('refuses a number that is already registered', async () => {
    await signUp(w, '9876543210');
    expect((await post('/auth/signup', { phone: '09876543210', name: 'Other', password: 'charging1' }).expect(409)).body.code).toBe('PHONE_TAKEN');
  });
  it('locks a code after five wrong tries, even for the right code', async () => {
    const s = await post('/auth/signup', { phone: '9876543210', name: 'Harsh', password: 'charging1' });
    const wrong = s.body.demoCode === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) await post('/auth/verify', { phone: '9876543210', purpose: 'signup', code: wrong }).expect(400);
    expect((await post('/auth/verify', { phone: '9876543210', purpose: 'signup', code: s.body.demoCode }).expect(429)).body.code).toBe('OTP_LOCKED');
  });
  it('expires a code after five minutes, and a resend works', async () => {
    const s = await post('/auth/signup', { phone: '9876543210', name: 'Harsh', password: 'charging1' });
    w.go(5);
    expect((await post('/auth/verify', { phone: '9876543210', purpose: 'signup', code: s.body.demoCode }).expect(400)).body.code).toBe('OTP_EXPIRED');
    const again = await post('/auth/otp', { phone: '9876543210', purpose: 'signup' }).expect(200);
    await post('/auth/verify', { phone: '9876543210', purpose: 'signup', code: again.body.demoCode }).expect(200);
  });
  it('makes people wait between codes', async () => {
    await post('/auth/signup', { phone: '9876543210', name: 'Harsh', password: 'charging1' });
    const r = await post('/auth/otp', { phone: '9876543210', purpose: 'signup' }).expect(429);
    expect(r.body.retryAfterSec).toBeGreaterThan(0);
  });
  it('a code works once', async () => {
    await signUp(w, '9876543210');
    w.go(1);
    const { demoCode } = (await post('/auth/otp', { phone: '9876543210', purpose: 'login' })).body;
    await post('/auth/verify', { phone: '9876543210', purpose: 'login', code: demoCode }).expect(200);
    await post('/auth/verify', { phone: '9876543210', purpose: 'login', code: demoCode }).expect(400);
  });
  it('slows down password guessing', async () => {
    await signUp(w, '9876543210');
    for (let i = 0; i < 8; i++) await post('/auth/login', { phone: '9876543210', password: 'wrong' }).expect(401);
    await post('/auth/login', { phone: '9876543210', password: 'charging1' }).expect(429);
    w.go(15);
    await post('/auth/login', { phone: '9876543210', password: 'charging1' }).expect(200);
  });
  it('resets a password and logs out every other device', async () => {
    const d = await signUp(w, '9876543210');
    w.go(1);
    const { demoCode } = (await post('/auth/otp', { phone: '9876543210', purpose: 'reset' })).body;
    const { resetToken } = (await post('/auth/verify', { phone: '9876543210', purpose: 'reset', code: demoCode }).expect(200)).body;
    await post('/auth/reset', { resetToken, password: 'newpassword' }).expect(200);
    await post('/auth/reset', { resetToken, password: 'again12345' }).expect(400);
    await d.agent.get('/api/me').expect(401);
    await post('/auth/login', { phone: '9876543210', password: 'charging1' }).expect(401);
    await post('/auth/login', { phone: '9876543210', password: 'newpassword' }).expect(200);
  });
  it('does not reveal whether a number has an account when resetting', async () => {
    const r = await post('/auth/otp', { phone: '9000000001', purpose: 'reset' }).expect(200);
    expect(r.body).toEqual({});
  });
});

describe('access', () => {
  it('blocks signed-out requests, other people\'s bookings and the operator console', async () => {
    await request(w.app).get('/api/stations').expect(401);
    const a = await signUp(w, '9876543210', { money: 500_000 });
    const b = await signUp(w, '9876543211');
    const mine = await book(w, a, 60);
    await b.agent.get(`/api/bookings/${mine.id}`).expect(404);
    await b.agent.post(`/api/bookings/${mine.id}/cancel`).expect(404);
    await b.agent.get('/api/admin/overview').expect(403);
  });
  it('refuses cross-site and form posts', async () => {
    const a = await signUp(w, '9876543210');
    await a.agent.post('/api/auth/logout').set('Sec-Fetch-Site', 'cross-site').expect(403);
    await a.agent.post('/api/wallet/topup').type('form').send({ amountPaise: 10000 }).expect(415);
  });
  it('will not start live mode with settings missing', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/RAZORPAY_KEY_ID.*MSG91/);
    expect(() => loadConfig({ NODE_ENV: 'production', DEMO_MODE: 'true' })).toThrow(/DATABASE_URL/);
  });
  it('returns 400 for broken JSON and 404 for unknown routes', async () => {
    await request(w.app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad').expect(400);
    const a = await signUp(w, '9876543210');
    await a.agent.get('/api/nope').expect(404);
    await a.agent.get('/api/bookings/abc').expect(400);
  });
});

describe('account and vehicles', () => {
  it('validates vehicles and stops duplicates', async () => {
    const a = await signUp(w, '9876543210');
    const add = (o: object) => a.agent.post('/api/vehicles').send({ ...NEXON, ...o });
    expect((await add({ regNo: 'hello' }).expect(400)).body.field).toBe('regNo');
    expect((await add({ regNo: 'gj 01 ab 1234' }).expect(409)).body.code).toBe('DUPLICATE');
    expect((await add({ regNo: 'GJ01AB9999', connectors: [] }).expect(400)).body.field).toBe('connectors');
    expect((await add({ regNo: 'GJ01AB9999', dcKw: 0 }).expect(400)).body.field).toBe('dcKw');
    await add({ regNo: '22 BH 1234 AA' }).expect(201);
  });
  it('keeps a default vehicle when the default is removed, and protects one with a booking', async () => {
    const a = await signUp(w, '9876543210', { money: 500_000 });
    const second = (await a.agent.post('/api/vehicles').send({ ...NEXON, regNo: 'GJ05CD0001' }).expect(201)).body;
    await book(w, a, 60);
    await a.agent.delete(`/api/vehicles/${a.vehicleId}`).expect(409);
    await a.agent.post(`/api/vehicles/${second.id}/default`).expect(200);
    const left = (await a.agent.delete(`/api/vehicles/${second.id}`).expect(200)).body;
    expect(left).toHaveLength(1);
    expect(left[0].isDefault).toBe(true);
  });
  it('deletes an account only when nothing is owed, then frees the number', async () => {
    const a = await signUp(w, '9876543210', { money: 50_000 });
    await a.agent.delete('/api/me').send({ password: 'nope' }).expect(400);
    expect((await a.agent.delete('/api/me').send({ password: 'charging1' }).expect(409)).body.code).toBe('HAS_BALANCE');
    const b = await signUp(w, '9876543211');
    await b.agent.delete('/api/me').send({ password: 'charging1' }).expect(200);
    await b.agent.get('/api/me').expect(401);
    w.go(1);
    const again = await signUp(w, '9876543211');
    expect(await wallet(again)).toBe(0);
  });
});
