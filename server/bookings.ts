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
  in_service: number; code: string; ocpp_id: string | null; ocpp_connector: number; ocpp_status: string | null;
}
export interface SessionRow {
  id: number; booking_id: number; port_id: number; status: 'starting' | 'charging' | 'completed'; started_at: number;
  ended_at: number | null; start_soc: number; soc: number; battery_kwh: number; max_kw: number; energy_wh: number;
  power_kw: number; seconds: number; cost_paise: number; stop_reason: string | null; simulated: number;
  meter_start_wh: number | null; last_meter_at: number | null;
}
interface VehicleRow { id: number; connectors: string; battery_kwh: number; ac_kw: number; dc_kw: number }

const getRow = (ctx: Ctx, id: number) => ctx.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id) as BookingRow;
export const getPort = (ctx: Ctx, id: number) => ctx.db.prepare('SELECT * FROM ports WHERE id = ?').get(id) as PortRow | undefined;
export const getSession = (ctx: Ctx, bookingId: number) =>
  ctx.db.prepare('SELECT * FROM sessions WHERE booking_id = ?').get(bookingId) as SessionRow | undefined;
const freeSlots = (ctx: Ctx, id: number) => ctx.db.prepare('DELETE FROM slots WHERE booking_id = ?').run(id);
const setStatus = (ctx: Ctx, id: number, status: BookingStatus) =>
  ctx.db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, id);
const link = (b: { id: number }) => `/bookings/${b.id}`;

export function own(ctx: Ctx, userId: number, id: number): BookingRow {
  const b = ctx.db.prepare('SELECT * FROM bookings WHERE id = ? AND user_id = ?').get(id, userId) as BookingRow | undefined;
  if (!b) throw notFound('Booking');
  return b;
}

export function portOnline(ctx: Ctx, p: PortRow): boolean {
  if (!p.in_service) return false;
  if (!p.ocpp_id) return ctx.config.demo; // Only demo mode may use a port with no real charger behind it.
  return ctx.chargers.isConnected(p.ocpp_id) && !['Faulted', 'Unavailable'].includes(p.ocpp_status ?? '');
}

/* ---------- views ---------- */

