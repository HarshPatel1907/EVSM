import { useRef, useState } from 'react';
import { ChevronRight, Plus, Printer } from 'lucide-react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { AMENITIES, AMENITY_IDS, CONNECTOR_IDS, PHOTO_MAX_BYTES, type Amenity, type BookingStatus, type Connector, type Port, type Ticket } from '../../shared/domain.ts';
import { ApiError, api, refresh, send, useUser } from '../api.ts';
import { ago, day, kw, kwh, money, phone, plug, range, statusPill } from '../format.ts';
import { Alert, Button, Chips, Empty, Field, FormError, Loaded, Page, Pill, Sheet, fieldError, toast, useAction } from '../ui.tsx';

interface AdminPort extends Port { stationId: number; inService: boolean; code: string; ocppId: string | null; ocppConnector: number; ocppStatus: string | null; ocppError: string | null; ocppKey?: string }
interface AdminStation { id: number; name: string; landmark: string; address: string; city: string; lat: number; lng: number; operator: string; phone: string; openMin: number | null; closeMin: number | null; amenities: Amenity[]; active: boolean; photo: string | null; ports: AdminPort[] }
interface AdminBooking { id: number; ref: string; status: BookingStatus; startAt: number; endAt: number; amountPaise: number; fault: number; userName: string; userPhone: string | null; station: string; port: string }
interface Overview { portsTotal: number; portsOffline: number; portsBusy: number; sessions: number; energyWh: number; revenuePaise: number; bookingsAhead: number; openTickets: number }

const useAdmin = <T,>(path: string, every: number | false = 15_000) => useQuery({ queryKey: ['admin', path], queryFn: () => api<T>(`/admin/${path}`), refetchInterval: every });

export function Admin() {
  if (useUser().role !== 'admin') return <Navigate to="/" replace />;
  return <Routes>
    <Route index element={<Home />} />
    <Route path="stations" element={<Stations />} /><Route path="stations/:id" element={<StationEdit />} />
    <Route path="ports/:id/qr" element={<Qr />} />
    <Route path="bookings" element={<AllBookings />} /><Route path="tickets" element={<Tickets />} />
    <Route path="*" element={<Navigate to="/admin" replace />} />
  </Routes>;
}

function Home() {
  const q = useAdmin<Overview>('overview');
  return <Page title="Operator console" back="/profile" wide><Loaded q={q}>{(o) => <div className="stack-l">
    {o.portsOffline > 0 && <Alert tone="warn">{o.portsOffline} of {o.portsTotal} ports {o.portsOffline === 1 ? 'is' : 'are'} offline. <Link className="link" to="/admin/stations">See stations</Link></Alert>}
    <section className="stack"><h2>Today</h2><dl className="figures"><div><dt>Taken, with GST</dt><dd>{money(o.revenuePaise)}</dd></div><div><dt>Energy sold</dt><dd>{kwh(o.energyWh)}</dd></div><div><dt>Sessions finished</dt><dd>{o.sessions}</dd></div><div><dt>Ports in use now</dt><dd>{o.portsBusy} of {o.portsTotal}</dd></div></dl></section>
    <ul className="list">{([['stations', 'Stations and ports', ''], ['bookings', 'Bookings', `${o.bookingsAhead} ahead`], ['tickets', 'Support messages', o.openTickets ? `${o.openTickets} waiting` : 'None waiting']] as const).map(([to, t, n]) => <li key={to}><Link className="item" to={`/admin/${to}`}><span className="title grow">{t}</span><span className="small muted">{n}</span><ChevronRight size={20} aria-hidden="true" /></Link></li>)}</ul>
  </div>}</Loaded></Page>;
}

