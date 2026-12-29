import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { CreditCard, Wallet } from 'lucide-react';
import {
  BOOKING_DAYS, DAY_MS, DURATIONS, FREE_CANCEL_MINUTES, GRACE_MINUTES, LATE_FEE_PAISE, MIN_NOW_MINUTES, SLOT_MINUTES, SLOT_MS, estimatePaise, istDayStart, istMinuteOfDay,
  type Block, type Booking, type Port, type StationDetail, type Vehicle,
} from '../../shared/domain.ts';
import { queryClient, refresh, refreshAll, send, useAvailability, useBooking, useUser, useStation, useVehicles, type PayResponse } from '../api.ts';
import { clock, day, dayNum, duration, fullDay, kw, money, plug, range, time, weekday } from '../format.ts';
import { Glyph } from '../icons.tsx';
import { payOrder } from '../payment.tsx';
import { Alert, Button, Empty, FormError, Loaded, Page, PortCard, Skeleton, Tabs, Thumb, toast, useAction, useNow } from '../ui.tsx';

const REMINDER_MS = 30 * 60_000;
type Alt = { portId: number; portLabel: string; startAt: number };

const PARTS = [{ id: 'night', label: 'Night', from: 0 }, { id: 'morning', label: 'Morning', from: 360 }, { id: 'afternoon', label: 'Afternoon', from: 720 }, { id: 'evening', label: 'Evening', from: 1020 }] as const;
type Part = (typeof PARTS)[number]['id'];
const partOf = (t: number): Part => { const m = istMinuteOfDay(t); return [...PARTS].reverse().find((p) => m >= p.from)!.id; };
const MAX_SLOTS = DURATIONS[DURATIONS.length - 1] / SLOT_MINUTES;
export interface Pick { start: number; slots: number }

