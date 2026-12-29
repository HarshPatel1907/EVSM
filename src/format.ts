import { CONNECTORS, istDayStart, DAY_MS, type Booking, type Connector, type StationSummary } from '../shared/domain.ts';

const IST = 'Asia/Kolkata';
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: IST, ...o });
const timeF = f({ hour: 'numeric', minute: '2-digit', hour12: true }), dayF = f({ weekday: 'short', day: 'numeric', month: 'short' });
const fullF = f({ weekday: 'long', day: 'numeric', month: 'long' }), wdF = f({ weekday: 'short' }), dF = f({ day: 'numeric' });

export const money = (paise: number) => {
  const v = Math.abs(paise) / 100;
  return `${paise < 0 ? '−' : ''}₹${v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
};
export const time = (t: number) => timeF.format(t);
export const range = (a: number, b: number) => `${time(a)} to ${time(b)}`;
export const weekday = (t: number) => wdF.format(t);
export const dayNum = (t: number) => dF.format(t);
export const fullDay = (t: number) => fullF.format(t);
export function day(t: number, now = Date.now()): string {
  const d = Math.round((istDayStart(t) - istDayStart(now)) / DAY_MS);
  return d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : d === -1 ? 'Yesterday' : dayF.format(t);
}
export const kwh = (wh: number) => `${(wh / 1000).toFixed(2)} kWh`;
export const kw = (n: number) => `${Number(n.toFixed(1))} kW`;
export function duration(sec: number): string {
  const m = Math.floor(sec / 60), h = Math.floor(m / 60);
  return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : m ? `${m} min` : `${Math.floor(sec)} sec`;
}
export const clock = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const km = (n: number) => (n < 1 ? `${Math.round(n * 1000)} m` : `${n.toFixed(1)} km`);
export const plug = (c: Connector) => CONNECTORS[c].label;
export const phone = (p: string) => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;
export function ago(t: number, now = Date.now()): string {
  const m = Math.floor((now - t) / 60_000);
  return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : day(t, now);
}
const hm = (m: number) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'am' : 'pm'}`;
export const hours = (s: Pick<StationSummary, 'openMin' | 'closeMin'>) => (s.openMin === null || s.closeMin === null ? 'Open 24 hours' : `Open ${hm(s.openMin)} to ${hm(s.closeMin)}`);
export const directions = (s: { lat: number; lng: number }) => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`;

export const STOP_REASON: Record<string, string> = {
  battery_full: 'Stopped because the battery is full.', slot_ended: 'Stopped at the end of your slot.', prepaid_used: 'Stopped because the prepaid amount was used up.',
  stopped_by_driver: 'You stopped it from the app.', stopped_at_charger: 'Stopped at the charger.', unplugged: 'The plug was removed.',
  emergency_stop: 'The emergency stop was pressed.', power_loss: 'The charger lost power.', charger_lost: 'We lost contact with the charger, so you pay only for what it last measured.',
};
export function statusPill(b: Pick<Booking, 'status' | 'fault'>): { text: string; tone: string } {
  switch (b.status) {
    case 'pending_payment': return { text: 'Unpaid', tone: 'warn' };
    case 'confirmed': return b.fault ? { text: 'Needs attention', tone: 'bad' } : { text: 'Confirmed', tone: 'good' };
    case 'charging': return { text: 'Charging', tone: 'live-tone' };
    case 'completed': return { text: 'Completed', tone: '' };
    case 'cancelled': return { text: 'Cancelled', tone: '' };
    case 'expired': return { text: 'Not paid in time', tone: '' };
    case 'no_show': return { text: 'Missed', tone: 'bad' };
  }
}
