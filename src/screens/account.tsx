import { useState, type ReactNode } from 'react';
import { BarChart3, ChevronRight, Plug as PlugIcon, Wallet as WalletIcon, Wrench } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  CONNECTOR_IDS, DAY_MS, EARLY_MINUTES, FREE_CANCEL_MINUTES, GRACE_MINUTES, HOLD_MINUTES, IST_OFFSET_MS, LATE_FEE_PAISE, TOPUP_MAX_PAISE, TOPUP_MIN_PAISE, istDayStart,
  type Connector, type Notification, type PaymentOrder, type User,
} from '../../shared/domain.ts';
import { api, queryClient, refresh, send, setUser, useBooking, useConfig, useUser, useNotifications, useTickets, useVehicles, useWallet } from '../api.ts';
import { ago, day, duration, kwh, money, phone, plug, time } from '../format.ts';
import type { GlyphName } from '../glyphs.ts';
import { Glyph, Plug } from '../icons.tsx';
import { payOrder } from '../payment.tsx';
import { Alert, Button, Chips, Empty, Field, FormError, Loaded, Page, Pill, Sheet, Tabs, fieldError, toast, useAction } from '../ui.tsx';

const Row = ({ to, icon, title, note }: { to: string; icon: GlyphName | typeof Wrench; title: string; note?: ReactNode }) => {
  const I = icon;
  return <li><Link className="item" to={to}>{typeof I === 'string' ? <Glyph name={I} size={I === 'bell' ? 34 : 25} className={I === 'bell' ? 'bell' : ''} /> : <I size={25} strokeWidth={1.75} aria-hidden="true" />}<span className="title grow">{title}</span>{note && <span className="small muted">{note}</span>}<ChevronRight size={20} aria-hidden="true" /></Link></li>;
};
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();

export function Profile() {
  const me = useUser(), a = useAction(), [asking, setAsking] = useState(false);
  return (
    <Page root title="Profile">
      <div className="stack">
        <div className="who"><span className="avatar" aria-hidden="true">{initials(me.name)}</span><h2>{me.name}</h2><p className="muted">{phone(me.phone)}</p></div>
        <ul className="list">
          <Row to="/wallet" icon={WalletIcon} title="Wallet" note={money(me.walletPaise)} />
          <Row to="/vehicles" icon="car" title="Your vehicles" />
          <Row to="/saved" icon="heart" title="Saved stations" />
          <Row to="/preferences" icon={PlugIcon} title="Preferred connector" note={me.prefConnector ? plug(me.prefConnector) : 'Any'} />
          <Row to="/notifications" icon="bell" title="Notifications" note={me.unread ? `${me.unread} new` : undefined} />
          <Row to="/reports" icon={BarChart3} title="Usage and costs" />
          <Row to="/account" icon="setting" title="Account settings" />
        </ul>
        {me.role === 'admin' && <ul className="list"><Row to="/admin" icon={Wrench} title="Operator console" /></ul>}
        <ul className="list">
          <Row to="/support" icon="call" title="Support" />
          <Row to="/help" icon="help" title="Help and FAQs" />
          <Row to="/terms" icon="doc" title="Terms" />
          <Row to="/privacy" icon="privacy" title="Privacy" />
        </ul>
        <Button kind="danger" onClick={() => setAsking(true)}>Log out</Button>
      </div>
      {asking && <Sheet title="Log out of Zapstation?" onClose={() => setAsking(false)} locked={a.busy}><div className="stack"><p>Your bookings stay as they are.</p><FormError error={a.error} />
        <Button kind="red" block busy={a.busy} onClick={() => void a.run(async () => { await send('/auth/logout'); setUser(null); })}>Log out</Button>
        <Button kind="quiet" block disabled={a.busy} onClick={() => setAsking(false)}>Stay logged in</Button></div></Sheet>}
    </Page>
  );
}

