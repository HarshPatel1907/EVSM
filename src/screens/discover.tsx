import { Suspense, lazy, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Accessibility, Coffee, List, Map as MapIcon, Phone, ShieldCheck, ShoppingBag, SquareParking, Toilet, Warehouse, Wifi, X } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { AMENITIES, AMENITY_IDS, CONNECTOR_IDS, type Amenity, type Connector, type StationDetail, type Vehicle } from '../../shared/domain.ts';
import { queryClient, refresh, send, useBookings, useUser, useStation, useStations, useVehicles } from '../api.ts';
import { ago, directions, hours, km, money, plug } from '../format.ts';
import { Glyph } from '../icons.tsx';
import { DEFAULT_CENTRE, locate, pickCity, usePosition } from '../location.ts';
import { recents } from '../recents.ts';
import { Alert, Away, Button, Chips, Empty, Loaded, Page, Pill, PortCard, STATUS, Sheet, Skeleton, StationRow, toast, useAction, useTitle } from '../ui.tsx';

const StationMap = lazy(() => import('../Map.tsx')), Spot = lazy(() => import('../Map.tsx').then((m) => ({ default: m.Spot })));
const MapBox = (p: React.ComponentProps<typeof StationMap>) => <Suspense fallback={<div className="map" />}><StationMap {...p} /></Suspense>;
export const MapStrip = ({ at }: { at: { lat: number; lng: number } }) => <div className="map-strip" inert><Suspense fallback={null}><Spot at={at} /></Suspense></div>;

const AMENITY_ICON: Record<Amenity, typeof Wifi> = {
  parking: SquareParking, cafe: Coffee, restroom: Toilet, wifi: Wifi, shopping: ShoppingBag, security: ShieldCheck, covered: Warehouse, accessible: Accessibility,
};

