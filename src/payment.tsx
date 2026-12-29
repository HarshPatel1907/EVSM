import { useState } from 'react';
import type { PaymentOrder } from '../shared/domain.ts';
import { ApiError, api, queryClient, refreshAll, send } from './api.ts';
import { create } from './store.ts';
import { Alert, Button, Sheet } from './ui.tsx';
import { money } from './format.ts';
import type { PublicConfig, User } from '../shared/domain.ts';

export type PayResult = { status: string; outcome: 'booking' | 'wallet' | null; bookingId: number | null };
interface Demo { order: PaymentOrder; done: (r: PayResult | null) => void; fail: (e: ApiError) => void }
const demo = create<Demo | null>(null);

function loadRazorpay(): Promise<any> {
  const w = window as any;
  if (w.Razorpay) return Promise.resolve(w.Razorpay);
  return new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => ok(w.Razorpay);
    s.onerror = () => { s.remove(); no(new ApiError(0, 'OFFLINE', "The payment window couldn't load. Check your connection and try again.")); };
    document.head.append(s);
  });
}

/** The bank may have taken the money even if our own request failed, so ask before saying it didn't work. */
async function confirm(order: PaymentOrder, body: object): Promise<PayResult> {
  for (let i = 0; ; i++) {
    try { return await send<PayResult>(`/payments/${order.paymentId}/razorpay`, body); } catch (e) {
      const err = e as ApiError;
      if (err.status !== 0 && err.status < 500) throw err;
      if (i >= 4) throw new ApiError(0, 'PAYMENT_PENDING', "Your payment went through, but we're still waiting for confirmation. Check Bookings or your wallet in a minute. Don't pay again.");
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      const p = await api<PayResult>(`/payments/${order.paymentId}`).catch(() => null);
      if (p?.status === 'paid') return p;
    }
  }
}

/** Opens the payment window. Resolves to null if the driver closes it without paying. */
export async function payOrder(order: PaymentOrder, what: string): Promise<PayResult | null> {
  try {
    if (order.provider === 'demo') return await new Promise((done, fail) => demo.set({ order, done, fail }));
    const Razorpay = await loadRazorpay();
    const me = queryClient.getQueryData<User>(['me']);
    const key = queryClient.getQueryData<PublicConfig>(['config'])?.razorpayKeyId;
    const paid = await new Promise<any>((ok) => {
      new Razorpay({
        key, order_id: order.orderId, amount: order.amountPaise, currency: 'INR', name: 'ZapStation', description: what,
        prefill: { name: me?.name, contact: me ? `+91${me.phone}` : undefined, email: me?.email ?? undefined }, theme: { color: '#0B2A4A' },
        handler: ok, modal: { ondismiss: () => ok(null) },
      }).open();
    });
    if (!paid) return null;
    return await confirm(order, { paymentId: paid.razorpay_payment_id, signature: paid.razorpay_signature });
  } finally { refreshAll(); }
}

/** Stands in for the bank in demo mode. */
export function DemoGateway() {
  const d = demo.use();
  return d && <DemoSheet key={d.order.paymentId} d={d} />;
}
function DemoSheet({ d }: { d: Demo }) {
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = (r: PayResult | null) => { demo.set(null); d.done(r); };
  const act = async (success: boolean) => {
    setBusy(success ? 'yes' : 'no'); setError(null);
    try { close(await send<PayResult>(`/payments/${d.order.paymentId}/demo`, { success })); } catch (e) {
      if (e instanceof ApiError && e.status && e.status < 500) { demo.set(null); d.fail(e); return; }
      setError((e as Error).message); setBusy(null);
    }
  };
  return (
    <Sheet title={`Pay ${money(d.order.amountPaise)}`} onClose={() => close(null)} locked={!!busy}>
      <div className="stack">
        <Alert tone="info">This is a test payment. No money moves. Choose what the bank should say.</Alert>
        {error && <Alert>{error}</Alert>}
        <Button block busy={busy === 'yes'} disabled={!!busy} onClick={() => void act(true)}>Approve payment</Button>
        <Button block kind="danger" busy={busy === 'no'} disabled={!!busy} onClick={() => void act(false)}>Decline payment</Button>
      </div>
    </Sheet>
  );
}