export function Preferences() {
  const me = useUser(), a = useAction();
  const pick = (prefConnector: Connector | null) => void a.run(async () => { queryClient.setQueryData(['me'], await send<User>('/me', { prefConnector }, 'PATCH')); toast('Saved'); });
  return <Page title="Preferred connector" back="/profile"><div className="stack">
    <p>Search starts with this connector already picked. You can change it there any time.</p>
    <Chips label="Preferred connector" value={[me.prefConnector ?? 'any']} onChange={([v]) => pick(v === 'any' ? null : (v as Connector))}
      options={[{ id: 'any' as string, label: 'Any' }, ...CONNECTOR_IDS.map((c) => ({ id: c as string, label: <><Plug type={c} size={24} />{plug(c)}</> }))]} />
    <FormError error={a.error} />
    <p className="small muted">To keep stations you use often, tap the heart on a station. They're in <Link to="/saved">saved stations</Link>.</p></div></Page>;
}

export function Account() {
  const me = useUser(), a = useAction(), p = useAction(), d = useAction();
  const [f, set] = useState({ name: me.name, email: me.email ?? '' }), [pw, setPw] = useState({ current: '', password: '' }), [del, setDel] = useState<string | null>(null);
  return (
    <Page title="Account settings" back="/profile"><div className="stack-l">
      <form className="stack card" noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => { queryClient.setQueryData(['me'], await send<User>('/me', f, 'PATCH')); toast('Changes saved'); }); }}>
        <h2>Your details</h2>
        <Field label="Your name" autoComplete="name" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} error={fieldError(a.error, 'name')} />
        <Field label="Email (optional)" type="email" autoComplete="email" value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} error={fieldError(a.error, 'email')} />
        <p className="small muted">Your number is {phone(me.phone)}. Contact support to change it.</p>
        <FormError error={a.error} fields={['name', 'email']} /><Button type="submit" busy={a.busy} disabled={f.name === me.name && f.email === (me.email ?? '')}>Save changes</Button>
      </form>
      <form className="stack card" noValidate onSubmit={(e) => { e.preventDefault(); void p.run(async () => { await send('/me/password', pw); setPw({ current: '', password: '' }); toast('Password changed. Other devices are logged out.'); }); }}>
        <h2>Change password</h2>
        <input type="text" name="username" autoComplete="username" value={me.phone} readOnly hidden />
        <Field label="Current password" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} error={fieldError(p.error, 'current')} />
        <Field label="New password" type="password" autoComplete="new-password" hint="At least 8 characters" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} error={fieldError(p.error, 'password')} />
        <FormError error={p.error} fields={['current', 'password']} /><Button type="submit" kind="quiet" busy={p.busy} disabled={!pw.current || !pw.password}>Change password</Button>
      </form>
      <section className="stack card"><h2>Delete account</h2><p>We erase your name, number, email and vehicles. Payment records are kept because the law requires it.</p>
        <Button kind="danger" onClick={() => setDel('')}>Delete account</Button></section>
      {del !== null && <Sheet title="Delete your account?" onClose={() => setDel(null)} locked={d.busy}><form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void d.run(async () => {
        await send('/me', { password: del }, 'DELETE'); setUser(null); toast('Account deleted'); }); }}>
        <p>This can't be undone.</p>
        <Field label="Your password" type="password" autoComplete="current-password" value={del} onChange={(e) => setDel(e.target.value)} error={fieldError(d.error, 'password')} />
        <FormError error={d.error} fields={['password']} /><Button type="submit" kind="red" block busy={d.busy} disabled={!del}>Delete account</Button><Button kind="quiet" block disabled={d.busy} onClick={() => setDel(null)}>Keep my account</Button></form></Sheet>}
    </div></Page>
  );
}

