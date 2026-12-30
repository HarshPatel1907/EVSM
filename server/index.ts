import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { tick } from './bookings.ts';
import { Chargers } from './chargers.ts';
import { loadConfig } from './config.ts';
import { explain, openDb } from './db.ts';
import type { Ctx } from './lib.ts';
import { seedDemo } from './seed.ts';

const config = loadConfig();
const db = await openDb(config.database).catch((e) => { console.error(explain(e, config.database)); process.exit(1); });
const ctx: Ctx = { db, config, now: Date.now, chargers: new Chargers(), fetch: globalThis.fetch };

for (const phone of config.adminPhones) await db.run("UPDATE users SET role = 'admin' WHERE phone = ?", phone);
if (config.demo) await seedDemo(ctx);

const server = createServer(createApp(ctx, join(import.meta.dirname, 'client')));
ctx.chargers.attach(server, ctx);
const timer = setInterval(() => { tick(ctx).catch((e) => console.error('tick', e)); }, 5_000);
server.listen(config.port, () => console.log(`Zapstation on port ${config.port} (${config.demo ? 'demo' : 'live'} mode, ${config.database.startsWith('postgres') ? new URL(config.database).hostname : 'built-in database'})`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    clearInterval(timer);
    server.close(() => { void db.close().finally(() => process.exit(0)); });
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}
