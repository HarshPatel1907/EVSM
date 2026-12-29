import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarPlus, Download, Flashlight, Phone, QrCode, Share2, Star, Zap } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { EARLY_MINUTES, FREE_CANCEL_MINUTES, LATE_FEE_PAISE, VEHICLE_CATALOG, type Booking } from '../../shared/domain.ts';
import { ApiError, api, queryClient, refreshAll, send, useBooking, useBookings, useConfig } from '../api.ts';
import { STOP_REASON, clock, day, directions, duration, kw, kwh, money, plug, range, statusPill, time } from '../format.ts';
import { Confetti, Glyph, Ride, Tick } from '../icons.tsx';
import { Alert, BackButton, Button, Empty, Field, FormError, Loaded, Page, Pill, PortCard, Sheet, Skeleton, Tabs, Thumb, toast, useAction, useBack, useNow, useTitle } from '../ui.tsx';

const store = (b: Booking) => queryClient.setQueryData(['booking', String(b.id)], b);
const goTo = (b: Booking) => (b.status === 'pending_payment' ? `/bookings/${b.id}/pay` : b.status === 'charging' ? `/bookings/${b.id}/charging` : `/bookings/${b.id}`);

function Card({ b }: { b: Booking }) {
  const s = statusPill(b), done = !!b.paymentMethod && ['completed', 'cancelled', 'no_show'].includes(b.status);
  return (
    <li className="card book"><Link className="info" to={goTo(b)}><Thumb photo={b.station.photo} />
      <span className="grow"><h3>{b.station.name}</h3><span className="small" style={{ display: 'block', margin: '3px 0 7px' }}>{day(b.startAt)}, {range(b.startAt, b.endAt)}</span>
        <Pill tone={s.tone}>{s.text}</Pill>{b.session?.endedAt && <span className="small strong"> {money(b.session.costPaise)}</span>}</span></Link>
      {b.status === 'charging' ? <Link className="btn block" style={{ marginTop: 14 }} to={goTo(b)}><Zap size={20} aria-hidden="true" />See charging</Link>
        : b.can.pay ? <div className="acts"><Link className="btn" to={goTo(b)}>Pay {money(b.amountPaise)}</Link></div>
          : b.can.scan ? <div className="acts"><Link className="btn" to={`/bookings/${b.id}/scan`}>Connect</Link></div>
            : b.can.cancel ? <div className="acts">{b.can.reschedule && <Link className="btn quiet" to={`/bookings/${b.id}/move`}>Move</Link>}<Link className="btn danger" to={`/bookings/${b.id}?cancel=1`}>Cancel</Link></div>
              : done && <a className="btn good block" style={{ marginTop: 14 }} href={`/api/bookings/${b.id}/receipt.pdf`} download>Download receipt</a>}
    </li>
  );
}
const Cards = ({ l }: { l: Booking[] }) => <ul className="cards">{l.map((b) => <Card key={b.id} b={b} />)}</ul>;

export function Bookings() {
  const [p, setP] = useSearchParams(), tab = p.get('tab') === 'history' ? 'history' : 'bookings';
  const active = useBookings('active'), upcoming = useBookings('upcoming'), history = useBookings('history');
  const none = active.data?.length === 0 && upcoming.data?.length === 0;
  return (
    <Page root title="Bookings">
      <Tabs big label="Bookings" tabs={[{ id: 'bookings', label: 'Bookings' }, { id: 'history', label: 'History' }]} value={tab} onChange={(t) => setP(t === 'history' ? { tab: t } : {}, { replace: true })} />
      <div role="tabpanel" aria-label={tab === 'history' ? 'History' : 'Bookings'} style={{ paddingTop: 22 }}>
        {tab === 'history' ? <Loaded q={history} skeleton={<Skeleton rows={3} h={180} />}>{(l) => (l.length ? <Cards l={l} />
          : <Empty icon="calendar" title="No past bookings"><p>Finished charges and cancelled bookings are kept here.</p></Empty>)}</Loaded>
          : none ? <Empty icon="calendar" title="No bookings yet"><p>Reserve a slot and it will show up here.</p><Link className="btn" to="/search">Find a station</Link></Empty>
            : <div className="stack-l">
              {active.data?.length !== 0 && <section><h2 className="sub-h">Active</h2><Loaded q={active} skeleton={<Skeleton rows={1} h={180} />}>{(l) => <Cards l={l} />}</Loaded></section>}
              {upcoming.data?.length !== 0 && <section><h2 className="sub-h">Upcoming</h2><Loaded q={upcoming} skeleton={<Skeleton rows={1} h={180} />}>{(l) => <Cards l={l} />}</Loaded></section>}
            </div>}
      </div>
    </Page>
  );
}