export function Wallet() {
  const q = useWallet(), a = useAction(), [open, setOpen] = useState(false), [amount, setAmount] = useState('500');
  const n = Number(amount), ok = Number.isInteger(n) && n * 100 >= TOPUP_MIN_PAISE && n * 100 <= TOPUP_MAX_PAISE;
  return (
    <Page title="Wallet" back="/profile"><Loaded q={q}>{(w) => <div className="stack-l">
      <div className="balance"><span>Balance</span><b>{money(w.balancePaise)}</b><Button onClick={() => { a.setError(null); setOpen(true); }}>Add money</Button></div>
      <section><h2>Activity</h2>{w.tx.length ? <ul className="list">{w.tx.map((t) => { const body = <><div className="grow"><p className="title">{t.note}</p><p className="small muted">{day(t.createdAt)}, {time(t.createdAt)}</p></div><span className="strong">{t.amountPaise > 0 ? '+' : ''}{money(t.amountPaise)}</span></>;
        return <li key={t.id}>{t.bookingId ? <Link className="item" to={`/bookings/${t.bookingId}`}>{body}</Link> : <div className="item">{body}</div>}</li>; })}</ul>
        : <p className="muted" style={{ marginTop: 8 }}>Nothing yet. Money you add and refunds from bookings show up here.</p>}</section>
      {open && <Sheet title="Add money" onClose={() => setOpen(false)} locked={a.busy}><form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
        const { order } = await send<{ order: PaymentOrder }>('/wallet/topup', { amountPaise: n * 100 });
        const r = await payOrder(order, 'Add money to wallet');
        if (!r) { toast('Payment not completed'); return; }
        setOpen(false); toast(`${money(n * 100)} added`); }); }}>
        <Field label="Amount" prefix="₹" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 6))} error={amount && !ok ? `Enter an amount from ${money(TOPUP_MIN_PAISE)} to ${money(TOPUP_MAX_PAISE)}.` : null} />
        <div className="wrap">{[200, 500, 1000, 2000].map((v) => <button key={v} type="button" className="chip" aria-pressed={n === v} onClick={() => setAmount(String(v))}>{money(v * 100)}</button>)}</div>
        <FormError error={a.error} /><Button type="submit" block busy={a.busy} disabled={!ok}>{ok ? `Add ${money(n * 100)}` : 'Add money'}</Button></form></Sheet>}
    </div>}</Loaded></Page>
  );
}

const CAT = [{ id: 'all', label: 'All' }, { id: 'charging', label: 'Charging' }, { id: 'booking', label: 'Bookings' }, { id: 'payment', label: 'Payment' }] as const;
const CAT_ICON: Record<Notification['category'], GlyphName> = { charging: 'charge', booking: 'calendar', payment: 'rupee' };
export function Notifications() {
  const q = useNotifications(), nav = useNavigate(), [tab, setTab] = useState<(typeof CAT)[number]['id']>('all');
  const read = (n?: Notification) => { void send('/notifications/read', n ? { id: n.id } : {}).then(() => refresh('notifications', 'me')).catch(() => {}); };
  const unread = q.data?.some((n) => !n.read);
  return (
    <Page title="Notifications" back="/" action={unread ? <button className="link small" onClick={() => read()} aria-label="Mark read, all notifications">Mark read</button> : undefined}>
      <Tabs label="Type" tabs={[...CAT]} value={tab} onChange={setTab} />
      <Loaded q={q}>{(all) => { const l = all.filter((n) => tab === 'all' || n.category === tab), days = [...new Set(l.map((n) => day(n.createdAt)))]; return l.length ? <div className="stack-l" style={{ paddingTop: 22 }}>{days.map((d) => <section key={d}><h2 className="sub-h">{d}</h2>
        <ul className="cards">{l.filter((n) => day(n.createdAt) === d).map((n) => <li key={n.id} className="card" style={{ paddingBlock: 4 }}><button className="item" onClick={() => { if (!n.read) read(n); if (n.link) nav(n.link); }}><span className={`round${n.read ? '' : ' b'}`}><Glyph name={CAT_ICON[n.category]} size={24} /></span>
          <span className="grow"><span className="between"><span className={n.read ? 'title' : 'title strong'}>{n.title}</span>{!n.read && <Pill tone="live-tone">New</Pill>}</span><span className="small" style={{ display: 'block' }}>{n.body}</span><span className="small muted">{ago(n.createdAt)}</span></span></button></li>)}</ul></section>)}</div>
        : <Empty icon="bell" title="No notifications"><p>Booking updates, charging alerts and payments show up here.</p></Empty>; }}</Loaded>
    </Page>
  );
}

