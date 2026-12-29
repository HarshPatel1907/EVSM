import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { booked, call, driver, expect, test } from './helpers.ts';

/** Every screen, on a phone and a desktop: no accessibility faults, nothing wider than the screen, nothing crashed. */
async function check(page: Page, path: string, open?: () => Promise<unknown>) {
  await page.goto(path);
  await expect(page.locator('h1').first()).toBeAttached();
  await expect(page.locator('.skel')).toHaveCount(0);
  await expect(page.locator('h1').first()).toBeAttached(); // Still there once loading is over.
  if (open) { await open(); await expect(page.getByRole('dialog')).toBeVisible(); }
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  // Pins sit where the stations are, so they can overlap. The list beside the map offers the same stations.
  for (const v of r.violations) if (v.id === 'target-size') v.nodes = v.nodes.filter((n) => !n.html.includes('leaflet-marker'));
  expect.soft(r.violations.filter((v) => v.nodes.length).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target} ${n.failureSummary?.split('\n')[1]}`).join(' | ')}`), path).toEqual([]);
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} is too wide`).toBeLessThanOrEqual(0);
}
const sweep = (name: string, paths: string[] | ((page: Page, id: number) => Promise<string[]>), o = {}) => test(name, async ({ page }) => {
  let list = paths;
  if (typeof list === 'function') { const d = await driver(page, { money: 9000, ...o }); list = await list(page, d.vehicleId); }
  for (const p of list) await check(page, p);
});

sweep('signed-out screens', ['/welcome', '/login', '/signup', '/forgot', '/terms', '/privacy']);
sweep('finding screens', async () => ['/', '/search', '/stations/2', '/stations/2/book', '/stations/4/book', '/stations/999', '/saved', '/nowhere']);
sweep('account screens', async (_p, id) => ['/profile', '/setup', '/vehicles', '/vehicles/new', `/vehicles/${id}`, '/account', '/preferences', '/wallet']);
sweep('help screens', async (p) => { await call(p, '/tickets', { subject: 'My booking', message: 'Something is not right here.' }); return ['/support', '/help', '/notifications', '/reports', '/bookings', '/bookings?tab=history']; });
sweep('booking screens', async (p, id) => {
  const later = await booked(p, id, 1, { inSlots: 8 }), unpaid = await booked(p, id, 1, { inSlots: 14, pay: false });
  return [`/bookings/${unpaid.id}/pay`, ...['', '/confirmed', '/move'].map((x) => `/bookings/${later.id}${x}`)];
});
test('charging screens', async ({ page }) => {
  const d = await driver(page, { money: 9000 }), b = await booked(page, d.vehicleId, 3);
  await check(page, `/bookings/${b.id}/scan`);
  await call(page, `/bookings/${b.id}/start`, { code: b.port.demoCode, soc: 5 });
  await check(page, `/bookings/${b.id}/charging`);
  await check(page, `/bookings/${b.id}/charging`, () => page.getByRole('button', { name: 'Stop charging' }).click());
  await call(page, `/bookings/${b.id}/stop`, {});
  await check(page, `/bookings/${b.id}`);
});
test('sheets', async ({ page }) => {
  const d = await driver(page, { money: 9000 }), b = await booked(page, d.vehicleId, 3, { inSlots: 12 }), tap = (name: string | RegExp) => () => page.getByRole('button', { name }).click();
  await check(page, '/', tap(/^Your location/));
  await check(page, '/search', tap('Filters'));
  await check(page, '/profile', tap('Log out'));
  await check(page, '/wallet', tap('Add money'));
  await check(page, '/account', tap('Delete account'));
  await check(page, `/bookings/${b.id}`, tap('Cancel booking'));
  await check(page, `/vehicles/${d.vehicleId}`, tap('Remove vehicle'));
});