const Where = ({ b }: { b: Booking }) => (
  <section className="card"><div className="row" style={{ gap: 16 }}><span className="mini"><Thumb photo={b.station.photo} /></span><div className="grow"><h2><Link to={`/stations/${b.station.id}`} style={{ textDecoration: 'none' }}>{b.station.name}</Link></h2><p className="small muted">{b.station.address}{b.station.landmark && `, ${b.station.landmark.toLowerCase().startsWith('near') ? b.station.landmark.toLowerCase() : b.station.landmark}`}</p></div></div>
    <div className="row" style={{ marginTop: 16 }}><a className="btn quiet short grow" href={directions(b.station)} target="_blank" rel="noreferrer"><Glyph name="nav" size={16} />Directions</a>
      {b.station.phone && <a className="btn quiet short grow" href={`tel:${b.station.phone}`}><Phone size={18} aria-hidden="true" />Call</a>}</div></section>
);
const Facts = ({ b, children }: { b: Booking; children?: React.ReactNode }) => (
  <dl className="card facts">
    <div><dt>When</dt><dd>{day(b.startAt)}, {range(b.startAt, b.endAt)}</dd></div>
    <div><dt>Port</dt><dd>{b.port.label}, {plug(b.port.connector)}, {kw(b.port.powerKw)}</dd></div>
    <div><dt>Vehicle</dt><dd>{b.vehicle.name}{b.vehicle.regNo && `, ${b.vehicle.regNo}`}</dd></div>
    <div><dt>Booking number</dt><dd>{b.ref}</dd></div>{children}
  </dl>
);

export function Confirmed() {
  const { id } = useParams(), q = useBooking(id), now = useNow(15_000);
  return <Page title="Booking confirmed" back="/bookings"><Loaded q={q}>{(b) => {
    if (b.status !== 'confirmed') return <Navigate to={goTo(b)} replace />;
    return <div className="stack-l">
      <div className="done"><Confetti /><Tick />
        <h2>{b.can.scan ? 'Your slot is ready now' : `See you ${day(b.startAt).toLowerCase()} at ${time(b.startAt)}`}</h2>
        {b.arriveBy && now < b.arriveBy && <p>Plug in by {time(b.arriveBy)}. After that the slot is released.</p>}</div>
      <Facts b={b} /><Where b={b} />
      <div className="stack-s">
        {b.can.scan && <Link className="btn block" to={`/bookings/${b.id}/scan`}><QrCode aria-hidden="true" />Scan the charger</Link>}
        <a className="btn quiet block" href={`/api/bookings/${b.id}/calendar.ics`} download><CalendarPlus aria-hidden="true" />Add to calendar</a>
        <Link className="btn quiet block" to={`/bookings/${b.id}`}>See booking</Link>
      </div>
    </div>;
  }}</Loaded></Page>;
}

export function BookingDetail() {
  const { id } = useParams(), q = useBooking(id);
  return <Page title={q.data?.status === 'completed' ? 'Charging summary' : 'Booking'} back="/bookings"><Loaded q={q}>{(b) => (b.status === 'completed' ? <Summary b={b} /> : <Open b={b} />)}</Loaded></Page>;
}