const SUBJECTS = ["Charger isn't working", 'Payment or refund', "Code won't scan", 'My booking', 'My account', 'Something else'];
export function Support() {
  const [p, setP] = useSearchParams(), bid = p.get('booking') ?? undefined, b = useBooking(bid, false), cfg = useConfig().data, q = useTickets(), a = useAction();
  const [subject, setSubject] = useState(''), [message, setMessage] = useState('');
  return (
    <Page title="Support" back="/profile"><div className="stack-l">
      {cfg && (cfg.supportPhone || cfg.supportEmail) && <p>{cfg.supportPhone && <>If you're at a charger and stuck, call <a href={`tel:${cfg.supportPhone}`}>{cfg.supportPhone}</a>. </>}{cfg.supportEmail && <>{cfg.supportPhone ? 'You can also email' : 'Send us a message below or email'} <a href={`mailto:${cfg.supportEmail}`}>{cfg.supportEmail}</a>.</>}</p>}
      <form className="stack card" noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await send('/tickets', { subject, message, bookingId: b.data?.id ?? null }); refresh('tickets'); setSubject(''); setMessage(''); setP({}, { replace: true }); toast("Sent. We'll reply here."); }); }}>
        <h2>Send us a message</h2>
        {b.data && <p className="small">About booking {b.data.ref} at {b.data.station.name}. <button type="button" className="link" onClick={() => setP({}, { replace: true })}>Not about this booking</button></p>}
        <div className="field"><label htmlFor="subj">What's it about?</label><select id="subj" className="input" value={subject} onChange={(e) => setSubject(e.target.value)} aria-invalid={fieldError(a.error, 'subject') ? true : undefined}><option value="" disabled>Choose one</option>{SUBJECTS.map((s) => <option key={s}>{s}</option>)}</select>{fieldError(a.error, 'subject') && <p className="error-text">{fieldError(a.error, 'subject')}</p>}</div>
        <div className="field"><label htmlFor="msg">What happened?</label><textarea id="msg" className="input" maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} aria-invalid={fieldError(a.error, 'message') ? true : undefined} />{fieldError(a.error, 'message') && <p className="error-text">{fieldError(a.error, 'message')}</p>}</div>
        <FormError error={a.error} fields={['subject', 'message']} /><Button type="submit" busy={a.busy}>Send message</Button>
      </form>
      <Loaded q={q}>{(l) => (l.length ? <section><h2>Your messages</h2><ul className="list">{l.map((t) => <li key={t.id} style={{ padding: '14px 0' }} className="stack-s">
        <div className="between"><span className="strong">{t.subject}</span><Pill tone={t.status === 'open' ? 'warn' : 'good'}>{t.status === 'open' ? 'Waiting for us' : 'Answered'}</Pill></div>
        <p style={{ whiteSpace: 'pre-wrap' }}>{t.message}</p>{t.reply && <Alert tone="info"><span className="strong">Our reply</span><br /><span style={{ whiteSpace: 'pre-wrap' }}>{t.reply}</span></Alert>}
        <p className="small muted">{ago(t.createdAt)}{t.bookingRef && `, booking ${t.bookingRef}`}</p></li>)}</ul></section> : null)}</Loaded>
      <p><Link className="link" to="/help">Read the FAQs</Link></p>
    </div></Page>
  );
}

