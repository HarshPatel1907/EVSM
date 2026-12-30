import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { explain, migrate, openDb, poolConfig, type DB } from '../server/db.ts';
import { SUPABASE_CA } from '../server/supabase-ca.ts';
import { balance, post } from '../server/wallet.ts';
import { MIN, T0, emptyDb, hold, portId, setup, signUp, wallet, type World } from './helpers.ts';

describe('the database', () => {
  let db: DB;
  beforeEach(async () => { db = await emptyDb(); });

  it('sets itself up once', async () => {
    await db.run("INSERT INTO users (name, created_at) VALUES ('Kept', 1)");
    await migrate(db);
    expect((await db.all('SELECT name FROM users')).length).toBe(1);
  });
  it("leaves alone a project that isn't ours, or that a newer version has updated", async () => {
    await db.run('INSERT INTO zapstation_migrations VALUES (999)');
    await expect(migrate(db)).rejects.toThrow(/newer version/);
    await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public; CREATE TABLE users (id INT); INSERT INTO users VALUES (7)");
    await expect(migrate(db)).rejects.toThrow(/separate Supabase project/);
    expect(await db.all('SELECT * FROM users')).toEqual([{ id: 7 }]);
  });
  it("shows nothing to someone with the project's public key, even if they are given access to a table", async () => {
    await db.exec("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF; END $$;");
    // As Supabase has it: whatever is made in the public schema is granted to this role.
    await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon');
    await migrate(db);
    await db.run("INSERT INTO users (phone, name, created_at) VALUES ('9876543210', 'Private', 1)");
    const asAnon = (sql: string) => db.tx(async () => { await db.exec('SET LOCAL ROLE anon'); return db.all(sql); });
    const tables = await db.all<{ t: string; rls: boolean }>("SELECT relname AS t, relrowsecurity AS rls FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace");
    expect(tables.length).toBe(17);
    for (const { t, rls } of tables) {
      expect(rls, t).toBe(true);
      await expect(asAnon(`SELECT * FROM ${t}`), t).rejects.toThrow(/permission denied/);
    }
    await db.exec('GRANT SELECT ON users TO anon');
    expect(await asAnon('SELECT * FROM users')).toEqual([]);
    expect((await db.all('SELECT * FROM users')).length).toBe(1);
  });
  it('undoes everything when any part of a transaction fails, including what it called', async () => {
    const add = (name: string) => db.run('INSERT INTO users (name, created_at) VALUES (?, 1)', name);
    await expect(db.tx(async () => { await add('a'); await db.tx(() => add('b')); throw new Error('stop'); })).rejects.toThrow('stop');
    expect(await db.all('SELECT * FROM users')).toEqual([]);
    await db.tx(() => add('c')); // And the next one is not affected.
    expect((await db.all('SELECT * FROM users')).length).toBe(1);
  });
  it('gives numbers as numbers', async () => {
    expect(await db.get('SELECT 1767501000000::bigint AS t, SUM(x) AS s, AVG(x) AS a, COUNT(*) AS n FROM (VALUES (1::bigint), (2)) v(x)')).toEqual({ t: 1_767_501_000_000, s: 3, a: 1.5, n: 2 });
  });
  it.runIf(process.env.TEST_DATABASE_URL)('two copies of the server take turns', async () => {
    const { name } = (await db.get<{ name: string }>('SELECT current_database() AS name'))!;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const other = await openDb(url.toString());
    const { id } = (await db.get<{ id: number }>("INSERT INTO users (name, created_at) VALUES ('0', 1) RETURNING id"))!;
    const bump = (d: DB) => d.tx(async () => {
      const n = Number((await d.get('SELECT name FROM users WHERE id = ?', id))!.name);
      await new Promise((r) => setTimeout(r, 2));
      await d.run('UPDATE users SET name = ? WHERE id = ?', String(n + 1), id);
    });
    await Promise.all(Array.from({ length: 40 }, (_, i) => bump(i % 2 ? db : other)));
    expect((await db.get('SELECT name FROM users WHERE id = ?', id))!.name).toBe('40');
    await other.close();
  });
});