function Open({ b }: { b: Booking }) {
  const [p, setP] = useSearchParams(), [tapped, setTapped] = useState(false), a = useAction(), now = useNow(15_000), s = statusPill(b);
  // The Cancel button on a booking card opens the same question.
  const asking = b.can.cancel && (tapped || p.has('cancel')), setAsking = (v: boolean) => { setTapped(v); if (p.has('cancel')) setP({}, { replace: true }); };
  const fee = b.can.freeCancel ? 0 : Math.min(LATE_FEE_PAISE, b.amountPaise);
  const opens = b.startAt - EARLY_MINUTES * 60_000;
  return (
    <div className="stack-l">
      <div className="stack"><div><Pill tone={s.tone}>{s.text}</Pill></div>
        {b.status === 'confirmed' && b.fault && <Alert tone="warn">There's a problem with {b.port.label}. You can try again, move to another port or cancel. Cancelling is free. <Link className="link" to={`/support?booking=${b.id}`}>Get help</Link></Alert>}
        {b.status === 'expired' && <p>This wasn't paid for in time, so the slot was released. You weren't charged.</p>}
        {b.status === 'no_show' && <p>Charging didn't start in time, so the slot was released. We kept {money(b.feePaise)}{b.refundPaise > 0 && ` and returned ${money(b.refundPaise)} to your wallet`}.</p>}
        {b.status === 'cancelled' && <p>{!b.paymentMethod ? "You weren't charged." : b.refundPaise > 0 ? `${money(b.refundPaise)} went back to your wallet.${b.feePaise ? ` We kept a ${money(b.feePaise)} late fee.` : ''}` : `We kept a ${money(b.feePaise)} late fee.`}</p>}
        {b.status === 'confirmed' && (b.can.scan ? <Link className="btn block" to={`/bookings/${b.id}/scan`}><QrCode aria-hidden="true" />Scan the charger</Link>
          : now < opens && <p>You can plug in from {day(opens).toLowerCase()}, {time(opens)}.</p>)}
        {b.status === 'confirmed' && b.arriveBy && now >= b.startAt && now < b.arriveBy && <Alert tone="warn">Plug in by {time(b.arriveBy)} or the slot is released.</Alert>}
        {b.status === 'charging' && <Link className="btn block" to={`/bookings/${b.id}/charging`}><Zap aria-hidden="true" />See charging</Link>}
        {b.can.pay && <Link className="btn block" to={`/bookings/${b.id}/pay`}>Pay {money(b.amountPaise)}</Link>}
      </div>
      <Facts b={b}>{b.paymentMethod && <><div><dt>Paid from {b.paymentMethod === 'wallet' ? 'wallet' : 'UPI, card or netbanking'}</dt><dd>{money(b.amountPaise)}</dd></div>
        {b.status === 'confirmed' && <div><dt>Unused money</dt><dd>Returned after charging</dd></div>}</>}</Facts>
      <Where b={b} />
      <div className="stack-s">
        {b.can.reschedule && <Link className="btn quiet block" to={`/bookings/${b.id}/move`}>Move to another time</Link>}
        {b.status === 'confirmed' && b.startAt > now && <a className="btn quiet block" href={`/api/bookings/${b.id}/calendar.ics`} download><CalendarPlus aria-hidden="true" />Add to calendar</a>}
        {b.can.cancel && <Button block kind="danger" onClick={() => setAsking(true)}>Cancel booking</Button>}
        {['cancelled', 'no_show', 'expired'].includes(b.status) && <Link className="btn block" to={`/stations/${b.station.id}/book`}>Book again</Link>}
        {b.paymentMethod && ['cancelled', 'no_show'].includes(b.status) && <Receipt b={b} />}
        <Link className="link" to={`/support?booking=${b.id}`}>Get help with this booking</Link>
      </div>
      {asking && <Sheet title="Cancel this booking?" onClose={() => setAsking(false)} locked={a.busy}><div className="stack">
        <p>{!b.paymentMethod ? "You haven't paid yet, so there's nothing to refund." : fee ? `It's less than ${FREE_CANCEL_MINUTES} minutes to the start, so we'll keep a ${money(fee)} late fee and return ${money(b.amountPaise - fee)} to your wallet.` : `You'll get the full ${money(b.amountPaise)} back in your wallet.`}</p>
        <FormError error={a.error} />
        <Button kind="red" block busy={a.busy} onClick={() => void a.run(async () => { store(await send<Booking>(`/bookings/${b.id}/cancel`)); refreshAll(); setAsking(false); toast('Booking cancelled'); }).then((ok) => { if (!ok) refreshAll(); })}>Cancel booking</Button>
        <Button kind="quiet" block disabled={a.busy} onClick={() => setAsking(false)}>Keep it</Button></div></Sheet>}
    </div>
  );
}

const Receipt = ({ b }: { b: Booking }) => <a className="btn good block" href={`/api/bookings/${b.id}/receipt.pdf`} download><Download aria-hidden="true" />Download receipt</a>;

function Summary({ b }: { b: Booking }) {
  const s = b.session!;
  const share = async () => {
    const text = `Charged ${b.vehicle.name} at ${b.station.name}: ${kwh(s.energyWh)} in ${duration(s.seconds)} for ${money(s.costPaise)}.`;
    try { if (navigator.share) await navigator.share({ title: 'Zapstation charge', text }); else { await navigator.clipboard.writeText(text); toast('Summary copied'); } }
    catch (e) { if ((e as Error).name !== 'AbortError') toast("Sharing isn't available here"); }
  };
  return (
    <div className="stack-l">
      <div className="done"><Tick size={104} /><h2>{Math.round(s.startSoc)}% to {Math.round(s.soc)}%</h2><p>{STOP_REASON[s.stopReason ?? ''] ?? 'Charging has ended.'}</p></div>
      <dl className="tiles"><div><dt>You paid</dt><dd>{money(s.costPaise)}</dd></div><div><dt>Energy</dt><dd>{kwh(s.energyWh)}</dd></div><div><dt>Time</dt><dd>{duration(s.seconds)}</dd></div><div><dt>Back in your wallet</dt><dd>{money(b.refundPaise)}</dd></div></dl>
      <dl className="card facts">
        <div><dt>Price per kWh, with GST</dt><dd>{money(b.tariffPaise)}</dd></div>
        <div><dt>Paid up front</dt><dd>{money(b.amountPaise)}</dd></div>
        {b.refundPaise > 0 && <div><dt>Returned to your wallet</dt><dd>{money(b.refundPaise)}</dd></div>}
        <div className="total"><dt>You paid, with GST</dt><dd>{money(s.costPaise)}</dd></div>
      </dl>
      <Rate b={b} />
      <div className="stack-s"><Receipt b={b} /><Button kind="quiet" block onClick={() => void share()}><Share2 aria-hidden="true" />Share</Button></div>
      <Facts b={b} /><Where b={b} />
      <Link className="link" to={`/support?booking=${b.id}`}>Get help with this charge</Link>
    </div>
  );
}

function Rate({ b }: { b: Booking }) {
  const [rating, setRating] = useState(b.review?.rating ?? 0), [comment, setComment] = useState(b.review?.comment ?? ''), [open, setOpen] = useState(!b.review), a = useAction();
  if (!open && b.review) return <div className="card between"><p>You rated this station {b.review.rating} out of 5.</p><button className="link" onClick={() => setOpen(true)}>Change</button></div>;
  return (
    <form className="card stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { store(await send<Booking>(`/bookings/${b.id}/review`, { rating, comment })); refreshAll(); setOpen(false); toast('Thanks for the rating'); }); }}>
      <fieldset><legend><h2>How was {b.station.name}?</h2></legend>
        <div className="stars">{[1, 2, 3, 4, 5].map((n) => <label key={n} className={n <= rating ? 'on' : ''}><input className="sr" type="radio" name="rating" checked={rating === n} onChange={() => setRating(n)} /><Star size={32} aria-hidden="true" /><span className="sr">{n} out of 5</span></label>)}</div></fieldset>
      {rating > 0 && <><div className="field"><label htmlFor="cm">Anything to add? (optional)</label><textarea id="cm" className="input" maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} /></div>
        <FormError error={a.error} /><Button type="submit" busy={a.busy}>Send rating</Button></>}
    </form>
  );
}

/* ---------- at the charger ---------- */

type Cam = 'starting' | 'on' | 'denied' | 'none';
function Scanner({ onCode, title, onBack, children }: { onCode: (c: string) => void; title: string; onBack: () => void; children: React.ReactNode }) {
  const video = useRef<HTMLVideoElement>(null), [cam, setCam] = useState<Cam>('starting'), cb = useRef(onCode), [torch, setTorch] = useState<{ on: boolean; track: MediaStreamTrack } | null>(null);
  cb.current = onCode;
  useEffect(() => {
    let stream: MediaStream | null = null, timer = 0, gone = false;
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) { setCam('none'); return; }
        const [s, { default: jsQR }] = await Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }), import('jsqr')]);
        stream = s;
        if (gone) { s.getTracks().forEach((t) => t.stop()); return; }
        const v = video.current!;
        v.srcObject = s;
        await v.play();
        setCam('on');
        const track = s.getVideoTracks()[0];
        // Few browsers offer the torch, so the button only shows where it works.
        if ((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setTorch({ on: false, track });
        const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true })!;
        let last = '', at = 0;
        const look = () => {
          if (gone) return;
          if (v.videoWidth) {
            const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
            c.width = v.videoWidth * k; c.height = v.videoHeight * k;
            g.drawImage(v, 0, 0, c.width, c.height);
            const hit = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'dontInvert' });
            // The same sticker stays in view, so don't send it on every frame.
            if (hit?.data && (hit.data !== last || Date.now() - at > 5000)) { last = hit.data; at = Date.now(); cb.current(hit.data); }
          }
          timer = window.setTimeout(look, 200);
        };
        look();
      } catch (e) { if (!gone) setCam((e as Error).name === 'NotAllowedError' ? 'denied' : 'none'); }
    })();
    return () => { gone = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  const light = () => { if (!torch) return; const on = !torch.on; torch.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).then(() => setTorch({ ...torch, on })).catch(() => toast("The light isn't available")); };
  return (
    <main className="scan">
      <video ref={video} muted playsInline hidden={cam !== 'on'} aria-label="Camera view" /><div className="shade" />
      <div className="bar"><BackButton className="disc" onClick={onBack} /><h1 tabIndex={-1}>{title}</h1>{torch ? <button className="disc" aria-pressed={torch.on} aria-label="Light" onClick={light}><Flashlight /></button> : <span />}</div>
      <div className="view"><div className={`frame${cam === 'on' ? '' : ' off'}`} aria-hidden="true"><i /><i /><i /><i /><u /></div>
        <p>{cam === 'on' ? 'Point the camera at the code on the charger.' : cam === 'starting' ? 'Opening the camera…' : cam === 'denied' ? 'Camera access is off. Allow it in your browser, or type the code below.' : "We can't use a camera here. Type the code below."}</p></div>
      <div className="panel">{children}</div>
    </main>
  );
}

