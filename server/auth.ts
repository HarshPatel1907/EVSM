import type { NextFunction, Request, Response } from 'express';
import { normalisePhone, type User } from '../shared/domain.ts';
import { ApiError, checkPassword, hashPassword, otpCode, sha256, safeEqual, token, type Ctx, type RateLimiter } from './lib.ts';
import { balance } from './wallet.ts';

const MIN = 60_000;
const SESSION_MS = 30 * 86_400_000;
export type Purpose = 'signup' | 'login' | 'reset';
const COOKIE = 'zs_session';

declare global { namespace Express { interface Request { user: UserRow } } }
export interface UserRow {
  id: number; phone: string; name: string; email: string | null; password_hash: string | null; role: 'driver' | 'admin'; pref_connector: any;
}

export function phoneOr400(raw: string): string {
  const p = normalisePhone(raw);
  if (!p) throw new ApiError(400, 'BAD_PHONE', 'Enter a 10-digit Indian mobile number.', { field: 'phone' });
  return p;
}
export const byPhone = (ctx: Ctx, phone: string) =>
  ctx.db.get<UserRow>('SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL', phone);

export async function publicUser(ctx: Ctx, u: UserRow): Promise<User> {
  const unread = (await ctx.db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0', u.id) as { n: number }).n;
  return {
    id: u.id, phone: u.phone, name: u.name, email: u.email, role: u.role, prefConnector: u.pref_connector,
    walletPaise: await balance(ctx, u.id), unread, hasPassword: !!u.password_hash,
  };
}

/** Sends a code. `deliver` is false when the number has no account: the caller learns nothing and no SMS is sent. */
export async function sendOtp(ctx: Ctx, limiter: RateLimiter, phone: string, purpose: Purpose, payload: string | null, deliver = true) {
  limiter.hit(`otp-gap:${phone}`, 1, 30_000, 'Wait a few seconds before asking for another code.');
  limiter.hit(`otp:${phone}`, 5, 60 * MIN, 'Too many codes requested. Try again in an hour.');
  const code = otpCode();
  if (deliver) {
    await ctx.db.run('INSERT INTO otps (phone, purpose, code_hash, payload, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', phone, purpose, sha256(`${phone}:${code}`), payload, ctx.now() + 5 * MIN, ctx.now());
    if (!ctx.config.demo) {
      const m = ctx.config.msg91!;
      const q = new URLSearchParams({ template_id: m.templateId, mobile: `91${phone}`, otp: code });
      const ok = await ctx.fetch(`${m.api}/api/v5/otp?${q}`, { method: 'POST', headers: { authkey: m.authKey }, signal: AbortSignal.timeout(10_000) })
        .then(async (r) => r.ok && ((await r.json()) as { type?: string }).type === 'success').catch(() => false);
      if (!ok) throw new ApiError(502, 'SMS_FAILED', "We couldn't send the code. Try again in a minute.");
    }
  }
  return ctx.config.demo && deliver ? { demoCode: code } : {};
}

export async function useOtp(ctx: Ctx, phone: string, purpose: Purpose, code: string): Promise<{ id: number; payload: string | null }> {
  const o = await ctx.db.get('SELECT * FROM otps WHERE phone = ? AND purpose = ? ORDER BY id DESC LIMIT 1', phone, purpose) as any;
  const wrong = new ApiError(400, 'OTP_WRONG', "That code isn't right. Check it and try again.", { field: 'code' });
  if (!o) throw wrong;
  if (o.used || o.expires_at <= ctx.now()) throw new ApiError(400, 'OTP_EXPIRED', 'This code has expired. Ask for a new one.');
  // Count the try before checking it, so guesses sent all at once can't get past the limit.
  if (!await ctx.db.run('UPDATE otps SET attempts = attempts + 1 WHERE id = ? AND attempts < 5', o.id)) throw new ApiError(429, 'OTP_LOCKED', 'Too many wrong codes. Ask for a new one.');
  if (!safeEqual(o.code_hash, sha256(`${phone}:${code}`))) throw wrong;
  if (!await ctx.db.run('UPDATE otps SET used = 1 WHERE id = ? AND used = 0', o.id)) throw new ApiError(400, 'OTP_EXPIRED', 'This code has expired. Ask for a new one.');
  return o;
}

export async function pendingSignup(ctx: Ctx, phone: string): Promise<string | null> {
  const o = await ctx.db.get("SELECT payload FROM otps WHERE phone = ? AND purpose = 'signup' AND used = 0 AND created_at > ? ORDER BY id DESC LIMIT 1", phone, ctx.now() - 60 * MIN) as { payload: string } | undefined;
  return o?.payload ?? null;
}

export async function createUser(ctx: Ctx, phone: string, payload: string): Promise<UserRow> {
  const p = JSON.parse(payload) as { name: string; email: string | null; passwordHash: string };
  const role = ctx.config.adminPhones.includes(phone) ? 'admin' : 'driver';
  const u = await ctx.db.get<UserRow>('INSERT INTO users (phone, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (phone) DO NOTHING RETURNING *', phone, p.name, p.email, p.passwordHash, role, ctx.now());
  if (!u) throw new ApiError(409, 'PHONE_TAKEN', 'This number already has an account. Log in instead.');
  return u;
}

export async function login(ctx: Ctx, limiter: RateLimiter, phone: string, password: string): Promise<UserRow> {
  limiter.hit(`login:${phone}`, 8, 15 * MIN);
  const u = await byPhone(ctx, phone);
  if (!(await checkPassword(password, u?.password_hash ?? null))) {
    throw new ApiError(401, 'BAD_LOGIN', "That number and password don't match.");
  }
  limiter.clear(`login:${phone}`);
  return u!;
}

export async function openSession(ctx: Ctx, res: Response, userId: number): Promise<void> {
  const t = token();
  await ctx.db.run('DELETE FROM auth_sessions WHERE expires_at <= ?', ctx.now());
  await ctx.db.run('INSERT INTO auth_sessions VALUES (?, ?, ?)', sha256(t), userId, ctx.now() + SESSION_MS);
  // Secure cookies need HTTPS; a production build served on plain localhost still has to work.
  res.cookie(COOKIE, t, { httpOnly: true, sameSite: 'lax', secure: ctx.config.appUrl.startsWith('https:'), maxAge: SESSION_MS, path: '/' });
}
export async function closeSession(ctx: Ctx, req: Request, res: Response): Promise<void> {
  if (req.cookies?.[COOKIE]) await ctx.db.run('DELETE FROM auth_sessions WHERE token_hash = ?', sha256(req.cookies[COOKIE]));
  res.clearCookie(COOKIE, { path: '/' });
}
export const closeAll = (ctx: Ctx, userId: number, exceptToken?: string) =>
  ctx.db.run('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash <> ?', userId, exceptToken ? sha256(exceptToken) : '');
export const sessionToken = (req: Request): string | undefined => req.cookies?.[COOKIE];

export const requireUser = (ctx: Ctx) => async (req: Request, _res: Response, next: NextFunction) => {
  const t = sessionToken(req);
  const u = t && await ctx.db.get(`SELECT u.* FROM auth_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.deleted_at IS NULL`, sha256(t), ctx.now()) as UserRow | undefined;
  if (!u) throw new ApiError(401, 'LOGGED_OUT', 'Log in to continue.');
  req.user = u;
  next();
};
export const requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
  if (req.user.role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Only station operators can do that.');
  next();
};
export { hashPassword };
