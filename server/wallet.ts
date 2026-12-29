import type { Ctx } from './lib.ts';

export function balance(ctx: Ctx, userId: number): number {
  return (ctx.db.prepare('SELECT COALESCE(SUM(amount_paise), 0) AS b FROM wallet_tx WHERE user_id = ?').get(userId) as { b: number }).b;
}

/** Adds a ledger line. Returns false, changing nothing, if this key was already recorded. */
export function post(ctx: Ctx, t: { userId: number; amount: number; note: string; bookingId?: number | null; key: string }): boolean {
  if (t.amount === 0) return false;
  return ctx.db.prepare(
    'INSERT OR IGNORE INTO wallet_tx (user_id, amount_paise, note, booking_id, idem_key, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(t.userId, t.amount, t.note, t.bookingId ?? null, t.key, ctx.now()).changes === 1;
}

export function notify(
  ctx: Ctx, userId: number, category: 'charging' | 'booking' | 'payment', title: string, body: string, link: string | null,
): void {
  ctx.db.prepare('INSERT INTO notifications (user_id, category, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, category, title, body, link, ctx.now());
}