export function Scan() {
  const { id } = useParams(), q = useBooking(id), nav = useNavigate(), a = useAction(), [code, setCode] = useState('');
  const check = useCallback((c: string) => void a.run(async () => {
    await send(`/bookings/${id}/scan`, { code: c });
    nav(`/bookings/${id}/ready`, { state: { code: c }, replace: true });
  }), [a, id, nav]);
  // Arrived from a sticker scanned with the phone's own camera.
  const given = useLocation().state?.code as string | undefined, tried = useRef(false);
  useEffect(() => { if (given && !tried.current) { tried.current = true; check(given); } }, [given, check]);
  useTitle('Scan the charger');
  const back = useBack(`/bookings/${id}`);
  if (!q.data) return <Page title="Scan the charger" back={`/bookings/${id}`}><Loaded q={q}>{() => null}</Loaded></Page>;
  const b = q.data, other = a.error?.data.bookingId as number | undefined;
  if (b.status === 'charging') return <Navigate to={`/bookings/${id}/charging`} replace />;
  if (b.status !== 'confirmed') return <Page title="Scan the charger" back={`/bookings/${id}`}><Empty icon="charger" title="This booking isn't active"><Button onClick={back}>See booking</Button></Empty></Page>;
  return (
    <Scanner title="Scan the charger" onBack={back} onCode={check}><div className="stack">
      <p>Scan the code on <span className="strong">{b.port.label}</span> at {b.station.name}.</p>
      {a.error && <Alert>{a.error.message} {other && <Link className="link" replace to={`/bookings/${other}/scan`} state={{ code }}>Use that booking</Link>}</Alert>}
      <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); check(code); }}>
        <Field label="Or type the code under the QR" placeholder="ZS-XXXXXX" autoCapitalize="characters" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
        <Button type="submit" block busy={a.busy}>Continue</Button>
      </form>
      {b.port.demoCode && <Button kind="quiet" block disabled={a.busy} onClick={() => check(b.port.demoCode!)}>Use the test code for {b.port.label}</Button>}
      <Link className="link" style={{ justifySelf: 'center' }} to={`/support?booking=${b.id}`}>The code won't scan</Link>
    </div></Scanner>
  );
}

