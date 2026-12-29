import { Suspense, lazy, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Bell, ChevronRight, Heart, List, LocateFixed, Map as MapIcon, Navigation, Phone, QrCode, Search as SearchIcon, SlidersHorizontal, Star, X, Zap,
  Accessibility, Coffee, ShieldCheck, ShoppingBag, SquareParking, Toilet, Warehouse, Wifi } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { AMENITIES, AMENITY_IDS, CONNECTOR_IDS, type Amenity, type Booking, type Connector, type Port, type StationDetail, type Vehicle } from '../../shared/domain.ts';
import { queryClient, refresh, send, useBookings, useUser, useStation, useStations, useVehicles } from '../api.ts';
import { ago, day, directions, hours, km, kw, money, plug, time } from '../format.ts';
import { Plug } from '../icons.tsx';
import { DEFAULT_CENTRE, locate, usePosition } from '../location.ts';
import { Alert, Button, Chips, Empty, Loaded, Page, Pill, Rating, STATUS, Sheet, Skeleton, StationRow, toast, useAction } from '../ui.tsx';

const StationMap = lazy(() => import('../Map.tsx'));
const MapBox = (p: React.ComponentProps<typeof StationMap>) => <Suspense fallback={<div className="map" />}><StationMap {...p} /></Suspense>;

const AMENITY_ICON: Record<Amenity, typeof Wifi> = {
  parking: SquareParking, cafe: Coffee, restroom: Toilet, wifi: Wifi, shopping: ShoppingBag, security: ShieldCheck, covered: Warehouse, accessible: Accessibility,
};

/** The thing the driver most likely opened the app for. */
function NowBar({ b }: { b: Booking }) {
  const text = b.status === 'charging' ? 'Charging now' : b.can.scan ? 'Your slot is ready' : `Charging ${day(b.startAt).toLowerCase()} at ${time(b.startAt)}`;
  return (
    <Link className="now" to={b.status === 'charging' ? `/bookings/${b.id}/charging` : b.can.scan ? `/bookings/${b.id}/scan` : `/bookings/${b.id}`}>
      {b.can.scan ? <QrCode aria-hidden="true" color="var(--lime)" /> : <Zap aria-hidden="true" color="var(--lime)" />}
      <div className="grow"><strong>{text}</strong><span>{b.can.scan ? `Scan the code on ${b.port.label}, ${b.station.name}` : `${b.station.name}, ${b.port.label}`}</span></div>
      <ChevronRight aria-hidden="true" />
    </Link>
  );
}

function LocationPrompt() {
  const p = usePosition();
  if (p.status === 'on') return null;
  if (p.status === 'denied') return <p className="small muted">Location is off, so distances are hidden. You can allow it in your browser's settings for this site.</p>;
  return (
    <div className="between"><p className="small">{p.status === 'failed' ? "We couldn't find your location." : 'Turn on location to sort by distance.'}</p>
      <Button kind="quiet short" busy={p.status === 'asking'} onClick={locate}>{p.status === 'failed' ? 'Try again' : 'Use my location'}</Button></div>
  );
}

