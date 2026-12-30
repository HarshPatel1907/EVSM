import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { z, ZodError } from 'zod';
import {
  AMENITY_IDS, CONNECTOR_IDS, PHOTO_MAX_BYTES, TOPUP_MAX_PAISE, TOPUP_MIN_PAISE, istDayStart, normaliseReg, type PublicConfig, type Vehicle,
} from '../shared/domain.ts';
import * as auth from './auth.ts';
import * as bk from './bookings.ts';
import { calendar, receiptPdf } from './documents.ts';
import { ApiError, RateLimiter, checkPassword, notFound, rupees, sha256, shortCode, token, type Ctx } from './lib.ts';
import * as pay from './payments.ts';
import * as st from './stations.ts';
import { balance, notify } from './wallet.ts';

const id = z.coerce.number().int().positive();
const name = z.string().trim().min(2, 'Enter your name.').max(60);
const email = z.union([z.literal(''), z.email('Check this email address.')]).transform((s) => s || null).nullable().optional();
const password = z.string().min(8, 'Use at least 8 characters.').max(128);
const code = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.');
const lat = z.coerce.number().min(-90).max(90), lng = z.coerce.number().min(-180).max(180);
const csv = z.string().transform((s) => s.split(',').filter(Boolean));
const flag = z.string().transform((s) => s === '1');
const text = (max: number) => z.string().trim().max(max);

/** Goes by the file's own first bytes, not by what the browser says it is. */
function imageType(b: unknown): string | null {
  if (!Buffer.isBuffer(b)) return null;
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
}

