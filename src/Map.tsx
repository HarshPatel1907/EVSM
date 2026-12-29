import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { StationSummary } from '../shared/domain.ts';
import { GLYPHS } from './glyphs.ts';
import { STATUS } from './ui.tsx';

const TILES = import.meta.env.VITE_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const CREDIT = import.meta.env.VITE_TILE_CREDIT ?? '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const [GW, GH, CHARGER] = GLYPHS.charger;

const pin = (s: StationSummary, selected: boolean) => L.divIcon({
  className: `pin${selected ? ' sel' : ''}`, iconSize: [42, 48], iconAnchor: [21, 46],
  html: `<span class="drop"><svg width="22" height="22" viewBox="0 0 ${GW} ${GH}" aria-hidden="true">${CHARGER}</svg></span><b class="${s.status === 'closed' || s.status === 'offline' ? 'off' : s.freePorts ? '' : 'none'}">${s.freePorts}</b>`,
});
/** How much of the map is under other things. On a phone, Home lays its header over the top and its list over the bottom (`covered` pixels). */
const sheetOver = () => window.matchMedia('(max-width: 959px) and (min-height: 561px)').matches;
const padding = (m: L.Map, covered: number): { paddingTopLeft: [number, number]; paddingBottomRight: [number, number] } => {
  const h = m.getSize().y, over = covered > 0 && sheetOver();
  return over ? { paddingTopLeft: [36, Math.min(262, h * 0.34)], paddingBottomRight: [36, Math.min(covered, h * 0.5)] } : { paddingTopLeft: [44, 56], paddingBottomRight: [44, 30] };
};

export default function StationMap({ stations, me, centre, selected, onSelect, covered = 0 }: {
  stations: StationSummary[]; me: { lat: number; lng: number } | null; centre: { lat: number; lng: number }; selected?: number | null; onSelect?: (id: number | null) => void; covered?: number;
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
      map.current!.fitBounds(L.latLngBounds([...near.map((s) => [s.lat, s.lng] as [number, number]), ...(me ? [[me.lat, me.lng] as [number, number]] : [])]), { ...padding(map.current!, covered), maxZoom: 15, animate: false });
    }
  }, [stations, me, selected]);

  // The list grows when the live bar appears. Move the map by the same amount so nothing slips underneath.
  const was = useRef(covered);
  useEffect(() => {
    const by = covered - was.current;
    was.current = covered;
    if (by && sheetOver()) map.current!.panBy([0, by], { animate: false });
  }, [covered]);

  // Bring a chosen station out from under the header or the list.
  useEffect(() => {
    const s = stations.find((x) => x.id === selected);
    if (s) map.current!.panInside([s.lat, s.lng], padding(map.current!, covered));
    // Only when the choice changes, not on every refresh of the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  return <div ref={box} className="map" role="region" aria-label="Map of charging stations" />;
}

/** A small, still map showing where one station is. */
export function Spot({ at }: { at: { lat: number; lng: number } }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const m = L.map(box.current!, { zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false }).setView([at.lat, at.lng], 15);
    m.attributionControl.setPrefix(false);
    L.tileLayer(TILES, { attribution: CREDIT, maxZoom: 19 }).addTo(m);
    L.marker([at.lat, at.lng], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'pin', iconSize: [42, 48], iconAnchor: [21, 46], html: `<span class="drop"><svg width="22" height="22" viewBox="0 0 ${GW} ${GH}" aria-hidden="true">${CHARGER}</svg></span>` }) }).addTo(m);
    return () => { m.remove(); };
  }, [at.lat, at.lng]);
  return <div ref={box} className="map" />;
}