/** Day, port and half-hour slots. When booking, tapping a slot next to the chosen ones adds it, up to two hours. A move keeps its length (`fixed` slots). */
function SlotPicker({ ports, avail, dayStart, setDay, port, setPort, pick, setPick, now, fixed }: {
  ports: Port[]; avail: Record<number, Block[]> | undefined; dayStart: number; setDay: (d: number) => void; port: Port | undefined; setPort: (id: number) => void;
  pick: Pick | null; setPick: (p: Pick | null) => void; now: number; fixed?: number;
}) {
  const today = istDayStart(now), [chosen, setPart] = useState<Part | null>(null);
  const blocks = port && avail?.[port.id];
  const list = useMemo(() => (blocks ?? []).map((b, i) => {
    const gone = b.state === 'closed' || b.state === 'past' || (fixed ? b.at <= now : b.at + SLOT_MS - now < MIN_NOW_MINUTES * 60_000);
    const span = blocks!.slice(i, i + (fixed ?? 1));
    return { at: b.at, gone, free: !gone && b.state === 'free' && span.length === (fixed ?? 1) && span.every((x) => x.state === 'free') };
  }), [blocks, fixed, now]);
  const end = pick ? pick.start + pick.slots * SLOT_MS : 0, midnight = dayStart + DAY_MS;
  // Slots after midnight belong to tomorrow. They only show up when the chosen time runs into them.
  const shown = list.filter((s) => !s.gone && (s.at < midnight || (!fixed && pick !== null && pick.slots < MAX_SLOTS && end >= midnight && s.at === end) || (s.at >= midnight && s.at < end)));
  const where = (at: number): Part => (at >= midnight ? 'evening' : partOf(at));
  const parts = PARTS.filter((p) => shown.some((s) => where(s.at) === p.id));
  const part = parts.find((p) => p.id === chosen)?.id ?? parts.find((p) => shown.some((s) => where(s.at) === p.id && s.free))?.id ?? parts[0]?.id;
  // A live update can take a chosen slot away.
  useEffect(() => {
    if (pick && blocks && !list.some((s) => s.at === pick.start && s.free) || (pick && blocks && !fixed && list.some((s) => s.at >= pick.start && s.at < end && !s.free))) setPick(null);
  }, [list, pick, end, blocks, fixed, setPick]);
  const tap = (at: number) => {
    if (fixed) { setPick(pick?.start === at ? null : { start: at, slots: fixed }); return; }
    if (!pick) { setPick({ start: at, slots: 1 }); return; }
    const inside = at >= pick.start && at < end;
    if (inside && pick.slots === 1) setPick(null);
    else if (inside && at === pick.start) setPick({ start: at + SLOT_MS, slots: pick.slots - 1 });
    else if (inside) setPick({ start: pick.start, slots: (at - pick.start) / SLOT_MS });
    else if (at === end && pick.slots < MAX_SLOTS) setPick({ ...pick, slots: pick.slots + 1 });
    else if (at === pick.start - SLOT_MS && pick.slots < MAX_SLOTS) setPick({ start: at, slots: pick.slots + 1 });
    else setPick({ start: at, slots: 1 });
  };
  return <>
    <section className="stack"><h2>Choose a day</h2>
      <div className="days" role="radiogroup" aria-label="Day">{Array.from({ length: BOOKING_DAYS }, (_, i) => today + i * DAY_MS).map((d) => (
        <button key={d} role="radio" aria-checked={d === dayStart} aria-label={`${d === today ? 'Today, ' : ''}${fullDay(d)}`} onClick={() => { setDay(d); setPick(null); setPart(null); }}>{weekday(d)}<b>{dayNum(d)}</b></button>))}</div>
    </section>
    <section className="stack-s"><h2>Choose a port</h2>
      {ports.length > 1 ? <div className="chips-scroll" role="radiogroup" aria-label="Port">{ports.map((p) => (
        <button key={p.id} role="radio" aria-checked={p.id === port?.id} className="chip" onClick={() => setPort(p.id)}>{p.label}, {plug(p.connector)} {kw(p.powerKw)}</button>))}</div>
        : port && <PortCard p={port} note={`${money(port.tariffPaise)}/kWh with GST`} />}
    </section>
    <section className="stack"><h2>Choose a time</h2>
      {!blocks ? <Skeleton rows={3} h={52} /> : part ? <>
        {parts.length > 1 && <Tabs label="Part of the day" tabs={parts.map((p) => ({ id: p.id, label: p.label }))} value={part} onChange={setPart} />}
        <div className="slots" role="group" aria-label={PARTS.find((p) => p.id === part)!.label}>{shown.filter((s) => where(s.at) === part).map((s) => { const on = pick !== null && s.at >= pick.start && s.at < end; return (
          <button key={s.at} aria-pressed={on} disabled={!s.free && !on} onClick={() => tap(s.at)}>{s.at <= now ? `Now to ${time(s.at + SLOT_MS)}` : range(s.at, s.at + SLOT_MS)}{!s.free && !on && <span className="sr">, {fixed ? 'not free for long enough' : 'taken'}</span>}</button>); })}</div>
        <p className={`hint${pick ? ' on' : ''}`} role="status">{pick ? <>{range(pick.start, end)}, {duration(pick.slots * SLOT_MINUTES * 60)}{!fixed && pick.slots < MAX_SLOTS && '. Tap the next slot for longer.'}</>
          : fixed ? `Pick a start. Your booking stays ${duration(fixed * SLOT_MINUTES * 60)} long.` : 'Tap slots next to each other to charge for up to 2 hours.'}</p></>
        : <p className="none">No slots left on this day<span className="small muted">Try another day or port.</span></p>}
    </section>
  </>;
}

export function Book() {
  const { id } = useParams(), [p] = useSearchParams(), nav = useNavigate(), now = useNow(15_000);
  const q = useStation(id!, ''), vehicles = useVehicles();
  const [carId, setCar] = useState<number | null>(null);
  if (q.data === undefined || !vehicles.data) return <Page title="Schedule" back={`/stations/${id}`}><Loaded q={q.data === undefined ? q : (vehicles as any)}>{() => null}</Loaded></Page>;
  const s = q.data, here = `/stations/${s.id}/book${p.size ? `?${p}` : ''}`;
  if (!vehicles.data.length) {
    return <Page title="Schedule" back={`/stations/${id}`}><Empty title="Add your vehicle first"><p>We need its connector and battery size to pick a port and estimate the cost.</p>
      <Link className="btn" to="/vehicles/new" state={{ next: here }}>Add a vehicle</Link></Empty></Page>;
  }
  const fits = (v: Vehicle) => s.ports.filter((x) => v.connectors.includes(x.connector) && x.status !== 'offline');
  const car = vehicles.data.find((v) => v.id === carId) ?? vehicles.data.find((v) => v.isDefault && fits(v).length) ?? vehicles.data.find((v) => fits(v).length) ?? vehicles.data[0];
  return <BookForm key={car.id} s={s} car={car} cars={vehicles.data} setCar={setCar} ports={fits(car)} firstPort={Number(p.get('port'))} now={now} nav={nav} />;
}

