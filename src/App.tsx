import type { Booking } from '../shared/domain.ts';
import { Component, Suspense, lazy, useEffect, useRef, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { UserContext, signedOut, useBookings, useConfig, useMe } from './api.ts';
import { day, time } from './format.ts';
import { Glyph, Logo, Mark } from './icons.tsx';
import { DemoGateway } from './payment.tsx';
import * as Account from './screens/account.tsx';
import * as Auth from './screens/auth.tsx';
import * as Book from './screens/book.tsx';
import * as Find from './screens/discover.tsx';
import * as Trips from './screens/trips.tsx';
import * as Cars from './screens/vehicles.tsx';
import { create } from './store.ts';
import { Button, Empty, Page, Skeleton, Toaster } from './ui.tsx';

const Admin = lazy(() => import('./screens/admin.tsx').then((m) => ({ default: m.Admin })));

class Boundary extends Component<{ at: string; children: ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };
  static getDerivedStateFromError() { return { failed: '?' }; }
  componentDidCatch(e: unknown) { console.error(e); this.setState({ failed: this.props.at }); }
  componentDidUpdate(p: { at: string }) { if (this.state.failed && p.at !== this.props.at) this.setState({ failed: null }); }
  render() {
    return this.state.failed ? <main className="page"><Empty title="This page stopped working"><p>Reloading usually fixes it. Your bookings and money aren't affected.</p><Button onClick={() => location.reload()}>Reload</Button></Empty></main> : this.props.children;
  }
}

const online = create(navigator.onLine);
window.addEventListener('online', () => online.set(true));
window.addEventListener('offline', () => online.set(false));

/** New page: start at the top and tell screen readers. Back: the browser restores the scroll position. */
function RouteFocus() {
  const { pathname } = useLocation(), how = useNavigationType(), first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (how !== 'POP') window.scrollTo(0, 0);
    document.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }, [pathname, how]);
  return null;
}

const TABS = [{ to: '/', icon: 'home', label: 'Home' }, { to: '/search', icon: 'search', label: 'Search' }, { to: '/bookings', icon: 'calendar', label: 'Bookings' }, { to: '/profile', icon: 'user', label: 'Profile' }] as const;

/** The booking the driver most likely opened the app for, one tap away on every main screen. */
function Live({ b }: { b: Booking }) {
  const on = b.status === 'charging', soc = Math.round(b.session?.soc ?? 0);
  return (
    <Link className="live" to={on ? `/bookings/${b.id}/charging` : b.can.scan ? `/bookings/${b.id}/scan` : `/bookings/${b.id}`}>
      <i><Glyph name={on ? 'bolt' : 'charger'} size={22} /></i>
      <span className="grow"><strong>{on ? 'Charging now' : b.can.scan ? 'Your slot is ready' : `Charging ${day(b.startAt).toLowerCase()} at ${time(b.startAt)}`}</strong><span>{b.can.scan ? `Scan ${b.port.label}, ${b.station.name}` : `${b.station.name}, ${b.port.label}`}</span></span>
      {on ? <><span className="pct">{soc}%</span><u style={{ transform: `scaleX(${soc / 100})` }} /></> : <ChevronRight aria-hidden="true" />}
    </Link>
  );
}
function WithTabs() {
  const { pathname } = useLocation(), active = useBookings('active').data;
  const b = pathname === '/bookings' ? undefined : active?.find((x) => x.status === 'charging') ?? active?.[0];
  return (
    <div className={`has-tabs${b ? ' has-live' : ''}`}>
      <Outlet />
      {b && <Live b={b} />}
      <nav className="tabbar" aria-label="Main"><div className="brand"><Logo /></div><span className="ind" style={{ '--t': TABS.findIndex((t) => t.to === pathname) } as React.CSSProperties} />
        {TABS.map((t) => <NavLink key={t.to} to={t.to} end><Glyph name={t.icon} size={27} />{t.label}</NavLink>)}</nav>
    </div>
  );
}