const FAQ: [string, string][] = [
  ['Why do I pay before charging?', "You pay the most your slot can cost. When charging ends we work out the energy you used, and the rest goes to your Zapstation wallet straight away."],
  ['What if I arrive late?', `We hold your slot for ${GRACE_MINUTES} minutes after it starts. After that it's released, we keep up to ${money(LATE_FEE_PAISE)} and return the rest to your wallet.`],
  ['Can I plug in early?', `Yes, up to ${EARLY_MINUTES} minutes early if nobody is using the port.`],
  ['How do I cancel or move a booking?', `Open it in Bookings. Both are free until ${FREE_CANCEL_MINUTES} minutes before the start. After that you can cancel, but we keep up to ${money(LATE_FEE_PAISE)}.`],
  ["The charger didn't start. Now what?", "Check the plug is pushed in all the way and try again. If it still won't start, move the booking or cancel it. You won't pay a fee when the charger is at fault."],
  ['The payment failed but money left my account', 'If we receive it, you get either your slot or the same amount in your wallet. If we never receive it, your bank returns it, usually within a few working days.'],
  ['How long is an unpaid slot held?', `${HOLD_MINUTES} minutes. Then it's released for someone else.`],
  ['When does charging stop?', 'When the battery is full, your slot ends, the amount you paid is used up, or you tap Stop charging.'],
];
export const Help = () => <Page title="Help and FAQs" back="/profile"><div className="stack"><div className="card" style={{ paddingBlock: 4 }}>{FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div><p>Still stuck? <Link className="link" to="/support">Contact support</Link></p></div></Page>;

const Draft = () => <Alert tone="warn">Draft. A lawyer needs to review this before Zapstation takes real payments.</Alert>;
const Prose = ({ parts }: { parts: [string, string][] }) => <div className="prose card">{parts.map(([h, t]) => <section key={h}><h2>{h}</h2><p>{t}</p></section>)}</div>;
export const Terms = () => <Page title="Terms" back="/"><div className="stack-l"><Draft /><Prose parts={[
  ['Booking a slot', `A booking reserves one port for the time shown. Unpaid slots are held for ${HOLD_MINUTES} minutes.`],
  ['Paying', 'You pay the most the slot can cost before you charge. You are charged for the energy the charger measures, at the price shown when you booked, including GST. The rest is returned to your wallet.'],
  ['Cancelling and arriving late', `You can cancel or move a booking for free until ${FREE_CANCEL_MINUTES} minutes before it starts. If you cancel later, or don't start charging within ${GRACE_MINUTES} minutes of the start, we keep up to ${money(LATE_FEE_PAISE)}.`],
  ['If a charger fails', "If a charger is out of order you can move or cancel for free. If it fails while you're charging, you pay only for the energy it measured."],
  ['Your wallet', 'Money in your wallet can be used for bookings. Contact support to withdraw it.'],
  ['Using chargers safely', "Use only connectors made for your vehicle, follow the instructions at the station, and don't use a charger that looks damaged."],
]} /></div></Page>;
export const Privacy = () => <Page title="Privacy" back="/"><div className="stack-l"><Draft /><Prose parts={[
  ['What we keep', 'Your name, mobile number, email if you give it, vehicles, bookings, charging sessions, payments and messages to support.'],
  ['Location', "If you allow it, your location is sent rounded to about 100 metres to sort stations by distance. We don't store it."],
  ['Who sees it', 'The payment company handles your payment, and the SMS company delivers your codes. The people running Zapstation can see your name, number and bookings to help you. The map is loaded from a map provider, which sees the area you look at.'],
  ['Cookies', 'One cookie keeps you logged in. There are no advertising or tracking cookies.'],
  ['Deleting your data', 'Delete your account in Account settings. Your details are erased. Payment records are kept for as long as the law requires.'],
]} /></div></Page>;

interface ReportRow { id: number; ref: string; startedAt: number; vehicleId: number; vehicle: string; regNo: string; station: string; energyWh: number; seconds: number; costPaise: number }
const monthStart = (t: number, back = 0) => { const d = new Date(t + IST_OFFSET_MS); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1) - IST_OFFSET_MS; };
export function Reports() {
  const [span, setSpan] = useState('month'), [car, setCar] = useState(''), vs = useVehicles(), now = Date.now();
  const [from, to] = span === 'month' ? [monthStart(now), 0] : span === 'last' ? [monthStart(now, 1), monthStart(now)] : span === '90' ? [istDayStart(now) - 89 * DAY_MS, 0] : [0, 0];
  const qs = new URLSearchParams();
  if (car) qs.set('vehicleId', car); if (from) qs.set('from', String(from)); if (to) qs.set('to', String(to));
  const q = useQuery({ queryKey: ['reports', qs.toString()], queryFn: () => api<ReportRow[]>(`/reports?${qs}`) });
  return (
    <Page title="Usage and costs" back="/profile" wide><div className="stack-l">
      <div className="stack"><Chips label="Period" value={[span]} onChange={([v]) => setSpan(v)} options={[{ id: 'month', label: 'This month' }, { id: 'last', label: 'Last month' }, { id: '90', label: '90 days' }, { id: 'all', label: 'All time' }]} />
        {(vs.data?.length ?? 0) > 1 && <div className="field" style={{ maxWidth: 360 }}><label htmlFor="rv">Vehicle</label><select id="rv" className="input" value={car} onChange={(e) => setCar(e.target.value)}><option value="">All vehicles</option>{vs.data!.map((v) => <option key={v.id} value={v.id}>{v.name}, {v.regNo}</option>)}</select></div>}</div>
      <Loaded q={q}>{(rows) => { if (!rows.length) return <Empty icon="charge" title="No charging in this period"><p>Finished sessions show up here with their energy and cost.</p></Empty>;
        const sum = (r: ReportRow[], k: 'energyWh' | 'costPaise' | 'seconds') => r.reduce((n, x) => n + x[k], 0);
        const by = [...new Set(rows.map((r) => r.vehicleId))].map((v) => rows.filter((r) => r.vehicleId === v)).sort((a, b) => sum(b, 'costPaise') - sum(a, 'costPaise'));
        return <>
          <dl className="figures"><div><dt>Spent</dt><dd>{money(sum(rows, 'costPaise'))}</dd></div><div><dt>Energy</dt><dd>{kwh(sum(rows, 'energyWh'))}</dd></div><div><dt>Sessions</dt><dd>{rows.length}</dd></div><div><dt>Time charging</dt><dd>{duration(sum(rows, 'seconds'))}</dd></div></dl>
          {by.length > 1 && <section><h2>By vehicle</h2><div className="table-wrap" tabIndex={0} role="region" aria-label="By vehicle"><table><thead><tr><th>Vehicle</th><th className="num">Sessions</th><th className="num">Energy</th><th className="num">Cost</th></tr></thead><tbody>{by.map((g) => <tr key={g[0].vehicleId}><td>{g[0].vehicle}<br /><span className="small muted">{g[0].regNo}</span></td><td className="num">{g.length}</td><td className="num">{kwh(sum(g, 'energyWh'))}</td><td className="num">{money(sum(g, 'costPaise'))}</td></tr>)}</tbody></table></div></section>}
          <section><h2>Sessions</h2><ul className="list">{rows.map((r) => <li key={r.id}><Link className="item" to={`/bookings/${r.id}`}><div className="grow"><p className="title">{r.station}</p><p className="small muted">{day(r.startedAt)}, {r.vehicle}, {kwh(r.energyWh)}</p></div><span className="strong">{money(r.costPaise)}</span></Link></li>)}</ul></section>
          <a className="btn quiet" href={`/api/reports.csv?${qs}`} download>Download as a spreadsheet</a></>; }}</Loaded>
    </div></Page>
  );
}