function LocationSheet({ onClose }: { onClose: () => void }) {
  const p = usePosition(), asked = useRef(false);
  useEffect(() => { if (asked.current && p.status === 'on') onClose(); }, [p.status, onClose]);
  return (
    <Sheet title="Your location" onClose={onClose}><div className="stack">
      <div className="opts" role="radiogroup" aria-label="Your location">
        <button role="radio" aria-checked={p.status === 'on'} disabled={p.status === 'asking'} onClick={() => { asked.current = true; if (p.status === 'on') onClose(); else locate(); }}><Glyph name="locate" /><span className="grow"><b>Current location</b><span className="small muted">{p.status === 'asking' ? 'Finding you…' : 'Uses this device'}</span></span><i /></button>
        <button role="radio" aria-checked={p.status === 'city'} onClick={() => { pickCity(); onClose(); }}><Glyph name="pin" /><span className="grow"><b>Ahmedabad centre</b><span className="small muted">Measure distances from the middle of the city</span></span><i /></button>
      </div>
      {p.status === 'denied' && <Alert tone="warn">Location is blocked for this site. You can allow it in your browser's settings.</Alert>}
      {p.status === 'failed' && <Alert tone="warn">We couldn't find your location. Try again, or use the city centre.</Alert>}
    </div></Sheet>
  );
}

/** The list over the map. Drag it, flick it, scroll it or use its button; a keyboard user who tabs into the list opens it. */
function useList() {
  const [open, setOpen] = useState(false), ref = useRef<HTMLElement>(null), list = useRef<HTMLDivElement>(null), moved = useRef(false), restAt = useRef(0);
  useEffect(() => { if (!open) list.current?.scrollTo({ top: 0 }); }, [open]);
  const onPointerDown = (e: React.PointerEvent) => {
    const el = ref.current!;
    if (getComputedStyle(el).position !== 'absolute' || e.button || (open && !(e.target as HTMLElement).closest('.grip'))) return;
    const from = new DOMMatrix(getComputedStyle(el).transform).m42, y0 = e.clientY, id = e.pointerId;
    let last = y0, at = e.timeStamp, v = 0, d = 0;
    if (!open) restAt.current = from;
    const max = restAt.current || el.offsetHeight - 300;
    moved.current = false;
    const move = (m: PointerEvent) => {
      if (m.pointerId !== id) return;
      d = m.clientY - y0;
      if (!moved.current && Math.abs(d) < 6) return;
      moved.current = true;
      v = (m.clientY - last) / Math.max(1, m.timeStamp - at); last = m.clientY; at = m.timeStamp;
      el.style.transition = 'none';
      el.style.transform = `translateY(${Math.min(Math.max(0, from + d), max)}px)`;
    };
    const up = (m: PointerEvent) => {
      if (m.pointerId !== id) return;
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      el.style.transition = ''; el.style.transform = '';
      if (!moved.current) return;
      setOpen(Math.abs(v) > 0.35 ? v < 0 : Math.abs(d) > 70 ? d < 0 : open);
      setTimeout(() => { moved.current = false; });
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  };
  return {
    open, setOpen, list,
    props: {
      ref, onPointerDown, onDragStart: (e: React.DragEvent) => e.preventDefault(),
      onWheel: (e: React.WheelEvent) => { if (!open && e.deltaY > 4) setOpen(true); else if (open && e.deltaY < -12 && (list.current?.scrollTop ?? 0) <= 0) setOpen(false); },
      // A drag that ends on a card must not open it.
      onClickCapture: (e: React.MouseEvent) => { if (moved.current) { e.preventDefault(); e.stopPropagation(); } },
      onFocus: (e: React.FocusEvent) => { if (list.current?.contains(e.target) && e.target.matches(':focus-visible')) setOpen(true); },
    },
  };
}

export function Home() {
  const me = useUser(), pos = usePosition(), vehicles = useVehicles(), nav = useNavigate(), list = useList(), live = !!useBookings('active').data?.length;
  const car = vehicles.data?.find((v) => v.isDefault);
  const [on, setOn] = useState({ fits: true, free: false, fast: false, saved: false }), [sel, setSel] = useState<number | null>(null), [where, setWhere] = useState(false);
  const qs = new URLSearchParams(pos.query);
  if (car && on.fits) qs.set('connectors', car.connectors.join(','));
  if (on.free) qs.set('available', '1');
  if (on.fast) qs.set('minKw', '50');
  if (on.saved) qs.set('saved', '1');
  const q = useStations(qs.toString());
  useTitle('Zapstation');
  const chip = (k: keyof typeof on, label: string) => <button className="chip" aria-pressed={on[k]} onClick={() => { setOn({ ...on, [k]: !on[k] }); setSel(null); }}>{label}</button>;
  const pick = (id: number | null) => { setSel(id); if (id) list.setOpen(false); };
  const extra = on.free || on.fast || on.saved;
  return (
    <main className={`home${list.open ? ' open' : ''}`}>
      <h1 className="sr" tabIndex={-1}>Home</h1>
      <div className="home-top">
        <div className="between">
          <button className="where" onClick={() => setWhere(true)}><Glyph name="pin" size={24} /><span><small>Your location</small><b>{pos.label}<Glyph name="down" size={20} /></b></span></button>
          <Link to="/notifications" className="icon-btn" aria-label={me.unread ? `Notifications, ${me.unread} unread` : 'Notifications'}><Glyph name="bell" size={34} />{me.unread > 0 && <span className="dot" aria-hidden="true">{me.unread > 9 ? '9+' : me.unread}</span>}</Link>
        </div>
        <div className="find"><button onClick={() => nav('/search', { state: { focus: true } })}><Glyph name="search" size={26} />Search</button>
          <button className="icon-btn" aria-label="Filters" onClick={() => nav('/search', { state: { filters: true } })}><Glyph name="filter" size={26} /></button></div>
        <div className="chips-scroll" role="group" aria-label="Quick filters">{car && chip('fits', `Fits ${car.name}`)}{chip('free', 'Available now')}{chip('fast', 'Fast charging')}{chip('saved', 'Saved')}</div>
      </div>
      <section className="near" aria-labelledby="near" {...list.props}>
        <div className="grip"><button className="handle" aria-label={list.open ? 'Show the map' : 'Show all stations'} aria-expanded={list.open} onClick={() => list.setOpen(!list.open)} />
          <h2 id="near">{pos.at ? 'Nearest stations' : 'Stations'}</h2><p className="legend-dots" aria-hidden="true"><i className="g" />Available<i />Busy</p></div>
        <div className="scroll" ref={list.list}><div className="cards">
          {vehicles.data?.length === 0 && <Alert tone="info">Add your car to see which chargers fit. <Link className="link" to="/vehicles/new" state={{ next: '/' }}>Add a car</Link></Alert>}
          <Loaded q={q} skeleton={<Skeleton rows={3} h={140} />}>{(all) => (all.length
            ? <ul className="cards">{[...all].sort((a, b) => Number(b.id === sel) - Number(a.id === sel)).map((s) => <li key={s.id}><StationRow s={s} on={s.id === sel} /></li>)}</ul>
            : <Empty icon="search" title={on.saved ? 'No saved stations here' : 'No stations match'}><p>{on.saved ? 'Tap the heart on a station to keep it.' : on.free ? 'Nothing is free right now. You can still book a later slot.' : 'No station here fits your car yet.'}</p>
              <Button kind="short" onClick={() => setOn({ free: false, fast: false, saved: false, fits: extra ? on.fits : false })}>{extra ? 'Clear filters' : 'Show all stations'}</Button></Empty>)}</Loaded>
        </div></div>
      </section>
      <div className="home-map"><MapBox covered={live ? 402 : 326} stations={q.data ?? []} me={pos.me} centre={pos.at ?? DEFAULT_CENTRE} selected={sel} onSelect={pick} /></div>
      {where && <LocationSheet onClose={() => setWhere(false)} />}
    </main>
  );
}

const SORTS = [{ id: 'distance', label: 'Nearest' }, { id: 'price', label: 'Cheapest' }, { id: 'power', label: 'Fastest' }, { id: 'rating', label: 'Best rated' }] as const;
const RADII = [2, 5, 10, 25];
const POWERS = [{ id: 0, label: 'Any' }, { id: 22, label: '22 kW and up' }, { id: 50, label: '50 kW and up' }, { id: 100, label: '100 kW and up' }];

export function Search() {
  const me = useUser(), pos = usePosition(), came = useLocation().state as { filters?: boolean; focus?: boolean } | null, past = recents.use();
  // Filters live in the address, so Back from a station returns to the same results.
  const [p, setP] = useSearchParams();
  const [text, setText] = useState(p.get('q') ?? ''), [open, setOpen] = useState(!!came?.filters), [map, setMap] = useState(false), [sel, setSel] = useState<number | null>(null), [where, setWhere] = useState(false);
  const typed = useDeferredValue(text), find = typed.trim();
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
  if (find) qs.set('q', find);
  if (connectors.length) qs.set('connectors', connectors.join(','));
  if (amenities.length) qs.set('amenities', amenities.join(','));
  if (maxKm && pos.at) qs.set('maxKm', String(maxKm));
  if (minKw) qs.set('minKw', String(minKw));
  if (free) qs.set('available', '1');
  qs.set('sort', sort);
  const q = useStations(qs.toString());
  const count = connectors.length + amenities.length + (maxKm && pos.at ? 1 : 0) + (minKw ? 1 : 0) + (free ? 1 : 0);
  const clear = () => { setP({ f: '1', ...(text ? { q: text } : {}) }, { replace: true }); };
  const chosen = q.data?.find((s) => s.id === sel), n = q.data?.length ?? 0, found = `${n} ${n === 1 ? 'station' : 'stations'} found`;
  const remember = () => { if (find) recents.add(find); };

  return (
    <Page root title="Search" wide>
      <div className="stack" style={{ paddingTop: 14 }}>
        <form className="find line" role="search" onSubmit={(e) => { e.preventDefault(); remember(); (document.activeElement as HTMLElement).blur(); }}><label><Glyph name="search" size={26} />
          <input type="search" autoFocus={!!came?.focus} aria-label="Search for a station or area" placeholder="Search" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search" /></label>
          {text && <button type="button" className="icon-btn" aria-label="Clear search" onClick={() => setText('')}><Glyph name="cancel" /></button>}
          <button type="button" className="icon-btn" aria-label={count ? `Filters (${count})` : 'Filters'} onClick={() => setOpen(true)}><Glyph name="filter" size={26} />{count > 0 && <span className="dot blue" aria-hidden="true">{count}</span>}</button></form>
        {!text && past.length > 0 && <section aria-label="Recent searches"><ul className="list recents">{past.map((r) => <li key={r}><button onClick={() => setText(r)}><Glyph name="history" size={18} />{r}</button>
          <button className="icon-btn" aria-label={`Remove ${r}`} onClick={() => recents.remove(r)}><Glyph name="cancel" /></button></li>)}</ul></section>}
        <div className="chips-scroll" role="group" aria-label="Sort by" style={{ marginBlock: -4 }}>{SORTS.map((s) => <button key={s.id} className="chip" aria-pressed={sort === s.id} onClick={() => update({ sort: s.id })}>{s.label}</button>)}</div>
        <div className="between"><h2>{find || count ? found : sort === 'distance' && pos.at ? 'Nearest stations' : 'All stations'}</h2>
          <button className="icon-btn" onClick={() => setMap(!map)} aria-label={map ? 'Show as a list' : 'Show on a map'}>{map ? <List /> : <MapIcon />}</button></div>
        {sort === 'distance' && !pos.at && <button className="link" style={{ marginTop: -14, justifySelf: 'start' }} onClick={() => setWhere(true)}>{pos.status === 'asking' ? 'Finding you…' : 'Set your location to sort by distance'}</button>}
        <p className="sr" role="status">{q.data ? found : ''}</p>
        {map && <div className="search-map"><MapBox stations={q.data ?? []} me={pos.me} centre={pos.at ?? DEFAULT_CENTRE} selected={sel} onSelect={setSel} />
          {chosen && <div className="map-card"><StationRow s={chosen} /><button className="icon-btn" aria-label="Close" onClick={() => setSel(null)}><X size={20} /></button></div>}</div>}
        <Loaded q={q} skeleton={<Skeleton rows={4} h={140} />}>{(list) => (list.length
          ? <ul className="cards">{list.map((s) => <li key={s.id}><StationRow s={s} find={find} onOpen={remember} /></li>)}</ul>
          : <Empty icon="search" title="No stations found"><p>{maxKm && pos.at ? 'Try widening your search radius.' : text ? `Nothing matches "${text}"${count ? ' with these filters' : ''}.` : 'Nothing matches these filters.'}</p>
            {count > 0 && <Button kind="short" onClick={clear}>Clear filters</Button>}</Empty>)}</Loaded>
      </div>
      {open && <Sheet full title="Filters" onClose={() => setOpen(false)} action={<button className="link" onClick={clear} disabled={!count}>Reset</button>}>
        <div className="loc"><Glyph name="locate" /><span className="grow"><span className="small muted">Your location</span><br /><span className="strong">{pos.at ? pos.label : 'Not set'}</span></span><button className="link" onClick={() => setWhere(true)}>Change</button></div>
        <div className="stack-l">
          <fieldset><legend className="legend">Distance</legend>
            {pos.at ? <Chips label="Distance" value={[maxKm]} onChange={([v]) => update({ maxKm: v ? String(v) : '' })} options={[...RADII.map((r) => ({ id: r, label: `Up to ${r} km` })), { id: 0, label: 'Any' }]} />
              : <p className="small muted">Set your location to filter by distance.</p>}</fieldset>
          <fieldset><legend className="legend">Charger type</legend>
            <Chips multi label="Charger type" value={connectors} onChange={(v) => update({ connectors: v.join(',') })} options={CONNECTOR_IDS.map((c) => ({ id: c, label: plug(c) }))} /></fieldset>
          <fieldset><legend className="legend">Charging speed</legend>
            <Chips label="Charging speed" value={[minKw]} onChange={([v]) => update({ minKw: v ? String(v) : '' })} options={POWERS} /></fieldset>
          <fieldset><legend className="legend">Amenities</legend>
            <Chips multi label="Amenities" value={amenities} onChange={(v) => update({ amenities: v.join(',') })} options={AMENITY_IDS.map((x) => ({ id: x, label: AMENITIES[x] }))} /></fieldset>
          <label className="check"><input type="checkbox" className="toggle" role="switch" checked={free} onChange={(e) => update({ available: e.target.checked ? '1' : '' })} />Only show stations free right now</label>
        </div>
        <div className="sheet-foot"><p className="strong" aria-live="polite">{q.data ? found : ''}</p><Button block onClick={() => setOpen(false)}>Show stations</Button></div>
      </Sheet>}
      {where && <LocationSheet onClose={() => setWhere(false)} />}
    </Page>
  );
}

export function Station() {
  const { id } = useParams(), pos = usePosition(), q = useStation(id!, pos.query), vehicles = useVehicles();
  // Until there is a station, its page still needs a title and a way back.
  return q.data ? <StationBody s={q.data} car={vehicles.data?.find((v) => v.isDefault)} /> : <Page title="Station" back="/"><Loaded q={q}>{() => null}</Loaded></Page>;
}
const Stars = ({ n }: { n: number }) => <span className="stars-row"><span className="sr">Rated {n} out of 5</span>{[1, 2, 3, 4, 5].map((i) => <Glyph key={i} name="star" size={15} className={i <= n ? 'on' : ''} />)}</span>;
function StationBody({ s, car }: { s: StationDetail; car?: Vehicle }) {
  const nav = useNavigate(), a = useAction(), st = STATUS[s.status], [all, setAll] = useState(false);
  const fits = useMemo(() => new Set(s.ports.filter((p) => !car || car.connectors.includes(p.connector)).map((p) => p.id)), [s, car]);
  const usable = s.ports.filter((p) => fits.has(p.id) && p.status !== 'offline');
  const [picked, setPicked] = useState<number | null>(null);
  const port = usable.find((p) => p.id === picked) ?? usable.find((p) => p.status === 'free') ?? usable[0];
  const save = () => void a.run(async () => {
    await send(`/stations/${s.id}/favourite`, {}, s.favourite ? 'DELETE' : 'PUT');
    queryClient.setQueriesData<StationDetail>({ queryKey: ['station', String(s.id)] }, (o) => o && { ...o, favourite: !s.favourite });
    refresh('stations');
    toast(s.favourite ? 'Removed from saved stations' : 'Saved');
  }).then((ok) => { if (!ok) toast("That didn't save. Try again."); });
  return (
    <Page title={s.name} back="/" action={<button className="icon-btn" aria-pressed={s.favourite} aria-label={s.favourite ? 'Remove from saved stations' : 'Save this station'} onClick={save}>
      {s.favourite ? <svg width="25" height="25" viewBox="0 0 24 24" aria-hidden="true"><path fill="#e5384a" d="m12 21.350-1.450-1.320C5.400 15.360 2 12.280 2 8.500 2 5.420 4.420 3 7.500 3c1.740 0 3.410.810 4.500 2.090C13.090 3.810 14.760 3 16.500 3 19.580 3 22 5.420 22 8.500c0 3.780-3.400 6.860-8.550 11.540Z" /></svg> : <Glyph name="heart" />}</button>}>
      <div className="stack-l">
        <div className="stack">
          <div className="between" style={{ alignItems: 'flex-start' }}><div><p className="where-line"><Glyph name="pin" size={18} /><span>{s.landmark || s.address}</span></p>{s.landmark && <p className="small muted">{s.address}</p>}</div><Away km={s.distanceKm} /></div>
          {s.photo ? <div className="photo"><img src={s.photo} alt={`Charging bays at ${s.name}`} /></div> : <MapStrip at={s} />}
          <ul className="card stats">
            {s.distanceKm !== null ? <li><span className="round b"><Glyph name="gps" /></span><span><small>Distance</small> <b>{km(s.distanceKm)}</b></span></li>
              : <li><span className="round b"><Glyph name="bolt" /></span><span><small>Up to</small> <b>{s.maxPowerKw} kW</b></span></li>}
            <li><span className="round y"><Glyph name="star" /></span><span><small>Rating</small> <b>{s.rating === null ? 'None yet' : s.rating.toFixed(1)}</b></span></li>
            <li><span className="round g"><Glyph name="pile" /></span><span><small>Available</small> <b>{s.freePorts} of {s.totalPorts}</b></span></li>
          </ul>
          <div className="between"><p className="small muted">{(s.status === 'closed' || s.status === 'offline') && <><Pill tone={st.tone}>{st.text}</Pill> </>}{hours(s)}. Run by {s.operator}.</p></div>
          <div className="row"><a className="btn quiet short grow" href={directions(s)} target="_blank" rel="noreferrer"><Glyph name="nav" size={16} />Directions</a>
            {s.phone && <a className="btn quiet short grow" href={`tel:${s.phone}`}><Phone size={18} aria-hidden="true" />Call</a>}</div>
        </div>
        <section>
          <h2 id="ports">Ports</h2>
          {s.ports.length ? <div className="cards" role="radiogroup" aria-labelledby="ports">{s.ports.map((p) => <PortCard key={p.id} p={p} on={p.id === port?.id} disabled={!fits.has(p.id) || p.status === 'offline'} onPick={() => setPicked(p.id)} note={fits.has(p.id) ? undefined : `Doesn't fit your ${car!.name}`} />)}</div>
            : <p className="muted" style={{ marginTop: 8 }}>No ports are listed here yet.</p>}
        </section>
        {s.amenities.length > 0 && <section><h2>Amenities</h2>
          <ul className="card two" style={{ gap: '14px' }}>{s.amenities.map((x) => { const I = AMENITY_ICON[x]; return <li key={x} className="row" style={{ gap: 10 }}><I size={20} aria-hidden="true" />{AMENITIES[x]}</li>; })}</ul></section>}
        <section><div className="between"><h2>Reviews</h2>{s.reviews.length > 2 && <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : 'View all'}</button>}</div>
          {s.reviews.length ? <ul className="cards">{(all ? s.reviews : s.reviews.slice(0, 2)).map((r) => <li key={r.id} className="card review">
            <span className="avatar" aria-hidden="true">{r.name[0]}</span><div><span className="strong">{r.name}</span><Stars n={r.rating} /></div><span className="small muted">{ago(r.createdAt)}</span>{r.comment && <p>{r.comment}</p>}</li>)}</ul>
            : <p className="muted" style={{ marginTop: 8 }}>No reviews yet. You can leave one after charging here.</p>}
        </section>
      </div>
      <div className="dock"><div className="between">{port ? <><div><small>Price, with GST</small><b>{money(port.tariffPaise)}/kWh</b></div><Button onClick={() => nav(`/stations/${s.id}/book?port=${port.id}`)}>Reserve now</Button></>
        : <Button disabled style={{ maxWidth: 'none' }}>{s.ports.some((p) => fits.has(p.id)) ? 'Every port is offline' : `No port fits your ${car?.name ?? 'car'}`}</Button>}</div></div>
    </Page>
  );
}

export function Saved() {
  const pos = usePosition(), q = useStations(`${pos.query}&saved=1`);
  return <Page title="Saved stations" back="/profile"><Loaded q={q}>{(l) => (l.length ? <ul className="cards">{l.map((s) => <li key={s.id}><StationRow s={s} /></li>)}</ul>
    : <Empty icon="search" title="No saved stations"><p>Tap the heart on a station to keep it here.</p><Link className="btn short" to="/search">Find a station</Link></Empty>)}</Loaded></Page>;
}