describe('many requests at once', () => {
  let w: World;
  beforeEach(async () => { w = await setup(); });
  const pay = (d: any, id: number) => d.agent.post(`/api/bookings/${id}/pay`).send({ method: 'wallet' });

  it('sells a slot once however many drivers tap', async () => {
    const all = [];
    for (let i = 0; i < 8; i++) all.push(await signUp(w, `98765432${10 + i}`));
    const r = await Promise.all(all.map((d) => hold(w, d, 60)));
    expect(r.map((x) => x.status).sort()).toEqual([201, ...Array(7).fill(409)]);
    expect(r.filter((x) => x.status === 409).every((x) => x.body.code === 'SLOT_TAKEN' && x.body.alternatives.length)).toBe(true);
  });
  it('takes the money once when Pay is tapped many times, and returns it once when Cancel is', async () => {
    const d = await signUp(w, '9876543210', { money: 500_000 });
    const b = (await hold(w, d, 60)).body;
    expect((await Promise.all(Array.from({ length: 6 }, () => pay(d, b.id)))).map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(await wallet(d)).toBe(500_000 - b.amountPaise);
    await Promise.all(Array.from({ length: 6 }, () => d.agent.post(`/api/bookings/${b.id}/cancel`)));
    expect(await wallet(d)).toBe(500_000);
  });
  it('credits a payment once when the bank reports it several times', async () => {
    const d = await signUp(w, '9876543210');
    const { order } = (await d.agent.post('/api/wallet/topup').send({ amountPaise: 50_000 })).body;
    await Promise.all(Array.from({ length: 6 }, () => d.agent.post(`/api/payments/${order.paymentId}/demo`).send({ success: true })));
    expect(await wallet(d)).toBe(50_000);
    expect(await post(w.ctx, { userId: d.userId, amount: 50_000, note: 'again', key: `topup:${order.paymentId}` })).toBe(false);
    expect(await balance(w.ctx, d.userId)).toBe(50_000);
  });
  it('allows five guesses at a code, even all at once', async () => {
    const phone = '9876543210';
    const { demoCode } = (await request(w.app).post('/api/auth/signup').send({ phone, name: 'Test', password: 'charging1' })).body;
    const guess = (code: string) => request(w.app).post('/api/auth/verify').send({ phone, purpose: 'signup', code });
    const wrong = demoCode === '000000' ? '000001' : '000000';
    const codes = (await Promise.all(Array.from({ length: 12 }, () => guess(wrong)))).map((r) => r.body.code);
    expect(codes.filter((c) => c === 'OTP_WRONG').length).toBe(5);
    expect((await guess(demoCode)).body.code).toBe('OTP_LOCKED');
  });
  it('makes one account and one first vehicle when a form is sent twice', async () => {
    const phone = '9876543210';
    const { demoCode } = (await request(w.app).post('/api/auth/signup').send({ phone, name: 'Test', password: 'charging1' })).body;
    const r = await Promise.all([1, 2, 3].map(() => request(w.app).post('/api/auth/verify').send({ phone, purpose: 'signup', code: demoCode })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 400, 400]);
    const d = await signUp(w, '9876543211', { vehicle: null });
    const v = { name: 'Nexon', regNo: 'GJ01AB1234', connectors: ['CCS2'], batteryKwh: 45, acKw: 7, dcKw: 60 };
    expect((await Promise.all([1, 2, 3].map(() => d.agent.post('/api/vehicles').send(v)))).map((x) => x.status).sort()).toEqual([201, 409, 409]);
    expect((await d.agent.get('/api/vehicles')).body.map((x: any) => x.isDefault)).toEqual([true]);
  });
  it('answers bad values politely', async () => {
    const d = await signUp(w, '9876543210');
    await d.agent.get(`/api/bookings/${Number.MAX_SAFE_INTEGER}`).expect(404);
    await d.agent.get(`/api/stations/${2 ** 40}`).expect(404);
    await d.agent.patch('/api/me').send({ name: 'A\u0000B' }).expect(400);
    await d.agent.post('/api/bookings').send({ portId: await portId(w, 'DEMQ11'), vehicleId: 2 ** 45, startAt: T0 + 60 * MIN, minutes: 60 }).expect(404);
  });
});

describe('the connection to Supabase', () => {
  const url = 'postgresql://postgres.abc:secretpw1@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres';
  it('is always encrypted and checked, whatever the address says', () => {
    for (const u of [url, `${url}?sslmode=require`, `${url}?sslmode=no-verify`]) {
      const c = poolConfig(u);
      expect(c.connectionString).toBe(url);
      expect((c.ssl as any).ca.some((x: string) => x === SUPABASE_CA)).toBe(true);
      expect((c.ssl as any).rejectUnauthorized).toBeUndefined(); // Node's default is to refuse.
    }
  });
  it('explains the usual mistakes without showing the password', () => {
    expect(() => poolConfig(url.replace('secretpw1', '[YOUR-PASSWORD]'))).toThrow(/YOUR-PASSWORD/);
    let message = '';
    try { poolConfig(url.replace('secretpw1', 'p#ss/w@rd')); } catch (e) { message = (e as Error).message; }
    expect(message).toMatch(/symbols/);
    expect(message).not.toContain('p#ss');
    expect(explain({ code: '28P01', message: 'password authentication failed' })).toMatch(/refused the password/);
    expect(explain({ code: 'ENETUNREACH', message: '' }, 'postgresql://postgres:x@db.abc.supabase.co:5432/postgres')).toMatch(/Session pooler/);
    expect(explain({ message: 'Tenant or user not found' })).toMatch(/project ref/);
    expect(explain({ code: 'SELF_SIGNED_CERT_IN_CHAIN', message: 'self-signed certificate' })).toMatch(/DATABASE_CA/);
  });
});
