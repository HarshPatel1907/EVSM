import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { CreditCard, Wallet } from 'lucide-react';
import {
  BOOKING_DAYS, DAY_MS, DURATIONS, FREE_CANCEL_MINUTES, GRACE_MINUTES, LATE_FEE_PAISE, MIN_NOW_MINUTES, SLOT_MINUTES, SLOT_MS, estimatePaise, istDayStart, istMinuteOfDay,
  type Block, type Booking, type Port, type StationDetail, type Vehicle,
} from '../../shared/domain.ts';
import { queryClient, refresh, refreshAll, send, useAvailability, useBooking, useUser, useStation, useVehicles, type PayResponse } from '../api.ts';
import { clock, day, dayNum, duration, fullDay, kw, money, plug, range, time, weekday } from '../format.ts';
import { Plug } from '../icons.tsx';
import { payOrder } from '../payment.tsx';
import { Alert, Button, Chips, Empty, FormError, Loaded, Page, Skeleton, toast, useAction, useNow } from '../ui.tsx';

type Alt = { portId: number; portLabel: string; startAt: number };

/** One port's day as a strip: dark is booked, light is free. Trailing blocks past midnight are left out. */
function DayBar({ blocks, pick }: { blocks: Block[]; pick: { from: number; to: number } | null }) {
  const today = blocks.slice(0, DAY_MS / SLOT_MS);
  return <div aria-hidden="true"><div className="daybar">{today.map((b) => <i key={b.at} className={pick && b.at >= pick.from && b.at < pick.to ? 'pick' : b.state} />)}</div>
    <div className="daybar-key"><span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span><span>12 am</span></div></div>;
}

/** Day, port and start time. Shared by booking and moving a booking. */
export function SlotPicker({ ports, avail, minutes, dayStart, setDay, port, setPort, start, setStart, now, allowNow }: {
  ports: Port[]; avail: Record<number, Block[]> | undefined; minutes: number; dayStart: number; setDay: (d: number) => void; port: Port | undefined; setPort: (id: number) => void;
  start: number | null; setStart: (t: number | null) => void; now: number; allowNow: boolean;
}) {
  const today = istDayStart(now), need = minutes / SLOT_MINUTES;
  const blocks = port && avail?.[port.id];
  const starts = useMemo(() => {
    if (!blocks) return [];
    return blocks.slice(0, DAY_MS / SLOT_MS).map((b, i) => {
      const span = blocks.slice(i, i + need);
      const early = allowNow ? b.at + SLOT_MS - now < MIN_NOW_MINUTES * 60_000 : b.at <= now;
      const hidden = early || span.some((x) => x.state === 'closed' || x.state === 'past') || span.length < need;
      return { at: b.at, hidden, free: span.every((x) => x.state === 'free') };
    }).filter((s) => !s.hidden);
  }, [blocks, need, now, allowNow]);
  // A live update can take the chosen time away.
  useEffect(() => { if (start !== null && blocks && !starts.some((s) => s.at === start && s.free)) setStart(null); }, [starts, start, blocks, setStart]);
  const groups = [{ name: 'Morning', from: 0, to: 720 }, { name: 'Afternoon', from: 720, to: 1020 }, { name: 'Evening', from: 1020, to: 1440 }]
    .map((g) => ({ ...g, list: starts.filter((s) => { const m = istMinuteOfDay(s.at); return m >= g.from && m < g.to; }) })).filter((g) => g.list.length);
  return <>
    <section className="stack-s"><h2>Day</h2>
      <div className="days" role="radiogroup" aria-label="Day">{Array.from({ length: BOOKING_DAYS }, (_, i) => today + i * DAY_MS).map((d) => (
        <button key={d} role="radio" aria-checked={d === dayStart} aria-label={fullDay(d)} onClick={() => { setDay(d); setStart(null); }}>{d === today ? 'Today' : weekday(d)}<b>{dayNum(d)}</b></button>))}</div>
    </section>
    <section><div className="between"><h2>Port</h2><p className="key" aria-hidden="true"><span>Free</span><span className="b">Booked</span></p></div>
      <div role="radiogroup" aria-label="Port" className="list">{ports.map((p) => (
        <button key={p.id} role="radio" aria-checked={p.id === port?.id} className="port" onClick={() => { setPort(p.id); }}>
          <span className="row"><span className="mark" /><Plug type={p.connector} size={32} /><span className="grow"><span className="strong">{p.label}, {plug(p.connector)}</span><br /><span className="small muted">{kw(p.powerKw)}, {money(p.tariffPaise)}/kWh</span></span></span>
          {avail?.[p.id] && <DayBar blocks={avail[p.id]} pick={p.id === port?.id && start !== null ? { from: start, to: start + minutes * 60_000 } : null} />}
        </button>))}</div>
    </section>
    <section className="stack"><h2>Start time</h2>
      {!blocks ? <Skeleton rows={2} h={44} /> : groups.length ? groups.map((g) => <div key={g.name} className="stack-s"><p className="small muted">{g.name}</p>
        <div className="times" role="radiogroup" aria-label={`${g.name} start time`}>{g.list.map((s) => (
          <button key={s.at} role="radio" aria-checked={s.at === start} disabled={!s.free} className="chip" onClick={() => setStart(s.at)} aria-label={s.free ? undefined : `${time(s.at)}, taken`}>{s.at <= now ? 'Now' : time(s.at)}</button>))}</div></div>)
        : <p className="muted">No {duration(minutes * 60)} slots are left on this day. Try another day{need > 1 ? ' or a shorter time' : ''}.</p>}
    </section>
  </>;
}