/** Signed-in pages only. Remembers where the driver was heading. */
function Private() {
  const me = useMe().data, loc = useLocation();
  useBookings('active'); // Kept warm, so Home and Bookings open on the right thing.
  if (!me && signedOut.byChoice) return <Navigate to="/welcome" replace />;
  return me ? <UserContext.Provider value={me}><Outlet /></UserContext.Provider> : <Navigate to={loc.pathname === '/' ? '/welcome' : '/login'} replace state={{ from: loc.pathname + loc.search }} />;
}
/** Log in, sign up and so on make no sense once signed in. */
function Guest() {
  const me = useMe().data, from = useLocation().state?.from as string | undefined;
  return me ? <Navigate to={from ?? '/'} replace /> : <Outlet />;
}

export function App() {
  const me = useMe(), demo = useConfig().data?.demo, on = online.use(), { pathname } = useLocation();
  if (me.data === undefined) {
    return me.error && !me.isFetching
      ? <main className="page"><Empty title="We can't reach Zapstation"><p>{me.error.message}</p><Button onClick={() => void me.refetch()}>Try again</Button></Empty></main>
      : <div className="boot" role="status" aria-label="Loading Zapstation"><Mark size={92} /></div>;
  }
  return (
    <div className="app">
      <RouteFocus />
      {!on && <p className="strip-note offline" role="status">You're offline. What you see may be out of date.</p>}
      {demo && <p className="strip-note demo">Test version: no real chargers or payments</p>}
      <Boundary at={pathname}>
        <Suspense fallback={<main className="page" style={{ paddingTop: 60 }}><Skeleton /></main>}>
          <Routes>
            <Route path="/terms" element={<Account.Terms />} /><Route path="/privacy" element={<Account.Privacy />} />
            <Route element={<Guest />}>
              <Route path="/welcome" element={<Auth.Welcome />} /><Route path="/login" element={<Auth.Login />} /><Route path="/signup" element={<Auth.Signup />} />
              <Route path="/forgot" element={<Auth.Forgot />} />
            </Route>
            <Route path="/verify" element={<Auth.Verify />} /><Route path="/reset" element={<Auth.Reset />} />
            <Route element={<Private />}>
              <Route element={<WithTabs />}>
                <Route path="/" element={<Find.Home />} /><Route path="/search" element={<Find.Search />} />
                <Route path="/bookings" element={<Trips.Bookings />} /><Route path="/profile" element={<Account.Profile />} />
              </Route>
              <Route path="/setup" element={<Cars.SetupVehicle />} />
              <Route path="/vehicles" element={<Cars.Vehicles />} /><Route path="/vehicles/:id" element={<Cars.EditVehicle />} />
              <Route path="/saved" element={<Find.Saved />} />
              <Route path="/stations/:id" element={<Find.Station />} /><Route path="/stations/:id/book" element={<Book.Book />} />
              <Route path="/bookings/:id" element={<Trips.BookingDetail />} /><Route path="/bookings/:id/pay" element={<Book.Checkout />} />
              <Route path="/bookings/:id/confirmed" element={<Trips.Confirmed />} /><Route path="/bookings/:id/move" element={<Book.Move />} />
              <Route path="/bookings/:id/scan" element={<Trips.Scan />} /><Route path="/bookings/:id/ready" element={<Trips.Ready />} />
              <Route path="/bookings/:id/charging" element={<Trips.Charging />} />
              <Route path="/q/:code" element={<Trips.CodeLink />} />
              <Route path="/notifications" element={<Account.Notifications />} /><Route path="/wallet" element={<Account.Wallet />} />
              <Route path="/preferences" element={<Account.Preferences />} /><Route path="/account" element={<Account.Account />} />
              <Route path="/support" element={<Account.Support />} /><Route path="/help" element={<Account.Help />} /><Route path="/reports" element={<Account.Reports />} />
              <Route path="/admin/*" element={<Admin />} />
            </Route>
            <Route path="*" element={<Page title="Page not found" back="/"><Empty title="There's nothing here"><p>The link may be old or mistyped.</p><Link className="btn" to="/">Go home</Link></Empty></Page>} />
          </Routes>
        </Suspense>
      </Boundary>
      <DemoGateway />
      <Toaster />
    </div>
  );
}
