/** Rules and vocabulary used by both the server and the client. Money is always in paise. */

export const CONNECTORS = {
  CCS2: { label: 'CCS2', current: 'DC' },
  TYPE2: { label: 'Type 2', current: 'AC' },
  CHADEMO: { label: 'CHAdeMO', current: 'DC' },
  GBT: { label: 'GB/T', current: 'DC' },
  LECCS: { label: 'LECCS', current: 'AC' },
} as const;
export type Connector = keyof typeof CONNECTORS;
export const CONNECTOR_IDS = Object.keys(CONNECTORS) as Connector[];

export const AMENITIES = {
  parking: 'Parking',
  cafe: 'Café',
  restroom: 'Restroom',
  wifi: 'Wi-Fi',
  shopping: 'Shopping',
  security: 'Security',
  covered: 'Covered bay',
  accessible: 'Step-free access',
} as const;
export type Amenity = keyof typeof AMENITIES;
export const AMENITY_IDS = Object.keys(AMENITIES) as Amenity[];

export const SLOT_MINUTES = 30;
export const SLOT_MS = SLOT_MINUTES * 60_000;
export const DURATIONS = [30, 60, 90, 120] as const;
/** How many days ahead a slot can be booked, counting today. */
export const BOOKING_DAYS = 7;
/** Unpaid slots are held this long. */
export const HOLD_MINUTES = 10;
/** Arrive this long after the start and the slot is released. */
export const GRACE_MINUTES = 15;
/** How early a driver can plug in, if the port is idle. */
export const EARLY_MINUTES = 10;
export const FREE_CANCEL_MINUTES = 30;
export const LATE_FEE_PAISE = 5_000;
export const REMINDER_MINUTES = 30;
export const PHOTO_MAX_BYTES = 1_000_000;
export const TOPUP_MIN_PAISE = 10_000;
export const TOPUP_MAX_PAISE = 1_000_000;
export const GST_RATE = 0.18;
/** The current half-hour can only be booked while at least this much of it is left. */
export const MIN_NOW_MINUTES = 10;

export type BookingStatus =
  | 'pending_payment' | 'confirmed' | 'charging' | 'completed' | 'cancelled' | 'expired' | 'no_show';
export type StationStatus = 'available' | 'limited' | 'occupied' | 'closed' | 'offline';
export type BlockState = 'free' | 'booked' | 'past' | 'closed';

export interface PublicConfig {
  demo: boolean;
  razorpayKeyId: string | null;
  supportEmail: string;
  supportPhone: string;
}
export interface User {
  id: number; phone: string; name: string; email: string | null; role: 'driver' | 'admin';
  prefConnector: Connector | null; walletPaise: number; unread: number; hasPassword: boolean;
}
export interface Vehicle {
  id: number; name: string; regNo: string; connectors: Connector[];
  batteryKwh: number; acKw: number; dcKw: number; isDefault: boolean;
}
export interface Port {
  id: number; label: string; connector: Connector; powerKw: number; tariffPaise: number;
  status: 'free' | 'busy' | 'offline';
}
export interface StationSummary {
  id: number; name: string; landmark: string; address: string; city: string; lat: number; lng: number;
  operator: string; amenities: Amenity[]; openMin: number | null; closeMin: number | null;
  status: StationStatus; freePorts: number; totalPorts: number; connectors: Connector[];
  minTariffPaise: number | null; maxPowerKw: number; rating: number | null; reviewCount: number;
  distanceKm: number | null; favourite: boolean; photo: string | null;
  /** Free, busy and offline ports for each connector, for the dots on a station card. */
  plugs: { connector: Connector; free: number; busy: number; offline: number }[];
}
export interface Review { id: number; name: string; rating: number; comment: string; createdAt: number }
export interface StationDetail extends StationSummary { phone: string; ports: Port[]; reviews: Review[] }
export interface Block { at: number; state: BlockState }
export interface Session {
  startedAt: number; endedAt: number | null; startSoc: number; soc: number; energyWh: number;
  powerKw: number; seconds: number; costPaise: number; stopReason: string | null; stale: boolean;
}
export interface Booking {
  id: number; ref: string; status: BookingStatus; startAt: number; endAt: number; arriveBy: number | null;
  tariffPaise: number; amountPaise: number; feePaise: number; refundPaise: number;
  holdExpiresAt: number | null; paymentMethod: 'wallet' | 'gateway' | null; fault: boolean; createdAt: number;
  station: { id: number; name: string; landmark: string; address: string; lat: number; lng: number; phone: string; photo: string | null };
  /** `demoCode` stands in for the sticker on the charger, and is only sent in demo mode. */
  port: { id: number; label: string; connector: Connector; powerKw: number; demoCode?: string };
  vehicle: { id: number; name: string; regNo: string; batteryKwh: number };
  session: Session | null; review: { rating: number; comment: string } | null;
  /** What the driver may do right now, decided by the server. */
  can: { pay: boolean; cancel: boolean; freeCancel: boolean; reschedule: boolean; scan: boolean };
}
export interface WalletTx { id: number; amountPaise: number; note: string; bookingId: number | null; createdAt: number }
export interface Notification {
  id: number; category: 'charging' | 'booking' | 'payment'; title: string; body: string;
  link: string | null; read: boolean; createdAt: number;
}
export interface Ticket {
  id: number; subject: string; message: string; status: 'open' | 'resolved'; reply: string | null;
  createdAt: number; bookingRef: string | null; userName?: string; userPhone?: string;
}
export interface PaymentOrder {
  paymentId: number; provider: 'demo' | 'razorpay'; orderId: string; amountPaise: number;
}