export function createApp(ctx: Ctx, clientDir?: string) {
  const { db, config } = ctx;
  const app = express();
  const limiter = new RateLimiter(ctx.now);
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", 'https://checkout.razorpay.com'],
        'frame-src': ['https://api.razorpay.com', 'https://checkout.razorpay.com'],
        'img-src': ["'self'", 'data:', 'blob:', 'https:'],
        'connect-src': ["'self'", 'https://*.razorpay.com'],
        'style-src': ["'self'", "'unsafe-inline'"],
        'upgrade-insecure-requests': config.appUrl.startsWith('https:') ? [] : null,
      },
    },
    hsts: config.appUrl.startsWith('https:'),
    // Map tile servers and the Razorpay window both need to know where a request came from.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  }));

  const api = express.Router();
  app.use('/api', api);
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.get('/health', async (_req, res) => { await db.get('SELECT 1'); res.json({ ok: true }); });
  api.post('/webhooks/razorpay', express.raw({ type: '*/*', limit: '200kb' }), async (req, res) => {
    await pay.webhook(ctx, req.body, String(req.headers['x-razorpay-signature'] ?? ''));
    res.json({ ok: true });
  });
  api.use(express.json({ limit: '50kb' }), cookieParser());
  api.use(async (req, _res, next) => {
    // The session cookie is SameSite=Lax; this also refuses form posts and cross-origin scripts.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') throw new ApiError(403, 'CROSS_SITE', 'Request refused.');
      if (Number(req.headers['content-length'] ?? 0) > 0 && !req.is('application/json') && !(req.method === 'PUT' && /^\/admin\/stations\/\d+\/photo$/.test(req.path))) throw new ApiError(415, 'JSON_ONLY', 'Send JSON.');
    }
    await bk.tick(ctx);
    next();
  });

  api.get('/config', (_req, res) => {
    res.json({
      demo: config.demo, razorpayKeyId: config.demo ? null : config.razorpay?.keyId ?? null,
      supportEmail: config.company.supportEmail, supportPhone: config.company.supportPhone,
    } satisfies PublicConfig);
  });

  /* ---------- accounts ---------- */

  // Mobile networks in India put many phones behind one address, so this is loose. The tight limits are per number.
  api.use('/auth', (req, _res, next) => { if (req.method === 'POST') limiter.hit(`auth-ip:${req.ip}`, 300, 15 * 60_000); next(); });

  api.post('/auth/signup', async (req, res) => {
    const b = z.object({ phone: z.string(), name, email, password }).parse(req.body);
    const phone = auth.phoneOr400(b.phone);
    if (await auth.byPhone(ctx, phone)) throw new ApiError(409, 'PHONE_TAKEN', 'This number already has an account. Log in instead.', { field: 'phone' });
    const payload = JSON.stringify({ name: b.name, email: b.email ?? null, passwordHash: await auth.hashPassword(b.password) });
    res.json(await auth.sendOtp(ctx, limiter, phone, 'signup', payload));
  });
  api.post('/auth/login', async (req, res) => {
    const b = z.object({ phone: z.string(), password: z.string().min(1, 'Enter your password.') }).parse(req.body);
    const u = await auth.login(ctx, limiter, auth.phoneOr400(b.phone), b.password);
    await auth.openSession(ctx, res, u.id);
    res.json(await auth.publicUser(ctx, u));
  });
  api.post('/auth/otp', async (req, res) => {
    const b = z.object({ phone: z.string(), purpose: z.enum(['signup', 'login', 'reset']) }).parse(req.body);
    const phone = auth.phoneOr400(b.phone);
    if (b.purpose === 'signup') {
      const payload = await auth.pendingSignup(ctx, phone);
      if (!payload) throw new ApiError(410, 'SIGNUP_EXPIRED', 'This sign-up has expired. Start again.');
      res.json(await auth.sendOtp(ctx, limiter, phone, 'signup', payload));
      return;
    }
    res.json(await auth.sendOtp(ctx, limiter, phone, b.purpose, null, !!await auth.byPhone(ctx, phone)));
  });
  api.post('/auth/verify', async (req, res) => {
    const b = z.object({ phone: z.string(), purpose: z.enum(['signup', 'login', 'reset']), code }).parse(req.body);
    const phone = auth.phoneOr400(b.phone);
    const o = await auth.useOtp(ctx, phone, b.purpose, b.code);
    limiter.clear(`otp-gap:${phone}`);
    if (b.purpose === 'reset') {
      const t = token();
      await db.run('UPDATE otps SET reset_hash = ?, expires_at = ? WHERE id = ?', sha256(t), ctx.now() + 10 * 60_000, o.id);
      res.json({ resetToken: t });
      return;
    }
    const u = b.purpose === 'signup' ? await auth.createUser(ctx, phone, o.payload!) : await auth.byPhone(ctx, phone);
    if (!u) throw notFound('Account');
    await auth.openSession(ctx, res, u.id);
    res.json({ user: await auth.publicUser(ctx, u) });
  });
  api.post('/auth/reset', async (req, res) => {
    const b = z.object({ resetToken: z.string(), password }).parse(req.body);
    const hash = await auth.hashPassword(b.password);
    const u = await db.tx(async () => {
      const o = await db.get<{ phone: string }>('UPDATE otps SET reset_hash = NULL WHERE reset_hash = ? AND expires_at > ? RETURNING phone', sha256(b.resetToken), ctx.now());
      const found = o && await auth.byPhone(ctx, o.phone);
      if (!found) throw new ApiError(400, 'RESET_EXPIRED', 'This reset has expired. Start again.');
      await db.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, found.id);
      await auth.closeAll(ctx, found.id);
      return found;
    });
    limiter.clear(`login:${u.phone}`);
    await auth.openSession(ctx, res, u.id);
    res.json({ user: await auth.publicUser(ctx, u) });
  });
  api.post('/auth/logout', async (req, res) => { await auth.closeSession(ctx, req, res); res.json({ ok: true }); });

  api.use(auth.requireUser(ctx));
  const me = (req: Request) => auth.publicUser(ctx, req.user);

  api.get('/me', async (req, res) => { res.json(await me(req)); });
  api.patch('/me', async (req, res) => {
    const b = z.object({ name: name.optional(), email, prefConnector: z.enum(CONNECTOR_IDS as [string, ...string[]]).nullable().optional() }).parse(req.body);
    const u = req.user;
    req.user = (await db.get<auth.UserRow>('UPDATE users SET name = ?, email = ?, pref_connector = ? WHERE id = ? RETURNING *',
      b.name ?? u.name, b.email === undefined ? u.email : b.email, b.prefConnector === undefined ? u.pref_connector : b.prefConnector, u.id))!;
    res.json(await me(req));
  });
  api.post('/me/password', async (req, res) => {
    const b = z.object({ current: z.string(), password }).parse(req.body);
    limiter.hit(`pw:${req.user.id}`, 8, 15 * 60_000);
    if (!(await checkPassword(b.current, req.user.password_hash))) throw new ApiError(400, 'BAD_PASSWORD', "That isn't your current password.", { field: 'current' });
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', await auth.hashPassword(b.password), req.user.id);
    await auth.closeAll(ctx, req.user.id, auth.sessionToken(req));
    res.json({ ok: true });
  });
  api.delete('/me', async (req, res) => {
    const b = z.object({ password: z.string() }).parse(req.body);
    limiter.hit(`pw:${req.user.id}`, 8, 15 * 60_000);
    if (!(await checkPassword(b.password, req.user.password_hash))) throw new ApiError(400, 'BAD_PASSWORD', "That password isn't right.", { field: 'password' });
    const uid = req.user.id;
    await db.tx(async () => {
      if (await db.get("SELECT 1 FROM bookings WHERE user_id = ? AND status IN ('confirmed', 'charging', 'pending_payment')", uid)) {
        throw new ApiError(409, 'HAS_BOOKINGS', 'Finish or cancel your open bookings first.');
      }
      const left = await balance(ctx, uid);
      if (left > 0) throw new ApiError(409, 'HAS_BALANCE', `You still have ${rupees(left)} in your wallet. Contact support to withdraw it first.`);
      // Payment records must be kept, so personal details are erased and the row stays.
      await db.run("UPDATE users SET phone = NULL, name = 'Deleted', email = NULL, password_hash = NULL, deleted_at = ? WHERE id = ?", ctx.now(), uid);
      await db.run("UPDATE vehicles SET reg_no = '', deleted_at = COALESCE(deleted_at, ?) WHERE user_id = ?", ctx.now(), uid);
      await db.run('DELETE FROM favourites WHERE user_id = ?', uid);
      await db.run('DELETE FROM notifications WHERE user_id = ?', uid);
      await auth.closeAll(ctx, uid);
    });
    await auth.closeSession(ctx, req, res);
    res.json({ ok: true });
  });

  /* ---------- vehicles ---------- */

  const vehicleBody = z.object({
    name: z.string().trim().min(2, 'Enter the make and model.').max(60),
    regNo: z.string().transform((s, c) => {
      const r = normaliseReg(s);
      if (!r) { c.addIssue({ code: 'custom', message: 'Enter a number like GJ 01 AB 1234.' }); return z.NEVER; }
      return r;
    }),
    connectors: z.array(z.enum(CONNECTOR_IDS as [string, ...string[]])).min(1, 'Pick at least one connector.').transform((a) => [...new Set(a)]),
    batteryKwh: z.number().min(1, 'Enter a size between 1 and 250 kWh.').max(250, 'Enter a size between 1 and 250 kWh.'),
    acKw: z.number().min(0).max(50), dcKw: z.number().min(0).max(500),
  }).superRefine((v, c) => {
    const ac = v.connectors.some((x) => x === 'TYPE2' || x === 'LECCS'), dc = v.connectors.some((x) => x !== 'TYPE2' && x !== 'LECCS');
    if (ac && v.acKw <= 0) c.addIssue({ code: 'custom', path: ['acKw'], message: 'Enter the AC charging speed.' });
    if (dc && v.dcKw <= 0) c.addIssue({ code: 'custom', path: ['dcKw'], message: 'Enter the DC charging speed.' });
  });
  const vehicleView = (v: any): Vehicle => ({
    id: v.id, name: v.name, regNo: v.reg_no, connectors: JSON.parse(v.connectors), batteryKwh: v.battery_kwh, acKw: v.ac_kw, dcKw: v.dc_kw, isDefault: !!v.is_default,
  });
  const vehicles = async (uid: number) => (await db.all('SELECT * FROM vehicles WHERE user_id = ? AND deleted_at IS NULL ORDER BY is_default DESC, id', uid) as any[]).map(vehicleView);
  const ownVehicle = async (req: Request) => {
    const v = await db.get('SELECT * FROM vehicles WHERE id = ? AND user_id = ? AND deleted_at IS NULL', id.parse(req.params.id), req.user.id) as any;
    if (!v) throw notFound('Vehicle');
    return v;
  };
  const openOn = (vid: number) => db.get("SELECT 1 FROM bookings WHERE vehicle_id = ? AND status IN ('confirmed', 'charging', 'pending_payment')", vid);
  const regFree = async (uid: number, reg: string, except = 0) => {
    if (await db.get('SELECT 1 FROM vehicles WHERE user_id = ? AND reg_no = ? AND deleted_at IS NULL AND id <> ?', uid, reg, except)) {
      throw new ApiError(409, 'DUPLICATE', "You've already added this vehicle.", { field: 'regNo' });
    }
  };
  const makeDefault = (uid: number, vid: number) => db.run('UPDATE vehicles SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE user_id = ?', vid, uid);

  api.get('/vehicles', async (req, res) => { res.json(await vehicles(req.user.id)); });
  api.post('/vehicles', async (req, res) => {
    const v = vehicleBody.parse(req.body), uid = req.user.id;
    const vid = await db.tx(async () => {
      await regFree(uid, v.regNo);
      const have = (await vehicles(uid)).length;
      if (have >= 50) throw new ApiError(409, 'TOO_MANY', 'You can add up to 50 vehicles.');
      return (await db.get<{ id: number }>('INSERT INTO vehicles (user_id, name, reg_no, connectors, battery_kwh, ac_kw, dc_kw, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
        uid, v.name, v.regNo, JSON.stringify(v.connectors), v.batteryKwh, v.acKw, v.dcKw, have ? 0 : 1))!.id;
    });
    res.status(201).json((await vehicles(uid)).find((x) => x.id === vid));
  });
  api.put('/vehicles/:id', async (req, res) => {
    const v = vehicleBody.parse(req.body), uid = req.user.id;
    const vid = await db.tx(async () => {
      const old = await ownVehicle(req);
      await regFree(uid, v.regNo, old.id);
      if (JSON.stringify(v.connectors) !== old.connectors && await openOn(old.id)) throw new ApiError(409, 'IN_USE', 'This vehicle has an open booking, so its connectors can\'t change yet.');
      await db.run('UPDATE vehicles SET name = ?, reg_no = ?, connectors = ?, battery_kwh = ?, ac_kw = ?, dc_kw = ? WHERE id = ?',
        v.name, v.regNo, JSON.stringify(v.connectors), v.batteryKwh, v.acKw, v.dcKw, old.id);
      return old.id as number;
    });
    res.json((await vehicles(uid)).find((x) => x.id === vid));
  });
  api.post('/vehicles/:id/default', async (req, res) => {
    await db.tx(async () => makeDefault(req.user.id, (await ownVehicle(req)).id));
    res.json(await vehicles(req.user.id));
  });
  api.delete('/vehicles/:id', async (req, res) => {
    await db.tx(async () => {
      const v = await ownVehicle(req);
      if (await openOn(v.id)) throw new ApiError(409, 'IN_USE', 'This vehicle has an open booking. Cancel it or let it finish first.');
      await db.run('UPDATE vehicles SET deleted_at = ?, is_default = 0 WHERE id = ?', ctx.now(), v.id);
      const left = await vehicles(req.user.id);
      if (v.is_default && left.length) await makeDefault(req.user.id, left[0].id);
    });
    res.json(await vehicles(req.user.id));
  });

  /* ---------- stations ---------- */

  const stationRow = async (sid: number): Promise<any> => {
    const s = await db.get('SELECT * FROM stations WHERE id = ?', sid);
    if (!s) throw notFound('Station');
    return s;
  };
  const at = z.object({ lat: lat.optional(), lng: lng.optional() });
  api.get('/stations', async (req, res) => {
    const q = at.extend({
      q: text(80).optional(), connectors: csv.optional(), amenities: csv.optional(), maxKm: z.coerce.number().positive().optional(),
      minKw: z.coerce.number().positive().optional(), available: flag.optional(), saved: flag.optional(), sort: z.enum(['distance', 'price', 'power', 'rating']).optional(),
    }).parse(req.query);
    res.json(await st.list(ctx, req.user.id, q));
  });
  api.get('/stations/:id', async (req, res) => {
    const q = at.parse(req.query);
    res.json(await st.detail(ctx, req.user.id, id.parse(req.params.id), q.lat !== undefined && q.lng !== undefined ? { lat: q.lat, lng: q.lng } : null));
  });
  api.get('/stations/:id/photo', async (req, res) => {
    const p = await db.get('SELECT type, data FROM station_photos WHERE station_id = ?', id.parse(req.params.id)) as { type: string; data: Buffer } | undefined;
    if (!p) throw notFound('Photo');
    // The address changes with every new photo, so this copy can be kept.
    res.set('Cache-Control', 'private, max-age=31536000, immutable').type(p.type).send(Buffer.from(p.data));
  });
  api.get('/stations/:id/availability', async (req, res) => {
    const q = z.object({ day: z.coerce.number().int().optional(), booking: id.optional() }).parse(req.query);
    const except = q.booking ? (await bk.own(ctx, req.user.id, q.booking)).id : 0;
    res.json(await st.availability(ctx, id.parse(req.params.id), q.day ?? ctx.now(), except));
  });
  api.put('/stations/:id/favourite', async (req, res) => {
    const sid = (await stationRow(id.parse(req.params.id))).id;
    await db.run('INSERT INTO favourites VALUES (?, ?) ON CONFLICT DO NOTHING', req.user.id, sid);
    res.json({ favourite: true });
  });
  api.delete('/stations/:id/favourite', async (req, res) => {
    await db.run('DELETE FROM favourites WHERE user_id = ? AND station_id = ?', req.user.id, id.parse(req.params.id));
    res.json({ favourite: false });
  });

  /* ---------- bookings ---------- */

  const send = async (res: Response, b: bk.BookingRow, status = 200) => { res.status(status).json(await bk.view(ctx, b)); };
  api.get('/bookings', async (req, res) => {
    const tab = z.enum(['active', 'upcoming', 'history']).parse(req.query.tab ?? 'upcoming');
    const now = ctx.now();
    const rows = (await db.all("SELECT * FROM bookings WHERE user_id = ? AND NOT (status IN ('expired', 'cancelled') AND payment_method IS NULL) ORDER BY start_at", req.user.id) as bk.BookingRow[])
      .filter((b) => {
        const live = b.status === 'charging' || (b.status === 'confirmed' && b.start_at <= now + 30 * 60_000);
        const ahead = b.status === 'pending_payment' || (b.status === 'confirmed' && !live);
        return tab === 'active' ? live : tab === 'upcoming' ? ahead : !live && !ahead;
      });
    if (tab === 'history') rows.reverse();
    res.json(await bk.views(ctx, rows.slice(0, 200)));
  });
  api.post('/bookings', async (req, res) => {
    const b = z.object({ portId: id, vehicleId: id, startAt: z.number().int(), minutes: z.number().int(), remind: z.boolean().optional() }).parse(req.body);
    limiter.hit(`book:${req.user.id}`, 30, 10 * 60_000);
    await send(res, await bk.create(ctx, req.user.id, b), 201);
  });
  const ownB = (req: Request) => bk.own(ctx, req.user.id, id.parse(req.params.id));
  api.get('/bookings/:id', async (req, res) => { await send(res, await ownB(req)); });
  api.post('/bookings/:id/pay', async (req, res) => {
    const { method } = z.object({ method: z.enum(['wallet', 'gateway']) }).parse(req.body);
    const b = await ownB(req);
    if (method === 'wallet') { res.json({ booking: await bk.view(ctx, await bk.payWithWallet(ctx, req.user.id, b.id)) }); return; }
    if (b.status === 'confirmed') { res.json({ booking: await bk.view(ctx, b) }); return; }
    bk.assertPayable(b);
    res.json({ order: await pay.createOrder(ctx, req.user.id, b.amount_paise, b.id) });
  });
  api.post('/bookings/:id/cancel', async (req, res) => { await send(res, await bk.cancel(ctx, req.user.id, (await ownB(req)).id)); });
  api.post('/bookings/:id/reschedule', async (req, res) => {
    const b = z.object({ startAt: z.number().int(), portId: id.optional() }).parse(req.body);
    await send(res, await bk.reschedule(ctx, req.user.id, (await ownB(req)).id, b.startAt, b.portId));
  });
  const codeText = z.string().trim().min(1, 'Enter the code from the charger.').max(300);
  api.post('/bookings/:id/scan', async (req, res) => { await send(res, await bk.checkCode(ctx, req.user.id, (await ownB(req)).id, codeText.parse(req.body.code))); });
  api.post('/bookings/:id/start', async (req, res) => {
    const b = z.object({ code: codeText, soc: z.number().min(0).max(99) }).parse(req.body);
    await send(res, await bk.start(ctx, req.user.id, (await ownB(req)).id, b.code, b.soc));
  });
  api.post('/bookings/:id/stop', async (req, res) => { await send(res, await bk.stop(ctx, req.user.id, (await ownB(req)).id)); });
  api.post('/bookings/:id/review', async (req, res) => {
    const r = z.object({ rating: z.number().int().min(1).max(5), comment: text(500).default('') }).parse(req.body);
    const b = await ownB(req);
    if (b.status !== 'completed') throw new ApiError(409, 'NOT_COMPLETED', 'You can rate a station after charging there.');
    const stationId = (await bk.getPort(ctx, b.port_id))!.station_id;
    await db.run(`INSERT INTO reviews (user_id, station_id, booking_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(booking_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment`, req.user.id, stationId, b.id, r.rating, r.comment, ctx.now());
    await send(res, b);
  });
  api.get('/bookings/:id/receipt.pdf', async (req, res) => {
    const b = await ownB(req);
    if (!['completed', 'no_show', 'cancelled'].includes(b.status) || !b.payment_method) throw new ApiError(409, 'NO_RECEIPT', 'The receipt is ready once the booking ends.');
    const pdf = await receiptPdf(ctx, await bk.view(ctx, b), req.user);
    res.type('application/pdf').set('Content-Disposition', `attachment; filename="Zapstation-${b.ref}.pdf"`).send(pdf);
  });
  api.get('/bookings/:id/calendar.ics', async (req, res) => {
    const b = await ownB(req);
    res.type('text/calendar').set('Content-Disposition', `attachment; filename="Zapstation-${b.ref}.ics"`).send(calendar(ctx, await bk.view(ctx, b)));
  });
  /** A sticker scanned with the phone's own camera: find the booking it belongs to. */
  api.get('/codes/:code', async (req, res) => {
    const p = await db.get('SELECT id, station_id FROM ports WHERE code = ?', bk.parseCode(req.params.code)) as any;
    if (!p) throw new ApiError(404, 'CODE_UNKNOWN', "That isn't a Zapstation code.");
    const b = await db.get("SELECT id FROM bookings WHERE user_id = ? AND port_id = ? AND status IN ('confirmed', 'charging') AND end_at > ? ORDER BY start_at LIMIT 1", req.user.id, p.id, ctx.now()) as any;
    res.json({ stationId: p.station_id, bookingId: b?.id ?? null });
  });

  /* ---------- money ---------- */

  api.get('/wallet', async (req, res) => {
    const tx = await db.all('SELECT id, amount_paise AS "amountPaise", note, booking_id AS "bookingId", created_at AS "createdAt" FROM wallet_tx WHERE user_id = ? ORDER BY id DESC LIMIT 200', req.user.id);
    res.json({ balancePaise: await balance(ctx, req.user.id), tx });
  });
  api.post('/wallet/topup', async (req, res) => {
    const { amountPaise } = z.object({
      amountPaise: z.number().int().multipleOf(100).min(TOPUP_MIN_PAISE, `Add at least ${rupees(TOPUP_MIN_PAISE)}.`).max(TOPUP_MAX_PAISE, `Add up to ${rupees(TOPUP_MAX_PAISE)} at a time.`),
    }).parse(req.body);
    res.json({ order: await pay.createOrder(ctx, req.user.id, amountPaise, null) });
  });
  const paymentResult = async (req: Request) => {
    const p = await pay.ownPayment(ctx, req.user.id, id.parse(req.params.id));
    return { status: p.status, outcome: p.outcome, bookingId: p.booking_id };
  };
  api.get('/payments/:id', async (req, res) => { res.json(await paymentResult(req)); });
  api.post('/payments/:id/razorpay', async (req, res) => {
    const b = z.object({ paymentId: z.string().min(1).max(100), signature: z.string().min(1).max(200) }).parse(req.body);
    await pay.confirmRazorpay(ctx, req.user.id, id.parse(req.params.id), b.paymentId, b.signature);
    res.json(await paymentResult(req));
  });
  api.post('/payments/:id/demo', async (req, res) => {
    await pay.demoOutcome(ctx, req.user.id, id.parse(req.params.id), z.object({ success: z.boolean() }).parse(req.body).success);
    res.json(await paymentResult(req));
  });

  /* ---------- notifications, support, reports ---------- */

  api.get('/notifications', async (req, res) => {
    res.json((await db.all('SELECT id, category, title, body, link, read, created_at AS "createdAt" FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 200', req.user.id) as any[])
      .map((n) => ({ ...n, read: !!n.read })));
  });
  api.post('/notifications/read', async (req, res) => {
    const b = z.object({ id: id.optional() }).parse(req.body ?? {});
    if (b.id) await db.run('UPDATE notifications SET read = 1 WHERE user_id = ? AND id = ?', req.user.id, b.id);
    else await db.run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
    res.json({ ok: true });
  });

  const ticketSql = `SELECT t.id, t.subject, t.message, t.status, t.reply, t.created_at AS "createdAt", b.ref AS "bookingRef", u.name AS "userName", u.phone AS "userPhone"
    FROM tickets t JOIN users u ON u.id = t.user_id LEFT JOIN bookings b ON b.id = t.booking_id`;
  api.get('/tickets', async (req, res) => { res.json(await db.all(`${ticketSql} WHERE t.user_id = ? ORDER BY t.id DESC`, req.user.id)); });
  api.post('/tickets', async (req, res) => {
    const b = z.object({ subject: text(80).min(3, 'Pick or enter a subject.'), message: text(2000).min(10, 'Tell us a little more, at least 10 characters.'), bookingId: id.nullable().optional() }).parse(req.body);
    limiter.hit(`ticket:${req.user.id}`, 10, 60 * 60_000);
    if (b.bookingId) await bk.own(ctx, req.user.id, b.bookingId);
    await db.run('INSERT INTO tickets (user_id, booking_id, subject, message, created_at) VALUES (?, ?, ?, ?, ?)', req.user.id, b.bookingId ?? null, b.subject, b.message, ctx.now());
    res.status(201).json({ ok: true });
  });

  const reportRows = async (req: Request) => {
    const q = z.object({ vehicleId: id.optional(), from: z.coerce.number().int().optional(), to: z.coerce.number().int().optional() }).parse(req.query);
    return await db.all(`SELECT b.id, b.ref, s.started_at AS "startedAt", v.id AS "vehicleId", v.name AS vehicle, v.reg_no AS "regNo", st.name AS station,
        s.energy_wh AS "energyWh", s.seconds, s.cost_paise AS "costPaise"
      FROM bookings b JOIN sessions s ON s.booking_id = b.id JOIN vehicles v ON v.id = b.vehicle_id
      JOIN ports p ON p.id = b.port_id JOIN stations st ON st.id = p.station_id
      WHERE b.user_id = ? AND s.status = 'completed' AND (?::bigint IS NULL OR v.id = ?::bigint) AND s.started_at >= ? AND s.started_at < ? ORDER BY s.started_at DESC`, req.user.id, q.vehicleId ?? null, q.vehicleId ?? null, q.from ?? 0, q.to ?? Number.MAX_SAFE_INTEGER) as any[];
  };
  api.get('/reports', async (req, res) => { res.json(await reportRows(req)); });
  api.get('/reports.csv', async (req, res) => {
    // A leading quote stops spreadsheets from running a cell as a formula.
    const cell = (v: unknown) => { const s = String(v); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
    const rows = (await reportRows(req)).map((r) => [
      r.ref, new Date(r.startedAt + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' '), r.vehicle, r.regNo, r.station,
      (r.energyWh / 1000).toFixed(2), Math.round(r.seconds / 60), (r.costPaise / 100).toFixed(2),
    ].map(cell).join(','));
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="zapstation-report.csv"')
      .send(['Booking,Started (IST),Vehicle,Registration,Station,Energy kWh,Minutes,Cost INR', ...rows, ''].join('\r\n'));
  });

  /* ---------- operator console ---------- */

  const admin = express.Router();
  api.use('/admin', auth.requireAdmin, admin);
  const portAdmin = (p: Awaited<ReturnType<typeof st.portsNow>>[number]) => ({
    ...st.portView(ctx, p), stationId: p.station_id, inService: !!p.in_service, code: p.code, ocppId: p.ocpp_id, ocppConnector: p.ocpp_connector,
    ocppStatus: p.ocpp_id ? (ctx.chargers.isConnected(p.ocpp_id) ? p.ocpp_status ?? 'Connected' : 'Not connected') : null, ocppError: p.ocpp_error,
  });
  const onePort = async (pid: number) => portAdmin((await st.portsNow(ctx, 'p.id = ?', pid))[0]);
  const stationsAdmin = async (list: any[]) => {
    const ports = await st.portsNow(ctx, 'p.station_id = ANY(?::bigint[])', list.map((s) => s.id));
    return list.map((s) => ({
      id: s.id, name: s.name, landmark: s.landmark, address: s.address, city: s.city, lat: s.lat, lng: s.lng, operator: s.operator, phone: s.phone,
      openMin: s.open_min, closeMin: s.close_min, amenities: JSON.parse(s.amenities), active: !!s.active, photo: s.photo,
      ports: ports.filter((p) => p.station_id === s.id).map(portAdmin),
    }));
  };
  const oneStation = async (sid: number) => (await stationsAdmin([await stationRow(sid)]))[0];
  admin.get('/overview', async (_req, res) => {
    const day = istDayStart(ctx.now());
    const ports = (await st.portsNow(ctx, 's.active = 1')).map((p) => st.portView(ctx, p));
    const today = await db.get(`SELECT COUNT(*) AS sessions, COALESCE(SUM(energy_wh), 0) AS "energyWh", COALESCE(SUM(cost_paise), 0) AS "revenuePaise"
      FROM sessions WHERE status = 'completed' AND ended_at >= ?`, day) as any;
    const fees = (await db.get('SELECT COALESCE(SUM(fee_paise), 0) AS f FROM bookings WHERE start_at >= ? AND fee_paise > 0', day) as any).f;
    res.json({
      portsTotal: ports.length, portsOffline: ports.filter((p) => p.status === 'offline').length, portsBusy: ports.filter((p) => p.status === 'busy').length,
      sessions: today.sessions, energyWh: today.energyWh, revenuePaise: today.revenuePaise + fees,
      bookingsAhead: (await db.get("SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed'") as any).n,
      openTickets: (await db.get("SELECT COUNT(*) AS n FROM tickets WHERE status = 'open'") as any).n,
    });
  });
  admin.get('/stations', async (_req, res) => { res.json(await stationsAdmin(await db.all('SELECT * FROM stations ORDER BY active DESC, name'))); });
  const stationBody = z.object({
    name: text(80).min(3, 'Enter a name.'), landmark: text(120).default(''), address: text(200).min(5, 'Enter the address.'), city: text(60).min(2, 'Enter the city.'),
    lat: z.number({ error: 'Enter a latitude.' }).min(6, 'Enter a latitude in India.').max(37.5, 'Enter a latitude in India.'),
    lng: z.number({ error: 'Enter a longitude.' }).min(68, 'Enter a longitude in India.').max(97.5, 'Enter a longitude in India.'),
    operator: text(80).min(2, 'Enter who runs it.'), phone: text(20).default(''),
    openMin: z.number().int().min(0).max(1439).nullable(), closeMin: z.number().int().min(0).max(1439).nullable(),
    amenities: z.array(z.enum(AMENITY_IDS as [string, ...string[]])), active: z.boolean().default(true),
  }).refine((s) => (s.openMin === null) === (s.closeMin === null) && (s.openMin === null || s.openMin !== s.closeMin), { message: 'Opening and closing times must be different.', path: ['closeMin'] });
  admin.post('/stations', async (req, res) => {
    const s = stationBody.parse(req.body);
    const { id: sid } = (await db.get<{ id: number }>(`INSERT INTO stations (name, landmark, address, city, lat, lng, operator, phone, open_min, close_min, amenities, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, s.name, s.landmark, s.address, s.city, s.lat, s.lng, s.operator, s.phone, s.openMin, s.closeMin, JSON.stringify(s.amenities), s.active ? 1 : 0, ctx.now()))!;
    res.status(201).json(await oneStation(sid));
  });
  admin.put('/stations/:id', async (req, res) => {
    const old = await stationRow(id.parse(req.params.id));
    const s = stationBody.parse(req.body);
    await db.tx(async () => {
      await db.run(`UPDATE stations SET name = ?, landmark = ?, address = ?, city = ?, lat = ?, lng = ?, operator = ?, phone = ?, open_min = ?, close_min = ?, amenities = ?, active = ? WHERE id = ?`, s.name, s.landmark, s.address, s.city, s.lat, s.lng, s.operator, s.phone, s.openMin, s.closeMin, JSON.stringify(s.amenities), s.active ? 1 : 0, old.id);
      if (old.active && !s.active) for (const p of await db.all('SELECT id FROM ports WHERE station_id = ?', old.id) as any[]) await bk.markFaulted(ctx, p.id, `${s.name} has closed.`);
    });
    res.json(await oneStation(old.id));
  });
  admin.put('/stations/:id/photo', express.raw({ type: () => true, limit: PHOTO_MAX_BYTES }), async (req, res) => {
    const s = await stationRow(id.parse(req.params.id)), type = imageType(req.body);
    if (!type) throw new ApiError(400, 'NOT_A_PHOTO', 'Choose a JPEG, PNG or WebP photo.');
    await db.tx(async () => {
      await db.run('INSERT INTO station_photos (station_id, type, data) VALUES (?, ?, ?) ON CONFLICT (station_id) DO UPDATE SET type = excluded.type, data = excluded.data', s.id, type, req.body);
      await db.run('UPDATE stations SET photo = ? WHERE id = ?', `/api/stations/${s.id}/photo?v=${sha256(req.body.toString('base64')).slice(0, 12)}`, s.id);
    });
    res.json(await oneStation(s.id));
  });
  admin.delete('/stations/:id/photo', async (req, res) => {
    const s = await stationRow(id.parse(req.params.id));
    await db.tx(async () => { await db.run('DELETE FROM station_photos WHERE station_id = ?', s.id); await db.run('UPDATE stations SET photo = NULL WHERE id = ?', s.id); });
    res.json(await oneStation(s.id));
  });
  const portBody = z.object({
    label: text(40).min(1, 'Enter a label.'), connector: z.enum(CONNECTOR_IDS as [string, ...string[]]), powerKw: z.number({ error: 'Enter the power.' }).positive('Enter the power.').max(500),
    tariffPaise: z.number({ error: 'Enter the price.' }).int().min(100, 'Enter a price of at least ₹1.').max(20_000), inService: z.boolean().default(true),
    ocppId: z.union([z.literal(''), z.string().trim().regex(/^[\w.-]{1,48}$/, 'Use letters, numbers, dots and dashes.')]).nullable().default(null).transform((s) => s || null),
    ocppConnector: z.number().int().min(1).max(20).default(1),
  });
  const connectorFree = async (p: z.infer<typeof portBody>, except = 0) => {
    if (p.ocppId && await db.get('SELECT 1 FROM ports WHERE ocpp_id = ? AND ocpp_connector = ? AND id <> ?', p.ocppId, p.ocppConnector, except)) {
      throw new ApiError(409, 'DUPLICATE', 'Another port already uses this charger and connector.', { field: 'ocppId' });
    }
  };
  /** Returns the new key, once, when a charger id is first used. Ports on the same charger share a key. */
  const ensureKey = async (ocppId: string | null): Promise<string | undefined> => {
    if (!ocppId) return undefined;
    const known = await db.get('SELECT ocpp_key_hash AS h FROM ports WHERE ocpp_id = ? AND ocpp_key_hash IS NOT NULL', ocppId) as any;
    const key = known ? undefined : shortCode(20);
    await db.run('UPDATE ports SET ocpp_key_hash = ? WHERE ocpp_id = ?', known?.h ?? sha256(key!), ocppId);
    return key;
  };
  admin.post('/stations/:id/ports', async (req, res) => {
    const s = await stationRow(id.parse(req.params.id));
    const p = portBody.parse(req.body);
    const out = await db.tx(async () => {
      await connectorFree(p);
      const { id: pid } = (await db.get<{ id: number }>('INSERT INTO ports (station_id, label, connector, power_kw, tariff_paise, in_service, code, ocpp_id, ocpp_connector) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id', s.id, p.label, p.connector, p.powerKw, p.tariffPaise, p.inService ? 1 : 0, shortCode(6), p.ocppId, p.ocppConnector))!;
      const ocppKey = await ensureKey(p.ocppId);
      return { ...await onePort(pid), ocppKey };
    });
    res.status(201).json(out);
  });
  admin.put('/ports/:id', async (req, res) => {
    const p = portBody.parse(req.body), pid = id.parse(req.params.id);
    const out = await db.tx(async () => {
      const old = await bk.getPort(ctx, pid);
      if (!old) throw notFound('Port');
      await connectorFree(p, old.id);
      if (p.connector !== old.connector && await db.get("SELECT 1 FROM bookings WHERE port_id = ? AND status IN ('pending_payment', 'confirmed', 'charging')", old.id)) {
        throw new ApiError(409, 'IN_USE', 'This port has open bookings, so its connector can\'t change yet.', { field: 'connector' });
      }
      const moved = p.ocppId !== old.ocpp_id;
      await db.run(`UPDATE ports SET label = ?, connector = ?, power_kw = ?, tariff_paise = ?, in_service = ?, ocpp_id = ?, ocpp_connector = ?,
        ocpp_status = CASE WHEN ?::boolean THEN NULL ELSE ocpp_status END, ocpp_key_hash = CASE WHEN ?::boolean THEN NULL ELSE ocpp_key_hash END WHERE id = ?`, p.label, p.connector, p.powerKw, p.tariffPaise, p.inService ? 1 : 0, p.ocppId, p.ocppConnector, moved, moved, old.id);
      if (old.in_service && !p.inService) await bk.markFaulted(ctx, old.id, `${p.label} is out of service.`);
      const ocppKey = await ensureKey(p.ocppId);
      return { ...await onePort(old.id), ocppKey };
    });
    res.json(out);
  });
  admin.get('/ports/:id/qr.svg', async (req, res) => {
    const p = await bk.getPort(ctx, id.parse(req.params.id));
    if (!p) throw notFound('Port');
    res.type('image/svg+xml').send(await QRCode.toString(`${config.appUrl}/q/ZS-${p.code}`, { type: 'svg', margin: 2, errorCorrectionLevel: 'Q' }));
  });
  admin.get('/bookings', async (_req, res) => {
    res.json(await db.all(`SELECT b.id, b.ref, b.status, b.start_at AS "startAt", b.end_at AS "endAt", b.amount_paise AS "amountPaise", b.fault, u.name AS "userName", u.phone AS "userPhone",
        st.name AS station, p.label AS port FROM bookings b JOIN users u ON u.id = b.user_id JOIN ports p ON p.id = b.port_id JOIN stations st ON st.id = p.station_id
      WHERE b.payment_method IS NOT NULL ORDER BY CASE b.status WHEN 'charging' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END, b.start_at DESC LIMIT 200`));
  });
  admin.get('/tickets', async (_req, res) => { res.json(await db.all(`${ticketSql} ORDER BY t.status = 'resolved', t.id DESC LIMIT 200`)); });
  admin.post('/tickets/:id/reply', async (req, res) => {
    const t = await db.get('SELECT * FROM tickets WHERE id = ?', id.parse(req.params.id)) as any;
    if (!t) throw notFound('Request');
    const b = z.object({ reply: text(2000).min(2, 'Write a reply.') }).parse(req.body);
    await db.run("UPDATE tickets SET reply = ?, status = 'resolved' WHERE id = ?", b.reply, t.id);
    await notify(ctx, t.user_id, 'booking', 'Support replied', b.reply.slice(0, 140), '/support');
    res.json({ ok: true });
  });

  api.use((_req, _res) => { throw new ApiError(404, 'NO_ROUTE', 'Not found.'); });

  /* ---------- the web app ---------- */

  if (clientDir && existsSync(clientDir)) {
    app.use('/assets', express.static(join(clientDir, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(clientDir, { maxAge: 0 }));
    app.get(/^\/(?!api\/|ocpp\/|assets\/).*/, (_req, res) => { res.set('Cache-Control', 'no-cache').sendFile(join(clientDir, 'index.html')); });
  }

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) { next(err); return; }
    if (err instanceof ApiError) {
      if (err.data.retryAfterSec) res.set('Retry-After', String(err.data.retryAfterSec));
      res.status(err.status).json({ code: err.code, message: err.message, ...err.data });
      return;
    }
    if (err instanceof ZodError) {
      const i = err.issues[0];
      res.status(400).json({ code: 'INVALID', message: i.message, field: i.path.join('.') || undefined });
      return;
    }
    const status = (err as any)?.status;
    // Text the database can't store, such as a zero byte.
    if ((err as any)?.code === '22021') { res.status(400).json({ code: 'BAD_REQUEST', message: "We couldn't read that request." }); return; }
    if (status === 413) { res.status(413).json({ code: 'TOO_BIG', message: 'That file is too big.' }); return; }
    if (status >= 400 && status < 500) { res.status(status).json({ code: 'BAD_REQUEST', message: "We couldn't read that request." }); return; }
    console.error(err);
    res.status(500).json({ code: 'SERVER', message: 'Something went wrong on our side. Try again.' });
  });
  return app;
}
