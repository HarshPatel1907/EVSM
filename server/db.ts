import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { rootCertificates } from 'node:tls';
import pg from 'pg';
import { LOCK_DOWN, MIGRATIONS, TABLES } from './schema.ts';
import { SUPABASE_CA } from './supabase-ca.ts';

/** Write `?` for each value. Inside `tx`, every call made on the same path runs in that transaction. */
export interface DB {
  all<T = any>(sql: string, ...values: unknown[]): Promise<T[]>;
  get<T = any>(sql: string, ...values: unknown[]): Promise<T | undefined>;
  /** Returns how many rows changed. */
  run(sql: string, ...values: unknown[]): Promise<number>;
  /** All or nothing. A `tx` inside another joins it. */
  tx<T>(work: () => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

interface Result { rows: any[]; changes: number }
type Query = (sql: string, values: unknown[]) => Promise<Result>;
interface Driver {
  query: Query;
  exec(sql: string): Promise<unknown>;
  tx<T>(work: (q: Query, exec: (sql: string) => Promise<unknown>) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/*
 * Transactions take turns, across every copy of the server. Bookings and refunds all read, decide, then write, and
 * running them one at a time means none can act on something another is changing. Plain reads never wait.
 * ponytail: one lock for everything. Good for tens of bookings a second; lock per station and per user beyond that.
 */
const BEGIN = "SET LOCAL statement_timeout = '10s'; SET LOCAL idle_in_transaction_session_timeout = '15s'; SELECT pg_advisory_xact_lock(4177001);";

const numbered = new Map<string, string>();
function toPostgres(sql: string): string {
  let out = numbered.get(sql);
  if (!out) { let n = 0; numbered.set(sql, out = sql.replace(/\?/g, () => `$${++n}`)); }
  return out;
}

function wrap(d: Driver): DB {
  const current = new AsyncLocalStorage<{ open: boolean; query: Query; exec: (sql: string) => Promise<unknown> }>();
  // Work that outlives its transaction, such as a reply from a charger, goes back to the pool.
  const inside = () => { const c = current.getStore(); return c?.open ? c : undefined; };
  const query: Query = (sql, values) => (inside()?.query ?? d.query)(toPostgres(sql), values);
  return {
    all: async (sql, ...v) => (await query(sql, v)).rows,
    get: async (sql, ...v) => (await query(sql, v)).rows[0],
    run: async (sql, ...v) => (await query(sql, v)).changes,
    exec: async (sql) => { await (inside()?.exec ?? d.exec)(sql); },
    tx: (work) => (inside() ? work() : d.tx(async (q, exec) => {
      const c = { open: true, query: q, exec };
      try { return await current.run(c, work); } finally { c.open = false; }
    })),
    close: () => d.close(),
  };
}

/* ---------- Supabase, or any other Postgres ---------- */

export function poolConfig(raw: string, extraCa = process.env.DATABASE_CA): pg.PoolConfig {
  if (/\[?YOUR[-_ ]PASSWORD\]?/i.test(raw)) throw new Error('DATABASE_URL still says [YOUR-PASSWORD]. Put the database password there.');
  let url: URL;
  // The address holds the password, so never repeat it in an error.
  try { url = new URL(raw); } catch { throw new Error("DATABASE_URL isn't a valid address. If the password has symbols such as @ # / or %, reset it to letters and numbers."); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), off = url.searchParams.get('sslmode') === 'disable';
  // Encryption is decided here. Left in the address, these would quietly override it.
  for (const k of ['sslmode', 'sslrootcert', 'uselibpqcompat']) url.searchParams.delete(k);
  return {
    connectionString: url.toString(), max: 6, connectionTimeoutMillis: 10_000, query_timeout: 15_000, keepAlive: true, application_name: 'zapstation',
    ssl: local || off ? false : { ca: [...rootCertificates, SUPABASE_CA, ...(extraCa ? [extraCa.replace(/\\n/g, '\n')] : [])] },
  };
}

/** Whole numbers and sums come back as text by default, because they can be too long for a JS number. Ours never are. */
const NUMBERS = [20, 1700];

function postgres(url: string): Driver {
  for (const t of NUMBERS) pg.types.setTypeParser(t, Number);
  const pool = new pg.Pool(poolConfig(url));
  pool.on('error', (e) => console.error('Database connection lost', e.message)); // An idle one. The pool opens another.
  const on = (c: { query: pg.Pool['query'] }): Query => async (sql, values) => { const r = await c.query(sql, values as any[]); return { rows: r.rows, changes: r.rowCount ?? 0 }; };
  let last: Promise<unknown> = Promise.resolve();
  return {
    query: on(pool), exec: (sql) => pool.query(sql), close: () => pool.end(),
    tx(work) {
      const run = async () => {
        const c = await pool.connect();
        const ignore = () => {}; // A connection that drops is reported by the query using it.
        let broken: Error | undefined;
        c.on('error', ignore);
        try {
          await c.query(`BEGIN; ${BEGIN}`);
          const out = await work(on(c), (sql) => c.query(sql));
          if ((await c.query('COMMIT')).command !== 'COMMIT') throw new Error('The transaction was rolled back');
          return out;
        } catch (e) {
          await c.query('ROLLBACK').catch((x: Error) => { broken = x; });
          throw e;
        } finally { c.off('error', ignore); c.release(broken); }
      };
      // Queue here first, so waiting for a turn doesn't use up connections.
      const mine = last.then(run, run);
      last = mine.catch(() => {});
      return mine;
    },
  };
}

/* ---------- Postgres inside this process, for trying the app and for tests ---------- */

async function embedded(path: string): Promise<Driver> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (!path.startsWith('memory:')) mkdirSync(path, { recursive: true });
  const lite = await PGlite.create({ dataDir: path, parsers: Object.fromEntries(NUMBERS.map((t) => [t, Number])) });
  const on = (c: Pick<typeof lite, 'query'>): Query => async (sql, values) => {
    const r = await c.query<any>(sql, values);
    return { rows: r.rows, changes: r.affectedRows ?? 0 };
  };
  return {
    query: on(lite), exec: (sql) => lite.exec(sql), close: () => lite.close(),
    tx: (work) => lite.transaction(async (t) => { await t.exec(BEGIN); return work(on(t), (sql) => t.exec(sql)); }) as Promise<any>,
  };
}

/* ---------- opening ---------- */

export async function migrate(db: DB): Promise<void> {
  await db.tx(async () => {
    const has = async (t: string) => !!(await db.get('SELECT to_regclass(?) AS t', `public.${t}`))!.t;
    if (!(await has('zapstation_migrations'))) {
      for (const t of TABLES) if (await has(t)) throw new Error(`This database already has a "${t}" table that Zapstation didn't make. Use a separate Supabase project.`);
      await db.exec('CREATE TABLE zapstation_migrations (version INTEGER PRIMARY KEY)');
    }
    const { v } = (await db.get<{ v: number }>('SELECT COALESCE(MAX(version), 0) AS v FROM zapstation_migrations'))!;
    if (v > MIGRATIONS.length) throw new Error('This database was updated by a newer version of Zapstation. Deploy that version or later.');
    if (v === MIGRATIONS.length) return;
    for (let i = v; i < MIGRATIONS.length; i++) {
      await db.exec(MIGRATIONS[i]);
      await db.run('INSERT INTO zapstation_migrations VALUES (?)', i + 1);
    }
    await db.exec(LOCK_DOWN([...TABLES, 'zapstation_migrations']));
  });
}

/** What to do about the ways a first connection to Supabase usually fails. */
export function explain(e: any, url = ''): string {
  const text = `${e?.code ?? ''} ${e?.message ?? e}`;
  if (/CERT|certificate/i.test(text)) return "The database's certificate isn't one we trust. Put the certificate from the Supabase database settings in DATABASE_CA.";
  if (/28P01|password authentication/i.test(text)) return 'The database refused the password in DATABASE_URL. Reset it in the Supabase database settings.';
  if (/Tenant or user not found/i.test(text)) return "Supabase doesn't know that user. With the pooler, the user is postgres.<project ref> and the region must match the project.";
  if (/@db\.[^/]*\.supabase\.co/.test(url) && /ENETUNREACH|EHOSTUNREACH|ENOTFOUND|timeout/i.test(text)) {
    return 'The direct Supabase address needs IPv6, which this host doesn\'t have. Copy the "Session pooler" address instead.';
  }
  return `Can't open the database: ${e?.message || e?.code || e}`;
}

/** A postgres:// address, a folder, or memory:// */
export async function openDb(target: string): Promise<DB> {
  const db = wrap(/^postgres(ql)?:/.test(target) ? postgres(target) : await embedded(target));
  try { await migrate(db); } catch (e) { await db.close().catch(() => {}); throw e; }
  return db;
}
