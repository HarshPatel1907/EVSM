import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import type { Chargers } from './chargers.ts';

export interface Ctx { db: DB; config: Config; now: () => number; chargers: Chargers; fetch: typeof fetch }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data: Record<string, unknown> = {}) {
    super(message);
  }
}
export const notFound = (what: string) => new ApiError(404, 'NOT_FOUND', `${what} not found.`);

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
export const otpCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

// No 0/O/1/I/L, so codes can be read off a sticker and typed.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const shortCode = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await scryptAsync(password, salt, 64)).toString('base64')}`;
}
export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  // Hash even when there is no account, so timing does not reveal who is registered.
  const [salt, hash] = (stored ?? `${'A'.repeat(22)}==:${'A'.repeat(86)}==`).split(':').map((s) => Buffer.from(s, 'base64'));
  const got = await scryptAsync(password, salt, 64);
  return timingSafeEqual(got, hash) && stored !== null;
}
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private now: () => number) {}
  /** Records a hit, or throws when `key` already has `max` within `windowMs`. */
  hit(key: string, max: number, windowMs: number, message = 'Too many attempts. Wait a few minutes and try again.'): void {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= max) {
      throw new ApiError(429, 'RATE_LIMITED', message, { retryAfterSec: Math.ceil((recent[0] + windowMs - now) / 1000) });
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.hits.delete(this.hits.keys().next().value!);
  }
  clear(key: string): void { this.hits.delete(key); }
}

export const rupees = (paise: number) => {
  const v = paise / 100;
  return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
};
export const istTime = (t: number) =>
  new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
export const istDate = (t: number) =>
  new Date(t).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
