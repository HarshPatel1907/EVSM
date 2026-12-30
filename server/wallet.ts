import type { Ctx } from './lib.ts';

export async function balance(ctx: Ctx, userId: number): Promise<number> {
  return (await ctx.db.get<{ b: number }>('SELECT COALESCE(SUM(amount_paise), 0) AS b FROM wallet_tx WHERE user_id = ?', userId))!.b;
}

/** Adds a ledger line. Returns false, changing nothing, if this key was already recorded. */
export async function post(ctx: Ctx, t: { userId: number; amount: number; note: string; bookingId?: number | null; key: string }): Promise<boolean> {
  if (t.amount === 0) return false;
  return await ctx.db.run(
    'INSERT INTO wallet_tx (user_id, amount_paise, note, booking_id, idem_key, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (idem_key) DO NOTHING',
    t.userId, t.amount, t.note, t.bookingId ?? null, t.key, ctx.now(),
  ) === 1;
}

export async function notify(
  ctx: Ctx, userId: number, category: 'charging' | 'booking' | 'payment', title: string, body: string, link: string | null,
): Promise<void> {
  await ctx.db.run('INSERT INTO notifications (user_id, category, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, category, title, body, link, ctx.now());
}