function Stations() {
  const q = useAdmin<AdminStation[]>('stations');
  return <Page title="Stations and ports" back="/admin" action={<Link className="icon-btn" to="/admin/stations/new" aria-label="Add a station"><Plus /></Link>}><Loaded q={q}>{(l) => (l.length ? <ul className="list">{l.map((s) => { const off = s.ports.filter((p) => p.status === 'offline').length; return (
    <li key={s.id}><Link className="item" to={`/admin/stations/${s.id}`}><div className="grow"><p className="title">{s.name}</p><p className="small muted">{s.city}, {s.ports.length} port{s.ports.length === 1 ? '' : 's'}</p></div>
      {!s.active ? <Pill tone="">Hidden</Pill> : off ? <Pill tone="bad">{off} offline</Pill> : s.ports.length ? <Pill tone="good">All online</Pill> : <Pill tone="warn">No ports</Pill>}<ChevronRight size={20} aria-hidden="true" /></Link></li>); })}</ul>
    : <Empty title="No stations yet"><Link className="btn" to="/admin/stations/new">Add a station</Link></Empty>)}</Loaded></Page>;
}

const hhmm = (m: number | null) => (m === null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const toMin = (s: string) => (s ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null);

function StationEdit() {
  const { id } = useParams(), q = useAdmin<AdminStation[]>('stations');
  if (id === 'new') return <Page title="Add a station" back="/admin/stations"><StationForm /></Page>;
  return <Page title="Edit station" back="/admin/stations"><Loaded q={q}>{(l) => { const s = l.find((x) => x.id === Number(id)); return s ? <div className="stack-l"><Photo s={s} /><Ports s={s} /><StationForm key={s.id} s={s} /></div> : <Empty title="We can't find that station"><Link className="btn" to="/admin/stations">All stations</Link></Empty>; }}</Loaded></Page>;
}

function StationForm({ s }: { s?: AdminStation }) {
  const nav = useNavigate(), a = useAction();
  const [f, set] = useState({ name: s?.name ?? '', landmark: s?.landmark ?? '', address: s?.address ?? '', city: s?.city ?? '', lat: String(s?.lat ?? ''), lng: String(s?.lng ?? ''), operator: s?.operator ?? '', phone: s?.phone ?? '', amenities: s?.amenities ?? ([] as Amenity[]), active: s?.active ?? true, allDay: s ? s.openMin === null : true, open: hhmm(s?.openMin ?? 360), close: hhmm(s?.closeMin ?? 1320) });
  const t = (k: 'name' | 'landmark' | 'address' | 'city' | 'lat' | 'lng' | 'operator' | 'phone', label: string, p = {}) => <Field label={label} value={f[k]} onChange={(e) => set({ ...f, [k]: e.target.value })} error={fieldError(a.error, k)} {...p} />;
  const FIELDS = ['name', 'landmark', 'address', 'city', 'lat', 'lng', 'operator', 'phone', 'closeMin'];
  return <form className="stack card" noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
    const n = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? null : Number(v));
    const r = await send<AdminStation>(s ? `/admin/stations/${s.id}` : '/admin/stations', { ...f, lat: n(f.lat), lng: n(f.lng), openMin: f.allDay ? null : toMin(f.open), closeMin: f.allDay ? null : toMin(f.close) }, s ? 'PUT' : 'POST');
    refresh('admin', 'stations', 'station'); toast(s ? 'Changes saved' : 'Station added. Now add its ports.'); if (!s) nav(`/admin/stations/${r.id}`, { replace: true }); }); }}>
    <h2>Station details</h2>
    {t('name', 'Name')}{t('address', 'Address')}{t('landmark', 'Landmark (optional)')}{t('city', 'City')}
    <div className="two">{t('lat', 'Latitude', { inputMode: 'decimal' })}{t('lng', 'Longitude', { inputMode: 'decimal' })}</div>
    {t('operator', 'Run by')}{t('phone', 'Phone at the station (optional)', { type: 'tel' })}
    <label className="check"><input type="checkbox" checked={f.allDay} onChange={(e) => set({ ...f, allDay: e.target.checked })} />Open 24 hours</label>
    {!f.allDay && <div className="two"><Field label="Opens" type="time" value={f.open} onChange={(e) => set({ ...f, open: e.target.value })} /><Field label="Closes" type="time" value={f.close} onChange={(e) => set({ ...f, close: e.target.value })} error={fieldError(a.error, 'closeMin')} /></div>}
    <fieldset className="stack-s"><legend className="legend">Amenities</legend><Chips multi label="Amenities" value={f.amenities} onChange={(amenities) => set({ ...f, amenities })} options={AMENITY_IDS.map((x) => ({ id: x, label: AMENITIES[x] }))} /></fieldset>
    <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set({ ...f, active: e.target.checked })} />Show to drivers</label>
    {s?.active && !f.active && <Alert tone="warn">Drivers with bookings here will be told, and can cancel for free.</Alert>}
    <FormError error={a.error} fields={FIELDS} /><Button type="submit" busy={a.busy}>{s ? 'Save changes' : 'Add station'}</Button></form>;
}