export function Book() {
  const { id } = useParams(), [p] = useSearchParams(), nav = useNavigate(), now = useNow(15_000);
  const q = useStation(id!, ''), vehicles = useVehicles();
  const [carId, setCar] = useState<number | null>(null);
  if (q.data === undefined || !vehicles.data) return <Page title="Book a slot" back={`/stations/${id}`}><Loaded q={q.data === undefined ? q : (vehicles as any)}>{() => null}</Loaded></Page>;
  const s = q.data, here = `/stations/${s.id}/book${p.size ? `?${p}` : ''}`;
  if (!vehicles.data.length) {
    return <Page title="Book a slot" back={`/stations/${id}`}><Empty title="Add your vehicle first"><p>We need its connector and battery size to pick a port and estimate the cost.</p>
      <Link className="btn" to="/vehicles/new" state={{ next: here }}>Add a vehicle</Link></Empty></Page>;
  }
  const fits = (v: Vehicle) => s.ports.filter((x) => v.connectors.includes(x.connector) && x.status !== 'offline');
  const car = vehicles.data.find((v) => v.id === carId) ?? vehicles.data.find((v) => v.isDefault && fits(v).length) ?? vehicles.data.find((v) => fits(v).length) ?? vehicles.data[0];
  return <BookForm key={car.id} s={s} car={car} cars={vehicles.data} setCar={setCar} ports={fits(car)} firstPort={Number(p.get('port'))} now={now} nav={nav} />;
}

