import { createContext, useContext } from 'react';
import { QueryClient, useQuery } from '@tanstack/react-query';
import type { Block, Booking, Notification, PaymentOrder, PublicConfig, StationDetail, StationSummary, Ticket, User, Vehicle, WalletTx } from '../shared/domain.ts';
import { recents } from './recents.ts';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data: any = {}) { super(message); }
  get field(): string | undefined { return this.data.field; }
}
const OFFLINE = 'No connection. Check your internet and try again.';

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  let res: Response;
  const file = body instanceof Blob;
  try {
    res = await fetch(`/api${path}`, {
      method, credentials: 'same-origin', headers: body === undefined ? {} : { 'Content-Type': file ? body.type : 'application/json' },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body), signal: AbortSignal.timeout(70_000),
    });
  } catch { throw new ApiError(0, 'OFFLINE', OFFLINE); }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = new ApiError(res.status, data?.code ?? 'SERVER', data?.message ?? 'The server is not responding. Try again in a moment.', data ?? {});
    if (e.code === 'LOGGED_OUT') queryClient.setQueryData(['me'], null);
    throw e;
  }
  return data as T;
}
export const send = <T = unknown>(path: string, body: unknown = {}, method = 'POST') => api<T>(path, body, method);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 5_000, retry: (n, e) => n < 2 && (!(e instanceof ApiError) || e.status === 0 || e.status >= 500), refetchOnWindowFocus: true },
  },
});
export const refresh = (...keys: string[]) => { for (const k of keys) void queryClient.invalidateQueries({ queryKey: [k] }); };
/** After anything that can move money, slots or messages. */
export const refreshAll = () => refresh('me', 'booking', 'bookings', 'wallet', 'notifications', 'stations', 'station', 'availability');

export const useMe = () => useQuery({
  queryKey: ['me'], staleTime: 15_000, refetchInterval: (q) => (q.state.data ? 30_000 : false),
  queryFn: () => api<User>('/me').catch((e) => { if (e.status === 401) return null; throw e; }),
});
/** The signed-in driver, for pages behind the login. Unlike useMe it can't turn null under a page that is still on screen. */
export const UserContext = createContext<User | null>(null);
export const useUser = () => useContext(UserContext)!;
/** Tells "I logged out" apart from "my session ended while I was on this page". */
export const signedOut = { byChoice: false };
/** Switches account, or signs out with null, leaving nothing of the last driver behind. */
export function setUser(u: User | null) {
  signedOut.byChoice = u === null;
  if (!u) recents.clear();
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' && q.queryKey[0] !== 'config' });
  queryClient.setQueryData(['me'], u);
}
export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api<PublicConfig>('/config'), staleTime: Infinity });
export const useVehicles = () => useQuery({ queryKey: ['vehicles'], queryFn: () => api<Vehicle[]>('/vehicles') });
export const useStations = (qs: string) => useQuery({ queryKey: ['stations', qs], queryFn: () => api<StationSummary[]>(`/stations?${qs}`), refetchInterval: 20_000, placeholderData: (p) => p });
export const useStation = (id: string | number, at: string) => useQuery({ queryKey: ['station', String(id), at], queryFn: () => api<StationDetail>(`/stations/${id}?${at}`), refetchInterval: 15_000 });
export const useAvailability = (id: number | undefined, day: number, booking?: number) => useQuery({
  queryKey: ['availability', id, day, booking], enabled: !!id, refetchInterval: 20_000,
  queryFn: () => api<Record<number, Block[]>>(`/stations/${id}/availability?day=${day}${booking ? `&booking=${booking}` : ''}`),
});
export const useBooking = (id: string | undefined, every: number | false = 15_000) => useQuery({
  queryKey: ['booking', String(id)], queryFn: () => api<Booking>(`/bookings/${id}`), enabled: !!id, staleTime: 0,
  refetchInterval: (q) => (q.state.data && ['completed', 'cancelled', 'no_show', 'expired'].includes(q.state.data.status) ? false : every),
});
export const useBookings = (tab: 'active' | 'upcoming' | 'history') => useQuery({ queryKey: ['bookings', tab], queryFn: () => api<Booking[]>(`/bookings?tab=${tab}`), refetchInterval: tab === 'history' ? false : 15_000 });
export const useWallet = () => useQuery({ queryKey: ['wallet'], queryFn: () => api<{ balancePaise: number; tx: WalletTx[] }>('/wallet') });
export const useNotifications = () => useQuery({ queryKey: ['notifications'], queryFn: () => api<Notification[]>('/notifications'), refetchInterval: 20_000 });
export const useTickets = () => useQuery({ queryKey: ['tickets'], queryFn: () => api<Ticket[]>('/tickets') });
export type PayResponse = { booking?: Booking; order?: PaymentOrder };
