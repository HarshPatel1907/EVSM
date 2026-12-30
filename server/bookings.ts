import {
  BOOKING_DAYS, CONNECTORS, DAY_MS, DURATIONS, EARLY_MINUTES, FREE_CANCEL_MINUTES, GRACE_MINUTES, HOLD_MINUTES, LATE_FEE_PAISE,
  MIN_NOW_MINUTES, REMINDER_MINUTES, SLOT_MS, chargeKw, estimatePaise, isOpenAt, istDayStart, slotFloor,
  type Booking, type BookingStatus, type Connector,
} from '../shared/domain.ts';
import { ApiError, istDate, istTime, notFound, rupees, shortCode, type Ctx } from './lib.ts';
import { simulate } from './meter.ts';
import { balance, notify, post } from './wallet.ts';

const MIN = 60_000;

export interface BookingRow {
  id: number; ref: string; user_id: number; vehicle_id: number; port_id: number; start_at: number; end_at: number;
  status: BookingStatus; tariff_paise: number; amount_paise: number; fee_paise: number; refund_paise: number;
  hold_expires_at: number | null; arrive_by: number | null; payment_method: 'wallet' | 'gateway' | null;
  fault: number; reminded: number; created_at: number;
}
export interface PortRow {
  id: number; station_id: number; label: string; connector: Connector; power_kw: number; tariff_paise: number;
  in_service: number; code: string; ocpp_id: string | null; ocpp_connector: number; ocpp_status: string | null; ocpp_error: string | null;
}
export interface SessionRow {
  id: number; booking_id: number; port_id: number; status: 'starting' | 'charging' | 'completed'; started_at: number;
  ended_at: number | null; start_soc: number; soc: number; battery_kwh: number; max_kw: number; energy_wh: number;
  power_kw: number; seconds: number; cost_paise: number; stop_reason: string | null; simulated: number;
  meter_start_wh: number | null; last_meter_at: number | null;
}
interface VehicleRow { id: number; connectors: string; battery_kwh: number; ac_kw: number; dc_kw: number }

const getRow = async (ctx: Ctx, id: number) => (await ctx.db.get<BookingRow>('SELECT * FROM bookings WHERE id = ?', id))!;
export const getPort = (ctx: Ctx, id: number) => ctx.db.get<PortRow>('SELECT * FROM ports WHERE id = ?', id);
export const getSession = (ctx: Ctx, bookingId: number) =>
  ctx.db.get<SessionRow>('SELECT * FROM sessions WHERE booking_id = ?', bookingId);
const freeSlots = (ctx: Ctx, id: number) => ctx.db.run('DELETE FROM slots WHERE booking_id = ?', id);
const setStatus = (ctx: Ctx, id: number, status: BookingStatus) =>
  ctx.db.run('UPDATE bookings SET status = ? WHERE id = ?', status, id);
const link = (b: { id: number }) => `/bookings/${b.id}`;

export async function own(ctx: Ctx, userId: number, id: number): Promise<BookingRow> {
  const b = await ctx.db.get('SELECT * FROM bookings WHERE id = ? AND user_id = ?', id, userId) as BookingRow | undefined;
  if (!b) throw notFound('Booking');
  return b;
}

export function portOnline(ctx: Ctx, p: PortRow): boolean {
  if (!p.in_service) return false;
  if (!p.ocpp_id) return ctx.config.demo; // Only demo mode may use a port with no real charger behind it.
  return ctx.chargers.isConnected(p.ocpp_id) && !['Faulted', 'Unavailable'].includes(p.ocpp_status ?? '');
}

/* ---------- views ---------- */

const canCancelFree = (ctx: Ctx, b: BookingRow) => b.status === 'pending_payment'
  || (b.status === 'confirmed' && (!!b.fault || ctx.now() <= b.start_at - FREE_CANCEL_MINUTES * MIN));