export function view(ctx: Ctx, b: BookingRow): Booking {
  const now = ctx.now();
  const j = ctx.db.prepare(`
    SELECT p.label, p.code, p.connector, p.power_kw, s.id AS sid, s.name AS sname, s.landmark, s.address, s.lat, s.lng, s.phone, s.photo,
           v.id AS vid, v.name AS vname, v.reg_no, v.battery_kwh, r.rating, r.comment
    FROM ports p JOIN stations s ON s.id = p.station_id JOIN vehicles v ON v.id = ?
    LEFT JOIN reviews r ON r.booking_id = ? WHERE p.id = ?`).get(b.vehicle_id, b.id, b.port_id) as any;
  const s = getSession(ctx, b.id);
  const confirmed = b.status === 'confirmed';
  const freeCancel = b.status === 'pending_payment' || (confirmed && (!!b.fault || now <= b.start_at - FREE_CANCEL_MINUTES * MIN));
  return {
    id: b.id, ref: b.ref, status: b.status, startAt: b.start_at, endAt: b.end_at, arriveBy: b.arrive_by,
    tariffPaise: b.tariff_paise, amountPaise: b.amount_paise, feePaise: b.fee_paise, refundPaise: b.refund_paise,
    holdExpiresAt: b.hold_expires_at, paymentMethod: b.payment_method, fault: !!b.fault, createdAt: b.created_at,
    station: { id: j.sid, name: j.sname, landmark: j.landmark, address: j.address, lat: j.lat, lng: j.lng, phone: j.phone, photo: j.photo },
    port: { id: b.port_id, label: j.label, connector: j.connector, powerKw: j.power_kw, demoCode: ctx.config.demo ? `ZS-${j.code}` : undefined },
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
}

/* ---------- slots ---------- */

const blocks = (startAt: number, endAt: number) => {
  const out: number[] = [];
  for (let t = startAt; t < endAt; t += SLOT_MS) out.push(t);
  return out;
};

function takeSlots(ctx: Ctx, bookingId: number, portId: number, startAt: number, endAt: number): boolean {
  const ins = ctx.db.prepare('INSERT OR IGNORE INTO slots (port_id, slot_at, booking_id) VALUES (?, ?, ?)');
  const list = blocks(startAt, endAt);
  if (list.reduce((n, t) => n + ins.run(portId, t, bookingId).changes, 0) === list.length) return true;
  freeSlots(ctx, bookingId);
  return false;
}

function checkTime(ctx: Ctx, port: PortRow, startAt: number, endAt: number): void {
  const now = ctx.now();
  if (startAt % SLOT_MS !== 0) throw new ApiError(400, 'BAD_SLOT', 'Slots start on the hour or half hour.');
  if (startAt + SLOT_MS - now < MIN_NOW_MINUTES * MIN) throw new ApiError(409, 'SLOT_PAST', 'That time has passed. Pick a later one.');
  if (startAt >= istDayStart(now) + BOOKING_DAYS * DAY_MS) {
    throw new ApiError(400, 'TOO_FAR', `You can book up to ${BOOKING_DAYS} days ahead.`);
  }
  const st = ctx.db.prepare('SELECT active, open_min, close_min FROM stations WHERE id = ?').get(port.station_id) as any;
  if (!st.active) throw new ApiError(409, 'STATION_CLOSED', 'This station is no longer taking bookings.');
  if (blocks(startAt, endAt).some((t) => !isOpenAt(st.open_min, st.close_min, t))) {
    throw new ApiError(409, 'STATION_CLOSED', 'The station is closed for part of that time.');
  }
  if (!port.in_service) throw new ApiError(409, 'PORT_OFFLINE', `${port.label} is out of service. Pick another port.`);
  if (startAt <= now && !portOnline(ctx, port)) throw new ApiError(409, 'PORT_OFFLINE', `${port.label} is offline right now.`);
}

const vehicleBusy = (ctx: Ctx, vehicleId: number, startAt: number, endAt: number, exceptId: number) =>
  ctx.db.prepare(`SELECT ref FROM bookings WHERE vehicle_id = ? AND id <> ? AND start_at < ? AND end_at > ?
    AND status IN ('confirmed', 'charging')`).get(vehicleId, exceptId, endAt, startAt) as { ref: string } | undefined;

export function alternatives(ctx: Ctx, port: PortRow, startAt: number, minutes: number) {
  const ports = ctx.db.prepare('SELECT * FROM ports WHERE station_id = ? AND connector = ? AND in_service = 1 ORDER BY id = ? DESC, id')
    .all(port.station_id, port.connector, port.id) as PortRow[];
  const taken = ctx.db.prepare('SELECT 1 FROM slots WHERE port_id = ? AND slot_at >= ? AND slot_at < ?');
  const out: { portId: number; portLabel: string; startAt: number }[] = [];
  for (let off = 0; off <= 8 && out.length < 4; off++) {
    for (const p of ports) {
      const s = startAt + off * SLOT_MS, e = s + minutes * MIN;
      if (out.length >= 4 || out.some((o) => o.portId === p.id) || taken.get(p.id, s, e)) continue;
      try { checkTime(ctx, p, s, e); } catch { continue; }
      out.push({ portId: p.id, portLabel: p.label, startAt: s });
    }
  }
  return out;
}

const slotTaken = (ctx: Ctx, port: PortRow, startAt: number, minutes: number) =>
  new ApiError(409, 'SLOT_TAKEN', 'Someone just booked that time.', { alternatives: alternatives(ctx, port, startAt, minutes) });

/* ---------- create, pay, change ---------- */

export function create(ctx: Ctx, userId: number, input: { portId: number; vehicleId: number; startAt: number; minutes: number; remind?: boolean }): BookingRow {
  const { portId, vehicleId, startAt, minutes } = input;
  return ctx.db.transaction(() => {
    const port = getPort(ctx, portId);
    if (!port) throw notFound('Port');
    const v = ctx.db.prepare('SELECT * FROM vehicles WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(vehicleId, userId) as VehicleRow | undefined;
    if (!v) throw notFound('Vehicle');
    if (!(DURATIONS as readonly number[]).includes(minutes)) throw new ApiError(400, 'BAD_DURATION', 'Pick one of the listed durations.');
    const kw = chargeKw(port.connector, port.power_kw, { acKw: v.ac_kw, dcKw: v.dc_kw });
    if (!(JSON.parse(v.connectors) as string[]).includes(port.connector) || kw <= 0) {
      throw new ApiError(409, 'CONNECTOR_MISMATCH', `This vehicle can't use a ${CONNECTORS[port.connector].label} port.`);
    }
    const endAt = startAt + minutes * MIN;
    checkTime(ctx, port, startAt, endAt);
    const clash = vehicleBusy(ctx, v.id, startAt, endAt, 0);
    if (clash) throw new ApiError(409, 'VEHICLE_BUSY', `This vehicle already has booking ${clash.ref} at that time.`);

    // A driver holds one unpaid slot at a time, so nobody can block a station for free.
    const old = ctx.db.prepare("SELECT id FROM bookings WHERE user_id = ? AND status = 'pending_payment'").all(userId) as { id: number }[];
    for (const o of old) { setStatus(ctx, o.id, 'expired'); freeSlots(ctx, o.id); }

    const now = ctx.now();
    const amount = estimatePaise(port.connector, port.power_kw, port.tariff_paise,
      { acKw: v.ac_kw, dcKw: v.dc_kw, batteryKwh: v.battery_kwh }, startAt, endAt, now);
    const id = Number(ctx.db.prepare(`INSERT INTO bookings
      (ref, user_id, vehicle_id, port_id, start_at, end_at, status, tariff_paise, amount_paise, hold_expires_at, created_at, remind)
      VALUES (?, ?, ?, ?, ?, ?, 'pending_payment', ?, ?, ?, ?, ?)`)
      .run(`ZS${shortCode(6)}`, userId, v.id, port.id, startAt, endAt, port.tariff_paise, amount, now + HOLD_MINUTES * MIN, now, input.remind === false ? 0 : 1).lastInsertRowid);
    if (!takeSlots(ctx, id, port.id, startAt, endAt)) throw slotTaken(ctx, port, startAt, minutes);
    return getRow(ctx, id);
  })();
}

const arriveBy = (now: number, startAt: number, endAt: number) => Math.min(endAt, Math.max(startAt, now) + GRACE_MINUTES * MIN);

function confirm(ctx: Ctx, b: BookingRow, method: 'wallet' | 'gateway'): void {
  const now = ctx.now();
  ctx.db.prepare(`UPDATE bookings SET status = 'confirmed', hold_expires_at = NULL, payment_method = ?, arrive_by = ?, reminded = ? WHERE id = ?`)
    .run(method, arriveBy(now, b.start_at, b.end_at), now >= b.start_at - REMINDER_MINUTES * MIN ? 1 : 0, b.id);
  const v = view(ctx, b);
  notify(ctx, b.user_id, 'booking', 'Booking confirmed', `${v.station.name}, ${v.port.label}. ${istDate(b.start_at)}, ${istTime(b.start_at)}.`, link(b));
}

export function payWithWallet(ctx: Ctx, userId: number, id: number): BookingRow {
  return ctx.db.transaction(() => {
    const b = own(ctx, userId, id);
    if (b.status === 'confirmed') return b; // A repeated tap or a retried request.
    assertPayable(b);
    const have = balance(ctx, userId);
    if (have < b.amount_paise) {
      throw new ApiError(402, 'INSUFFICIENT_FUNDS', `Your wallet is ${rupees(b.amount_paise - have)} short.`, { shortPaise: b.amount_paise - have });
    }
    post(ctx, { userId, amount: -b.amount_paise, note: `Booking ${b.ref}`, bookingId: b.id, key: `pay:${b.id}` });
    confirm(ctx, b, 'wallet');
    return getRow(ctx, id);
  })();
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
export function gatewayPaid(ctx: Ctx, paymentId: number, providerPaymentId: string): void {
  ctx.db.transaction(() => {
    const p = ctx.db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as any;
    if (!p || p.status === 'paid') return;
    const done = (outcome: string) => ctx.db.prepare("UPDATE payments SET status = 'paid', provider_payment_id = ?, outcome = ? WHERE id = ?")
      .run(providerPaymentId, outcome, paymentId);
    if (p.booking_id === null) {
      post(ctx, { userId: p.user_id, amount: p.amount_paise, note: 'Added money', key: `topup:${p.id}` });
      notify(ctx, p.user_id, 'payment', 'Money added', `${rupees(p.amount_paise)} is in your wallet.`, '/wallet');
      done('wallet');
      return;
    }
    const b = getRow(ctx, p.booking_id);
    const held = b.status === 'pending_payment';
    const canRetake = b.status === 'expired' && b.end_at > ctx.now() + MIN_NOW_MINUTES * MIN
      && !!getPort(ctx, b.port_id)?.in_service && !vehicleBusy(ctx, b.vehicle_id, b.start_at, b.end_at, b.id);
    if (held || (canRetake && takeSlots(ctx, b.id, b.port_id, b.start_at, b.end_at))) {
      confirm(ctx, b, 'gateway');
      notify(ctx, p.user_id, 'payment', 'Payment received', `${rupees(p.amount_paise)} for booking ${b.ref}.`, link(b));
      done('booking');
    } else {
      post(ctx, { userId: p.user_id, amount: p.amount_paise, note: `Payment returned, booking ${b.ref}`, bookingId: b.id, key: `late:${p.id}` });
      notify(ctx, p.user_id, 'payment', 'Payment moved to your wallet',
        `The slot for ${b.ref} was already released, so ${rupees(p.amount_paise)} is in your wallet.`, '/wallet');
      done('wallet');
    }
  })();
}

/** Ends an unstarted paid booking, keeping `fee` and returning the rest to the wallet. */
function release(ctx: Ctx, b: BookingRow, status: 'cancelled' | 'no_show', fee: number, note: string): number {
  const refund = b.amount_paise - fee;
  ctx.db.prepare('UPDATE bookings SET status = ?, fee_paise = ?, refund_paise = ? WHERE id = ?').run(status, fee, refund, b.id);
  freeSlots(ctx, b.id);
  post(ctx, { userId: b.user_id, amount: refund, note: `${note} ${b.ref}`, bookingId: b.id, key: `refund:${b.id}` });
  return refund;
}

const starting = (ctx: Ctx, id: number) => getSession(ctx, id)?.status === 'starting';

export function cancel(ctx: Ctx, userId: number, id: number): BookingRow {
  return ctx.db.transaction(() => {
    const b = own(ctx, userId, id);
    if (b.status === 'cancelled') return b;
    if (b.status === 'pending_payment') {
      setStatus(ctx, id, 'cancelled');
      freeSlots(ctx, id);
      return getRow(ctx, id);
    }
    if (b.status === 'charging' || starting(ctx, id)) throw new ApiError(409, 'CHARGING', 'Stop charging first.');
    if (b.status !== 'confirmed') throw new ApiError(409, 'NOT_CANCELLABLE', 'This booking has already ended.');
    const fee = view(ctx, b).can.freeCancel ? 0 : Math.min(LATE_FEE_PAISE, b.amount_paise);
    const refund = release(ctx, b, 'cancelled', fee, 'Refund for');
    notify(ctx, userId, 'booking', 'Booking cancelled',
      refund ? `${rupees(refund)} is back in your wallet.${fee ? ` A ${rupees(fee)} late fee was kept.` : ''}` : `A ${rupees(fee)} late fee was kept.`, link(b));
    return getRow(ctx, id);
  })();
}

export function reschedule(ctx: Ctx, userId: number, id: number, startAt: number, portId?: number): BookingRow {
  return ctx.db.transaction(() => {
    const b = own(ctx, userId, id);
    if (b.status !== 'confirmed' || starting(ctx, id)) throw new ApiError(409, 'NOT_MOVABLE', 'Only an upcoming booking can be moved.');
    if (!view(ctx, b).can.reschedule) {
      throw new ApiError(409, 'TOO_LATE', `Bookings can be moved up to ${FREE_CANCEL_MINUTES} minutes before they start.`);
    }
    const from = getPort(ctx, b.port_id)!;
    const port = portId ? getPort(ctx, portId) : from;
    if (!port || port.station_id !== from.station_id || port.connector !== from.connector) {
      throw new ApiError(400, 'BAD_PORT', 'Pick a port with the same connector at this station.');
    }
    const endAt = startAt + (b.end_at - b.start_at);
    checkTime(ctx, port, startAt, endAt);
    if (startAt <= ctx.now()) throw new ApiError(409, 'SLOT_PAST', 'Pick a slot that has not started yet.');
    const clash = vehicleBusy(ctx, b.vehicle_id, startAt, endAt, b.id);
    if (clash) throw new ApiError(409, 'VEHICLE_BUSY', `This vehicle already has booking ${clash.ref} at that time.`);
    freeSlots(ctx, id);
    if (!takeSlots(ctx, id, port.id, startAt, endAt)) throw slotTaken(ctx, port, startAt, (endAt - startAt) / MIN);
    const now = ctx.now();
    ctx.db.prepare('UPDATE bookings SET port_id = ?, start_at = ?, end_at = ?, arrive_by = ?, fault = 0, reminded = ? WHERE id = ?')
      .run(port.id, startAt, endAt, arriveBy(now, startAt, endAt), now >= startAt - REMINDER_MINUTES * MIN ? 1 : 0, id);
    notify(ctx, userId, 'booking', 'Booking moved', `Now ${istDate(startAt)}, ${istTime(startAt)} on ${port.label}.`, link(b));
    return getRow(ctx, id);
  })();
}

/* ---------- charging ---------- */

/** Accepts a sticker code, or the link printed in its QR. */
export function parseCode(raw: string): string {
  const m = /\/q\/([A-Za-z0-9-]+)/.exec(raw);
  const c = (m ? m[1] : raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.startsWith('ZS') && c.length > 6 ? c.slice(2) : c;
}

export function checkCode(ctx: Ctx, userId: number, id: number, raw: string): BookingRow {
  const b = own(ctx, userId, id);
  const now = ctx.now();
  if (b.status === 'charging') throw new ApiError(409, 'ALREADY_CHARGING', 'This booking is already charging.');
  if (b.status !== 'confirmed') throw new ApiError(409, 'NOT_CONFIRMED', 'This booking is not active.');
  const scanned = ctx.db.prepare('SELECT * FROM ports WHERE code = ?').get(parseCode(raw)) as PortRow | undefined;
  if (!scanned) throw new ApiError(404, 'CODE_UNKNOWN', "That isn't a Zapstation code. Check the sticker on the charger.");
  const mine = getPort(ctx, b.port_id)!;
  if (scanned.id !== mine.id) {
    const other = ctx.db.prepare(`SELECT id FROM bookings WHERE user_id = ? AND port_id = ? AND status = 'confirmed' AND start_at <= ? AND end_at > ?`)
      .get(userId, scanned.id, now + EARLY_MINUTES * MIN, now) as { id: number } | undefined;
    if (other) throw new ApiError(409, 'WRONG_BOOKING', 'That code belongs to your other booking.', { bookingId: other.id });
    if (scanned.station_id !== mine.station_id) throw new ApiError(409, 'WRONG_STATION', 'That charger is at a different station from your booking.');
    throw new ApiError(409, 'WRONG_PORT', `That's ${scanned.label}. Your booking is for ${mine.label}.`);
  }
  if (now < b.start_at - EARLY_MINUTES * MIN) {
    throw new ApiError(409, 'TOO_EARLY', `You can plug in from ${istTime(b.start_at - EARLY_MINUTES * MIN)}.`);
  }
  if (now >= b.end_at) throw new ApiError(409, 'SLOT_OVER', 'This slot has ended.');
  const busy = ctx.db.prepare("SELECT booking_id FROM sessions WHERE port_id = ? AND status IN ('starting', 'charging')").get(mine.id) as { booking_id: number } | undefined;
  const prior = now < b.start_at && ctx.db.prepare('SELECT 1 FROM slots WHERE port_id = ? AND slot_at = ? AND booking_id <> ?').get(mine.id, slotFloor(now), b.id);
  if (busy?.booking_id === b.id) throw new ApiError(409, 'STARTING', 'The charger is already starting.');
  if (busy || prior) throw new ApiError(409, 'PORT_BUSY', `${mine.label} is still in use. Your slot starts at ${istTime(b.start_at)}.`);
  return b;
}

export async function start(ctx: Ctx, userId: number, id: number, code: string, soc: number): Promise<BookingRow> {
  const port = ctx.db.transaction(() => {
    const b = checkCode(ctx, userId, id, code);
    const p = getPort(ctx, b.port_id)!;
    const v = ctx.db.prepare('SELECT * FROM vehicles WHERE id = ?').get(b.vehicle_id) as VehicleRow;
    ctx.db.prepare(`INSERT INTO sessions (booking_id, port_id, status, started_at, start_soc, soc, battery_kwh, max_kw, simulated)
      VALUES (?, ?, 'starting', ?, ?, ?, ?, ?, ?)`)
      .run(id, p.id, ctx.now(), soc, soc, v.battery_kwh, chargeKw(p.connector, p.power_kw, { acKw: v.ac_kw, dcKw: v.dc_kw }), p.ocpp_id ? 0 : 1);
    return p;
  })();
  try {
    if (!portOnline(ctx, port)) throw new Error('offline');
    if (port.ocpp_id) await ctx.chargers.start(port.ocpp_id, port.ocpp_connector, own(ctx, userId, id).ref, () => !starting(ctx, id));
    else sessionStarted(ctx, id, null);
  } catch {
    // The charger may have confirmed just as we gave up. If so the session is live, not failed.
    if (starting(ctx, id)) {
      ctx.db.transaction(() => {
        ctx.db.prepare('DELETE FROM sessions WHERE booking_id = ?').run(id);
        ctx.db.prepare('UPDATE bookings SET fault = 1 WHERE id = ?').run(id);
      })();
      throw new ApiError(503, 'CHARGER_NOT_RESPONDING', `${port.label} didn't respond. Check the plug is pushed in, then try again.`);
    }
  }
  return own(ctx, userId, id);
}

export function sessionStarted(ctx: Ctx, bookingId: number, meterStartWh: number | null): void {
  ctx.db.transaction(() => {
    const b = getRow(ctx, bookingId);
    ctx.db.prepare("UPDATE sessions SET status = 'charging', started_at = ?, meter_start_wh = ?, last_meter_at = ?, power_kw = CASE simulated WHEN 1 THEN max_kw ELSE 0 END WHERE booking_id = ?")
      .run(ctx.now(), meterStartWh, ctx.now(), bookingId);
    ctx.db.prepare("UPDATE bookings SET status = 'charging', fault = 0 WHERE id = ?").run(bookingId);
    notify(ctx, b.user_id, 'charging', 'Charging started', `Booking ${b.ref} is charging.`, link(b));
  })();
}

const costOf = (b: BookingRow, energyWh: number) => Math.min(b.amount_paise, Math.round((energyWh * b.tariff_paise) / 1000));

/** Closes a session: charges for the energy used and returns the rest of the prepayment. */
export function settle(ctx: Ctx, bookingId: number, reason: string): void {
  ctx.db.transaction(() => {
    const s = getSession(ctx, bookingId);
    if (!s || s.status !== 'charging') return;
    const b = getRow(ctx, bookingId);
    const cost = costOf(b, s.energy_wh);
    const refund = b.amount_paise - cost;
    ctx.db.prepare("UPDATE sessions SET status = 'completed', ended_at = ?, power_kw = 0, cost_paise = ?, stop_reason = ? WHERE id = ?")
      .run(ctx.now(), cost, reason, s.id);
    ctx.db.prepare("UPDATE bookings SET status = 'completed', refund_paise = ? WHERE id = ?").run(refund, b.id);
    freeSlots(ctx, b.id);
    post(ctx, { userId: b.user_id, amount: refund, note: `Unused from ${b.ref}`, bookingId: b.id, key: `refund:${b.id}` });
    notify(ctx, b.user_id, 'charging', 'Charging finished',
      `${(s.energy_wh / 1000).toFixed(2)} kWh for ${rupees(cost)}.${refund ? ` ${rupees(refund)} unused is back in your wallet.` : ''}`, link(b));
  })();
}

/** Records a reading from a real charger. Returns a reason if charging should stop now. */
export function recordMeter(ctx: Ctx, bookingId: number, m: { energyWh?: number; powerKw?: number; soc?: number }): string | null {
  const s = getSession(ctx, bookingId);
  if (!s || s.status !== 'charging') return null;
  const energy = Math.max(s.energy_wh, m.energyWh ?? 0);
  const soc = Math.min(100, m.soc ?? s.start_soc + (energy / (s.battery_kwh * 1000)) * 100);
  const b = getRow(ctx, bookingId);
  ctx.db.prepare('UPDATE sessions SET energy_wh = ?, power_kw = ?, soc = ?, seconds = ?, cost_paise = ?, last_meter_at = ? WHERE id = ?')
    .run(energy, m.powerKw ?? s.power_kw, soc, Math.round((ctx.now() - s.started_at) / 1000), costOf(b, energy), ctx.now(), s.id);
  return energy * b.tariff_paise >= b.amount_paise * 1000 ? 'prepaid_used' : null;
}

export function refreshSession(ctx: Ctx, bookingId: number): void {
  const s = getSession(ctx, bookingId);
  if (!s || s.status !== 'charging') return;
  const b = getRow(ctx, bookingId);
  const now = ctx.now();
  if (s.simulated) {
    // Sped up for demos, but never beyond what the booked time allows.
    const booked = (b.end_at - s.started_at) / 1000;
    const wanted = ((now - s.started_at) / 1000) * ctx.config.simSpeed;
    const seconds = Math.max(0, Math.min(booked, wanted));
    let m = simulate(s.start_soc, s.battery_kwh, s.max_kw, seconds);
    let used = seconds, reason: string | null = m.soc >= 100 ? 'battery_full' : wanted >= booked ? 'slot_ended' : null;
    const capWh = (b.amount_paise * 1000) / b.tariff_paise;
    if (m.energyWh >= capWh) { m = { ...m, energyWh: capWh }; reason ??= 'prepaid_used'; }
    if (m.soc >= 100) { while (used > 10 && simulate(s.start_soc, s.battery_kwh, s.max_kw, used - 10).soc >= 100) used -= 10; }
    ctx.db.prepare('UPDATE sessions SET energy_wh = ?, power_kw = ?, soc = ?, seconds = ?, cost_paise = ? WHERE id = ?')
      .run(m.energyWh, m.powerKw, m.soc, Math.round(used), costOf(b, m.energyWh), s.id);
    if (reason) settle(ctx, bookingId, reason);
    return;
  }
  if (now < b.end_at) return;
  if (now > b.end_at + 10 * MIN) { settle(ctx, bookingId, 'charger_lost'); return; } // Bill only what was last measured.
  const port = getPort(ctx, s.port_id)!;
  ctx.chargers.stop(port.ocpp_id!, s.booking_id, 'slot_ended').catch(() => {});
}

export async function stop(ctx: Ctx, userId: number, id: number): Promise<BookingRow> {
  const b = own(ctx, userId, id);
  refreshSession(ctx, id);
  const s = getSession(ctx, id);
  if (!s || s.status === 'starting') throw new ApiError(409, 'NOT_CHARGING', 'This booking is not charging.');
  if (s.status === 'completed') return own(ctx, userId, id);
  const port = getPort(ctx, b.port_id)!;
  if (s.simulated) settle(ctx, id, 'stopped_by_driver');
  else {
    try { await ctx.chargers.stop(port.ocpp_id!, id, 'stopped_by_driver'); } catch {
      if (getSession(ctx, id)?.status === 'charging') {
        throw new ApiError(503, 'CHARGER_NOT_RESPONDING', "The charger didn't confirm. Press the stop button on the charger itself.");
      }
    }
  }
  return own(ctx, userId, id);
}

/** Frees a driver whose port has been taken out of service. */
export function markFaulted(ctx: Ctx, portId: number, why: string): void {
  const rows = ctx.db.prepare("SELECT * FROM bookings WHERE port_id = ? AND status = 'confirmed' AND fault = 0").all(portId) as BookingRow[];
  for (const b of rows) {
    ctx.db.prepare('UPDATE bookings SET fault = 1 WHERE id = ?').run(b.id);
    notify(ctx, b.user_id, 'booking', 'Your port is out of service', `${why} Move booking ${b.ref} or cancel it for a full refund.`, link(b));
  }
}

/* ---------- clock ---------- */

/** Applies everything that happens because time passed. Safe to run as often as you like. */
export function tick(ctx: Ctx): void {
  const now = ctx.now();
  const { db } = ctx;
  db.transaction(() => {
    for (const b of db.prepare("SELECT id FROM bookings WHERE status = 'pending_payment' AND hold_expires_at <= ?").all(now) as BookingRow[]) {
      setStatus(ctx, b.id, 'expired');
      freeSlots(ctx, b.id);
    }
    db.prepare("DELETE FROM sessions WHERE status = 'starting' AND started_at < ?").run(now - 2 * MIN);
    for (const b of db.prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND arrive_by <= ?").all(now) as BookingRow[]) {
      if (starting(ctx, b.id)) continue;
      if (b.fault) {
        // The charger failed them, so they keep the whole slot to retry and then get everything back.
        if (now < b.end_at) continue;
        const refund = release(ctx, b, 'cancelled', 0, 'Refund for');
        notify(ctx, b.user_id, 'booking', 'Booking refunded', `The charger didn't work, so ${rupees(refund)} is back in your wallet.`, link(b));
        continue;
      }
      const fee = Math.min(LATE_FEE_PAISE, b.amount_paise);
      const refund = release(ctx, b, 'no_show', fee, 'Refund for');
      notify(ctx, b.user_id, 'booking', 'Slot released',
        `You hadn't plugged in by ${istTime(b.arrive_by!)}. ${rupees(fee)} was kept${refund ? ` and ${rupees(refund)} is back in your wallet` : ''}.`, link(b));
    }
    for (const b of db.prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND remind = 1 AND reminded = 0 AND start_at <= ?").all(now + REMINDER_MINUTES * MIN) as BookingRow[]) {
      db.prepare('UPDATE bookings SET reminded = 1 WHERE id = ?').run(b.id);
      const v = view(ctx, b);
      notify(ctx, b.user_id, 'booking', `Charging at ${istTime(b.start_at)}`, `${v.station.name}, ${v.port.label}. Scan the QR code on the charger when you arrive.`, link(b));
    }
  })();
  for (const s of db.prepare("SELECT booking_id FROM sessions WHERE status = 'charging'").all() as SessionRow[]) refreshSession(ctx, s.booking_id);
}
