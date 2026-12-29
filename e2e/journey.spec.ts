import { call, expect, newPhone, test } from './helpers.ts';

test('sign up, add a car, book, pay after a decline, charge, stop, rate, get a receipt', async ({ page }) => {
  const phone = newPhone();
  await page.goto('/stations/2');
  await expect(page).toHaveURL('/login'); // Signed-out visitors are sent to log in first.
  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await page.getByLabel('Your name').fill('Harsh Patel');
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Use at least 8 characters.')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill('charging1');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('[aria-invalid=true]')).toHaveCount(1);
  await page.getByLabel('Mobile number').fill(`+91 ${phone.slice(0, 5)} ${phone.slice(5)}`);
  await page.getByRole('button', { name: 'Continue' }).click();

  const code = await page.getByTestId('demo-code').innerText();
  await page.getByLabel('6-digit code').fill(code === '000000' ? '111111' : '000000');
  await expect(page.locator('.error-text')).toBeVisible();
  await page.getByLabel('6-digit code').fill(code);

  await expect(page.getByRole('heading', { name: 'What do you drive?' })).toBeVisible();
  await page.getByLabel('Vehicle').selectOption('Tata Nexon EV');
  await page.getByLabel('Registration number').fill('hello');
  await page.getByRole('button', { name: 'Add vehicle' }).click();
  await expect(page.getByText('Enter a number like GJ 01 AB 1234.')).toBeVisible();
  await page.getByLabel('Registration number').fill('gj 01 ab 1234');
  await page.getByRole('button', { name: 'Add vehicle' }).click();

  // Straight back to the station they first asked for.
  await expect(page).toHaveURL('/stations/2');
  await expect(page.getByRole('radio', { name: /CHAdeMO/ })).toBeDisabled();
  await page.getByRole('radio', { name: /^Port 2, CCS2/ }).click();
  await page.getByRole('button', { name: 'Reserve now' }).click();
  await expect(page.getByRole('radio', { name: /^Port 2, CCS2/ })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Pick a slot' })).toBeDisabled();
  await page.getByRole('button', { name: /^Now to/ }).click();
  await page.locator('.slots button').nth(1).click();
  await expect(page.getByText(/^Up to ₹/)).toBeVisible();
  await page.getByRole('button', { name: 'Review and pay' }).click();

  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Wallet/ })).toBeDisabled();
  const pay = page.getByRole('button', { name: /^Pay ₹/ });
  await pay.click();
  await page.getByRole('button', { name: 'Decline payment' }).click();
  await expect(page.getByText('Your slot is still held.')).toBeVisible();
  await pay.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Payment not completed')).toBeVisible();
  await pay.click();
  await page.getByRole('button', { name: 'Approve payment' }).click();
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();

  await page.getByRole('link', { name: 'Scan the charger' }).click();
  const box = page.getByLabel('Or type the code under the QR');
  await box.fill('NOPE'); await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText("That isn't a Zapstation code.")).toBeVisible();
  await box.fill('ZS-DEMQ11'); await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('That charger is at a different station')).toBeVisible();
  await box.fill('zs-demq21'); await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText("That's Port 1. Your booking is for Port 2.")).toBeVisible();
  await box.fill('zs-demq22'); await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('slider').fill('35');
  await page.getByRole('button', { name: 'Start charging' }).click();

  const bar = page.getByRole('progressbar', { name: 'Battery' });
  await expect(bar).toBeVisible();
  await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 15_000 }).toBeGreaterThan(38);
  await page.reload(); // Losing the page must not lose the session.
  await expect(bar).toBeVisible();
  await page.getByRole('button', { name: 'Stop charging' }).click();
  await page.getByRole('button', { name: 'Keep charging' }).click();
  await page.getByRole('button', { name: 'Stop charging' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop charging' }).click();

  await expect(page.getByRole('heading', { name: 'Charging summary' })).toBeVisible();
  await expect(page.getByText(/^35% to \d+%$/)).toBeVisible();
  await page.locator('.stars label').nth(3).click();
  await page.getByLabel(/Anything to add/).fill('Quick and easy');
  await page.getByRole('button', { name: 'Send rating' }).click();
  await expect(page.getByText('You rated this station 4 out of 5.')).toBeVisible();
  const file = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download receipt' }).click()]);
  expect(file[0].suggestedFilename()).toMatch(/^Zapstation-ZS\w+\.pdf$/);

  // The money adds up: what was prepaid is what was used plus what came back.
  const [b] = await call(page, '/bookings?tab=history'), w = await call(page, '/wallet');
  expect(b.session.costPaise + b.refundPaise).toBe(b.amountPaise);
  expect(w.balancePaise).toBe(b.refundPaise);

  await page.goto('/notifications');
  await page.getByRole('tab', { name: 'Charging' }).click();
  await page.getByRole('button', { name: /Charging finished/ }).click();
  await expect(page).toHaveURL(`/bookings/${b.id}`);
  await page.goto('/reports');
  await expect(page.getByText('Riverfront Fast Charge')).toBeVisible();
});