/** One query however many bookings there are, because the database is a network trip away. */
export async function views(ctx: Ctx, list: BookingRow[]): Promise<Booking[]> {
  const rows = await ctx.db.all(`
    SELECT b.id AS bid, p.id AS pid, p.label, p.code, p.connector, p.power_kw, s.id AS sid, s.name AS sname, s.landmark, s.address, s.lat, s.lng, s.phone, s.photo,
           v.id AS vid, v.name AS vname, v.reg_no, v.battery_kwh, r.rating, r.comment, to_json(x) AS session
    FROM bookings b JOIN ports p ON p.id = b.port_id JOIN stations s ON s.id = p.station_id JOIN vehicles v ON v.id = b.vehicle_id
    LEFT JOIN reviews r ON r.booking_id = b.id LEFT JOIN sessions x ON x.booking_id = b.id WHERE b.id = ANY(?::bigint[])`, list.map((b) => b.id));
  const by = new Map(rows.map((r) => [r.bid, r]));
  const now = ctx.now();
  return list.map((b) => {
    const j = by.get(b.id), s = j.session as SessionRow | null;
    const confirmed = b.status === 'confirmed', freeCancel = canCancelFree(ctx, b);
    return {
      id: b.id, ref: b.ref, status: b.status, startAt: b.start_at, endAt: b.end_at, arriveBy: b.arrive_by,
      tariffPaise: b.tariff_paise, amountPaise: b.amount_paise, feePaise: b.fee_paise, refundPaise: b.refund_paise,
      holdExpiresAt: b.hold_expires_at, paymentMethod: b.payment_method, fault: !!b.fault, createdAt: b.created_at,
      station: { id: j.sid, name: j.sname, landmark: j.landmark, address: j.address, lat: j.lat, lng: j.lng, phone: j.phone, photo: j.photo },
      port: { id: j.pid, label: j.label, connector: j.connector, powerKw: j.power_kw, demoCode: ctx.config.demo ? `ZS-${j.code}` : undefined },
      vehicle: { id: j.vid, name: j.vname, regNo: j.reg_no, batteryKwh: j.battery_kwh },
      session: s && s.status !== 'starting' ? {
        startedAt: s.started_at, endedAt: s.ended_at, startSoc: s.start_soc, soc: s.soc, energyWh: s.energy_wh, powerKw: s.power_kw,
        seconds: s.seconds, costPaise: s.cost_paise, stopReason: s.stop_reason,
        stale: s.status === 'charging' && !s.simulated && now - (s.last_meter_at ?? s.started_at) > 3 * MIN,
      } : null,
      review: j.rating ? { rating: j.rating, comment: j.comment } : null,
      can: {
        pay: b.status === 'pending_payment', cancel: b.status === 'pending_payment' || confirmed, freeCancel,
        reschedule: confirmed && freeCancel, scan: confirmed && now >= b.start_at - EARLY_MINUTES * MIN && now < b.end_at,
      },
    };
  });
}
export const view = async (ctx: Ctx, b: BookingRow) => (await views(ctx, [b]))[0];

/* ---------- slots ---------- */

const blocks = (startAt: number, endAt: number) => {
  const out: number[] = [];
  for (let t = startAt; t < endAt; t += SLOT_MS) out.push(t);
  return out;
};

async function takeSlots(ctx: Ctx, bookingId: number, portId: number, startAt: number, endAt: number): Promise<boolean> {
  const list = blocks(startAt, endAt);
  const got = await ctx.db.run('INSERT INTO slots (port_id, slot_at, booking_id) SELECT ?::bigint, t, ?::bigint FROM unnest(?::bigint[]) AS t ON CONFLICT DO NOTHING', portId, bookingId, list);
  if (got === list.length) return true;
  await freeSlots(ctx, bookingId);
  return false;
}

type Hours = { active: number; open_min: number | null; close_min: number | null };
const hoursOf = async (ctx: Ctx, port: PortRow) => (await ctx.db.get<Hours>('SELECT active, open_min, close_min FROM stations WHERE id = ?', port.station_id))!;

function checkTime(ctx: Ctx, port: PortRow, st: Hours, startAt: number, endAt: number): void {
  const now = ctx.now();
  if (startAt % SLOT_MS !== 0) throw new ApiError(400, 'BAD_SLOT', 'Slots start on the hour or half hour.');
  if (startAt + SLOT_MS - now < MIN_NOW_MINUTES * MIN) throw new ApiError(409, 'SLOT_PAST', 'That time has passed. Pick a later one.');
  if (startAt >= istDayStart(now) + BOOKING_DAYS * DAY_MS) {
    throw new ApiError(400, 'TOO_FAR', `You can book up to ${BOOKING_DAYS} days ahead.`);
  }
  if (!st.active) throw new ApiError(409, 'STATION_CLOSED', 'This station is no longer taking bookings.');
  if (blocks(startAt, endAt).some((t) => !isOpenAt(st.open_min, st.close_min, t))) {
    throw new ApiError(409, 'STATION_CLOSED', 'The station is closed for part of that time.');
  }
  if (!port.in_service) throw new ApiError(409, 'PORT_OFFLINE', `${port.label} is out of service. Pick another port.`);
  if (startAt <= now && !portOnline(ctx, port)) throw new ApiError(409, 'PORT_OFFLINE', `${port.label} is offline right now.`);
}

const vehicleBusy = (ctx: Ctx, vehicleId: number, startAt: number, endAt: number, exceptId: number) =>
  ctx.db.get<{ ref: string }>(`SELECT ref FROM bookings WHERE vehicle_id = ? AND id <> ? AND start_at < ? AND end_at > ?
    AND status IN ('confirmed', 'charging')`, vehicleId, exceptId, endAt, startAt);

