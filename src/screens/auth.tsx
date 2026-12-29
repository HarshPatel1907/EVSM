import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import type { User } from '../../shared/domain.ts';
import { send, setUser } from '../api.ts';
import { phone as showPhone } from '../format.ts';
import { Logo, Plug } from '../icons.tsx';
import { Alert, Button, Field, FormError, Page, fieldError, toast, useAction, useTitle } from '../ui.tsx';

type Purpose = 'signup' | 'login' | 'reset';
interface OtpState { phone: string; purpose: Purpose; demoCode?: string; from?: string }

export function Welcome() {
  useTitle('ZapStation');
  const from = useLocation().state;
  return (
    <main className="stage welcome">
      <div className="stage-in">
        <Logo light size={26} />
        <div className="welcome-plug" style={{ color: 'var(--electric)' }}><Plug type="CCS2" size={300} pins="var(--lime)" /></div>
        <div className="stack">
          <h1>Find. Book. Charge.</h1>
          <p className="muted">See which chargers are free, book the time you want, and pay for the energy you use.</p>
          <div className="stack-s" style={{ marginTop: 8 }}>
            <Link className="btn block" to="/signup" state={from}>Create an account</Link>
            <Link className="btn ghost-white block" to="/login" state={from}>Log in</Link>
          </div>
        </div>
      </div>
    </main>
  );
}

const PhoneField = ({ value, onChange, error }: { value: string; onChange: (v: string) => void; error: string | null }) => (
  <Field label="Mobile number" prefix="+91" type="tel" inputMode="tel" autoComplete="tel-national" required value={value} onChange={(e) => onChange(e.target.value)} error={error} maxLength={16} />
);
const AuthForm = ({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) => (
  <form className="stack" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>{children}</form>
);

export function Login() {
  const nav = useNavigate(), state = useLocation().state as { from?: string; phone?: string } | null;
  const [phone, setPhone] = useState(state?.phone ?? ''), [password, setPassword] = useState('');
  const a = useAction(), code = useAction();
  return (
    <Page title="Log in" back="/welcome">
      <AuthForm onSubmit={() => void a.run(async () => { setUser(await send<User>('/auth/login', { phone, password })); nav(state?.from ?? '/', { replace: true }); })}>
        <PhoneField value={phone} onChange={setPhone} error={fieldError(a.error, 'phone') ?? fieldError(code.error, 'phone')} />
        <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError(a.error, 'password')} />
        <FormError error={a.error ?? code.error} fields={['phone', 'password']} />
        <Button type="submit" block busy={a.busy}>Log in</Button>
        <Button kind="quiet" block busy={code.busy} onClick={() => { a.setError(null); void code.run(async () => {
          const r = await send<{ demoCode?: string }>('/auth/otp', { phone, purpose: 'login' });
          nav('/verify', { state: { phone, purpose: 'login', from: state?.from, ...r } satisfies OtpState });
        }); }}>Text me a code instead</Button>
        <div className="between"><Link className="link" to="/forgot" state={{ phone }}>Forgot password?</Link><Link className="link" to="/signup" state={state}>Create an account</Link></div>
      </AuthForm>
    </Page>
  );
}

export function Signup() {
  const nav = useNavigate(), state = useLocation().state as { from?: string } | null;
  const [f, set] = useState({ name: '', phone: '', email: '', password: '' });
  const a = useAction();
  return (
    <Page title="Create an account" back="/welcome">
      <AuthForm onSubmit={() => void a.run(async () => {
        const r = await send<{ demoCode?: string }>('/auth/signup', f);
        nav('/verify', { state: { phone: f.phone, purpose: 'signup', from: state?.from, ...r } satisfies OtpState });
      })}>
        <Field label="Your name" autoComplete="name" required value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} error={fieldError(a.error, 'name')} />
        <PhoneField value={f.phone} onChange={(phone) => set({ ...f, phone })} error={fieldError(a.error, 'phone')} />
        <Field label="Email (optional)" type="email" autoComplete="email" value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} error={fieldError(a.error, 'email')} />
        <Field label="Password" type="password" autoComplete="new-password" required value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} error={fieldError(a.error, 'password')} hint="At least 8 characters" />
        <FormError error={a.error} fields={['name', 'phone', 'email', 'password']} />
        {a.error?.code === 'PHONE_TAKEN' && <Link className="link" to="/login" state={{ phone: f.phone }}>Log in with this number</Link>}
        <Button type="submit" block busy={a.busy}>Continue</Button>
        <p className="small muted">By continuing you agree to the <Link to="/terms">terms</Link> and <Link to="/privacy">privacy policy</Link>.</p>
        <p>Already have an account? <Link className="link" to="/login" state={state}>Log in</Link></p>
      </AuthForm>
    </Page>
  );
}

