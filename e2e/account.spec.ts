import { another, call, driver, expect, newPhone, test } from './helpers.ts';

test('log in, wrong password, forgotten password, log out', async ({ page }) => {
  const { phone } = await driver(page);
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Zapstation' })).toBeVisible();
  await page.goto('/wallet');
  await expect(page).toHaveURL('/login');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Log in with a password' }).click();
  await page.getByLabel('Password', { exact: true }).fill('wrong-one');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('alert').or(page.locator('.error-text'))).toBeVisible();
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByLabel('Mobile number')).toHaveValue(phone);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code').fill(await page.getByTestId('demo-code').innerText());
  await page.getByLabel('New password').fill('charging2');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
});

test('a number that already has an account is sent to log in', async ({ page, browser }) => {
  const { phone } = await driver(page);
  const p = await another(browser), c = p.context();
  await p.goto('/signup');
  await p.getByLabel('Your name').fill('Someone');
  await p.getByLabel('Mobile number').fill(phone);
  await p.getByLabel('Password', { exact: true }).fill('charging1');
  await p.getByRole('button', { name: 'Continue' }).click();
  await p.getByRole('link', { name: 'Log in with this number' }).click();
  await expect(p.getByLabel('Mobile number')).toHaveValue(phone);
  await c.close();
});

test('skip adding a car, then be asked for one when booking', async ({ page }) => {
  await driver(page, { vehicle: false });
  await page.goto('/stations/1/book');
  await page.getByRole('link', { name: 'Add a vehicle' }).click();
  await page.getByLabel('Vehicle').selectOption('other');
  await page.getByLabel('Make and model').fill('Kia EV6');
  await page.getByLabel('Registration number').fill('MH12DE1433');
  await page.getByRole('button', { name: 'CCS2' }).click();
  await page.getByLabel('Battery size in kWh').fill('77.4');
  await page.getByRole('button', { name: 'Add vehicle' }).click();
  await expect(page.getByText('Enter the DC charging speed.')).toBeVisible();
  await page.getByLabel('Fastest DC speed, kW').fill('230');
  await page.getByRole('button', { name: 'Add vehicle' }).click();
  await expect(page).toHaveURL('/stations/1/book');
  await expect(page.getByRole('radio', { name: /^Port 1, CCS2/ })).toBeVisible();
});

test('search, filter, sort, map, save, and Back keeps the filters', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 23.0236, longitude: 72.5714 });
  await driver(page);
  await page.goto('/search');
  await expect(page.locator('.station').first()).toContainText('Riverfront Fast Charge');
  await page.getByRole('searchbox').fill('zzz');
  await expect(page.getByRole('heading', { name: 'No stations found' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'CHAdeMO' }).click();
  await page.getByRole('radio', { name: 'Up to 2 km' }).click();
  await expect(page.getByRole('dialog').getByText('1 station found')).toBeVisible();
  await page.getByRole('button', { name: 'Show stations' }).click();
  await expect(page.locator('.station')).toHaveCount(1);
  await page.locator('.station').click();
  await page.getByRole('button', { name: 'Save this station' }).click();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('button', { name: 'Filters (2)' })).toBeVisible();
  await page.getByRole('button', { name: 'Show on a map' }).click();
  await page.getByRole('button', { name: /Riverfront Fast Charge, Available/ }).click();
  await expect(page.locator('.map-card')).toContainText('Riverfront Fast Charge');
  await page.goto('/saved');
  await expect(page.locator('.station')).toHaveCount(1);
});

test('a session that ends mid-visit goes to log in, then back to the same page', async ({ page, context }) => {
  const { phone } = await driver(page);
  await page.goto('/wallet');
  await expect(page.getByRole('button', { name: 'Add money' })).toBeVisible();
  await context.clearCookies();
  await page.getByRole('button', { name: 'Add money' }).click();
  await page.getByRole('button', { name: 'Add ₹500' }).click();
  await expect(page).toHaveURL('/login');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Text me a code' }).click();
  await page.getByLabel('6-digit code').fill(await page.getByTestId('demo-code').innerText());
  await expect(page).toHaveURL('/wallet');
});

test('offline is announced, and recovers', async ({ page, context }) => {
  await driver(page);
  await page.goto('/');
  await expect(page.locator('.station').first()).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText("You're offline.")).toBeVisible();
  await page.locator('.station').first().click();
  await expect(page.getByText(/No connection/).or(page.locator('.skel').first())).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("You're offline.")).toHaveCount(0);
});

test('delete an account', async ({ page }) => {
  await driver(page);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Your password').fill('nope');
  await sheet.getByRole('button', { name: 'Delete account' }).click();
  await expect(sheet.getByText("That password isn't right.")).toBeVisible();
  await sheet.getByLabel('Your password').fill('charging1');
  await sheet.getByRole('button', { name: 'Delete account' }).click();
  await expect(page).toHaveURL('/welcome');
});

