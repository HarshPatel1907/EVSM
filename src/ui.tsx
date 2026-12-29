import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { CircleAlert, Eye, EyeOff, Info, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { create } from './store.ts';
import { CONNECTORS, type Port, type StationStatus, type StationSummary } from '../shared/domain.ts';
import { ApiError, useVehicles } from './api.ts';
import { km, kw, money, plug } from './format.ts';
import type { GlyphName } from './glyphs.ts';
import { Glyph } from './icons.tsx';

/* ---------- toast ---------- */
const toastStore = create<{ text: string; n: number } | null>(null);
export const toast = (text: string) => toastStore.set({ text, n: Date.now() });
export function Toaster() {
  const t = toastStore.use();
  useEffect(() => {
    if (!t) return;
    const id = setTimeout(() => toastStore.set(null), 4500);
    return () => clearTimeout(id);
  }, [t]);
  return <div role="status" aria-live="polite">{t && <div className="toast">{t.text}</div>}</div>;
}

/* ---------- page frame ---------- */
/** Goes back inside the app, or to `fallback` when this was the first page opened. */
export function useBack(fallback: string) {
  const nav = useNavigate(), loc = useLocation();
  return () => { if (loc.key !== 'default') nav(-1); else nav(fallback, { replace: true }); };
}
export function useTitle(title: string) {
  useEffect(() => { document.title = title === 'Zapstation' ? title : `${title} | Zapstation`; }, [title]);
}
/** `lead` gives the large heading used on sign-in and set-up screens. Root pages draw their own top, so their title is only for screen readers. */
export function Page({ title, back, root, action, lead, wide, children }: { title: string; back?: string; root?: boolean; action?: ReactNode; lead?: ReactNode; wide?: boolean; children: ReactNode }) {
  useTitle(title);
  const goBack = useBack(back ?? '/');
  const h1 = <h1 tabIndex={-1} className={root ? 'sr' : undefined}>{title}</h1>;
  return (
    <main className={`page${wide ? ' wide' : ''}`}>
      {root ? h1 : <header className="topbar">
        <BackButton onClick={goBack} />{lead ? <span /> : h1}{action ?? <span />}
      </header>}
      {lead && <div className="hero">{h1}<p>{lead}</p></div>}
      {children}
    </main>
  );
}
export const BackButton = ({ onClick, className = 'icon-btn' }: { onClick: () => void; className?: string }) => <button className={className} onClick={onClick} aria-label="Back"><Glyph name="back" /></button>;

/* ---------- actions and errors ---------- */
/** Runs one request at a time and keeps the error next to the thing that caused it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const lock = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true); setError(null);
    try { await fn(); return true; } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'CLIENT', 'Something went wrong. Try again.');
      if (!(e instanceof ApiError)) console.error(e);
      if (alive.current) setError(err);
      return false;
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  return { busy, error, setError, run };
}
export function Alert({ tone = 'bad', children }: { tone?: 'bad' | 'warn' | 'info'; children: ReactNode }) {
  return <div className={`alert ${tone}`} role={tone === 'bad' ? 'alert' : undefined}>{tone === 'info' ? <Info size={20} /> : <CircleAlert size={20} />}<div className="grow">{children}</div></div>;
}
/** Shows an error unless one of the fields on screen is already showing it. */
export const FormError = ({ error, fields = [] }: { error: ApiError | null; fields?: string[] }) =>
  (error && !(error.field && fields.includes(error.field)) ? <Alert>{error.message}</Alert> : null);

export function Button({ busy, kind = '', block, children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; kind?: string; block?: boolean }) {
  return <button type="button" {...p} className={`btn ${kind}${block ? ' block' : ''}`} disabled={p.disabled || busy} aria-busy={busy || undefined}>{busy && <span className="spin" aria-hidden="true" />}{children}</button>;
}

export function Field({ label, hint, error, prefix, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, 'prefix'> & { label: string; hint?: ReactNode; error?: string | false | null; prefix?: ReactNode }) {
  const id = useId(), [show, setShow] = useState(false);
  const secret = p.type === 'password';
  const input = <input {...p} id={id} type={secret && show ? 'text' : p.type} className={`input ${p.className ?? ''}`} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${id}-d` : undefined}
    style={secret ? { paddingLeft: 17, paddingRight: 56 } : undefined} />;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {prefix || secret ? (
        <div className="with-prefix">{prefix && <span aria-hidden="true">{prefix}</span>}{input}
          {secret && <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={20} /> : <Eye size={20} />}</button>}
        </div>
      ) : input}
      {error ? <p id={`${id}-d`} className="error-text">{error}</p> : hint ? <p id={`${id}-d`} className="small muted">{hint}</p> : null}
    </div>
  );
}
export const fieldError = (e: ApiError | null, name: string) => (e?.field === name ? e.message : null);

export function Chips<T extends string | number>({ label, options, value, onChange, multi }: { label: string; options: { id: T; label: ReactNode }[]; value: T[]; onChange: (v: T[]) => void; multi?: boolean }) {
  return (
    <div role={multi ? 'group' : 'radiogroup'} aria-label={label} className="wrap">
      {options.map((o) => {
        const on = value.includes(o.id);
        return <button key={String(o.id)} type="button" className="chip" {...(multi ? { 'aria-pressed': on } : { role: 'radio', 'aria-checked': on })}
          onClick={() => onChange(multi ? (on ? value.filter((v) => v !== o.id) : [...value, o.id]) : [o.id])}>{o.label}</button>;
      })}
    </div>
  );
}

export function Tabs<T extends string>({ label, tabs, value, onChange, big }: { label: string; tabs: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; big?: boolean }) {
  const move = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    onChange(tabs[(i + d + tabs.length) % tabs.length].id);
    ((e.currentTarget.parentElement?.children[(i + d + tabs.length) % tabs.length]) as HTMLElement).focus();
  };
  return (
    <div className={`segment${big ? ' big' : ''}`} role="tablist" aria-label={label}>
      {tabs.map((t, i) => <button key={t.id} role="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} onClick={() => onChange(t.id)} onKeyDown={(e) => move(e, i)}>{t.label}</button>)}
    </div>
  );
}

/* ---------- sheet ---------- */
/** A panel from the bottom that can be swiped away. `full` is a whole screen on a phone, with a Back button and its own action. */
export function Sheet({ title, onClose, children, locked, full, action }: { title: string; onClose: () => void; children: ReactNode; locked?: boolean; full?: boolean; action?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId(), drag = useRef<{ y: number; t: number; d: number } | null>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  const drop = () => {
    const g = drag.current;
    drag.current = null;
    if (!g) return;
    ref.current!.style.translate = '';
    if (!locked && (g.d > 110 || (g.d > 24 && g.d / (performance.now() - g.t) > 0.5))) onClose();
  };
  return (
    <dialog ref={ref} className={`sheet${full ? ' full' : ''}`} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); if (!locked) onClose(); }}
      onClick={(e) => { if (e.target === ref.current && !locked) onClose(); }}>
      {full ? <div className="sheet-head"><BackButton onClick={onClose} /><h2 id={id}>{title}</h2>{action ?? <span />}</div> : <>
        <div className="grab" aria-hidden="true" onPointerDown={(e) => { drag.current = { y: e.clientY, t: performance.now(), d: 0 }; e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => { const g = drag.current; if (g) { g.d = Math.max(0, e.clientY - g.y); ref.current!.style.translate = `0 ${g.d}px`; } }} onPointerUp={drop} onPointerCancel={drop} />
        <div className="sheet-head"><h2 id={id}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close" disabled={locked}><X /></button></div></>}
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}

/* ---------- loading, empty, failed ---------- */
export const Skeleton = ({ rows = 4, h = 72 }: { rows?: number; h?: number }) => (
  <div className="stack" aria-busy="true"><span className="sr">Loading</span>{Array.from({ length: rows }, (_, i) => <div key={i} className="skel" style={{ height: h }} />)}</div>
);
export function Empty({ title, icon, children }: { title: string; icon?: GlyphName; children?: ReactNode }) {
  return <div className="empty">{icon && <span className="round"><Glyph name={icon} size={30} /></span>}<h2>{title}</h2>{children}</div>;
}
/** Renders a query: loading, failed (with a retry), or its data. Old data stays up if a refresh fails. */
export function Loaded<T>({ q, children, skeleton }: { q: { data: T | undefined; error: unknown; refetch: () => unknown; isFetching: boolean }; children: (d: T) => ReactNode; skeleton?: ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error && !q.isFetching) {
    const e = q.error as ApiError;
    return <Empty title={e.status === 404 ? "We can't find that" : "This didn't load"}><p>{e.message}</p>
      {e.status === 404 ? <Link className="btn" to="/">Go home</Link> : <Button onClick={() => void q.refetch()}>Try again</Button>}</Empty>;
  }
  return <>{skeleton ?? <Skeleton />}</>;
}

/* ---------- station bits ---------- */
export const STATUS: Record<StationStatus, { text: string; tone: string }> = {
  available: { text: 'Available', tone: 'good' }, limited: { text: 'Limited', tone: 'warn' }, occupied: { text: 'Occupied', tone: 'bad' },
  closed: { text: 'Closed now', tone: '' }, offline: { text: 'Out of service', tone: '' },
};
export const Pill = ({ tone, children }: { tone: string; children: ReactNode }) => <span className={`pill ${tone}`}>{children}</span>;
export const Rating = ({ s }: { s: Pick<StationSummary, 'rating' | 'reviewCount'> }) => (s.rating === null
  ? <span>No ratings yet</span>
  : <span className="rate"><Glyph name="star" size={16} /><span className="sr">Rated </span>{s.rating.toFixed(1)}</span>);
export const Away = ({ km: d }: { km: number | null }) => (d === null ? null : <span className="km"><Glyph name="nav" size={15} />{km(d)}<span className="sr"> away</span></span>);

/** Marks the part of a name the driver searched for. */
function Found({ text, find }: { text: string; find?: string }) {
  const at = find ? text.toLowerCase().indexOf(find.toLowerCase()) : -1;
  return at < 0 ? <>{text}</> : <>{text.slice(0, at)}<mark>{text.slice(at, at + find!.length)}</mark>{text.slice(at + find!.length)}</>;
}
const DOTS = 6;
/** One dot per port. Free is solid and in use is a ring, so it doesn't rest on telling green from red. */
const Dots = ({ p }: { p: StationSummary['plugs'][number] }) => {
  const all = [...Array(p.free).fill('g'), ...Array(p.busy).fill(''), ...Array(p.offline).fill('o')] as string[];
  return <><span className="dots" aria-hidden="true">{all.slice(0, DOTS).map((c, i) => <i key={i} className={c} />)}</span>{all.length > DOTS && <span aria-hidden="true">+{all.length - DOTS}</span>}<span className="sr">, {p.free} of {all.length} free</span></>;
};
export function StationRow({ s, find, on, onOpen }: { s: StationSummary; find?: string; on?: boolean; onOpen?: () => void }) {
  const st = STATUS[s.status], car = useVehicles().data?.find((v) => v.isDefault);
  return (
    <Link to={`/stations/${s.id}`} className={`station${on ? ' on' : ''}`} onClick={onOpen}>
      <div className="between"><h3><Found text={s.name} find={find} /></h3><Away km={s.distanceKm} /></div>
      <p className="where-line"><Glyph name="pin" size={18} /><span><Found text={s.landmark || s.address} find={find} /></span></p>
      <div className="meta">
        {s.status !== 'available' && s.status !== 'limited' && <Pill tone={st.tone}>{st.text}</Pill>}
        {s.minTariffPaise !== null && <span>from {money(s.minTariffPaise)}/kWh</span>}{s.maxPowerKw > 0 && <span>up to {kw(s.maxPowerKw)}</span>}<Rating s={s} />
      </div>
      <div className="plugs">{s.plugs.map((p) => { const fits = !car || car.connectors.includes(p.connector); return (
        <span key={p.connector} className={fits ? '' : 'no'}><Glyph name="bolt" size={18} />{plug(p.connector)}{!fits && <span className="sr"> (doesn't fit your {car!.name})</span>}<Dots p={p} /></span>); })}</div>
    </Link>
  );
}

export const PORT_STATUS: Record<Port['status'], { text: string; tone: string }> = { free: { text: 'Free now', tone: 'free' }, busy: { text: 'In use', tone: 'busy' }, offline: { text: 'Offline', tone: '' } };
/** One port. A radio button when `onPick` is given, otherwise just a card. */
export function PortCard({ p, on, onPick, disabled, note }: { p: Pick<Port, 'label' | 'connector' | 'powerKw'> & Partial<Port>; on?: boolean; onPick?: () => void; disabled?: boolean; note?: string }) {
  const st = p.status && PORT_STATUS[p.status];
  const body = <>
    <span className="round"><Glyph name="charger" size={24} /></span>
    <span className="grow"><b>{p.label}, {plug(p.connector)}</b><small>{note ?? `${CONNECTORS[p.connector].current === 'DC' ? 'DC fast charging' : 'AC charging'}`}</small>{st && !note && <small className={st.tone}>{st.text}</small>}</span>
    <span className="end"><b>{kw(p.powerKw)}</b>{p.tariffPaise !== undefined && <small>{money(p.tariffPaise)}/kWh</small>}</span>
  </>;
  return onPick ? <button type="button" role="radio" aria-checked={!!on} disabled={disabled} className="port" onClick={onPick}>{body}</button> : <div className="port">{body}</div>;
}
/** The station's own photo, or nothing: the page then shows where it is on a map instead. */
export const Thumb = ({ photo }: { photo: string | null }) => (photo ? <img className="thumb" src={photo} alt="" loading="lazy" /> : <span className="thumb"><Glyph name="charger" size={34} /></span>);

/** Re-renders on a timer, for countdowns. */
export function useNow(ms = 1000) {
  const [now, set] = useState(Date.now);
  useEffect(() => { const i = setInterval(() => set(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return now;
}