export function Home() {
  const me = useUser(), pos = usePosition(), vehicles = useVehicles(), active = useBookings('active'), nav = useNavigate();
  const car = vehicles.data?.find((v) => v.isDefault);
  const [fits, setFits] = useState(true), [free, setFree] = useState(false), [sel, setSel] = useState<number | null>(null);
  const qs = new URLSearchParams(pos.query);
  if (car && fits) qs.set('connectors', car.connectors.join(','));
  if (free) qs.set('available', '1');
  const q = useStations(qs.toString());
  const now = active.data?.find((b) => b.status === 'charging') ?? active.data?.[0];
  const chosen = q.data?.find((s) => s.id === sel);
  return (
    <Page root title={`Welcome back, ${me.name.split(' ')[0]}`} wide action={
      <Link to="/notifications" className="icon-btn" aria-label={me.unread ? `Notifications, ${me.unread} unread` : 'Notifications'}><Bell />{me.unread > 0 && <span className="dot" aria-hidden="true">{me.unread > 9 ? '9+' : me.unread}</span>}</Link>}>
      <div className="split">
        <div className="home-map">
          <MapBox stations={q.data ?? []} me={pos.at} centre={pos.at ?? DEFAULT_CENTRE} selected={sel} onSelect={setSel} />
          {chosen ? <div className="map-card"><StationRow s={chosen} /><button className="icon-btn" aria-label="Close" onClick={() => setSel(null)}><X size={20} /></button></div>
            : <div className="map-actions"><button className="icon-btn" aria-label="Use my location" onClick={locate}><LocateFixed /></button></div>}
        </div>
        <div className="stack" style={{ paddingTop: 18 }}>
          {now && <NowBar b={now} />}
          <button className="searchbar" onClick={() => nav('/search')}><SearchIcon size={20} aria-hidden="true" />Search for a station or area</button>
          {vehicles.data?.length === 0 && <Alert tone="info">Add your vehicle to see which chargers fit. <Link className="link" to="/vehicles/new" state={{ next: '/' }}>Add a vehicle</Link></Alert>}
          <div className="chips-scroll">
            {car && <button className="chip" aria-pressed={fits} onClick={() => setFits(!fits)}>Fits {car.name}</button>}
            <button className="chip" aria-pressed={free} onClick={() => setFree(!free)}>Free now</button>
          </div>
          <LocationPrompt />
          <section aria-labelledby="near">
            <h2 id="near">{pos.at ? 'Stations near you' : 'Stations'}</h2>
            <Loaded q={q} skeleton={<Skeleton rows={3} h={96} />}>{(list) => (list.length
              ? <ul className="list">{list.map((s) => <li key={s.id}><StationRow s={s} /></li>)}</ul>
              : <Empty title="No stations match"><p>{free ? 'Nothing is free right now. You can still book a later slot.' : 'No station here fits your vehicle yet.'}</p>
                <Button onClick={() => { setFree(false); if (!free) setFits(false); }}>{free ? 'Show busy stations too' : 'Show all stations'}</Button></Empty>)}</Loaded>
          </section>
        </div>
      </div>
    </Page>
  );
}

const SORTS = [{ id: 'distance', label: 'Nearest' }, { id: 'price', label: 'Cheapest' }, { id: 'power', label: 'Fastest' }, { id: 'rating', label: 'Best rated' }] as const;
const RADII = [2, 5, 10, 25];
const POWERS = [{ id: 0, label: 'Any' }, { id: 22, label: '22 kW and up' }, { id: 50, label: '50 kW and up' }, { id: 100, label: '100 kW and up' }];