test('operator adds a station and a real charger, and answers a driver', async ({ page, browser }) => {
  const d = await another(browser), c = d.context(), who = newPhone();
  await driver(d, { phone: who });
  await call(d, '/tickets', { subject: 'Payment or refund', message: `Where is my refund? ${who}` });
  await driver(page, { phone: '9800000001' });
  await page.goto('/profile');
  await page.getByRole('link', { name: 'Operator console' }).click();
  await page.getByRole('link', { name: 'Stations and ports' }).click();
  await page.getByRole('link', { name: 'Add a station' }).click();
  await page.getByRole('button', { name: 'Add station' }).click();
  await expect(page.getByText('Enter a name.')).toBeVisible();
  for (const [l, v] of [['Name', 'Test Yard'], ['Address', '1 Test Road'], ['City', 'Surat'], ['Latitude', '21.17'], ['Longitude', '72.83'], ['Run by', 'Us']]) await page.getByLabel(l, { exact: true }).fill(v);
  await page.getByRole('button', { name: 'Add station' }).click();
  await page.getByRole('button', { name: 'Add a port' }).click();
  await page.getByLabel('Label on the port').fill('Port 1');
  await page.getByLabel('Power, kW').fill('60');
  await page.getByLabel('Price per kWh, with GST').fill('19.5');
  await page.getByLabel('Charger ID (OCPP)').fill('SURAT-01');
  await page.getByRole('button', { name: 'Add port' }).click();
  await expect(page.getByRole('heading', { name: 'Set up the charger' })).toBeVisible();
  await page.getByRole('button', { name: "I've saved the key" }).click();
  await expect(page.getByText('Charger SURAT-01: Not connected')).toBeVisible();
  const small = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 900; c.getContext('2d')!.fillRect(0, 0, 1600, 900); return c.toDataURL('image/png').split(',')[1]; });
  await page.getByLabel('Station photo').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') });
  await expect(page.getByText(/can't read that file/)).toBeVisible();
  await page.getByLabel('Station photo').setInputFiles({ name: 'bays.png', mimeType: 'image/png', buffer: Buffer.from(small, 'base64') });
  const shot = page.getByRole('img', { name: 'Test Yard, as drivers see it' });
  await expect(shot).toBeVisible();
  await expect.poll(() => shot.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1200); // Shrunk before it was sent.
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(shot).toHaveCount(0);
  await page.getByRole('link', { name: 'Print the code for Port 1' }).click();
  await expect(page.getByRole('img', { name: 'QR code for Port 1' })).toBeVisible();
  await page.goto('/admin/tickets');
  const row = page.getByRole('listitem').filter({ hasText: who }).last();
  await row.getByLabel('Your reply').fill('It is in your wallet now.');
  await row.getByRole('button', { name: 'Send reply' }).click();
  await expect(row.getByText('Answered')).toBeVisible();
  await d.goto('/support');
  await expect(d.getByText('It is in your wallet now.')).toBeVisible();
  await d.goto('/admin');
  await expect(d).toHaveURL('/');
  await c.close();
});

test('the list on Home opens by button, by drag and from the keyboard, and quick filters work', async ({ page }) => {
  await driver(page);
  await page.goto('/');
  const cards = page.locator('.near .station'), open = page.getByRole('button', { name: 'Show the map' }), shut = page.getByRole('button', { name: 'Show all stations' });
  await expect(cards.first()).toBeVisible();
  await shut.click();
  await expect(open).toBeVisible();
  await open.click();
  // The list and sheets slide, so wait until one has stopped before aiming at it.
  const settled = (what = '.near') => expect.poll(() => page.locator(what).evaluate(async (el) => { const y = () => el.getBoundingClientRect().top, a = y(); await new Promise((r) => setTimeout(r, 120)); return !el.getAttribute('style')?.includes('transform') && el.getAnimations().length === 0 && y() === a; })).toBe(true);
  const drag = async (from: { x: number; y: number }, dy: number) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x, from.y + dy / 2, { steps: 5 }); await page.mouse.move(from.x, from.y + dy, { steps: 5 }); await page.mouse.up(); };
  await settled();
  const box = (await cards.first().boundingBox())!;
  await drag({ x: box.x + 60, y: box.y + 30 }, -260); // Starts on a card, and must not open it.
  await expect(open).toBeVisible();
  await expect(page).toHaveURL('/');
  await settled();
  const grip = (await page.locator('.near .grip').boundingBox())!;
  await drag({ x: grip.x + 60, y: grip.y + 40 }, 300);
  await expect(shut).toBeVisible();
  await shut.focus(); await page.keyboard.press('Tab');
  await expect(open).toBeVisible();
  await open.click();

  const pin = page.locator('.pin').nth(1), name = (await pin.getAttribute('aria-label'))!.split(',')[0];
  await settled();
  await pin.click();
  await expect(cards.first()).toContainText(name);
  await expect(cards.first()).toHaveClass(/ on/);
  await page.getByRole('button', { name: 'Saved' }).click();
  await expect(page.getByRole('heading', { name: 'No saved stations here' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(cards.first()).toBeVisible();

  await page.getByRole('button', { name: /^Your location/ }).click();
  await settled('dialog');
  const grab = (await page.locator('.grab').boundingBox())!;
  await drag({ x: grab.x + 100, y: grab.y + 12 }, 180); // Sheets can be swiped away.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: /^Your location/ }).click();
  await page.getByRole('radio', { name: /Ahmedabad centre/ }).click();
  await expect(page.getByRole('heading', { name: 'Nearest stations' })).toBeVisible();
  await expect(cards.first().locator('.km')).toBeVisible();
});

test('recent searches are offered again, and can be removed', async ({ page }) => {
  await driver(page);
  await page.goto('/search');
  await page.getByRole('searchbox').fill('river');
  await expect(page.locator('.station mark').first()).toHaveText('River');
  await page.getByRole('searchbox').press('Enter');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('button', { name: 'river', exact: true }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('river');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('button', { name: 'Remove river' }).click();
  await expect(page.getByRole('region', { name: 'Recent searches' })).toHaveCount(0);
});