export async function alternatives(ctx: Ctx, port: PortRow, startAt: number, minutes: number) {
  const ports = await ctx.db.all<PortRow>('SELECT * FROM ports WHERE station_id = ? AND connector = ? AND in_service = 1 ORDER BY id = ? DESC, id',
    port.station_id, port.connector, port.id);
  const hours = await hoursOf(ctx, port);
  const taken = new Set((await ctx.db.all<{ port_id: number; slot_at: number }>('SELECT port_id, slot_at FROM slots WHERE port_id = ANY(?::bigint[]) AND slot_at >= ? AND slot_at < ?',
    ports.map((p) => p.id), startAt, startAt + 8 * SLOT_MS + minutes * MIN)).map((r) => `${r.port_id}:${r.slot_at}`));
  const out: { portId: number; portLabel: string; startAt: number }[] = [];
  for (let off = 0; off <= 8 && out.length < 4; off++) {
    for (const p of ports) {
      const s = startAt + off * SLOT_MS, e = s + minutes * MIN;
      if (out.length >= 4 || out.some((o) => o.portId === p.id) || blocks(s, e).some((t) => taken.has(`${p.id}:${t}`))) continue;
      try { checkTime(ctx, p, hours, s, e); } catch { continue; }
      out.push({ portId: p.id, portLabel: p.label, startAt: s });
    }
  }
  return out;
}

const slotTaken = async (ctx: Ctx, port: PortRow, startAt: number, minutes: number) =>
  new ApiError(409, 'SLOT_TAKEN', 'Someone just booked that time.', { alternatives: await alternatives(ctx, port, startAt, minutes) });

/* ---------- create, pay, change ---------- */

export function create(ctx: Ctx, userId: number, input: { portId: number; vehicleId: number; startAt: number; minutes: number; remind?: boolean }): Promise<BookingRow> {
  const { portId, vehicleId, startAt, minutes } = input;
  return ctx.db.tx(async () => {
    const port = await getPort(ctx, portId);
    if (!port) throw notFound('Port');
    const v = await ctx.db.get('SELECT * FROM vehicles WHERE id = ? AND user_id = ? AND deleted_at IS NULL', vehicleId, userId) as VehicleRow | undefined;
    if (!v) throw notFound('Vehicle');
    if (!(DURATIONS as readonly number[]).includes(minutes)) throw new ApiError(400, 'BAD_DURATION', 'Pick one of the listed durations.');
    const kw = chargeKw(port.connector, port.power_kw, { acKw: v.ac_kw, dcKw: v.dc_kw });
    if (!(JSON.parse(v.connectors) as string[]).includes(port.connector) || kw <= 0) {
      throw new ApiError(409, 'CONNECTOR_MISMATCH', `This vehicle can't use a ${CONNECTORS[port.connector].label} port.`);
    }
    const endAt = startAt + minutes * MIN;
    checkTime(ctx, port, await hoursOf(ctx, port), startAt, endAt);
    const clash = await vehicleBusy(ctx, v.id, startAt, endAt, 0);
    if (clash) throw new ApiError(409, 'VEHICLE_BUSY', `This vehicle already has booking ${clash.ref} at that time.`);

    // A driver holds one unpaid slot at a time, so nobody can block a station for free.
    const old = await ctx.db.all("SELECT id FROM bookings WHERE user_id = ? AND status = 'pending_payment'", userId) as { id: number }[];
    for (const o of old) { await setStatus(ctx, o.id, 'expired'); await freeSlots(ctx, o.id); }

    const now = ctx.now();
    const amount = estimatePaise(port.connector, port.power_kw, port.tariff_paise,
      { acKw: v.ac_kw, dcKw: v.dc_kw, batteryKwh: v.battery_kwh }, startAt, endAt, now);
    const { id } = (await ctx.db.get<{ id: number }>(`INSERT INTO bookings
      (ref, user_id, vehicle_id, port_id, start_at, end_at, status, tariff_paise, amount_paise, hold_expires_at, created_at, remind)
      VALUES (?, ?, ?, ?, ?, ?, 'pending_payment', ?, ?, ?, ?, ?) RETURNING id`, `ZS${shortCode(6)}`, userId, v.id, port.id, startAt, endAt, port.tariff_paise, amount, now + HOLD_MINUTES * MIN, now, input.remind === false ? 0 : 1))!;
    if (!await takeSlots(ctx, id, port.id, startAt, endAt)) throw await slotTaken(ctx, port, startAt, minutes);
    return await getRow(ctx, id);
  });
}

const arriveBy = (now: number, startAt: number, endAt: number) => Math.min(endAt, Math.max(startAt, now) + GRACE_MINUTES * MIN);

