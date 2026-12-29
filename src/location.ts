import { useEffect } from 'react';
import { create } from './store.ts';

/** Ahmedabad, used to place the map until we know where the driver is. */
export const DEFAULT_CENTRE = { lat: 23.0225, lng: 72.5714 };
/** 'city' is the middle of Ahmedabad, picked by the driver instead of their own position. */
type State = { status: 'unknown' | 'asking' | 'on' | 'city' | 'denied' | 'failed'; at: { lat: number; lng: number } | null };
const store = create<State>({ status: 'unknown', at: null });
let autoTried = false;

export function locate(): void {
  if (!('geolocation' in navigator)) { store.set({ status: 'failed', at: null }); return; }
  const before = store.get();
  store.set({ ...before, status: 'asking' });
  navigator.geolocation.getCurrentPosition(
    // Three decimals is about 100 m: enough to sort stations, and it avoids refetching on GPS jitter.
    (p) => store.set({ status: 'on', at: { lat: Number(p.coords.latitude.toFixed(3)), lng: Number(p.coords.longitude.toFixed(3)) } }),
    (e) => store.set({ status: e.code === e.PERMISSION_DENIED ? 'denied' : 'failed', at: before.status === 'on' ? before.at : null }),
    { enableHighAccuracy: false, timeout: 12_000, maximumAge: 120_000 },
  );
}
export const pickCity = () => { store.set({ status: 'city', at: DEFAULT_CENTRE }); };
export function usePosition() {
  const s = store.use();
  useEffect(() => {
    if (autoTried) return;
    autoTried = true;
    // Only look automatically if the driver has already said yes; otherwise wait for a tap.
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted' && store.get().status === 'unknown') locate(); }).catch(() => {});
  }, []);
  const label = s.status === 'on' ? 'Current location' : s.status === 'city' ? 'Ahmedabad centre' : s.status === 'asking' ? 'Finding you…' : 'Set your location';
  /** Where the driver really is, for the dot on the map. */
  const me = s.status === 'on' ? s.at : null;
  return { ...s, me, label, query: s.at ? `lat=${s.at.lat}&lng=${s.at.lng}` : '' };
}
