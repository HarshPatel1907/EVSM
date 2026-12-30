/**
 * Talks to real chargers over OCPP 1.6-J. Each charger opens a WebSocket to wss://<host>/ocpp/<charger id>
 * with HTTP Basic auth, using the charger id and the key shown once in the operator console.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { getSession, recordMeter, sessionStarted, settle, type PortRow, type SessionRow } from './bookings.ts';
import { safeEqual, sha256, type Ctx } from './lib.ts';

type Json = Record<string, any>;
interface Link { ws: WebSocket; calls: Map<string, { resolve: (v: Json) => void; reject: (e: Error) => void }> }

const STOP_REASONS: Record<string, string> = {
  Local: 'stopped_at_charger', EVDisconnected: 'unplugged', EmergencyStop: 'emergency_stop', PowerLoss: 'power_loss',
};

export class Chargers {
  private links = new Map<string, Link>();
  private stopReasons = new Map<number, string>();
  private waiters = new Set<() => void>();
  constructor(private timeouts = { call: 15_000, start: 45_000, stop: 20_000 }) {}

  isConnected(id: string): boolean { return this.links.has(id); }

  private call(id: string, action: string, payload: Json): Promise<Json> {
    const link = this.links.get(id);
    if (!link) return Promise.reject(new Error('Charger is not connected'));
    const uid = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(() => reject(new Error(`${action} timed out`))), this.timeouts.call);
      const finish = (f: () => void) => { clearTimeout(timer); link.calls.delete(uid); f(); };
      link.calls.set(uid, { resolve: (v) => finish(() => resolve(v)), reject: (e) => finish(() => reject(e)) });
      link.ws.send(JSON.stringify([2, uid, action, payload]));
    });
  }

  /** Resolves once `done()` is true, checking after each charger message. */
  private until(done: () => Promise<boolean>, ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = () => { done().then((yes) => { if (yes) { clearTimeout(timer); this.waiters.delete(check); resolve(); } }, () => {}); };
      const timer = setTimeout(() => { this.waiters.delete(check); reject(new Error('Charger did not confirm')); }, ms);
      this.waiters.add(check);
      check();
    });
  }

  async start(id: string, connectorId: number, ref: string, started: () => Promise<boolean>): Promise<void> {
    const r = await this.call(id, 'RemoteStartTransaction', { connectorId, idTag: ref });
    if (r.status !== 'Accepted') throw new Error('Charger refused to start');
    await this.until(started, this.timeouts.start);
  }

  async stop(id: string, bookingId: number, reason: string): Promise<void> {
    this.stopReasons.set(bookingId, reason);
    const r = await this.call(id, 'RemoteStopTransaction', { transactionId: bookingId });
    if (r.status !== 'Accepted') throw new Error('Charger refused to stop');
    await this.until(() => this.stopped(bookingId), this.timeouts.stop);
  }
  private stopped: (bookingId: number) => Promise<boolean> = async () => false;

  attach(server: Server, ctx: Ctx): void {
    this.stopped = async (id) => (await getSession(ctx, id))?.status === 'completed';
    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, handleProtocols: (p) => (p.has('ocpp1.6') ? 'ocpp1.6' : false) });
    const upgrade = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const m = /^\/ocpp\/([\w.-]{1,48})\/?$/.exec((req.url ?? '').split('?')[0]);
      const auth = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
      const row = m && await ctx.db.get('SELECT ocpp_key_hash AS h FROM ports WHERE ocpp_id = ? LIMIT 1', m[1]) as { h: string } | undefined;
      const ok = m && row?.h && auth.startsWith(`${m[1]}:`) && safeEqual(sha256(auth.slice(m[1].length + 1)), row.h);
      if (!ok) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
      wss.handleUpgrade(req, socket, head, (ws) => this.accept(ctx, m[1], ws));
    };
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => {}); // It can drop while we look up the key.
      upgrade(req, socket, head).catch((e) => { console.error('OCPP connect', e); socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); });
    });
  }

  private accept(ctx: Ctx, id: string, ws: WebSocket): void {
    this.links.get(id)?.ws.close(1000, 'Replaced by a new connection');
    const link: Link = { ws, calls: new Map() };
    this.links.set(id, link);
    let alive = true, turn = Promise.resolve();
    const ping = setInterval(() => { if (!alive) ws.terminate(); else { alive = false; ws.ping(); } }, 30_000);
    ws.on('pong', () => { alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearInterval(ping);
      for (const c of [...link.calls.values()]) c.reject(new Error('Charger disconnected'));
      if (this.links.get(id) === link) this.links.delete(id);
    });
    ws.on('message', (data) => {
      let msg: any;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (!Array.isArray(msg)) return;
      if (msg[0] === 3) link.calls.get(msg[1])?.resolve(msg[2] ?? {});
      else if (msg[0] === 4) link.calls.get(msg[1])?.reject(new Error(String(msg[2])));
      else if (msg[0] === 2) {
        // One at a time and in order, so a stop is never handled before the reading sent ahead of it.
        turn = turn.then(async () => {
          let reply: unknown[];
          try {
            const r = await this.handle(ctx, id, String(msg[2]), msg[3] ?? {});
            reply = r ? [3, msg[1], r] : [4, msg[1], 'NotImplemented', '', {}];
          } catch (e) {
            console.error('OCPP', id, msg[2], e);
            reply = [4, msg[1], 'InternalError', '', {}];
          }
          ws.send(JSON.stringify(reply), () => {}); // It may have hung up meanwhile.
          for (const w of [...this.waiters]) w();
        });
      }
    });
  }

  private async handle(ctx: Ctx, id: string, action: string, p: Json): Promise<Json | null> {
    const time = new Date(ctx.now()).toISOString();
    /** A session on this charger only, so one charger can never write to another's. */
    const session = (bookingId: number) => ctx.db.get<SessionRow>(`SELECT s.* FROM sessions s JOIN ports p ON p.id = s.port_id
      WHERE s.booking_id = ? AND p.ocpp_id = ?`, bookingId, id);
    switch (action) {
      case 'BootNotification': return { currentTime: time, interval: 60, status: 'Accepted' };
      case 'Heartbeat': return { currentTime: time };
      case 'StatusNotification': {
        await ctx.db.run('UPDATE ports SET ocpp_status = ?, ocpp_error = ? WHERE ocpp_id = ? AND (ocpp_connector = ? OR ?::int = 0)', p.status ?? null, p.errorCode && p.errorCode !== 'NoError' ? p.errorCode : null, id, p.connectorId, p.connectorId);
        return {};
      }
      case 'Authorize': {
        const known = await ctx.db.get(`SELECT 1 FROM bookings b JOIN sessions s ON s.booking_id = b.id
          WHERE b.ref = ? AND s.status IN ('starting', 'charging')`, p.idTag);
        return { idTagInfo: { status: known ? 'Accepted' : 'Invalid' } };
      }
      case 'StartTransaction': {
        const port = await ctx.db.get('SELECT * FROM ports WHERE ocpp_id = ? AND ocpp_connector = ?', id, p.connectorId) as PortRow | undefined;
        const s = await ctx.db.get(`SELECT s.booking_id, s.status, s.meter_start_wh FROM sessions s JOIN bookings b ON b.id = s.booking_id
          WHERE b.ref = ? AND s.port_id = ?`, p.idTag, port?.id ?? 0) as any;
        const retry = s?.status === 'charging' && s.meter_start_wh === p.meterStart;
        if (s?.status !== 'starting' && !retry) return { transactionId: 0, idTagInfo: { status: 'Invalid' } };
        if (!retry && !await sessionStarted(ctx, s.booking_id, Number(p.meterStart) || 0)) return { transactionId: 0, idTagInfo: { status: 'Invalid' } };
        return { transactionId: s.booking_id, idTagInfo: { status: 'Accepted' } };
      }
      case 'MeterValues': {
        const s = await session(p.transactionId);
        if (!s) return {};
        const m: { energyWh?: number; powerKw?: number; soc?: number } = {};
        for (const v of (p.meterValue ?? []).flatMap((x: Json) => x.sampledValue ?? []) as Json[]) {
          const n = Number(v.value);
          if (!Number.isFinite(n)) continue;
          if ((v.measurand ?? 'Energy.Active.Import.Register') === 'Energy.Active.Import.Register' && !v.phase) {
            m.energyWh = (v.unit === 'kWh' ? n * 1000 : n) - (s.meter_start_wh ?? 0);
          } else if (v.measurand === 'Power.Active.Import' && !v.phase) m.powerKw = v.unit === 'kW' ? n : n / 1000;
          else if (v.measurand === 'SoC') m.soc = n;
        }
        const reason = await recordMeter(ctx, s.booking_id, m);
        if (reason) this.stop(id, s.booking_id, reason).catch(() => {});
        return {};
      }
      case 'StopTransaction': {
        const s = await session(p.transactionId);
        if (s) {
          await recordMeter(ctx, s.booking_id, { energyWh: Number(p.meterStop) - (s.meter_start_wh ?? 0) });
          await settle(ctx, s.booking_id, STOP_REASONS[p.reason] ?? this.stopReasons.get(s.booking_id) ?? 'stopped_at_charger');
          this.stopReasons.delete(s.booking_id);
        }
        return { idTagInfo: { status: 'Accepted' } };
      }
      case 'DataTransfer': return { status: 'UnknownVendorId' };
      case 'DiagnosticsStatusNotification': case 'FirmwareStatusNotification': return {};
      default: return null;
    }
  }
}