async function confirm(ctx: Ctx, b: BookingRow, method: 'wallet' | 'gateway'): Promise<void> {
  const now = ctx.now();
  await ctx.db.run(`UPDATE bookings SET status = 'confirmed', hold_expires_at = NULL, payment_method = ?, arrive_by = ?, reminded = ? WHERE id = ?`, method, arriveBy(now, b.start_at, b.end_at), now >= b.start_at - REMINDER_MINUTES * MIN ? 1 : 0, b.id);
  const v = await view(ctx, b);
  await notify(ctx, b.user_id, 'booking', 'Booking confirmed', `${v.station.name}, ${v.port.label}. ${istDate(b.start_at)}, ${istTime(b.start_at)}.`, link(b));
}

export function payWithWallet(ctx: Ctx, userId: number, id: number): Promise<BookingRow> {
  return ctx.db.tx(async () => {
    const b = await own(ctx, userId, id);
    if (b.status === 'confirmed') return b; // A repeated tap or a retried request.
    assertPayable(b);
    const have = await balance(ctx, userId);
    if (have < b.amount_paise) {
      throw new ApiError(402, 'INSUFFICIENT_FUNDS', `Your wallet is ${rupees(b.amount_paise - have)} short.`, { shortPaise: b.amount_paise - have });
    }
    await post(ctx, { userId, amount: -b.amount_paise, note: `Booking ${b.ref}`, bookingId: b.id, key: `pay:${b.id}` });
    await confirm(ctx, b, 'wallet');
    return await getRow(ctx, id);
  });
}

export function assertPayable(b: BookingRow): void {
  if (b.status === 'pending_payment') return;
  if (b.status === 'expired') throw new ApiError(410, 'HOLD_EXPIRED', 'We released this slot because it was not paid for in time.');
  throw new ApiError(409, 'NOT_PAYABLE', 'This booking does not need a payment.');
}

/**
 * Money has arrived from the gateway. It may come late (the hold ran out), twice (callback and webhook), or for a
 * booking that was already paid from the wallet. The driver always ends up with the slot or the money.
 */
export function gatewayPaid(ctx: Ctx, paymentId: number, providerPaymentId: string): Promise<void> {
  return ctx.db.tx(async () => {
    const p = await ctx.db.get('SELECT * FROM payments WHERE id = ?', paymentId) as any;
    if (!p || p.status === 'paid') return;
    const done = (outcome: string) => ctx.db.run("UPDATE payments SET status = 'paid', provider_payment_id = ?, outcome = ? WHERE id = ?", providerPaymentId, outcome, paymentId);
    if (p.booking_id === null) {
      await post(ctx, { userId: p.user_id, amount: p.amount_paise, note: 'Added money', key: `topup:${p.id}` });
      await notify(ctx, p.user_id, 'payment', 'Money added', `${rupees(p.amount_paise)} is in your wallet.`, '/wallet');
      await done('wallet');
      return;
    }
    const b = await getRow(ctx, p.booking_id);
    const held = b.status === 'pending_payment';
    const canRetake = b.status === 'expired' && b.end_at > ctx.now() + MIN_NOW_MINUTES * MIN
      && !!(await getPort(ctx, b.port_id))?.in_service && !await vehicleBusy(ctx, b.vehicle_id, b.start_at, b.end_at, b.id);
    if (held || (canRetake && await takeSlots(ctx, b.id, b.port_id, b.start_at, b.end_at))) {
      await confirm(ctx, b, 'gateway');
      await notify(ctx, p.user_id, 'payment', 'Payment received', `${rupees(p.amount_paise)} for booking ${b.ref}.`, link(b));
      await done('booking');
    } else {
      await post(ctx, { userId: p.user_id, amount: p.amount_paise, note: `Payment returned, booking ${b.ref}`, bookingId: b.id, key: `late:${p.id}` });
      await notify(ctx, p.user_id, 'payment', 'Payment moved to your wallet',
        `The slot for ${b.ref} was already released, so ${rupees(p.amount_paise)} is in your wallet.`, '/wallet');
      await done('wallet');
    }
  });
}

/** Ends an unstarted paid booking, keeping `fee` and returning the rest to the wallet. */
async function release(ctx: Ctx, b: BookingRow, status: 'cancelled' | 'no_show', fee: number, note: string): Promise<number> {
  const refund = b.amount_paise - fee;
  await ctx.db.run('UPDATE bookings SET status = ?, fee_paise = ?, refund_paise = ? WHERE id = ?', status, fee, refund, b.id);
  await freeSlots(ctx, b.id);
  await post(ctx, { userId: b.user_id, amount: refund, note: `${note} ${b.ref}`, bookingId: b.id, key: `refund:${b.id}` });
  return refund;
}

const starting = async (ctx: Ctx, id: number) => (await getSession(ctx, id))?.status === 'starting';