/** Phone photos are several megabytes, so they're shrunk here before they're sent. */
async function shrink(file: File): Promise<Blob> {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new ApiError(400, 'NOT_A_PHOTO', "We can't read that file. Choose a JPEG, PNG or WebP photo."); });
  for (const side of [1200, 900, 600]) {
    const k = Math.min(1, side / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.82));
    if (out && out.size < PHOTO_MAX_BYTES) return out;
  }
  throw new ApiError(413, 'TOO_BIG', 'That photo is too large. Choose a smaller one.');
}
function Photo({ s }: { s: AdminStation }) {
  const a = useAction(), pick = useRef<HTMLInputElement>(null);
  const done = (text: string) => { refresh('admin', 'stations', 'station', 'bookings', 'booking'); toast(text); };
  return <section className="stack"><h2>Photo</h2>
    {s.photo ? <div className="photo"><img src={s.photo} alt={`${s.name}, as drivers see it`} /></div> : <p className="muted">Drivers see a small map until you add a photo of the charging bays.</p>}
    <FormError error={a.error} />
    <input ref={pick} type="file" accept="image/*" hidden aria-label="Station photo" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void a.run(async () => { await send(`/admin/stations/${s.id}/photo`, await shrink(file), 'PUT'); done('Photo saved'); }); }} />
    <div className="wrap"><Button kind="quiet short" busy={a.busy} onClick={() => pick.current!.click()}>{s.photo ? 'Change photo' : 'Add a photo'}</Button>
      {s.photo && <Button kind="danger short" disabled={a.busy} onClick={() => void a.run(async () => { await send(`/admin/stations/${s.id}/photo`, {}, 'DELETE'); done('Photo removed'); })}>Remove photo</Button>}</div></section>;
}

