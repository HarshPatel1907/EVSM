import { useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { CONNECTORS, CONNECTOR_IDS, VEHICLE_CATALOG, type Connector, type Vehicle } from '../../shared/domain.ts';
import { queryClient, refresh, send, useVehicles } from '../api.ts';
import { plug } from '../format.ts';
import { Glyph, Plug } from '../icons.tsx';
import { Button, Chips, Empty, Field, FormError, Loaded, Page, Pill, Sheet, fieldError, toast, useAction } from '../ui.tsx';

const num = (s: string) => (s.trim() === '' ? 0 : Number(s));
const isAc = (c: Connector) => CONNECTORS[c].current === 'AC';

export function VehicleForm({ initial, onSaved, submit }: { initial?: Vehicle; onSaved: (v: Vehicle) => void; submit: string }) {
  const known = VEHICLE_CATALOG.some((c) => c.name === initial?.name);
  const [model, setModel] = useState(initial ? (known ? initial.name : 'other') : '');
  const [f, set] = useState({
    name: initial?.name ?? '', regNo: initial?.regNo ?? '', connectors: initial?.connectors ?? ([] as Connector[]),
    batteryKwh: String(initial?.batteryKwh ?? ''), acKw: String(initial?.acKw || ''), dcKw: String(initial?.dcKw || ''),
  });
  const a = useAction();
  const choose = (m: string) => {
    setModel(m);
    const c = VEHICLE_CATALOG.find((x) => x.name === m);
    if (c) set({ ...f, name: c.name, connectors: c.connectors, batteryKwh: String(c.batteryKwh), acKw: String(c.acKw || ''), dcKw: String(c.dcKw || '') });
    else set({ ...f, name: '' });
  };
  const err = (n: string) => fieldError(a.error, n);
  return (
    <form className="stack card" style={{ padding: 22 }} noValidate onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
      const body = { ...f, batteryKwh: num(f.batteryKwh), acKw: f.connectors.some(isAc) ? num(f.acKw) : 0, dcKw: f.connectors.some((c) => !isAc(c)) ? num(f.dcKw) : 0 };
      const v = await send<Vehicle>(initial ? `/vehicles/${initial.id}` : '/vehicles', body, initial ? 'PUT' : 'POST');
      await queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      onSaved(v);
    }); }}>
      <div className="field">
        <label htmlFor="model">Vehicle</label>
        <select id="model" className="input" value={model} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>Choose your vehicle</option>
          {VEHICLE_CATALOG.map((c) => <option key={c.name}>{c.name}</option>)}
          <option value="other">Something else</option>
        </select>
      </div>
      {model && <>
        {model === 'other' && <Field label="Make and model" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} error={err('name')} />}
        <Field label="Registration number" placeholder="GJ 01 AB 1234" autoCapitalize="characters" autoComplete="off" value={f.regNo} onChange={(e) => set({ ...f, regNo: e.target.value.toUpperCase() })} error={err('regNo')} />
        <fieldset className="stack-s">
          <legend className="legend">Connectors it can use</legend>
          <Chips multi label="Connectors" value={f.connectors} onChange={(connectors) => set({ ...f, connectors })}
            options={CONNECTOR_IDS.map((c) => ({ id: c, label: <><Plug type={c} size={24} />{plug(c)}</> }))} />
          {a.error?.field?.startsWith('connectors') && <p className="error-text">{a.error.message}</p>}
        </fieldset>
        <Field label="Battery size in kWh" inputMode="decimal" value={f.batteryKwh} onChange={(e) => set({ ...f, batteryKwh: e.target.value })} error={err('batteryKwh')} hint={known || model !== 'other' ? 'Versions differ, so check yours.' : undefined} />
        <div className="two">
          {f.connectors.some(isAc) && <Field label="Fastest AC speed, kW" inputMode="decimal" value={f.acKw} onChange={(e) => set({ ...f, acKw: e.target.value })} error={err('acKw')} />}
          {f.connectors.some((c) => !isAc(c)) && <Field label="Fastest DC speed, kW" inputMode="decimal" value={f.dcKw} onChange={(e) => set({ ...f, dcKw: e.target.value })} error={err('dcKw')} />}
        </div>
      </>}
      <FormError error={a.error} fields={['name', 'regNo', 'connectors', 'batteryKwh', 'acKw', 'dcKw']} />
      <Button type="submit" block busy={a.busy} disabled={!model}>{submit}</Button>
    </form>
  );
}

