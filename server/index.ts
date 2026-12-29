import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { tick } from './bookings.ts';
import { Chargers } from './chargers.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import type { Ctx } from './lib.ts';
import { seedDemo } from './seed.ts';

const config = loadConfig();
const db = openDb(config.databasePath);
const ctx: Ctx = { db, config, now: Date.now, chargers: new Chargers(), fetch: globalThis.fetch };

for (const phone of config.adminPhones) db.prepare("UPDATE users SET role = 'admin' WHERE phone = ?").run(phone);
if (config.demo) seedDemo(ctx);

const server = createServer(createApp(ctx, join(import.meta.dirname, 'client')));
ctx.chargers.attach(server, ctx);
const timer = setInterval(() => { try { tick(ctx); } catch (e) { console.error('tick', e); } }, 5_000);
server.listen(config.port, () => console.log(`Zapstation on port ${config.port} (${config.demo ? 'demo' : 'live'} mode)`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    clearInterval(timer);
    server.close(() => { db.close(); process.exit(0); });
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