function BookForm({ s, car, cars, setCar, ports, firstPort, now, nav }: { s: StationDetail; car: Vehicle; cars: Vehicle[]; setCar: (id: number) => void; ports: Port[]; firstPort: number; now: number; nav: ReturnType<typeof useNavigate> }) {
  const [dayStart, setDay] = useState(istDayStart(now)), [pick, setPick] = useState<Pick | null>(null), [remind, setRemind] = useState(true);
  const [portId, setPort] = useState<number | undefined>(ports.find((p) => p.id === firstPort)?.id ?? ports.find((p) => p.status === 'free')?.id ?? ports[0]?.id);
  const avail = useAvailability(s.id, dayStart), a = useAction();
  const port = ports.find((p) => p.id === portId), start = pick?.start ?? null, minutes = (pick?.slots ?? 2) * SLOT_MINUTES;
  // Left open past midnight, "today" would be yesterday.
  useEffect(() => { if (dayStart < istDayStart(now)) { setDay(istDayStart(now)); setPick(null); } }, [now, dayStart]);
  const price = port && start !== null ? estimatePaise(port.connector, port.powerKw, port.tariffPaise, car, start, start + minutes * 60_000, now) : null;
  const soon = start !== null && start - now < REMINDER_MS;
  const reserve = (portId: number, startAt: number) => void a.run(async () => {
    const b = await send<Booking>('/bookings', { portId, vehicleId: car.id, startAt, minutes, remind });
    queryClient.setQueryData(['booking', String(b.id)], b);
    refresh('bookings', 'availability', 'stations');
    nav(`/bookings/${b.id}/pay`);
  }).then((ok) => { if (!ok) refresh('availability'); });
  const alts = (a.error?.code === 'SLOT_TAKEN' ? a.error.data.alternatives : []) as Alt[];
  return (
    <Page title="Schedule" back={`/stations/${s.id}`}>
      <div className="stack-l">
        <div><h2>{s.name}</h2><p className="where-line" style={{ marginTop: 4 }}><Glyph name="pin" size={18} /><span>{s.landmark || s.address}</span></p></div>
        {cars.length > 1 && <div className="field"><label htmlFor="car">Vehicle</label>
          <select id="car" className="input" value={car.id} onChange={(e) => setCar(Number(e.target.value))}>{cars.map((v) => <option key={v.id} value={v.id}>{v.name}, {v.regNo}</option>)}</select></div>}
        {!ports.length ? <Alert tone="warn">No working port here fits your {car.name}. <Link className="link" to="/search">Find another station</Link></Alert> : <>
          {avail.error && !avail.data ? <Loaded q={avail}>{() => null}</Loaded>
            : <SlotPicker {...{ ports, avail: avail.data, dayStart, setDay, port, setPort, pick, setPick, now }} />}
          {!soon && <label className="remind"><span className="round b"><Glyph name="bell" size={30} /></span><span className="grow">Remind me 30 min before</span><input type="checkbox" role="switch" className="toggle" checked={remind} onChange={(e) => setRemind(e.target.checked)} /></label>}
        </>}
      </div>
      {ports.length > 0 && <div className="dock stack-s">
        <FormError error={a.error} />
        {alts.length > 0 && <div className="stack-s"><p className="small">These are still free:</p><div className="wrap">{alts.map((x) => <button key={`${x.portId}${x.startAt}`} className="chip" disabled={a.busy} onClick={() => reserve(x.portId, x.startAt)}>{time(x.startAt)}, {x.portLabel}</button>)}</div></div>}
        <div className="between">
          <div>{price !== null ? <><small>{day(start!)}</small><b>Up to {money(price)}</b></> : <><small>With GST</small><b>{port ? `${money(port.tariffPaise)}/kWh` : ''}</b></>}</div>
          <Button busy={a.busy} disabled={start === null || !port} onClick={() => reserve(port!.id, start!)}>{start === null ? 'Pick a slot' : 'Review and pay'}</Button>
        </div>
      </div>}
    </Page>
  );
}