export function SetupVehicle() {
  const nav = useNavigate(), next = useLocation().state?.from ?? '/';
  return (
    <Page title="What do you drive?" back="/" lead="We'll show the chargers that fit and estimate costs for your battery.">
      <div className="stack">
        <VehicleForm submit="Add vehicle" onSaved={() => nav(next, { replace: true })} />
        <Button kind="quiet" block onClick={() => nav(next, { replace: true })}>Skip for now</Button>
      </div>
    </Page>
  );
}

export function Vehicles() {
  const q = useVehicles();
  return (
    <Page title="Your vehicles" back="/profile" action={<Link to="/vehicles/new" className="icon-btn" aria-label="Add a vehicle"><Plus /></Link>}>
      <Loaded q={q}>{(vs) => (vs.length ? <ul className="cards">
        {vs.map((v) => <li key={v.id} className="card" style={{ paddingBlock: 6 }}><Link className="item" to={`/vehicles/${v.id}`}>
          <span className="round b"><Glyph name="car" size={26} /></span><div className="grow"><p className="title">{v.name}</p><p className="small muted">{v.regNo}, {v.batteryKwh} kWh</p></div>
          {v.isDefault && <Pill tone="live-tone">Default</Pill>}<ChevronRight size={20} aria-hidden="true" />
        </Link></li>)}
      </ul> : <Empty icon="carOutline" title="No vehicles yet"><p>Add one to see which chargers fit and to book a slot.</p><Link className="btn" to="/vehicles/new">Add a vehicle</Link></Empty>)}</Loaded>
    </Page>
  );
}

export function EditVehicle() {
  const nav = useNavigate(), { id } = useParams(), next = useLocation().state?.next as string | undefined;
  const q = useVehicles(), a = useAction(), [asking, setAsking] = useState(false);
  if (id === 'new') return <Page title="Add a vehicle" back="/vehicles"><VehicleForm submit="Add vehicle" onSaved={() => { toast('Vehicle added'); nav(next ?? '/vehicles', { replace: true }); }} /></Page>;
  return (
    <Page title="Edit vehicle" back="/vehicles">
      <Loaded q={q}>{(vs) => {
        const v = vs.find((x) => x.id === Number(id));
        if (!v) return <Empty title="We can't find that vehicle"><Link className="btn" to="/vehicles">See your vehicles</Link></Empty>;
        return <div className="stack">
          <VehicleForm initial={v} submit="Save changes" onSaved={() => { toast('Changes saved'); nav('/vehicles', { replace: true }); }} />
          {!v.isDefault && <Button kind="quiet" block onClick={() => void a.run(async () => { await send(`/vehicles/${v.id}/default`); refresh('vehicles'); toast(`${v.name} is now your default`); })}>Make this my default</Button>}
          <Button kind="danger" block onClick={() => setAsking(true)}>Remove vehicle</Button>
          {asking && <Sheet title={`Remove ${v.name}?`} onClose={() => setAsking(false)}><div className="stack">
            <p>Past sessions and receipts stay in your history.</p><FormError error={a.error} />
            <Button kind="red" block busy={a.busy} onClick={() => void a.run(async () => { await send(`/vehicles/${v.id}`, {}, 'DELETE'); refresh('vehicles'); toast('Vehicle removed'); nav('/vehicles', { replace: true }); })}>Remove vehicle</Button>
            <Button kind="quiet" block onClick={() => setAsking(false)}>Keep it</Button>
          </div></Sheet>}
        </div>;
      }}</Loaded>
    </Page>
  );
}