export function Search() {
  const me = useUser(), pos = usePosition();
  // Filters live in the address, so Back from a station returns to the same results.
  const [p, setP] = useSearchParams();
  const [text, setText] = useState(p.get('q') ?? ''), [open, setOpen] = useState(false), [map, setMap] = useState(false), [sel, setSel] = useState<number | null>(null);
  const typed = useDeferredValue(text);
  const connectors = (p.get('connectors') ?? (p.has('f') ? '' : me.prefConnector ?? '')).split(',').filter(Boolean) as Connector[];
  const amenities = (p.get('amenities') ?? '').split(',').filter(Boolean) as Amenity[];
  const maxKm = Number(p.get('maxKm') ?? 0), minKw = Number(p.get('minKw') ?? 0), free = p.get('available') === '1', sort = p.get('sort') ?? 'distance';
  const update = (o: Record<string, string>) => setP((old) => {
    const n = new URLSearchParams(old);
    n.set('f', '1');
    if (!old.has('f')) n.set('connectors', connectors.join(','));
    for (const [k, v] of Object.entries(o)) if (v) n.set(k, v); else n.delete(k);
    return n;
  }, { replace: true });
  useEffect(() => { const t = setTimeout(() => { if ((p.get('q') ?? '') !== text) update({ q: text }); }, 400); return () => clearTimeout(t); });

  const qs = new URLSearchParams(pos.query);
  if (typed.trim()) qs.set('q', typed.trim());
  if (connectors.length) qs.set('connectors', connectors.join(','));
  if (amenities.length) qs.set('amenities', amenities.join(','));
  if (maxKm && pos.at) qs.set('maxKm', String(maxKm));
  if (minKw) qs.set('minKw', String(minKw));
  if (free) qs.set('available', '1');
  qs.set('sort', sort);
  const q = useStations(qs.toString());
  const count = connectors.length + amenities.length + (maxKm && pos.at ? 1 : 0) + (minKw ? 1 : 0) + (free ? 1 : 0);
  const clear = () => { setP({ f: '1', ...(text ? { q: text } : {}) }, { replace: true }); };
  const chosen = q.data?.find((s) => s.id === sel);

  return (
    <Page root title="Search" wide action={<button className="icon-btn" onClick={() => setMap(!map)} aria-label={map ? 'Show as a list' : 'Show on a map'}>{map ? <List /> : <MapIcon />}</button>}>
      <div className="stack">
        <div className="searchbar"><SearchIcon size={20} aria-hidden="true" />
          <input type="search" aria-label="Search for a station or area" placeholder="Search for a station or area" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search" /></div>
        <div className="chips-scroll">
          <button className="chip" aria-pressed={count > 0} onClick={() => setOpen(true)}><SlidersHorizontal size={18} aria-hidden="true" />{count ? `Filters (${count})` : 'Filters'}</button>
          {SORTS.map((s) => <button key={s.id} className="chip" aria-pressed={sort === s.id} onClick={() => update({ sort: s.id })}>{s.label}</button>)}
        </div>
        {sort === 'distance' && <LocationPrompt />}
        <p className="sr" role="status">{q.data ? `${q.data.length} stations found` : ''}</p>
        {map && <div className="search-map"><MapBox stations={q.data ?? []} me={pos.at} centre={pos.at ?? DEFAULT_CENTRE} selected={sel} onSelect={setSel} />
          {chosen && <div className="map-card"><StationRow s={chosen} /><button className="icon-btn" aria-label="Close" onClick={() => setSel(null)}><X size={20} /></button></div>}</div>}
        <Loaded q={q} skeleton={<Skeleton rows={4} h={96} />}>{(list) => (list.length
          ? <ul className="list">{list.map((s) => <li key={s.id}><StationRow s={s} /></li>)}</ul>
          : <Empty title="No stations found"><p>{maxKm && pos.at ? 'Try widening your search radius.' : text ? `Nothing matches "${text}"${count ? ' with these filters' : ''}.` : 'Nothing matches these filters.'}</p>
            {count > 0 ? <Button onClick={clear}>Clear filters</Button> : text && <Button onClick={() => setText('')}>Clear search</Button>}</Empty>)}</Loaded>
      </div>
      {open && <Sheet title="Filters" onClose={() => setOpen(false)}>
        <div className="stack-l">
          <label className="check"><input type="checkbox" checked={free} onChange={(e) => update({ available: e.target.checked ? '1' : '' })} />Free right now</label>
          <fieldset className="stack-s"><legend className="legend">Connector</legend>
            <Chips multi label="Connector" value={connectors} onChange={(v) => update({ connectors: v.join(',') })} options={CONNECTOR_IDS.map((c) => ({ id: c, label: <><Plug type={c} size={24} />{plug(c)}</> }))} /></fieldset>
          <fieldset className="stack-s"><legend className="legend">Distance</legend>
            {pos.at ? <Chips label="Distance" value={[maxKm]} onChange={([v]) => update({ maxKm: v ? String(v) : '' })} options={[{ id: 0, label: 'Any' }, ...RADII.map((r) => ({ id: r, label: `Within ${r} km` }))]} />
              : <p className="small muted">Turn on location to filter by distance.</p>}</fieldset>
          <fieldset className="stack-s"><legend className="legend">Charging speed</legend>
            <Chips label="Charging speed" value={[minKw]} onChange={([v]) => update({ minKw: v ? String(v) : '' })} options={POWERS} /></fieldset>
          <fieldset className="stack-s"><legend className="legend">Amenities</legend>
            <Chips multi label="Amenities" value={amenities} onChange={(v) => update({ amenities: v.join(',') })} options={AMENITY_IDS.map((x) => ({ id: x, label: AMENITIES[x] }))} /></fieldset>
        </div>
        <div className="sheet-foot"><Button kind="quiet" onClick={clear} disabled={!count}>Clear</Button><Button onClick={() => setOpen(false)}>{q.data ? `Show ${q.data.length}` : 'Show'} stations</Button></div>
      </Sheet>}
    </Page>
  );
}

const PORT_STATUS: Record<Port['status'], { text: string; tone: string }> = { free: { text: 'Free now', tone: 'good' }, busy: { text: 'In use', tone: 'bad' }, offline: { text: 'Offline', tone: '' } };

