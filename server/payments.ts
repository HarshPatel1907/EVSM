import { createHmac } from 'node:crypto';
import type { PaymentOrder } from '../shared/domain.ts';
import { gatewayPaid } from './bookings.ts';
import { ApiError, notFound, safeEqual, token, type Ctx } from './lib.ts';

const hmac = (secret: string, body: string | Buffer) => createHmac('sha256', secret).update(body).digest('hex');
const unavailable = () => new ApiError(502, 'GATEWAY_DOWN', "We couldn't reach the payment service. You have not been charged.");

async function razorpay(ctx: Ctx, path: string, body?: unknown): Promise<any> {
  const rz = ctx.config.razorpay!;
  let res: Response;
  try {
    res = await ctx.fetch(rz.api + path, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Basic ${Buffer.from(`${rz.keyId}:${rz.keySecret}`).toString('base64')}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw unavailable(); }
  if (!res.ok) { console.error('Razorpay', path, res.status, await res.text()); throw unavailable(); }
  return res.json();
}

export async function createOrder(ctx: Ctx, userId: number, amount: number, bookingId: number | null): Promise<PaymentOrder> {
  const rz = ctx.config.razorpay;
  // Real money only moves in live mode, even if keys are present.
  const provider = rz && !ctx.config.demo ? 'razorpay' : 'demo';
  const orderId = provider === 'demo' ? `demo_${token().slice(0, 16)}`
    : (await razorpay(ctx, '/v1/orders', { amount, currency: 'INR', payment_capture: 1, notes: { bookingId, userId } })).id;
  const { id } = (await ctx.db.get<{ id: number }>(`INSERT INTO payments (user_id, booking_id, provider, order_id, amount_paise, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'created', ?) RETURNING id`, userId, bookingId, provider, orderId, amount, ctx.now()))!;
  return { paymentId: id, provider, orderId, amountPaise: amount };
}

export async function ownPayment(ctx: Ctx, userId: number, id: number): Promise<any> {
  const p = await ctx.db.get('SELECT * FROM payments WHERE id = ? AND user_id = ?', id, userId);
  if (!p) throw notFound('Payment');
  return p;
}

export async function confirmRazorpay(ctx: Ctx, userId: number, id: number, paymentId: string, signature: string): Promise<void> {
  const p = await ownPayment(ctx, userId, id);
  if (p.provider !== 'razorpay') throw new ApiError(400, 'WRONG_PROVIDER', 'This payment uses a different method.');
  if (!safeEqual(hmac(ctx.config.razorpay!.keySecret, `${p.order_id}|${paymentId}`), signature)) {
    throw new ApiError(400, 'BAD_SIGNATURE', "We couldn't verify this payment.");
  }
  let rp = await razorpay(ctx, `/v1/payments/${encodeURIComponent(paymentId)}`);
  if (rp.order_id !== p.order_id || rp.amount !== p.amount_paise) throw new ApiError(400, 'BAD_PAYMENT', "We couldn't verify this payment.");
  if (rp.status === 'authorized') rp = await razorpay(ctx, `/v1/payments/${encodeURIComponent(paymentId)}/capture`, { amount: p.amount_paise, currency: 'INR' });
  if (rp.status !== 'captured') throw new ApiError(402, 'PAYMENT_FAILED', 'The payment did not go through. You have not been charged.');
  await gatewayPaid(ctx, p.id, paymentId);
}

export async function demoOutcome(ctx: Ctx, userId: number, id: number, success: boolean): Promise<void> {
  const p = await ownPayment(ctx, userId, id);
  if (p.provider !== 'demo' || !ctx.config.demo) throw new ApiError(400, 'WRONG_PROVIDER', 'Test payments are only available in demo mode.');
  if (success) { await gatewayPaid(ctx, p.id, `pay_${p.order_id}`); return; }
  await ctx.db.run("UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'created'", p.id);
  throw new ApiError(402, 'PAYMENT_FAILED', 'The bank declined this payment. You have not been charged.');
}

/** Covers drivers who pay and then lose signal before the app hears back. */
export async function webhook(ctx: Ctx, raw: Buffer, signature: string): Promise<void> {
  const secret = ctx.config.razorpay?.webhookSecret;
  if (!secret || !safeEqual(hmac(secret, raw), signature)) throw new ApiError(400, 'BAD_SIGNATURE', 'Invalid signature.');
  const e = JSON.parse(raw.toString());
  const pay = e.payload?.payment?.entity;
  if (e.event !== 'payment.captured' || !pay) return;
  const row = await ctx.db.get("SELECT id, amount_paise FROM payments WHERE order_id = ? AND provider = 'razorpay'", pay.order_id) as any;
  if (row && pay.amount === row.amount_paise) await gatewayPaid(ctx, row.id, pay.id);
}
