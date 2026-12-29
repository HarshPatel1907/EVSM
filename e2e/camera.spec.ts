import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import QRCode from 'qrcode';
import { booked, driver, expect, prepare, test } from './helpers.ts';

/** One frame of raw video with the sticker's QR in the middle, for Chromium's pretend camera. */
function film(text: string): string {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: 'Q' }).modules;
  const W = 640, H = 480, px = Math.floor(320 / size), x0 = (W - px * size) >> 1, y0 = (H - px * size) >> 1;
  const y = Buffer.alloc(W * H, 235);
  for (let r = 0; r < px * size; r++) for (let c = 0; c < px * size; c++) if (data[Math.floor(r / px) * size + Math.floor(c / px)]) y[(y0 + r) * W + x0 + c] = 16;
  const file = join(mkdtempSync(join(tmpdir(), 'zap-')), 'sticker.y4m');
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\nFRAME\n`), y, Buffer.alloc((W * H) / 2, 128)]));
  return file;
}

test('the camera reads the sticker', async ({ baseURL }) => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film('https://zapstation.example/q/ZS-DEMQ81')}`] });
  try {
    const ctx = await b.newContext({ baseURL, permissions: ['camera'] });
    await prepare(ctx);
    const page = await ctx.newPage(), d = await driver(page, { money: 3000 });
    const k = await booked(page, d.vehicleId, 8);
    await page.goto(`/bookings/${k.id}/scan`);
    if (k.port.demoCode === 'ZS-DEMQ81') await expect(page.getByRole('heading', { name: 'Plug in and start' })).toBeVisible({ timeout: 15_000 });
    else await expect(page.getByText(/^That's Port 1/)).toBeVisible({ timeout: 15_000 });
  } finally { await b.close(); }
});