function BookForm({ s, car, cars, setCar, ports, firstPort, now, nav }: { s: StationDetail; car: Vehicle; cars: Vehicle[]; setCar: (id: number) => void; ports: Port[]; firstPort: number; now: number; nav: ReturnType<typeof useNavigate> }) {
  const [minutes, setMinutes] = useState<number>(60), [dayStart, setDay] = useState(istDayStart(now));
  const [portId, setPort] = useState<number | undefined>(ports.find((p) => p.id === firstPort)?.id ?? ports.find((p) => p.status === 'free')?.id ?? ports[0]?.id);
  const [start, setStart] = useState<number | null>(null);
  const avail = useAvailability(s.id, dayStart), a = useAction();
  const port = ports.find((p) => p.id === portId);
  // Left open past midnight, "today" would be yesterday.
  useEffect(() => { if (dayStart < istDayStart(now)) { setDay(istDayStart(now)); setStart(null); } }, [now, dayStart]);
  const price = port && start !== null ? estimatePaise(port.connector, port.powerKw, port.tariffPaise, car, start, start + minutes * 60_000, now) : null;
  const reserve = (portId: number, startAt: number) => void a.run(async () => {
    const b = await send<Booking>('/bookings', { portId, vehicleId: car.id, startAt, minutes });
    queryClient.setQueryData(['booking', String(b.id)], b);
    refresh('bookings', 'availability', 'stations');
    nav(`/bookings/${b.id}/pay`);
  }).then((ok) => { if (!ok) refresh('availability'); });
  const alts = (a.error?.code === 'SLOT_TAKEN' ? a.error.data.alternatives : []) as Alt[];
  return (
    <Page title="Book a slot" back={`/stations/${s.id}`}>
      <div className="stack-l">
        <p className="strong">{s.name}</p>
        {cars.length > 1 && <div className="field"><label htmlFor="car">Vehicle</label>
          <select id="car" className="input" value={car.id} onChange={(e) => setCar(Number(e.target.value))}>{cars.map((v) => <option key={v.id} value={v.id}>{v.name}, {v.regNo}</option>)}</select></div>}
        {!ports.length ? <Alert tone="warn">No working port here fits your {car.name}. <Link className="link" to="/search">Find another station</Link></Alert> : <>
          <section className="stack-s"><h2>How long</h2>
            <Chips label="How long" value={[minutes]} onChange={([v]) => { setMinutes(v); }} options={DURATIONS.map((d) => ({ id: d as number, label: duration(d * 60).replace(' 0 min', '') }))} /></section>
          {avail.error && !avail.data ? <Loaded q={avail}>{() => null}</Loaded>
            : <SlotPicker {...{ ports, avail: avail.data, minutes, dayStart, setDay, port, setPort, start, setStart, now }} allowNow />}
        </>}
      </div>
      {ports.length > 0 && <div className="dock stack-s">
        <FormError error={a.error} />
        {alts.length > 0 && <div className="stack-s"><p className="small">These are still free:</p><div className="wrap">{alts.map((x) => <button key={`${x.portId}${x.startAt}`} className="chip" disabled={a.busy} onClick={() => reserve(x.portId, x.startAt)}>{time(x.startAt)}, {x.portLabel}</button>)}</div></div>}
        <div className="between">
          <div>{price !== null ? <><p className="strong">Up to {money(price)}</p><p className="small muted">{day(start!)}, {range(start!, start! + minutes * 60_000)}</p></> : <p className="muted">Pick a start time</p>}</div>
          <Button busy={a.busy} disabled={start === null || !port} onClick={() => reserve(port!.id, start!)}>Reserve now</Button>
        </div>
      </div>}
    </Page>
  );
}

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
          return <Empty title={b.status === 'cancelled' ? 'This reservation was cancelled' : 'Your reservation ran out'}><p>We've released the slot. You haven't been charged.</p>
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
          <section className="stack-s"><h2>{b.station.name}</h2><p className="muted small">{b.station.address}</p>
            <dl className="facts" style={{ marginTop: 8 }}>
              <div><dt>When</dt><dd>{day(b.startAt)}, {range(b.startAt, b.endAt)}</dd></div>
              <div><dt>Port</dt><dd>{b.port.label}, {plug(b.port.connector)}, {kw(b.port.powerKw)}</dd></div>
              <div><dt>Vehicle</dt><dd>{b.vehicle.name}, {b.vehicle.regNo}</dd></div>
              <div><dt>Price per kWh, with GST</dt><dd>{money(b.tariffPaise)}</dd></div>
              <div className="total"><dt>Pay now</dt><dd>{money(b.amountPaise)}</dd></div>
            </dl>
            <p className="small muted">This is the most the slot can cost. After charging you pay only for the energy used, and the rest goes back to your wallet.</p></section>
          <section className="stack-s"><h2 id="how">Pay with</h2>
            <div role="radiogroup" aria-labelledby="how" className="list">
              <button role="radio" aria-checked={use === 'wallet'} className="port" disabled={short > 0} onClick={() => setMethod('wallet')}><span className="row"><span className="mark" /><Wallet aria-hidden="true" /><span className="grow"><span className="strong">Wallet</span><br /><span className="small muted">{money(me.walletPaise)} available{short > 0 && `, ${money(short)} short`}</span></span></span></button>
              <button role="radio" aria-checked={use === 'gateway'} className="port" onClick={() => setMethod('gateway')}><span className="row"><span className="mark" /><CreditCard aria-hidden="true" /><span className="grow"><span className="strong">UPI, card or netbanking</span></span></span></button>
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
  const [dayStart, setDay] = useState(istDayStart(Math.max(b.startAt, now))), [portId, setPort] = useState(b.port.id), [start, setStart] = useState<number | null>(null);
  const avail = useAvailability(b.station.id, dayStart, b.id);
  const ports = st.data?.ports.filter((p) => p.connector === b.port.connector && (p.status !== 'offline')) ?? [];
  const port = ports.find((p) => p.id === portId) ?? ports[0], minutes = (b.endAt - b.startAt) / 60_000;
  const go = () => void a.run(async () => {
    const x = await send<Booking>(`/bookings/${b.id}/reschedule`, { startAt: start, portId: port!.id });
    queryClient.setQueryData(['booking', String(b.id)], x); refreshAll(); toast('Booking moved'); done();
  }).then((ok) => { if (!ok) refresh('availability', 'booking'); });
  if (!st.data) return <Loaded q={st}>{() => null}</Loaded>;
  return <>
    <div className="stack-l"><p>Now booked for <span className="strong">{day(b.startAt)}, {range(b.startAt, b.endAt)}</span>. The price stays the same.</p>
      {ports.length ? <SlotPicker {...{ ports, avail: avail.data, minutes, dayStart, setDay, port, setPort, start, setStart, now }} allowNow={false} />
        : <Alert tone="warn">No other working port here has the same connector. You can cancel for a full refund.</Alert>}</div>
    <div className="dock stack-s"><FormError error={a.error} />
      <Button block busy={a.busy} disabled={start === null || start === b.startAt && port?.id === b.port.id} onClick={go}>{start === null ? 'Pick a start time' : `Move to ${day(start)}, ${time(start)}`}</Button></div>
  </>;
}