function Ports({ s }: { s: AdminStation }) {
  const [edit, setEdit] = useState<AdminPort | 'new' | null>(null), [key, setKey] = useState<{ id: string; key: string } | null>(null);
  return <section className="stack"><div className="between"><h2>Ports</h2><Button kind="quiet short" onClick={() => setEdit('new')}>Add a port</Button></div>
    {s.ports.length ? <ul className="list">{s.ports.map((p) => <li key={p.id} className="item"><div className="grow"><p className="title">{p.label}, {plug(p.connector)}</p><p className="small muted">{kw(p.powerKw)}, {money(p.tariffPaise)}/kWh, code ZS-{p.code}</p>
      {p.ocppId && <p className="small muted">Charger {p.ocppId}: {p.ocppStatus}{p.ocppError && p.ocppError !== 'NoError' ? ` (${p.ocppError})` : ''}</p>}
      <div className="wrap"><button className="link" onClick={() => setEdit(p)} aria-label={`Edit ${p.label}`}>Edit</button><Link className="link" to={`/admin/ports/${p.id}/qr`} state={{ p, station: s.name }} aria-label={`Print the code for ${p.label}`}>Print code</Link></div></div>
      <Pill tone={p.status === 'free' ? 'good' : p.status === 'busy' ? 'live-tone' : 'bad'}>{!p.inService ? 'Out of service' : p.status === 'free' ? 'Free' : p.status === 'busy' ? 'In use' : 'Offline'}</Pill></li>)}</ul> : <p className="muted">Add a port so drivers can book here.</p>}
    {edit && <PortForm sid={s.id} p={edit === 'new' ? undefined : edit} close={(k) => { setEdit(null); if (k) setKey(k); }} />}
    {key && <Sheet title="Set up the charger" onClose={() => setKey(null)}><div className="stack"><p>Enter these in the charger's settings. The key is shown only once.</p><dl className="facts">
      <div><dt>Address</dt><dd><code>{`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ocpp`}</code></dd></div><div><dt>Charger ID</dt><dd><code>{key.id}</code></dd></div><div><dt>Key</dt><dd><code>{key.key}</code></dd></div><div><dt>Version</dt><dd>OCPP 1.6 JSON</dd></div></dl><Button block onClick={() => setKey(null)}>I've saved the key</Button></div></Sheet>}
  </section>;
}

function PortForm({ sid, p, close }: { sid: number; p?: AdminPort; close: (k?: { id: string; key: string }) => void }) {
  const a = useAction(), [f, set] = useState({ label: p?.label ?? '', connector: p?.connector ?? ('CCS2' as Connector), powerKw: String(p?.powerKw ?? ''), rupees: p ? String(p.tariffPaise / 100) : '', inService: p?.inService ?? true, ocppId: p?.ocppId ?? '', ocppConnector: String(p?.ocppConnector ?? 1) });
  const n = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? null : Number(v));
  return <Sheet title={p ? `Edit ${p.label}` : 'Add a port'} onClose={() => close()} locked={a.busy}><form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
    const price = n(f.rupees);
    const r = await send<AdminPort>(p ? `/admin/ports/${p.id}` : `/admin/stations/${sid}/ports`, { label: f.label, connector: f.connector, powerKw: n(f.powerKw), tariffPaise: price === null ? null : Math.round(price * 100), inService: f.inService, ocppId: f.ocppId.trim(), ocppConnector: n(f.ocppConnector) ?? 0 }, p ? 'PUT' : 'POST');
    refresh('admin', 'stations', 'station', 'availability'); toast(p ? 'Changes saved' : 'Port added'); close(r.ocppKey ? { id: r.ocppId!, key: r.ocppKey } : undefined); }); }}>
    <Field label="Label on the port" placeholder="Port 1" value={f.label} onChange={(e) => set({ ...f, label: e.target.value })} error={fieldError(a.error, 'label')} />
    <div className="field"><label htmlFor="pc">Connector</label><select id="pc" className="input" value={f.connector} onChange={(e) => set({ ...f, connector: e.target.value as Connector })}>{CONNECTOR_IDS.map((c) => <option key={c} value={c}>{plug(c)}</option>)}</select>{fieldError(a.error, 'connector') && <p className="error-text">{a.error!.message}</p>}</div>
    <div className="two"><Field label="Power, kW" inputMode="decimal" value={f.powerKw} onChange={(e) => set({ ...f, powerKw: e.target.value })} error={fieldError(a.error, 'powerKw')} />
      <Field label="Price per kWh, with GST" prefix="₹" inputMode="decimal" value={f.rupees} onChange={(e) => set({ ...f, rupees: e.target.value })} error={fieldError(a.error, 'tariffPaise')} /></div>
    <Field label="Charger ID (OCPP)" autoComplete="off" value={f.ocppId} onChange={(e) => set({ ...f, ocppId: e.target.value })} error={fieldError(a.error, 'ocppId')} hint="Links this port to a real charger. Without it, the port only works in test mode." />
    {f.ocppId && <Field label="Connector number on that charger" inputMode="numeric" value={f.ocppConnector} onChange={(e) => set({ ...f, ocppConnector: e.target.value })} error={fieldError(a.error, 'ocppConnector')} />}
    <label className="check"><input type="checkbox" checked={f.inService} onChange={(e) => set({ ...f, inService: e.target.checked })} />In service</label>
    {p?.inService && !f.inService && <Alert tone="warn">Drivers with bookings on this port will be told, and can move or cancel for free.</Alert>}
    <FormError error={a.error} fields={['label', 'connector', 'powerKw', 'tariffPaise', 'ocppId', 'ocppConnector']} /><Button type="submit" block busy={a.busy}>{p ? 'Save changes' : 'Add port'}</Button></form></Sheet>;
}

