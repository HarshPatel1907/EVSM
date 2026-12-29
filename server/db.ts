import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, phone TEXT UNIQUE, name TEXT NOT NULL, email TEXT, password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'driver', pref_connector TEXT, created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS otps (
  id INTEGER PRIMARY KEY, phone TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL, payload TEXT,
  expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0,
  reset_hash TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS otps_phone ON otps(phone, purpose, id);
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, reg_no TEXT NOT NULL,
  connectors TEXT NOT NULL, battery_kwh REAL NOT NULL, ac_kw REAL NOT NULL, dc_kw REAL NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS stations (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, landmark TEXT NOT NULL DEFAULT '', address TEXT NOT NULL, city TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL, operator TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  open_min INTEGER, close_min INTEGER, amenities TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, photo TEXT);
CREATE TABLE IF NOT EXISTS station_photos (station_id INTEGER PRIMARY KEY REFERENCES stations(id), type TEXT NOT NULL, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS ports (
  id INTEGER PRIMARY KEY, station_id INTEGER NOT NULL REFERENCES stations(id), label TEXT NOT NULL, connector TEXT NOT NULL,
  power_kw REAL NOT NULL, tariff_paise INTEGER NOT NULL, in_service INTEGER NOT NULL DEFAULT 1, code TEXT NOT NULL UNIQUE,
  ocpp_id TEXT, ocpp_connector INTEGER NOT NULL DEFAULT 1, ocpp_key_hash TEXT, ocpp_status TEXT, ocpp_error TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ports_ocpp ON ports(ocpp_id, ocpp_connector) WHERE ocpp_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id),
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id), port_id INTEGER NOT NULL REFERENCES ports(id),
  start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, status TEXT NOT NULL, tariff_paise INTEGER NOT NULL,
  amount_paise INTEGER NOT NULL, fee_paise INTEGER NOT NULL DEFAULT 0, refund_paise INTEGER NOT NULL DEFAULT 0,
  hold_expires_at INTEGER, arrive_by INTEGER, payment_method TEXT, fault INTEGER NOT NULL DEFAULT 0,
  reminded INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, remind INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS bookings_user ON bookings(user_id, start_at);
CREATE INDEX IF NOT EXISTS bookings_status ON bookings(status);
-- One row per booked half-hour. The primary key is what makes a double booking impossible.
CREATE TABLE IF NOT EXISTS slots (
  port_id INTEGER NOT NULL REFERENCES ports(id), slot_at INTEGER NOT NULL, booking_id INTEGER NOT NULL REFERENCES bookings(id),
  PRIMARY KEY (port_id, slot_at)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS slots_booking ON slots(booking_id);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY, booking_id INTEGER NOT NULL UNIQUE REFERENCES bookings(id), port_id INTEGER NOT NULL REFERENCES ports(id),
  status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, start_soc REAL NOT NULL, soc REAL NOT NULL,
  battery_kwh REAL NOT NULL, max_kw REAL NOT NULL, energy_wh REAL NOT NULL DEFAULT 0, power_kw REAL NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0, stop_reason TEXT,
  simulated INTEGER NOT NULL, meter_start_wh REAL, last_meter_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_port ON sessions(port_id) WHERE status IN ('starting', 'charging');
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), booking_id INTEGER REFERENCES bookings(id),
  provider TEXT NOT NULL, order_id TEXT NOT NULL UNIQUE, provider_payment_id TEXT UNIQUE, amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL, outcome TEXT, created_at INTEGER NOT NULL);
-- The wallet balance is the sum of this ledger. The key stops the same event being paid twice.
CREATE TABLE IF NOT EXISTS wallet_tx (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount_paise INTEGER NOT NULL, note TEXT NOT NULL,
  booking_id INTEGER REFERENCES bookings(id), idem_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS wallet_user ON wallet_tx(user_id);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), station_id INTEGER NOT NULL REFERENCES stations(id),
  booking_id INTEGER UNIQUE REFERENCES bookings(id), rating INTEGER NOT NULL, comment TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS favourites (
  user_id INTEGER NOT NULL REFERENCES users(id), station_id INTEGER NOT NULL REFERENCES stations(id), PRIMARY KEY (user_id, station_id));
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), category TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, link TEXT, read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), booking_id INTEGER REFERENCES bookings(id),
  subject TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', reply TEXT, created_at INTEGER NOT NULL);
`;

/** Columns added after the first release. A database made before then gets them on the next start. */
const ADDED = [['stations', 'photo', 'TEXT'], ['bookings', 'remind', 'INTEGER NOT NULL DEFAULT 1']] as const;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  for (const [table, column, type] of ADDED) {
    if (!(db.pragma(`table_info(${table})`) as { name: string }[]).some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  return db;
}