export function cancel(ctx: Ctx, userId: number, id: number): Promise<BookingRow> {
  return ctx.db.tx(async () => {
    const b = await own(ctx, userId, id);
    if (b.status === 'cancelled') return b;
    if (b.status === 'pending_payment') {
      await setStatus(ctx, id, 'cancelled');
      await freeSlots(ctx, id);
      return await getRow(ctx, id);
    }
    if (b.status === 'charging' || await starting(ctx, id)) throw new ApiError(409, 'CHARGING', 'Stop charging first.');
    if (b.status !== 'confirmed') throw new ApiError(409, 'NOT_CANCELLABLE', 'This booking has already ended.');
    const fee = canCancelFree(ctx, b) ? 0 : Math.min(LATE_FEE_PAISE, b.amount_paise);
    const refund = await release(ctx, b, 'cancelled', fee, 'Refund for');
    await notify(ctx, userId, 'booking', 'Booking cancelled',
      refund ? `${rupees(refund)} is back in your wallet.${fee ? ` A ${rupees(fee)} late fee was kept.` : ''}` : `A ${rupees(fee)} late fee was kept.`, link(b));
    return await getRow(ctx, id);
  });
}

export function reschedule(ctx: Ctx, userId: number, id: number, startAt: number, portId?: number): Promise<BookingRow> {
  return ctx.db.tx(async () => {
    const b = await own(ctx, userId, id);
    if (b.status !== 'confirmed' || await starting(ctx, id)) throw new ApiError(409, 'NOT_MOVABLE', 'Only an upcoming booking can be moved.');
    if (!canCancelFree(ctx, b)) {
      throw new ApiError(409, 'TOO_LATE', `Bookings can be moved up to ${FREE_CANCEL_MINUTES} minutes before they start.`);
    }
    const from = (await getPort(ctx, b.port_id))!;
    const port = portId ? await getPort(ctx, portId) : from;
    if (!port || port.station_id !== from.station_id || port.connector !== from.connector) {
      throw new ApiError(400, 'BAD_PORT', 'Pick a port with the same connector at this station.');
    }
    const endAt = startAt + (b.end_at - b.start_at);
    checkTime(ctx, port, await hoursOf(ctx, port), startAt, endAt);
    if (startAt <= ctx.now()) throw new ApiError(409, 'SLOT_PAST', 'Pick a slot that has not started yet.');
    const clash = await vehicleBusy(ctx, b.vehicle_id, startAt, endAt, b.id);
    if (clash) throw new ApiError(409, 'VEHICLE_BUSY', `This vehicle already has booking ${clash.ref} at that time.`);
    await freeSlots(ctx, id);
    if (!await takeSlots(ctx, id, port.id, startAt, endAt)) throw await slotTaken(ctx, port, startAt, (endAt - startAt) / MIN);
    const now = ctx.now();
    await ctx.db.run('UPDATE bookings SET port_id = ?, start_at = ?, end_at = ?, arrive_by = ?, fault = 0, reminded = ? WHERE id = ?', port.id, startAt, endAt, arriveBy(now, startAt, endAt), now >= startAt - REMINDER_MINUTES * MIN ? 1 : 0, id);
    await notify(ctx, userId, 'booking', 'Booking moved', `Now ${istDate(startAt)}, ${istTime(startAt)} on ${port.label}.`, link(b));
    return await getRow(ctx, id);
  });
}

/* ---------- charging ---------- */

