import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ArrowLeft, CircleAlert, Eye, EyeOff, Info, Star, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import { create } from './store.ts';
import type { StationStatus, StationSummary } from '../shared/domain.ts';
import { ApiError } from './api.ts';
import { km, money, plug } from './format.ts';
import { Plug } from './icons.tsx';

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
  useEffect(() => { document.title = title === 'ZapStation' ? title : `${title} | ZapStation`; }, [title]);
}
export function Page({ title, back, root, action, wide, children }: { title: string; back?: string; root?: boolean; action?: ReactNode; wide?: boolean; children: ReactNode }) {
  useTitle(title);
  const goBack = useBack(back ?? '/');
  return (
    <main className={`page${wide ? ' wide' : ''}`}>
      <header className={`topbar${root ? ' root' : ''}`}>
        {!root && <button className="icon-btn" onClick={goBack} aria-label="Back"><ArrowLeft /></button>}
        <h1 tabIndex={-1}>{title}</h1>
        {action}
      </header>
      {children}
    </main>
  );
}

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

export function Field({ label, hint, error, prefix, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | false | null; prefix?: string }) {
  const id = useId(), [show, setShow] = useState(false);
  const secret = p.type === 'password';
  const input = <input {...p} id={id} type={secret && show ? 'text' : p.type} className={`input ${p.className ?? ''}`} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${id}-d` : undefined}
    style={secret ? { paddingLeft: 14, paddingRight: 52 } : undefined} />;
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

export function Tabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const move = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    onChange(tabs[(i + d + tabs.length) % tabs.length].id);
    ((e.currentTarget.parentElement?.children[(i + d + tabs.length) % tabs.length]) as HTMLElement).focus();
  };
  return (
    <div className="segment" role="tablist" aria-label={label}>
      {tabs.map((t, i) => <button key={t.id} role="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} onClick={() => onChange(t.id)} onKeyDown={(e) => move(e, i)}>{t.label}</button>)}
    </div>
  );
}

/* ---------- sheet ---------- */
export function Sheet({ title, onClose, children, locked }: { title: string; onClose: () => void; children: ReactNode; locked?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={id} onCancel={(e) => { e.preventDefault(); if (!locked) onClose(); }}
      onClick={(e) => { if (e.target === ref.current && !locked) onClose(); }}>
      <div className="sheet-head"><h2 id={id}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close" disabled={locked}><X /></button></div>
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}

/* ---------- loading, empty, failed ---------- */
export const Skeleton = ({ rows = 4, h = 72 }: { rows?: number; h?: number }) => (
  <div className="stack" aria-busy="true"><span className="sr">Loading</span>{Array.from({ length: rows }, (_, i) => <div key={i} className="skel" style={{ height: h }} />)}</div>
);
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2>{children}</div>;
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
  ? <span className="muted">No ratings yet</span>
  : <span className="rate"><Star size={15} aria-hidden="true" /><span className="sr">Rated </span>{s.rating.toFixed(1)}<span className="muted"> ({s.reviewCount})</span></span>);

export function StationRow({ s }: { s: StationSummary }) {
  const st = STATUS[s.status];
  return (
    <Link to={`/stations/${s.id}`} className="station">
      <div className="between"><h3>{s.name}</h3><Pill tone={st.tone}>{st.text}</Pill></div>
      <p className="small muted">{s.landmark || s.address}</p>
      <div className="meta">
        {s.distanceKm !== null && <span className="strong">{km(s.distanceKm)}</span>}
        <span className="plugs">{s.connectors.map((c) => <Plug key={c} type={c} size={22} />)}<span className="sr">{s.connectors.map(plug).join(', ')}</span></span>
        <span>{s.status === 'closed' || s.status === 'offline' ? `${s.totalPorts} port${s.totalPorts === 1 ? '' : 's'}` : `${s.freePorts} of ${s.totalPorts} free`}</span>
        {s.minTariffPaise !== null && <span>from {money(s.minTariffPaise)}/kWh</span>}
        <Rating s={s} />
      </div>
    </Link>
  );
}

/** Re-renders on a timer, for countdowns. */
export function useNow(ms = 1000) {
  const [now, set] = useState(Date.now);
  useEffect(() => { const i = setInterval(() => set(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return now;
}
