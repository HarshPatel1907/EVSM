import { expect, test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';

/** Moves the browser's clock by the same amount as the server's, and fails a test on any page error. */
export async function prepare(ctx: BrowserContext): Promise<string[]> {
  const errors: string[] = [];
  await ctx.addInitScript((ms) => {
    const Real = Date;
    class Shifted extends Real {
      constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(Real.now() + ms); }
      static now() { return Real.now() + ms; }
    }
    (globalThis as any).Date = Shifted;
  }, Number(process.env.E2E_OFFSET ?? 0));
  // Map tiles come from the internet; tests don't need them.
  await ctx.route(/tile\.openstreetmap\.org/, (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e6eef3"/></svg>' }));
  ctx.on('page', (p) => {
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(m.text()); });
  });
  return errors;
}
export const test = base.extend<{ errors: string[] }>({
  errors: [async ({ context }, use) => { const e = await prepare(context); await use(e); expect(e, 'errors in the page').toEqual([]); }, { auto: true }],
});
export { expect };

let n = 0;
/** A different number per worker and call, so tests can run side by side. */
export const newPhone = () => `9${String(process.pid % 100000).padStart(5, '0')}${String(n++).padStart(4, '0')}`;
export const NEXON = { name: 'Tata Nexon EV', regNo: 'GJ01AB1234', connectors: ['CCS2', 'TYPE2'], batteryKwh: 45, acKw: 7.2, dcKw: 60 };

export async function call(page: Page, path: string, data?: object, method = data ? 'POST' : 'GET') {
  const r = await page.request.fetch(`/api${path}`, { method, data });
  if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
  return r.json();
}
/** Signs up over the API, which is quicker when sign-up isn't what's being tested. */
export async function driver(page: Page, o: { phone?: string; vehicle?: boolean; money?: number } = {}) {
  const phone = o.phone ?? newPhone();
  const s = await call(page, '/auth/signup', { phone, name: 'Harsh Patel', password: 'charging1' });
  await call(page, '/auth/verify', { phone, purpose: 'signup', code: s.demoCode });
  const vehicle = o.vehicle === false ? null : await call(page, '/vehicles', NEXON);
  if (o.money) await call(page, `/payments/${(await call(page, '/wallet/topup', { amountPaise: o.money * 100 })).order.paymentId}/demo`, { success: true });
  return { phone, vehicleId: vehicle?.id as number };
}
const SLOT = 30 * 60_000;
export const nowSlot = () => Math.floor((Date.now() + Number(process.env.E2E_OFFSET ?? 0)) / SLOT) * SLOT;
export const at = (t: number) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(t);
/** Opens the right part of the day and taps the half hour that starts at `t`. */
export async function tapSlot(page: Page, t: number) {
  const h = new Date(t + 330 * 60_000).getUTCHours(), tab = page.getByRole('tab', { name: h < 6 ? 'Night' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening' });
  await expect(page.locator('.slots button').first()).toBeVisible();
  if (await tab.count()) await tab.click();
  await page.getByRole('button', { name: `${at(t)} to ${at(t + SLOT)}` }).click();
}
/** Each spec books its own station, so bookings never collide. Finds the first free port with a connector. */
export async function booked(page: Page, vehicleId: number, station: number, o: { inSlots?: number; minutes?: number; pay?: boolean; connector?: string } = {}) {
  const st = await call(page, `/stations/${station}`), startAt = nowSlot() + (o.inSlots ?? 0) * SLOT, minutes = o.minutes ?? 60;
  for (const p of st.ports.filter((x: any) => x.connector === (o.connector ?? 'CCS2'))) {
    const r = await page.request.post('/api/bookings', { data: { portId: p.id, vehicleId, startAt, minutes } });
    if (r.status() === 409 && (await r.json()).code === 'SLOT_TAKEN') continue;
    const b = await r.json();
    if (!r.ok()) throw new Error(JSON.stringify(b));
    return o.pay === false ? b : (await call(page, `/bookings/${b.id}/pay`, { method: 'wallet' })).booking;
  }
  throw new Error('No free port');
}
export async function another(browser: Browser): Promise<Page> {
  const c = await browser.newContext();
  await prepare(c);
  return c.newPage();
}
