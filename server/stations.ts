import {
  DAY_MS, SLOT_MS, isOpenAt, istDayStart, slotFloor, type Amenity, type Block, type Connector, type Port, type StationDetail, type StationStatus, type StationSummary,
} from '../shared/domain.ts';
import { portOnline, type PortRow } from './bookings.ts';
import { notFound, type Ctx } from './lib.ts';

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
}

export interface StationQuery {
  lat?: number; lng?: number; q?: string; connectors?: string[]; amenities?: string[]; maxKm?: number; minKw?: number;
  available?: boolean; saved?: boolean; sort?: 'distance' | 'price' | 'power' | 'rating';
}

export function portView(ctx: Ctx, p: PortRow): Port {
  const inUse = ctx.db.prepare("SELECT 1 FROM sessions WHERE port_id = ? AND status IN ('starting', 'charging')").get(p.id)
    ?? ctx.db.prepare('SELECT 1 FROM slots WHERE port_id = ? AND slot_at = ?').get(p.id, slotFloor(ctx.now()));
  return {
    id: p.id, label: p.label, connector: p.connector, powerKw: p.power_kw, tariffPaise: p.tariff_paise,
    status: !portOnline(ctx, p) ? 'offline' : inUse ? 'busy' : 'free',
  };
}

function summarise(ctx: Ctx, s: any, userId: number, at: { lat: number; lng: number } | null): StationSummary & { ports: Port[] } {
  const rows = ctx.db.prepare('SELECT * FROM ports WHERE station_id = ? ORDER BY id').all(s.id) as PortRow[];
  const ports = rows.map((p) => portView(ctx, p));
  const rating = ctx.db.prepare('SELECT AVG(rating) AS a, COUNT(*) AS n FROM reviews WHERE station_id = ?').get(s.id) as { a: number | null; n: number };
  const free = ports.filter((p) => p.status === 'free').length;
  const online = ports.filter((p) => p.status !== 'offline').length;
  let status: StationStatus = 'available';
  if (!s.active || !isOpenAt(s.open_min, s.close_min, ctx.now())) status = 'closed';
  else if (online === 0) status = 'offline';
  else if (free === 0) status = 'occupied';
  else if (online > 1 && free <= Math.max(1, Math.floor(online / 3))) status = 'limited';
  const count = (c: Connector, x: Port['status']) => ports.filter((p) => p.connector === c && p.status === x).length;
  const connectors = [...new Set(ports.map((p) => p.connector))];
  return {
    id: s.id, name: s.name, landmark: s.landmark, address: s.address, city: s.city, lat: s.lat, lng: s.lng, operator: s.operator,
    amenities: JSON.parse(s.amenities) as Amenity[], openMin: s.open_min, closeMin: s.close_min, status,
    freePorts: status === 'closed' ? 0 : free, totalPorts: ports.length,
    connectors, photo: s.photo,
    // Nothing is free at a closed station, whatever its ports say.
    plugs: connectors.map((c) => ({ connector: c, free: status === 'closed' ? 0 : count(c, 'free'), busy: count(c, 'busy'), offline: count(c, 'offline') + (status === 'closed' ? count(c, 'free') : 0) })),
    minTariffPaise: ports.length ? Math.min(...ports.map((p) => p.tariffPaise)) : null,
    maxPowerKw: Math.max(0, ...ports.map((p) => p.powerKw)),
    rating: rating.a === null ? null : Math.round(rating.a * 10) / 10, reviewCount: rating.n,
    distanceKm: at ? Math.round(distanceKm(at, s) * 10) / 10 : null,
    favourite: !!ctx.db.prepare('SELECT 1 FROM favourites WHERE user_id = ? AND station_id = ?').get(userId, s.id), ports,
  };
}

export function list(ctx: Ctx, userId: number, q: StationQuery): StationSummary[] {
  const at = q.lat !== undefined && q.lng !== undefined ? { lat: q.lat, lng: q.lng } : null;
  const words = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const all = (ctx.db.prepare('SELECT * FROM stations WHERE active = 1').all() as any[])
    .filter((s) => {
      const hay = `${s.name} ${s.landmark} ${s.address} ${s.city} ${s.operator}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .map((s) => summarise(ctx, s, userId, at))
    .filter((s) => {
      // Power, connector and availability must all be true of the same port, not of the station as a whole.
      const portOk = s.ports.some((p) => (!q.connectors?.length || q.connectors.includes(p.connector))
        && (!q.minKw || p.powerKw >= q.minKw) && (!q.available || (p.status === 'free' && s.status !== 'closed')));
      const wantsPort = q.connectors?.length || q.minKw || q.available;
      return (!wantsPort || portOk) && (q.amenities ?? []).every((a) => s.amenities.includes(a as Amenity))
        && (!q.maxKm || s.distanceKm === null || s.distanceKm <= q.maxKm) && (!q.saved || s.favourite);
    })
    .map(({ ports: _ports, ...s }) => s);
  const by: Record<string, (a: StationSummary, b: StationSummary) => number> = {
    distance: (a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0),
    price: (a, b) => (a.minTariffPaise ?? Infinity) - (b.minTariffPaise ?? Infinity),
    power: (a, b) => b.maxPowerKw - a.maxPowerKw,
    rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0),
  };
  return all.sort((a, b) => by[q.sort ?? 'distance'](a, b) || (a.distanceKm ?? 0) - (b.distanceKm ?? 0) || a.name.localeCompare(b.name));
}

export function detail(ctx: Ctx, userId: number, id: number, at: { lat: number; lng: number } | null): StationDetail {
  const s = ctx.db.prepare('SELECT * FROM stations WHERE id = ?').get(id) as any;
  if (!s) throw notFound('Station');
  const reviews = ctx.db.prepare(`SELECT r.id, CASE WHEN u.deleted_at IS NULL THEN u.name ELSE 'Former member' END AS name, r.rating, r.comment, r.created_at AS createdAt
    FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.station_id = ? ORDER BY r.id DESC LIMIT 30`).all(id) as StationDetail['reviews'];
  // Show "Rina S." rather than a full name to other drivers.
  for (const r of reviews) r.name = r.name.replace(/^(\S+)\s+(\S).*$/, '$1 $2.');
  return { ...summarise(ctx, s, userId, at), phone: s.phone, reviews };
}

export function availability(ctx: Ctx, stationId: number, day: number, exceptBooking = 0): Record<number, Block[]> {
  const s = ctx.db.prepare('SELECT * FROM stations WHERE id = ?').get(stationId) as any;
  if (!s) throw notFound('Station');
  const now = ctx.now(), from = istDayStart(day), to = from + DAY_MS + 4 * SLOT_MS; // A late slot can run past midnight.
  const ports = ctx.db.prepare('SELECT * FROM ports WHERE station_id = ?').all(stationId) as PortRow[];
  const out: Record<number, Block[]> = {};
  for (const p of ports) {
    const taken = new Set((ctx.db.prepare('SELECT slot_at FROM slots WHERE port_id = ? AND slot_at >= ? AND slot_at < ? AND booking_id <> ?')
      .all(p.id, from, to, exceptBooking) as { slot_at: number }[]).map((r) => r.slot_at));
    out[p.id] = [];
    for (let t = from; t < to; t += SLOT_MS) {
      const state = t + SLOT_MS <= now ? 'past' : !s.active || !p.in_service || !isOpenAt(s.open_min, s.close_min, t) ? 'closed' : taken.has(t) ? 'booked' : 'free';
      out[p.id].push({ at: t, state });
    }
  }
  return out;
}
