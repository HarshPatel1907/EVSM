import { another, at, booked, call, driver, expect, nowSlot, tapSlot, test } from './helpers.ts';

const SLOT = 30 * 60_000;

test('two drivers want the same slot: one gets it, the other is offered what is left', async ({ page, browser }) => {
  await driver(page);
  await page.goto('/stations/7/book');
  const t = nowSlot() + 6 * SLOT;
  await tapSlot(page, t);
  await tapSlot(page, t + SLOT);
  const other = await another(browser), o = await driver(other, { money: 5000 });
  await booked(other, o.vehicleId, 7, { inSlots: 6 });
  await page.getByRole('button', { name: 'Review and pay' }).click();
  await expect(page.getByText('Someone just booked that time.')).toBeVisible();
  await page.locator('.dock .chip').first().click();
  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible();
  await other.context().close();
});

test('releasing an unpaid slot frees it', async ({ page }) => {
  const d = await driver(page), b = await booked(page, d.vehicleId, 8, { inSlots: 10, pay: false });
  await page.goto(`/bookings/${b.id}/pay`);
  await page.getByRole('button', { name: 'Release this slot' }).click();
  await expect(page).toHaveURL('/stations/8');
  await page.goto(`/bookings/${b.id}/pay`);
  await expect(page.getByRole('heading', { name: 'This reservation was cancelled' })).toBeVisible();
});

test('an unpaid slot that runs out says so', async ({ page }) => {
  const d = await driver(page), b = await booked(page, d.vehicleId, 8, { inSlots: 14, pay: false });
  await page.route(`**/api/bookings/${b.id}`, async (r) => r.fulfill({ json: { ...b, status: 'expired', holdExpiresAt: Date.now() - 1000 } }));
  await page.goto(`/bookings/${b.id}/pay`);
  await expect(page.getByRole('heading', { name: 'Your reservation ran out' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(0);
});

test('move a booking, then cancel it for a full refund', async ({ page }) => {
  const d = await driver(page, { money: 3000 }), b = await booked(page, d.vehicleId, 5, { inSlots: 8 });
  await page.goto('/bookings');
  await page.locator('.book .info').filter({ hasText: 'Navrangpura' }).click();
  await page.getByRole('link', { name: 'Move to another time' }).click();
  await tapSlot(page, b.startAt + 4 * SLOT);
  await page.getByRole('button', { name: /^Move to today/i }).click();
  await expect(page.getByText('Booking moved')).toBeVisible();
  await expect(page.getByText(new RegExp(`Today, ${at(b.startAt + 4 * SLOT)} to`))).toBeVisible();
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText(/You'll get the full ₹/)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText(/went back to your wallet/)).toBeVisible();
  expect((await call(page, '/wallet')).balancePaise).toBe(300_000);
});

test('cancelling late warns about the fee and keeps it', async ({ page }) => {
  const d = await driver(page, { money: 3000 }), b = await booked(page, d.vehicleId, 3, { inSlots: 1 });
  await page.goto(`/bookings/${b.id}`);
  await expect(page.getByRole('link', { name: 'Move to another time' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText(/we'll keep a ₹50 late fee/)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText(/We kept a ₹50 late fee/)).toBeVisible();
  expect((await call(page, '/wallet')).balancePaise).toBe(295_000);
});

test('pay from the wallet after topping it up', async ({ page }) => {
  const d = await driver(page);
  await page.goto('/wallet');
  await page.getByRole('button', { name: 'Add money' }).click();
  await page.getByLabel('Amount').fill('50');
  await expect(page.getByText('Enter an amount from ₹100 to ₹10,000.')).toBeVisible();
  await page.getByLabel('Amount').fill('2000');
  await page.getByRole('button', { name: 'Add ₹2,000' }).click();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.locator('.balance')).toContainText('₹2,000');
  const b = await booked(page, d.vehicleId, 5, { inSlots: 18, pay: false });
  await page.goto(`/bookings/${b.id}/pay`);
  await expect(page.getByRole('radio', { name: /Wallet/ })).toBeChecked();
  await page.getByRole('button', { name: /^Pay ₹/ }).dblclick();
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  expect((await call(page, '/wallet')).balancePaise).toBe(200_000 - b.amountPaise);
});

test('a charger that does not respond leads to help, and cancelling is free', async ({ page }) => {
  const d = await driver(page, { money: 3000 }), b = await booked(page, d.vehicleId, 2);
  await page.goto(`/bookings/${b.id}/scan`);
  await page.getByRole('button', { name: /test code/ }).click();
  await page.route('**/start', (r) => r.fulfill({ status: 503, json: { code: 'CHARGER_NOT_RESPONDING', message: "Port 1 didn't respond. Check the plug is pushed in, then try again." } }));
  await page.getByRole('button', { name: 'Start charging' }).click();
  await expect(page.getByText(/didn't respond/)).toBeVisible();
  await page.getByRole('link', { name: 'Get help' }).click();
  await expect(page.getByText(`About booking ${b.ref}`)).toBeVisible();
  await page.getByLabel("What's it about?").selectOption("Charger isn't working");
  await page.getByLabel('What happened?').fill('The screen on the charger is blank.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('Waiting for us')).toBeVisible();
});

test("someone else's booking can't be opened", async ({ page, browser }) => {
  const d = await driver(page, { money: 3000 }), b = await booked(page, d.vehicleId, 8, { inSlots: 20 });
  const other = await another(browser);
  await driver(other);
  await other.goto(`/bookings/${b.id}`);
  await expect(other.getByRole('heading', { name: "We can't find that" })).toBeVisible();
  await other.context().close();
});

test('choose up to two hours by tapping slots, and turn the reminder off', async ({ page }) => {
  await driver(page, { money: 9000 });
  await page.goto('/stations/3/book');
  const t = nowSlot() + 6 * SLOT, on = page.locator('.slots [aria-pressed=true]'), hint = page.locator('.hint');
  for (let i = 0; i < 4; i++) await tapSlot(page, t + i * SLOT);
  await expect(on).toHaveCount(4);
  await expect(hint).toHaveText(`${at(t)} to ${at(t + 4 * SLOT)}, 2 h`);
  await tapSlot(page, t + 4 * SLOT); // A fifth can't be added, so the choice starts again from there.
  await expect(on).toHaveCount(1);
  await tapSlot(page, t + 3 * SLOT); // The slot before joins on too.
  await expect(on).toHaveCount(2);
  await tapSlot(page, t + 4 * SLOT);
  await tapSlot(page, t + 3 * SLOT);
  await expect(on).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pick a slot' })).toBeDisabled();
  await tapSlot(page, t);
  await page.getByRole('switch', { name: 'Remind me 30 min before' }).uncheck();
  const [r] = await Promise.all([page.waitForRequest((x) => x.method() === 'POST' && x.url().endsWith('/api/bookings')), page.getByRole('button', { name: 'Review and pay' }).click()]);
  expect(r.postDataJSON()).toMatchObject({ startAt: t, minutes: 30, remind: false });
  await expect(page.getByRole('heading', { name: 'Review and pay' })).toBeVisible();
});

test('cancel straight from the bookings list', async ({ page }) => {
  const d = await driver(page, { money: 3000 });
  await booked(page, d.vehicleId, 3, { inSlots: 16 });
  await page.goto('/bookings');
  await page.getByRole('link', { name: 'Cancel' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel booking' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel booking' }).click();
  await expect(page.getByText(/went back to your wallet/)).toBeVisible();
  await page.goto('/bookings');
  await expect(page.getByRole('heading', { name: 'No bookings yet' })).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.locator('.book')).toHaveCount(1);
});