/** India has one time zone and no daylight saving, so fixed arithmetic is safe. */
export const IST_OFFSET_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;
export const istDayStart = (t: number) => Math.floor((t + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
export const istMinuteOfDay = (t: number) => Math.floor((t - istDayStart(t)) / 60_000);
export const slotFloor = (t: number) => Math.floor(t / SLOT_MS) * SLOT_MS;

export function isOpenAt(openMin: number | null, closeMin: number | null, t: number): boolean {
  if (openMin === null || closeMin === null) return true;
  const m = istMinuteOfDay(t);
  return openMin < closeMin ? m >= openMin && m < closeMin : m >= openMin || m < closeMin;
}

export function chargeKw(connector: Connector, portKw: number, v: { acKw: number; dcKw: number }): number {
  return Math.min(portKw, CONNECTORS[connector].current === 'AC' ? v.acKw : v.dcKw);
}

/** The most this slot can cost: full power for the whole time, capped at one full battery. Whole rupees. */
export function estimatePaise(
  connector: Connector, portKw: number, tariffPaise: number,
  v: { acKw: number; dcKw: number; batteryKwh: number }, startAt: number, endAt: number, now: number,
): number {
  const hours = Math.max(0, endAt - Math.max(startAt, now)) / 3_600_000;
  const kwh = Math.min(chargeKw(connector, portKw, v) * hours, v.batteryKwh);
  return Math.max(100, Math.ceil((kwh * tariffPaise) / 100) * 100);
}

export function normalisePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

export function normaliseReg(raw: string): string | null {
  const r = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(r) || /^\d{2}BH\d{4}[A-Z]{1,2}$/.test(r) ? r : null;
}

/** Approximate figures for prefilling the form. Drivers can edit them. */
export const VEHICLE_CATALOG: { name: string; connectors: Connector[]; batteryKwh: number; acKw: number; dcKw: number }[] = [
  { name: 'Tata Tiago EV', connectors: ['CCS2', 'TYPE2'], batteryKwh: 24, acKw: 7.2, dcKw: 25 },
  { name: 'Tata Punch EV', connectors: ['CCS2', 'TYPE2'], batteryKwh: 35, acKw: 7.2, dcKw: 50 },
  { name: 'Tata Nexon EV', connectors: ['CCS2', 'TYPE2'], batteryKwh: 45, acKw: 7.2, dcKw: 60 },
  { name: 'MG Comet EV', connectors: ['TYPE2'], batteryKwh: 17.3, acKw: 7.4, dcKw: 0 },
  { name: 'MG Windsor EV', connectors: ['CCS2', 'TYPE2'], batteryKwh: 38, acKw: 7.4, dcKw: 45 },
  { name: 'MG ZS EV', connectors: ['CCS2', 'TYPE2'], batteryKwh: 50.3, acKw: 7.4, dcKw: 76 },
  { name: 'Mahindra XUV400', connectors: ['CCS2', 'TYPE2'], batteryKwh: 39.4, acKw: 7.2, dcKw: 50 },
  { name: 'Mahindra BE 6', connectors: ['CCS2', 'TYPE2'], batteryKwh: 59, acKw: 11, dcKw: 140 },
  { name: 'Hyundai Creta Electric', connectors: ['CCS2', 'TYPE2'], batteryKwh: 51.4, acKw: 11, dcKw: 100 },
  { name: 'BYD Atto 3', connectors: ['CCS2', 'TYPE2'], batteryKwh: 60.5, acKw: 7, dcKw: 80 },
  { name: 'Ather 450X', connectors: ['LECCS'], batteryKwh: 3.7, acKw: 3.3, dcKw: 0 },
];