/** Accepts a sticker code, or the link printed in its QR. */
export function parseCode(raw: string): string {
  const m = /\/q\/([A-Za-z0-9-]+)/.exec(raw);
  const c = (m ? m[1] : raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.startsWith('ZS') && c.length > 6 ? c.slice(2) : c;
}

export async function checkCode(ctx: Ctx, userId: number, id: number, raw: string): Promise<BookingRow> {
  const b = await own(ctx, userId, id);
  const now = ctx.now();
  if (b.status === 'charging') throw new ApiError(409, 'ALREADY_CHARGING', 'This booking is already charging.');
  if (b.status !== 'confirmed') throw new ApiError(409, 'NOT_CONFIRMED', 'This booking is not active.');
  const scanned = await ctx.db.get('SELECT * FROM ports WHERE code = ?', parseCode(raw)) as PortRow | undefined;
  if (!scanned) throw new ApiError(404, 'CODE_UNKNOWN', "That isn't a Zapstation code. Check the sticker on the charger.");
  const mine = (await getPort(ctx, b.port_id))!;
  if (scanned.id !== mine.id) {
    const other = await ctx.db.get(`SELECT id FROM bookings WHERE user_id = ? AND port_id = ? AND status = 'confirmed' AND start_at <= ? AND end_at > ?`, userId, scanned.id, now + EARLY_MINUTES * MIN, now) as { id: number } | undefined;
    if (other) throw new ApiError(409, 'WRONG_BOOKING', 'That code belongs to your other booking.', { bookingId: other.id });
    if (scanned.station_id !== mine.station_id) throw new ApiError(409, 'WRONG_STATION', 'That charger is at a different station from your booking.');
    throw new ApiError(409, 'WRONG_PORT', `That's ${scanned.label}. Your booking is for ${mine.label}.`);
  }
  if (now < b.start_at - EARLY_MINUTES * MIN) {
    throw new ApiError(409, 'TOO_EARLY', `You can plug in from ${istTime(b.start_at - EARLY_MINUTES * MIN)}.`);
  }
  if (now >= b.end_at) throw new ApiError(409, 'SLOT_OVER', 'This slot has ended.');
  const busy = await ctx.db.get("SELECT booking_id FROM sessions WHERE port_id = ? AND status IN ('starting', 'charging')", mine.id) as { booking_id: number } | undefined;
  const prior = now < b.start_at && await ctx.db.get('SELECT 1 FROM slots WHERE port_id = ? AND slot_at = ? AND booking_id <> ?', mine.id, slotFloor(now), b.id);
  if (busy?.booking_id === b.id) throw new ApiError(409, 'STARTING', 'The charger is already starting.');
  if (busy || prior) throw new ApiError(409, 'PORT_BUSY', `${mine.label} is still in use. Your slot starts at ${istTime(b.start_at)}.`);
  return b;
}

export async function start(ctx: Ctx, userId: number, id: number, code: string, soc: number): Promise<BookingRow> {
  const { port, ref } = await ctx.db.tx(async () => {
    const b = await checkCode(ctx, userId, id, code);
    const p = (await getPort(ctx, b.port_id))!;
    const v = (await ctx.db.get<VehicleRow>('SELECT * FROM vehicles WHERE id = ?', b.vehicle_id))!;
    await ctx.db.run(`INSERT INTO sessions (booking_id, port_id, status, started_at, start_soc, soc, battery_kwh, max_kw, simulated)
      VALUES (?, ?, 'starting', ?, ?, ?, ?, ?, ?)`,
    id, p.id, ctx.now(), soc, soc, v.battery_kwh, chargeKw(p.connector, p.power_kw, { acKw: v.ac_kw, dcKw: v.dc_kw }), p.ocpp_id ? 0 : 1);
    return { port: p, ref: b.ref };
  });
  try {
    if (!portOnline(ctx, port)) throw new Error('offline');
    if (port.ocpp_id) await ctx.chargers.start(port.ocpp_id, port.ocpp_connector, ref, async () => !await starting(ctx, id));
    else await sessionStarted(ctx, id, null);
  } catch {
    // The charger may have confirmed just as we gave up. If so the session is live, not failed.
    const failed = await ctx.db.tx(async () => {
      if (!await ctx.db.run("DELETE FROM sessions WHERE booking_id = ? AND status = 'starting'", id)) return (await getSession(ctx, id)) === undefined;
      await ctx.db.run('UPDATE bookings SET fault = 1 WHERE id = ?', id);
      return true;
    });
    if (failed) throw new ApiError(503, 'CHARGER_NOT_RESPONDING', `${port.label} didn't respond. Check the plug is pushed in, then try again.`);
  }
  return await own(ctx, userId, id);
}

/** Returns false, changing nothing, if we already gave up waiting for this charger. */
export function sessionStarted(ctx: Ctx, bookingId: number, meterStartWh: number | null): Promise<boolean> {
  return ctx.db.tx(async () => {
    const n = await ctx.db.run(`UPDATE sessions SET status = 'charging', started_at = ?, meter_start_wh = ?, last_meter_at = ?,
      power_kw = CASE simulated WHEN 1 THEN max_kw ELSE 0 END WHERE booking_id = ? AND status = 'starting'`, ctx.now(), meterStartWh, ctx.now(), bookingId);
    if (!n) return false;
    const b = await getRow(ctx, bookingId);
    await ctx.db.run("UPDATE bookings SET status = 'charging', fault = 0 WHERE id = ?", bookingId);
    await notify(ctx, b.user_id, 'charging', 'Charging started', `Booking ${b.ref} is charging.`, link(b));
    return true;
  });
}

const costOf = (b: BookingRow, energyWh: number) => Math.min(b.amount_paise, Math.round((energyWh * b.tariff_paise) / 1000));

/** Closes a session: charges for the energy used and returns the rest of the prepayment. */
export function settle(ctx: Ctx, bookingId: number, reason: string): Promise<void> {
  return ctx.db.tx(async () => {
    const s = await getSession(ctx, bookingId);
    if (!s || s.status !== 'charging') return;
    const b = await getRow(ctx, bookingId);
    const cost = costOf(b, s.energy_wh);
    const refund = b.amount_paise - cost;
    await ctx.db.run("UPDATE sessions SET status = 'completed', ended_at = ?, power_kw = 0, cost_paise = ?, stop_reason = ? WHERE id = ?", ctx.now(), cost, reason, s.id);
    await ctx.db.run("UPDATE bookings SET status = 'completed', refund_paise = ? WHERE id = ?", refund, b.id);
    await freeSlots(ctx, b.id);
    await post(ctx, { userId: b.user_id, amount: refund, note: `Unused from ${b.ref}`, bookingId: b.id, key: `refund:${b.id}` });
    await notify(ctx, b.user_id, 'charging', 'Charging finished',
      `${(s.energy_wh / 1000).toFixed(2)} kWh for ${rupees(cost)}.${refund ? ` ${rupees(refund)} unused is back in your wallet.` : ''}`, link(b));
  });
}

/** Records a reading from a real charger. Returns a reason if charging should stop now. */
export function recordMeter(ctx: Ctx, bookingId: number, m: { energyWh?: number; powerKw?: number; soc?: number }): Promise<string | null> {
  return ctx.db.tx(async () => {
    const s = await getSession(ctx, bookingId);
    if (!s || s.status !== 'charging') return null;
    // A charger that sends nonsense keeps its last good reading.
    const energy = Number.isFinite(m.energyWh) ? Math.max(s.energy_wh, m.energyWh!) : s.energy_wh;
    const soc = Math.min(100, m.soc ?? s.start_soc + (energy / (s.battery_kwh * 1000)) * 100);
    const b = await getRow(ctx, bookingId);
    await ctx.db.run('UPDATE sessions SET energy_wh = ?, power_kw = ?, soc = ?, seconds = ?, cost_paise = ?, last_meter_at = ? WHERE id = ?',
      energy, m.powerKw ?? s.power_kw, soc, Math.round((ctx.now() - s.started_at) / 1000), costOf(b, energy), ctx.now(), s.id);
    return energy * b.tariff_paise >= b.amount_paise * 1000 ? 'prepaid_used' : null;
  });
}

function refreshSimulated(ctx: Ctx, bookingId: number): Promise<void> {
  return ctx.db.tx(async () => {
    const s = await getSession(ctx, bookingId);
    if (!s || s.status !== 'charging') return;
    const b = await getRow(ctx, bookingId);
    // Sped up for demos, but never beyond what the booked time allows.
    const booked = (b.end_at - s.started_at) / 1000;
    const wanted = ((ctx.now() - s.started_at) / 1000) * ctx.config.simSpeed;
    const seconds = Math.max(0, Math.min(booked, wanted));
    let m = simulate(s.start_soc, s.battery_kwh, s.max_kw, seconds);
    let used = seconds, reason: string | null = m.soc >= 100 ? 'battery_full' : wanted >= booked ? 'slot_ended' : null;
    const capWh = (b.amount_paise * 1000) / b.tariff_paise;
    if (m.energyWh >= capWh) { m = { ...m, energyWh: capWh }; reason ??= 'prepaid_used'; }
    if (m.soc >= 100) { while (used > 10 && simulate(s.start_soc, s.battery_kwh, s.max_kw, used - 10).soc >= 100) used -= 10; }
    await ctx.db.run('UPDATE sessions SET energy_wh = ?, power_kw = ?, soc = ?, seconds = ?, cost_paise = ? WHERE id = ?',
      m.energyWh, m.powerKw, m.soc, Math.round(used), costOf(b, m.energyWh), s.id);
    if (reason) await settle(ctx, bookingId, reason);
  });
}

export async function refreshSession(ctx: Ctx, bookingId: number): Promise<void> {
  const s = await getSession(ctx, bookingId);
  if (!s || s.status !== 'charging') return;
  if (s.simulated) { await refreshSimulated(ctx, bookingId); return; }
  const b = await getRow(ctx, bookingId), now = ctx.now();
  if (now < b.end_at) return;
  if (now > b.end_at + 10 * MIN) { await settle(ctx, bookingId, 'charger_lost'); return; } // Bill only what was last measured.
  const port = (await getPort(ctx, s.port_id))!;
  ctx.chargers.stop(port.ocpp_id!, s.booking_id, 'slot_ended').catch(() => {}); // Not waited for: a charger can take 20 seconds.
}

export async function stop(ctx: Ctx, userId: number, id: number): Promise<BookingRow> {
  const b = await own(ctx, userId, id);
  await refreshSession(ctx, id);
  const s = await getSession(ctx, id);
  if (!s || s.status === 'starting') throw new ApiError(409, 'NOT_CHARGING', 'This booking is not charging.');
  if (s.status === 'completed') return await own(ctx, userId, id);
  const port = (await getPort(ctx, b.port_id))!;
  if (s.simulated) await settle(ctx, id, 'stopped_by_driver');
  else {
    try { await ctx.chargers.stop(port.ocpp_id!, id, 'stopped_by_driver'); } catch {
      if ((await getSession(ctx, id))?.status === 'charging') {
        throw new ApiError(503, 'CHARGER_NOT_RESPONDING', "The charger didn't confirm. Press the stop button on the charger itself.");
      }
    }
  }
  return await own(ctx, userId, id);
}

/** Frees a driver whose port has been taken out of service. */
export async function markFaulted(ctx: Ctx, portId: number, why: string): Promise<void> {
  const rows = await ctx.db.all("SELECT * FROM bookings WHERE port_id = ? AND status = 'confirmed' AND fault = 0", portId) as BookingRow[];
  for (const b of rows) {
    await ctx.db.run('UPDATE bookings SET fault = 1 WHERE id = ?', b.id);
    await notify(ctx, b.user_id, 'booking', 'Your port is out of service', `${why} Move booking ${b.ref} or cancel it for a full refund.`, link(b));
  }
}

/* ---------- clock ---------- */

const clocks = new WeakMap<Ctx, { at: number; running: Promise<void> | null }>();

/** Applies everything that happens because time passed. Call it as often as you like: it does the work at most once a second. */
export function tick(ctx: Ctx): Promise<void> {
  let c = clocks.get(ctx);
  if (!c) clocks.set(ctx, c = { at: -Infinity, running: null });
  const clock = c, now = ctx.now();
  if (clock.running) return clock.running;
  if (now >= clock.at && now < clock.at + 1000) return Promise.resolve();
  return clock.running = advance(ctx, now).then(() => { clock.at = now; }).finally(() => { clock.running = null; });
}

async function advance(ctx: Ctx, now: number): Promise<void> {
  const { db } = ctx;
  // Usually nothing is due, and finding that out takes one query and no lock.
  const { due, charging } = (await db.get<{ due: boolean; charging: number[] | null }>(`SELECT
    EXISTS (SELECT 1 FROM bookings WHERE status = 'pending_payment' AND hold_expires_at <= ?)
    OR EXISTS (SELECT 1 FROM bookings WHERE status = 'confirmed' AND (CASE WHEN fault = 1 THEN end_at ELSE arrive_by END) <= ?)
    OR EXISTS (SELECT 1 FROM bookings WHERE status = 'confirmed' AND remind = 1 AND reminded = 0 AND start_at <= ?)
    OR EXISTS (SELECT 1 FROM sessions WHERE status = 'starting' AND started_at < ?) AS due,
    (SELECT json_agg(booking_id) FROM sessions WHERE status = 'charging') AS charging`, now, now, now + REMINDER_MINUTES * MIN, now - 2 * MIN))!;
  if (due) await db.tx(async () => {
    for (const b of await db.all("SELECT id FROM bookings WHERE status = 'pending_payment' AND hold_expires_at <= ?", now) as BookingRow[]) {
      await setStatus(ctx, b.id, 'expired');
      await freeSlots(ctx, b.id);
    }
    await db.run("DELETE FROM sessions WHERE status = 'starting' AND started_at < ?", now - 2 * MIN);
    for (const b of await db.all("SELECT * FROM bookings WHERE status = 'confirmed' AND arrive_by <= ?", now) as BookingRow[]) {
      if (await starting(ctx, b.id)) continue;
      if (b.fault) {
        // The charger failed them, so they keep the whole slot to retry and then get everything back.
        if (now < b.end_at) continue;
        const refund = await release(ctx, b, 'cancelled', 0, 'Refund for');
        await notify(ctx, b.user_id, 'booking', 'Booking refunded', `The charger didn't work, so ${rupees(refund)} is back in your wallet.`, link(b));
        continue;
      }
      const fee = Math.min(LATE_FEE_PAISE, b.amount_paise);
      const refund = await release(ctx, b, 'no_show', fee, 'Refund for');
      await notify(ctx, b.user_id, 'booking', 'Slot released',
        `You hadn't plugged in by ${istTime(b.arrive_by!)}. ${rupees(fee)} was kept${refund ? ` and ${rupees(refund)} is back in your wallet` : ''}.`, link(b));
    }
    for (const b of await db.all("SELECT * FROM bookings WHERE status = 'confirmed' AND remind = 1 AND reminded = 0 AND start_at <= ?", now + REMINDER_MINUTES * MIN) as BookingRow[]) {
      await db.run('UPDATE bookings SET reminded = 1 WHERE id = ?', b.id);
      const v = await view(ctx, b);
      await notify(ctx, b.user_id, 'booking', `Charging at ${istTime(b.start_at)}`, `${v.station.name}, ${v.port.label}. Scan the QR code on the charger when you arrive.`, link(b));
    }
  });
  for (const id of charging ?? []) await refreshSession(ctx, id);
}