function Qr() {
  const { id } = useParams(), q = useAdmin<AdminStation[]>('stations', false);
  return <Page title="Charger code" back="/admin/stations"><Loaded q={q}>{(l) => { const s = l.find((x) => x.ports.some((p) => p.id === Number(id))), p = s?.ports.find((x) => x.id === Number(id)); return s && p ? <div className="stack">
    <div className="stack-s card centre"><img className="qr" src={`/api/admin/ports/${p.id}/qr.svg`} alt={`QR code for ${p.label}`} /><h2>ZS-{p.code}</h2><p>{s.name}, {p.label}, {plug(p.connector)}</p></div>
    <p className="small muted no-print">Print this and stick it on the port. Drivers scan it, or type the code, to start charging.</p><div className="no-print"><Button block onClick={() => window.print()}><Printer aria-hidden="true" />Print</Button></div></div> : <Empty title="We can't find that port" />; }}</Loaded></Page>;
}

function AllBookings() {
  const q = useAdmin<AdminBooking[]>('bookings');
  return <Page title="All bookings" back="/admin" wide><Loaded q={q}>{(l) => (l.length ? <div className="table-wrap" tabIndex={0} role="region" aria-label="All bookings"><table><thead><tr><th>Booking</th><th>Driver</th><th>Where</th><th>When</th><th>Status</th><th className="num">Paid</th></tr></thead>
    <tbody>{l.map((b) => { const s = statusPill({ status: b.status, fault: !!b.fault }); return <tr key={b.id}><td>{b.ref}</td><td>{b.userName}<br /><span className="small muted">{b.userPhone && <span style={{ whiteSpace: 'nowrap' }}>{phone(b.userPhone)}</span>}</span></td><td>{b.station}<br /><span className="small muted">{b.port}</span></td><td style={{ whiteSpace: 'nowrap' }}>{day(b.startAt)}<br /><span className="small muted">{range(b.startAt, b.endAt)}</span></td><td><Pill tone={s.tone}>{s.text}</Pill></td><td className="num">{money(b.amountPaise)}</td></tr>; })}</tbody></table></div> : <Empty title="No bookings yet" />)}</Loaded></Page>;
}

function Tickets() {
  const q = useAdmin<Ticket[]>('tickets');
  return <Page title="Support messages" back="/admin"><Loaded q={q}>{(l) => (l.length ? <ul className="list">{l.map((t) => <TicketRow key={t.id} t={t} />)}</ul> : <Empty title="No messages" />)}</Loaded></Page>;
}
function TicketRow({ t }: { t: Ticket }) {
  const a = useAction(), [reply, setReply] = useState('');
  return <li className="stack-s" style={{ padding: '18px 0' }}><div className="between"><h3>{t.subject}</h3><Pill tone={t.status === 'open' ? 'warn' : ''}>{t.status === 'open' ? 'Waiting' : 'Answered'}</Pill></div>
    <p className="small muted">{t.userName}{t.userPhone && `, ${phone(t.userPhone)}`}{t.bookingRef && `, booking ${t.bookingRef}`}, {ago(t.createdAt)}</p><p style={{ whiteSpace: 'pre-wrap' }}>{t.message}</p>
    {t.reply ? <Alert tone="info"><span style={{ whiteSpace: 'pre-wrap' }}>{t.reply}</span></Alert> : <form className="stack-s" noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await send(`/admin/tickets/${t.id}/reply`, { reply }); refresh('admin'); toast('Reply sent'); }); }}>
      <div className="field"><label htmlFor={`r${t.id}`}>Your reply</label><textarea id={`r${t.id}`} className="input" maxLength={2000} value={reply} onChange={(e) => setReply(e.target.value)} /></div><FormError error={a.error} /><Button type="submit" kind="short" busy={a.busy} disabled={!reply.trim()}>Send reply</Button></form>}</li>;
}