export function Verify() {
  const nav = useNavigate(), s = useLocation().state as OtpState | null;
  const [code, setCode] = useState(''), [demo, setDemo] = useState(s?.demoCode), [wait, setWait] = useState(30);
  const a = useAction(), again = useAction();
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);
  if (!s) return <Navigate to="/login" replace />;
  const verify = (value: string) => void a.run(async () => {
    const r = await send<{ user?: User; resetToken?: string }>('/auth/verify', { phone: s.phone, purpose: s.purpose, code: value });
    if (r.resetToken) { nav('/reset', { replace: true, state: { resetToken: r.resetToken } }); return; }
    setUser(r.user!);
    nav(s.purpose === 'signup' ? '/setup' : s.from ?? '/', { replace: true, state: { from: s.from } });
  });
  const pretty = showPhone(s.phone.replace(/\D/g, '').slice(-10));
  return (
    <Page title="Enter the code" back="/login">
      <AuthForm onSubmit={() => verify(code)}>
        <p>{s.purpose === 'signup' ? <>We sent a 6-digit code to {pretty}.</> : <>If {pretty} has an account, we've sent it a 6-digit code.</>}</p>
        {demo && <Alert tone="info">Demo mode doesn't send texts. Your code is <strong data-testid="demo-code">{demo}</strong>.</Alert>}
        <Field label="6-digit code" className="otp" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} error={fieldError(a.error, 'code')}
          onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); setCode(v); if (v.length === 6) verify(v); }} />
        <FormError error={a.error} fields={['code']} />
        <Button type="submit" block busy={a.busy} disabled={code.length < 6}>Verify</Button>
        <button type="button" className="link" disabled={wait > 0 || again.busy} onClick={() => void again.run(async () => {
          const r = await send<{ demoCode?: string }>('/auth/otp', { phone: s.phone, purpose: s.purpose });
          setDemo(r.demoCode); setCode(''); setWait(30); a.setError(null); toast('New code sent');
        })}>{wait > 0 ? `Send a new code in ${wait} s` : 'Send a new code'}</button>
        <FormError error={again.error} />
      </AuthForm>
    </Page>
  );
}

export function Forgot() {
  const nav = useNavigate();
  const [phone, setPhone] = useState<string>(useLocation().state?.phone ?? '');
  const a = useAction();
  return (
    <Page title="Reset your password" back="/login">
      <AuthForm onSubmit={() => void a.run(async () => {
        const r = await send<{ demoCode?: string }>('/auth/otp', { phone, purpose: 'reset' });
        nav('/verify', { state: { phone, purpose: 'reset', ...r } satisfies OtpState });
      })}>
        <p>Enter your mobile number and we'll send a code to confirm it's you.</p>
        <PhoneField value={phone} onChange={setPhone} error={fieldError(a.error, 'phone')} />
        <FormError error={a.error} fields={['phone']} />
        <Button type="submit" block busy={a.busy}>Send code</Button>
      </AuthForm>
    </Page>
  );
}

export function Reset() {
  const nav = useNavigate(), t = useLocation().state?.resetToken as string | undefined;
  const [password, setPassword] = useState('');
  const a = useAction();
  if (!t) return <Navigate to="/forgot" replace />;
  return (
    <Page title="Choose a new password" back="/login">
      <AuthForm onSubmit={() => void a.run(async () => {
        const r = await send<{ user: User }>('/auth/reset', { resetToken: t, password });
        setUser(r.user); toast('Password changed'); nav('/', { replace: true });
      })}>
        <Field label="New password" type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError(a.error, 'password')} hint="At least 8 characters. Other devices will be logged out." />
        <FormError error={a.error} fields={['password']} />
        <Button type="submit" block busy={a.busy}>Save password</Button>
      </AuthForm>
    </Page>
  );
}
