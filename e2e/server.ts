/** The real app in demo mode, on a throwaway database, with the clock moved to 11:05 am in India so slot times are predictable. */
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { tick } from '../server/bookings.ts';
import { Chargers } from '../server/chargers.ts';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';
import type { Ctx } from '../server/lib.ts';
import { seedDemo } from '../server/seed.ts';

const port = Number(process.env.PORT ?? 4173), offset = Number(process.env.E2E_OFFSET ?? 0);
const ctx: Ctx = {
  db: await openDb(process.env.TEST_DATABASE_URL ?? 'memory://'), now: () => Date.now() + offset, chargers: new Chargers(), fetch: () => { throw new Error('No network in e2e'); },
  config: { ...loadConfig({ DEMO_MODE: 'true', PORT: String(port), APP_URL: `http://localhost:${port}` }), simSpeed: 120, adminPhones: ['9800000001'] },
};
await seedDemo(ctx);
const server = createServer(createApp(ctx, join(import.meta.dirname, '../dist/client')));
ctx.chargers.attach(server, ctx);
setInterval(() => void tick(ctx), 1000);
server.listen(port, () => console.log(`e2e on ${port}`));
