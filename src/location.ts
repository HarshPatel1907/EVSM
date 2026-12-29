import { useEffect } from 'react';
import { create } from './store.ts';

/** Ahmedabad, used to place the map until we know where the driver is. */
export const DEFAULT_CENTRE = { lat: 23.0225, lng: 72.5714 };
type State = { status: 'unknown' | 'asking' | 'on' | 'denied' | 'failed'; at: { lat: number; lng: number } | null };
const store = create<State>({ status: 'unknown', at: null });
let autoTried = false;

export function locate(): void {
  if (!('geolocation' in navigator)) { store.set({ status: 'failed', at: null }); return; }
  store.set({ ...store.get(), status: 'asking' });
  navigator.geolocation.getCurrentPosition(
    // Three decimals is about 100 m: enough to sort stations, and it avoids refetching on GPS jitter.
    (p) => store.set({ status: 'on', at: { lat: Number(p.coords.latitude.toFixed(3)), lng: Number(p.coords.longitude.toFixed(3)) } }),
    (e) => store.set({ status: e.code === e.PERMISSION_DENIED ? 'denied' : 'failed', at: store.get().at }),
    { enableHighAccuracy: false, timeout: 12_000, maximumAge: 120_000 },
  );
}
export function usePosition() {
  const s = store.use();
  useEffect(() => {
    if (autoTried) return;
    autoTried = true;
    // Only look automatically if the driver has already said yes; otherwise wait for a tap.
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') locate(); }).catch(() => {});
  }, []);
  return { ...s, query: s.at ? `lat=${s.at.lat}&lng=${s.at.lng}` : '' };
}