export function Station() {
  const { id } = useParams(), pos = usePosition(), q = useStation(id!, pos.query), vehicles = useVehicles();
  return <Loaded q={q} skeleton={<Page title="Station" back="/"><Skeleton /></Page>}>{(s) => <StationBody s={s} car={vehicles.data?.find((v) => v.isDefault)} />}</Loaded>;
}
function StationBody({ s, car }: { s: StationDetail; car?: Vehicle }) {
  const nav = useNavigate(), a = useAction(), st = STATUS[s.status];
  const fits = useMemo(() => new Set(s.ports.filter((p) => !car || car.connectors.includes(p.connector)).map((p) => p.id)), [s, car]);
  const save = () => void a.run(async () => {
    await send(`/stations/${s.id}/favourite`, {}, s.favourite ? 'DELETE' : 'PUT');
    queryClient.setQueriesData<StationDetail>({ queryKey: ['station', String(s.id)] }, (o) => o && { ...o, favourite: !s.favourite });
    refresh('stations');
    toast(s.favourite ? 'Removed from saved stations' : 'Saved');
  }).then((ok) => { if (!ok) toast("That didn't save. Try again."); });
  const bookable = s.ports.some((p) => fits.has(p.id));
  return (
    <Page title={s.name} back="/" action={<button className="icon-btn" aria-pressed={s.favourite} aria-label={s.favourite ? 'Remove from saved stations' : 'Save this station'} onClick={save}><Heart fill={s.favourite ? 'var(--electric)' : 'none'} /></button>}>
      <div className="stack-l">
        <div className="stack">
          <div className="row"><Pill tone={st.tone}>{st.text}</Pill><Rating s={s} />{s.distanceKm !== null && <span className="strong small">{km(s.distanceKm)} away</span>}</div>
          <div><p>{s.address}</p>{s.landmark && <p className="muted small">{s.landmark}</p>}<p className="muted small">{hours(s)}. Run by {s.operator}.</p></div>
          <div className="wrap"><a className="btn quiet short" href={directions(s)} target="_blank" rel="noreferrer"><Navigation size={18} aria-hidden="true" />Directions</a>
            {s.phone && <a className="btn quiet short" href={`tel:${s.phone}`}><Phone size={18} aria-hidden="true" />Call</a>}</div>
        </div>
        <section>
          <h2>Ports</h2>
          {s.ports.length ? <ul className="list">{s.ports.map((p) => <li key={p.id}>
            <button className="item" disabled={!fits.has(p.id) || p.status === 'offline'} onClick={() => nav(`/stations/${s.id}/book?port=${p.id}`)}>
              <Plug type={p.connector} size={40} /><div className="grow"><p className="title">{p.label}, {plug(p.connector)}</p>
                <p className="small muted">{kw(p.powerKw)}, {money(p.tariffPaise)}/kWh{!fits.has(p.id) && `. Doesn't fit your ${car!.name}`}</p></div>
              <Pill tone={PORT_STATUS[p.status].tone}>{PORT_STATUS[p.status].text}</Pill>
            </button></li>)}</ul> : <p className="muted">No ports are listed here yet.</p>}
        </section>
        {s.amenities.length > 0 && <section className="stack-s"><h2>Amenities</h2>
          <ul className="two" style={{ gap: '10px 14px' }}>{s.amenities.map((x) => { const I = AMENITY_ICON[x]; return <li key={x} className="row" style={{ gap: 10 }}><I size={20} aria-hidden="true" />{AMENITIES[x]}</li>; })}</ul></section>}
        <section><h2>Reviews</h2>
          {s.reviews.length ? <ul className="list">{s.reviews.map((r) => <li key={r.id} style={{ padding: '14px 0' }}>
            <div className="between"><span className="strong">{r.name}</span><span className="small muted">{ago(r.createdAt)}</span></div>
            <span className="rate small"><Star size={14} aria-hidden="true" /><span className="sr">Rated </span>{r.rating}<span className="sr"> out of 5</span></span>
            {r.comment && <p>{r.comment}</p>}</li>)}</ul> : <p className="muted" style={{ marginTop: 8 }}>No reviews yet. You can leave one after charging here.</p>}
        </section>
      </div>
      <div className="dock"><Button block disabled={!bookable} onClick={() => nav(`/stations/${s.id}/book`)}>{bookable ? 'Book a slot' : `No port fits your ${car?.name ?? 'vehicle'}`}</Button></div>
    </Page>
  );
}

export function Saved() {
  const pos = usePosition(), q = useStations(`${pos.query}&saved=1`);
  return <Page title="Saved stations" back="/profile"><Loaded q={q}>{(l) => (l.length ? <ul className="list">{l.map((s) => <li key={s.id}><StationRow s={s} /></li>)}</ul>
    : <Empty title="No saved stations"><p>Tap the heart on a station to keep it here.</p><Link className="btn" to="/search">Find a station</Link></Empty>)}</Loaded></Page>;
}