const Mini = ({ photo }: { photo: string | null }) => <span className="mini"><Thumb photo={photo} /></span>;

export function Checkout() {
  const { id } = useParams(), q = useBooking(id, 10_000), me = useUser(), nav = useNavigate(), now = useNow();
  const [method, setMethod] = useState<'wallet' | 'gateway' | null>(null);
  const a = useAction();
  const b = q.data;
  useEffect(() => {
    if (b && ['confirmed', 'charging', 'completed'].includes(b.status) && !a.busy) nav(`/bookings/${id}${b.status === 'confirmed' ? '/confirmed' : ''}`, { replace: true });
  }, [b, a.busy, id, nav]);
  return (
    <Page title="Review and pay" back="/">
      <Loaded q={q}>{(b) => {
        const left = (b.holdExpiresAt ?? 0) - now, over = b.status !== 'pending_payment' || left <= 0;
        if (b.status === 'cancelled' || (over && b.status !== 'confirmed' && !a.busy)) {
          return <Empty icon="calendar" title={b.status === 'cancelled' ? 'This reservation was cancelled' : 'Your reservation ran out'}><p>We've released the slot. You haven't been charged.</p>
            <Link className="btn" replace to={`/stations/${b.station.id}/book?port=${b.port.id}`}>Pick a slot again</Link></Empty>;
        }
        const short = b.amountPaise - me.walletPaise, use = method ?? (short <= 0 ? 'wallet' : 'gateway');
        const paid = () => { refreshAll(); nav(`/bookings/${b.id}/confirmed`, { replace: true }); };
        const pay = () => void a.run(async () => {
          const r = await send<PayResponse>(`/bookings/${b.id}/pay`, { method: use });
          if (r.booking) { queryClient.setQueryData(['booking', String(b.id)], r.booking); paid(); return; }
          const res = await payOrder(r.order!, `Booking ${b.ref}`);
          if (!res) { toast('Payment not completed'); return; }
          if (res.outcome === 'wallet') { nav('/wallet', { replace: true }); toast('The slot was already released, so the money is in your wallet.'); return; }
          paid();
        }).then((ok) => { if (!ok) refresh('booking', 'me'); });
        return <div className="stack-l">
          <Alert tone={left < 120_000 ? 'warn' : 'info'}>We're holding this slot for <strong role="timer">{clock(left)}</strong></Alert>
          <section className="card"><div className="row" style={{ gap: 16, marginBottom: 18 }}><Mini photo={b.station.photo} /><div className="grow"><h2>{b.station.name}</h2><p className="muted small">{b.station.address}</p></div></div>
            <dl className="facts">
              <div><dt>When</dt><dd>{day(b.startAt)}, {range(b.startAt, b.endAt)}</dd></div>
              <div><dt>Port</dt><dd>{b.port.label}, {plug(b.port.connector)}, {kw(b.port.powerKw)}</dd></div>
              <div><dt>Vehicle</dt><dd>{b.vehicle.name}, {b.vehicle.regNo}</dd></div>
              <div><dt>Price per kWh, with GST</dt><dd>{money(b.tariffPaise)}</dd></div>
              <div className="total"><dt>Pay now</dt><dd>{money(b.amountPaise)}</dd></div>
            </dl>
            <p className="small muted" style={{ marginTop: 14 }}>This is the most the slot can cost. After charging you pay only for the energy used, and the rest goes back to your wallet.</p></section>
          <section><h2 id="how" style={{ marginBottom: 14 }}>Pay with</h2>
            <div role="radiogroup" aria-labelledby="how" className="cards">
              <button role="radio" aria-checked={use === 'wallet'} className="port" disabled={short > 0} onClick={() => setMethod('wallet')}><span className="round"><Wallet aria-hidden="true" /></span><span className="grow"><b>Wallet</b><small>{money(me.walletPaise)} available{short > 0 && `, ${money(short)} short`}</small></span></button>
              <button role="radio" aria-checked={use === 'gateway'} className="port" onClick={() => setMethod('gateway')}><span className="round"><CreditCard aria-hidden="true" /></span><span className="grow"><b>UPI, card or netbanking</b><small>Pay the full amount now</small></span></button>
            </div></section>
          <p className="small muted">Cancel free up to {FREE_CANCEL_MINUTES} minutes before the start. After that, or if you arrive more than {GRACE_MINUTES} minutes late, we keep {money(Math.min(LATE_FEE_PAISE, b.amountPaise))} and return the rest.</p>
          <button className="link" style={{ justifySelf: 'start' }} disabled={a.busy} onClick={() => void a.run(async () => { await send(`/bookings/${b.id}/cancel`); refreshAll(); nav(`/stations/${b.station.id}`, { replace: true }); toast('Slot released'); })}>Release this slot</button>
          <div className="dock stack-s" style={{ marginTop: 0 }}><FormError error={a.error} />
            {a.error?.code === 'PAYMENT_FAILED' && <p className="small">Your slot is still held. Try again or pick another way to pay.</p>}
            <Button block busy={a.busy} onClick={pay}>Pay {money(b.amountPaise)}</Button></div>
        </div>;
      }}</Loaded>
    </Page>
  );
}

