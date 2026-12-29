import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { StationSummary } from '../shared/domain.ts';
import { STATUS } from './ui.tsx';

const TILES = import.meta.env.VITE_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const CREDIT = import.meta.env.VITE_TILE_CREDIT ?? '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const COLOUR: Record<string, string> = { good: '#C7FF2E', warn: '#FFD65C', bad: '#FF8A84', '': '#D5DDE5' };

const pin = (s: StationSummary, selected: boolean) => L.divIcon({
  className: `pin${selected ? ' sel' : ''}`, iconSize: [36, 45], iconAnchor: [18, 45],
  html: `<svg width="36" height="45" viewBox="11 6 42 52" aria-hidden="true"><path d="M32 7C20.400 7 12 15.600 12 26.400 12 40 32 57 32 57s20-17 20-30.600C52 15.600 43.600 7 32 7Z" fill="${COLOUR[STATUS[s.status].tone]}" stroke="#0B2A4A" stroke-width="${selected ? 3.500 : 2}"/></svg><b>${s.freePorts}</b>`,
});

export default function StationMap({ stations, me, centre, selected, onSelect }: {
  stations: StationSummary[]; me: { lat: number; lng: number } | null; centre: { lat: number; lng: number }; selected?: number | null; onSelect?: (id: number | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null), map = useRef<L.Map | null>(null), layer = useRef<L.LayerGroup | null>(null);
  const pick = useRef(onSelect); pick.current = onSelect;
  const fitted = useRef('');

  useEffect(() => {
    const m = L.map(box.current!, { zoomControl: false, attributionControl: true }).setView([centre.lat, centre.lng], 12);
    m.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'topright' }).addTo(m);
    L.tileLayer(TILES, { attribution: CREDIT, maxZoom: 19 }).addTo(m);
    m.on('click', () => pick.current?.(null));
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current!);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
    // The map is created once; later changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const g = layer.current!;
    g.clearLayers();
    if (me) L.marker([me.lat, me.lng], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18] }), interactive: false, keyboard: false }).addTo(g);
    for (const s of stations) {
      const m = L.marker([s.lat, s.lng], { icon: pin(s, s.id === selected), title: s.name, zIndexOffset: s.id === selected ? 1000 : 0 }).on('click', () => pick.current?.(s.id)).addTo(g);
      m.getElement()?.setAttribute('aria-label', `${s.name}, ${STATUS[s.status].text}, ${s.freePorts} of ${s.totalPorts} ports free`);
    }
    // Fit once per set of results, so live updates never yank the map away from the driver.
    const key = `${stations.map((s) => s.id).sort().join()}|${me?.lat},${me?.lng}`;
    if (stations.length && fitted.current !== key) {
      fitted.current = key;
      const near = me ? [...stations].sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0)).slice(0, 4) : stations;
      map.current!.fitBounds(L.latLngBounds([...near.map((s) => [s.lat, s.lng] as [number, number]), ...(me ? [[me.lat, me.lng] as [number, number]] : [])]), { padding: [44, 44], maxZoom: 15, animate: false });
    }
  }, [stations, me, selected]);

  return <div ref={box} className="map" role="region" aria-label="Map of charging stations" />;
}