const Plugging = () => (
  <div className="plugging"><svg viewBox="0 0 220 90" aria-hidden="true">
    <g className="l"><path className="w" d="M-40 45H50" /><path d="M48 20h26a10 10 0 0 1 10 10v30a10 10 0 0 1-10 10H48a8 8 0 0 1-8-8V28a8 8 0 0 1 8-8Z" /><path className="p" d="M86 34h14M86 56h14" /></g>
    <g className="r"><path className="w" d="M170 45h90" /><path d="M172 20h-26a10 10 0 0 0-10 10v30a10 10 0 0 0 10 10h26a8 8 0 0 0 8-8V28a8 8 0 0 0-8-8Z" /></g></svg>
    <h2>Starting the charger</h2><p className="muted" role="status">This can take up to half a minute. Keep the plug pushed in.</p></div>
);

export function Ready() {
  const { id } = useParams(), code = useLocation().state?.code as string | undefined, q = useBooking(id), nav = useNavigate(), a = useAction(), [soc, setSoc] = useState(20);
  useEffect(() => { if (q.data?.status === 'charging') nav(`/bookings/${id}/charging`, { replace: true }); }, [q.data?.status, id, nav]);
  if (!code) return <Navigate to={`/bookings/${id}/scan`} replace />;
  return (
    <Page title="Plug in and start" back={`/bookings/${id}/scan`}>
      <Loaded q={q}>{(b) => (b.status !== 'confirmed' && b.status !== 'charging' ? <Empty title="This booking isn't active"><Link className="btn" replace to={`/bookings/${id}`}>See booking</Link></Empty> : <div className="stack-l">
        {a.busy ? <Plugging /> : <>
          <p className="tip">Tip: push the plug in until it clicks. Most cars won't start charging until it locks.</p>
          <section><h2 style={{ marginBottom: 14 }}>Connect this plug to your {b.vehicle.name}</h2><PortCard p={b.port} note={b.station.name} /></section>
          <div className="card soc-pick"><label htmlFor="soc" className="strong">What does your dashboard say the battery is at?</label>
            <output htmlFor="soc">{soc}%</output><input id="soc" type="range" min={0} max={99} value={soc} aria-valuetext={`${soc} percent`} onChange={(e) => setSoc(Number(e.target.value))} />
            <p className="small muted">We use this to show your progress. It doesn't change what you pay.</p></div></>}
        {a.error && <Alert>{a.error.message} {a.error.code === 'CHARGER_NOT_RESPONDING' && <Link className="link" to={`/support?booking=${id}`}>Get help</Link>}</Alert>}
        <Button block busy={a.busy} onClick={() => void a.run(async () => { store(await send<Booking>(`/bookings/${id}/start`, { code, soc })); refreshAll(); nav(`/bookings/${id}/charging`, { replace: true }); }).then((ok) => { if (!ok) refreshAll(); })}>Start charging</Button>
      </div>)}</Loaded>
    </Page>
  );
}

/** A battery that fills as the car does. The number is drawn twice so it stays readable above and below the level. */
export function Charging() {
  const { id } = useParams(), q = useBooking(id, 2000), nav = useNavigate(), a = useAction(), demo = useConfig().data?.demo, now = useNow(5000);
  const [asking, setAsking] = useState(false), back = useBack('/bookings');
  useTitle('Charging');
  const b = q.data, was = useRef(false);
  useEffect(() => {
    if (!b) return;
    if (b.status === 'charging') { was.current = true; return; }
    if (was.current) refreshAll();
    nav(`/bookings/${b.id}`, { replace: true });
  }, [b, nav]);
  if (!b || !b.session) return <Page title="Charging" back="/bookings"><Loaded q={q}>{() => null}</Loaded></Page>;
  const s = b.session, soc = Math.round(s.soc), level = Math.min(100, Math.max(4, s.soc));
  const scooter = VEHICLE_CATALOG.find((v) => v.name === b.vehicle.name)?.connectors.includes('LECCS') ?? false;
  const num = (w: boolean) => <span className={`num${w ? ' w' : ''}`} aria-hidden="true" style={w ? { clipPath: `inset(${100 - level}% 0 0)` } : undefined}><b>{soc}%</b><small>Charged</small></span>;
  return (
    <main className="charge">
      <header className="topbar"><BackButton onClick={back} /><h1 tabIndex={-1}>Charging</h1><span /></header>
      <div className="charge-in">
        <div className="ride"><i /><i /><Ride scooter={scooter} /></div>
        <p className="state"><Zap size={16} fill="currentColor" aria-hidden="true" />{s.powerKw > 0 ? `Charging at ${kw(s.powerKw)}` : 'Waiting for power'}</p>
        <div className="grid"><div className="tag"><Glyph name="carOutline" size={22} /><span>{b.vehicle.name}</span></div><div className="tag"><Glyph name="charger" size={20} /><span>{b.port.label}</span></div>
          <div className="tile tall"><small>Started at {Math.round(s.startSoc)}%</small><div className="bat" role="progressbar" aria-label="Battery" aria-valuenow={soc} aria-valuemin={0} aria-valuemax={100}>
            {num(false)}<div className="liq" style={{ transform: `translateY(${100 - level}%)` }}><svg viewBox="0 0 280 20" aria-hidden="true"><path d="M0 9Q35 0 70 9T140 9T210 9T280 9V20H0Z" /></svg></div>{num(true)}</div></div>
          <dl><div className="tile"><dt>Cost so far</dt><dd>{money(s.costPaise)}</dd></div><div className="tile"><dt>Energy</dt><dd>{kwh(s.energyWh)}</dd></div><div className="tile"><dt>Time</dt><dd>{duration(s.seconds)}</dd></div></dl></div>
        {q.error ? <Alert tone="warn">We've lost connection. Charging carries on, and these figures will catch up.</Alert> : s.stale && <Alert tone="warn">The charger hasn't sent a reading for a few minutes. Check your dashboard. You pay only for energy it reports.</Alert>}
        <Button kind="red" block onClick={() => setAsking(true)}>Stop charging</Button>
        <p className="note">{demo ? 'Test mode runs charging faster than real time.' : `Stops by itself when the battery is full or your slot ends at ${time(b.endAt)}, in ${clock(b.endAt - now)}.`} You've paid {money(b.amountPaise)}, and get back what you don't use.</p>
      </div>
      {asking && b.status === 'charging' && <Sheet title="Stop charging?" onClose={() => setAsking(false)} locked={a.busy}><div className="stack">
        <p>You're at {soc}%. You'll pay {money(s.costPaise)} so far, and the rest goes back to your wallet. You can't restart this booking.</p><FormError error={a.error} />
        <Button kind="red" block busy={a.busy} onClick={() => void a.run(async () => { store(await send<Booking>(`/bookings/${b.id}/stop`)); refreshAll(); })}>Stop charging</Button>
        <Button kind="quiet" block disabled={a.busy} onClick={() => setAsking(false)}>Keep charging</Button></div></Sheet>}
    </main>
  );
}

/** Opened by scanning a sticker with the phone's own camera. */
export function CodeLink() {
  const { code } = useParams(), nav = useNavigate(), [error, setError] = useState<ApiError | null>(null);
  useEffect(() => { void api<{ stationId: number; bookingId: number | null }>(`/codes/${encodeURIComponent(code!)}`)
    .then((r) => nav(r.bookingId ? `/bookings/${r.bookingId}/scan` : `/stations/${r.stationId}`, { replace: true, state: r.bookingId ? { code } : null }))
    .catch((e) => setError(e as ApiError)); }, [code, nav]);
  return <Page title="Charger code" back="/">{error ? <Empty title="That code didn't work"><p>{error.message}</p><Link className="btn" to="/search">Find a station</Link></Empty> : <Loaded q={{ data: undefined, error: null, refetch: () => {}, isFetching: true }}>{() => null}</Loaded>}</Page>;
}