export function Move() {
  const { id } = useParams(), q = useBooking(id), nav = useNavigate();
  return <Page title="Move booking" back={`/bookings/${id}`}><Loaded q={q}>{(b) => (b.can.reschedule ? <MoveForm b={b} done={() => nav(`/bookings/${b.id}`, { replace: true })} />
    : <Empty title="This booking can't be moved"><p>You can move a booking up to {FREE_CANCEL_MINUTES} minutes before it starts.</p><Link className="btn" replace to={`/bookings/${id}`}>See booking</Link></Empty>)}</Loaded></Page>;
}
function MoveForm({ b, done }: { b: Booking; done: () => void }) {
  const now = useNow(15_000), st = useStation(b.station.id, ''), a = useAction();
  const [dayStart, setDay] = useState(istDayStart(Math.max(b.startAt, now))), [portId, setPort] = useState(b.port.id), [pick, setPick] = useState<Pick | null>(null);
  const avail = useAvailability(b.station.id, dayStart, b.id);
  const ports = st.data?.ports.filter((p) => p.connector === b.port.connector && (p.status !== 'offline')) ?? [];
  const port = ports.find((p) => p.id === portId) ?? ports[0], start = pick?.start ?? null;
  const go = () => void a.run(async () => {
    const x = await send<Booking>(`/bookings/${b.id}/reschedule`, { startAt: start, portId: port!.id });
    queryClient.setQueryData(['booking', String(b.id)], x); refreshAll(); toast('Booking moved'); done();
  }).then((ok) => { if (!ok) refresh('availability', 'booking'); });
  if (!st.data) return <Loaded q={st}>{() => null}</Loaded>;
  return <>
    <div className="stack-l"><p>Now booked for <span className="strong">{day(b.startAt)}, {range(b.startAt, b.endAt)}</span>. The price stays the same.</p>
      {ports.length ? <SlotPicker {...{ ports, avail: avail.data, dayStart, setDay, port, setPort, pick, setPick, now }} fixed={(b.endAt - b.startAt) / SLOT_MS} />
        : <Alert tone="warn">No other working port here has the same connector. You can cancel for a full refund.</Alert>}</div>
    <div className="dock stack-s"><FormError error={a.error} />
      <Button block busy={a.busy} disabled={start === null || start === b.startAt && port?.id === b.port.id} onClick={go}>{start === null ? 'Pick a start time' : `Move to ${day(start)}, ${time(start)}`}</Button></div>
  </>;
}
