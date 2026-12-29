import type { Connector } from '../shared/domain.ts';
import { GLYPHS, type GlyphName } from './glyphs.ts';

/** Connector faces, drawn from the vehicle side so they match what the driver sees in their hand. */
export function Plug({ type, size = 28, pins = 'currentColor' }: { type: Connector; size?: number; pins?: string }) {
  const o = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinejoin: 'round' as const };
  const dot = (cx: number, cy: number, r: number) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} fill={pins} />;
  const type2 = [dot(16.4, 9.2, 1.4), dot(23.6, 9.2, 1.4), dot(12.8, 14.2, 2.1), dot(20, 14.8, 2.1), dot(27.2, 14.2, 2.1), dot(16.2, 19.6, 2), dot(23.8, 19.6, 2)];
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      {type === 'CCS2' && <>
        <path {...o} d="M12.500 4.500h15c4 2.300 5.500 6 5.500 10 0 4.500-2 7.500-5 9.500h-16c-3-2-5-5-5-9.500 0-4 1.500-7.700 5.500-10Z" />
        <rect {...o} x="6.500" y="24" width="27" height="12.500" rx="6.200" />{type2}{dot(14, 30.200, 3.200)}{dot(26, 30.200, 3.200)}
      </>}
      {type === 'TYPE2' && <g transform="translate(-4 2.500) scale(1.200)">
        <path {...o} strokeWidth={1.900} d="M12.500 3.500h15c4 2.300 5.700 6 5.700 10.300 0 7-5.700 12.200-13.200 12.200S6.800 20.800 6.800 13.800c0-4.300 1.700-8 5.700-10.300Z" />{type2}
      </g>}
      {type === 'CHADEMO' && <>
        <circle {...o} cx="20" cy="20" r="16.500" /><circle {...o} cx="13" cy="19" r="4.600" /><circle {...o} cx="27" cy="19" r="4.600" />
        {dot(13, 19, 1.900)}{dot(27, 19, 1.900)}{dot(20, 9.500, 1.800)}{dot(16, 29, 1.800)}{dot(24, 29, 1.800)}{dot(20, 30.500, 1.300)}
      </>}
      {type === 'GBT' && <>
        <circle {...o} cx="20" cy="20" r="16.500" />{dot(12.800, 18.500, 3.600)}{dot(27.200, 18.500, 3.600)}{dot(20, 28.500, 2.600)}
        {dot(16.800, 9.500, 1.500)}{dot(23.200, 9.500, 1.500)}{dot(20, 13, 1.500)}{dot(12.800, 27.500, 1.500)}{dot(27.200, 27.500, 1.500)}
      </>}
      {type === 'LECCS' && <>
        <rect {...o} x="5" y="9" width="30" height="22" rx="9" />{dot(13.500, 17, 2.600)}{dot(26.500, 17, 2.600)}{dot(20, 16, 1.500)}{dot(14, 25, 1.500)}{dot(20, 24.500, 2.200)}{dot(26, 25, 1.500)}
      </>}
    </svg>
  );
}

export function Glyph({ name, size, className }: { name: GlyphName; size?: number; className?: string }) {
  const [w, h, d] = GLYPHS[name], k = size ?? w;
  return <svg className={className} width={k} height={(k * h) / w} viewBox={`0 0 ${w} ${h}`} fill="none" aria-hidden="true" dangerouslySetInnerHTML={{ __html: d }} />;
}

export const Mark = ({ size = 32 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 92 92" aria-hidden="true">
    <circle cx="46" cy="46" r="46" fill="var(--blue)" /><path d="M43.700 82.700 66 38H50.600V9.200L27.600 53.900h16.100Z" fill="#fff" />
  </svg>
);
export function Logo({ size = 28 }: { size?: number }) {
  return <span className="row" style={{ gap: 10, fontWeight: 700, fontSize: size * 0.75, letterSpacing: '-.02em' }}><Mark size={size} />Zapstation</span>;
}

/** The done tick: a green disc that pops in, then the stroke draws itself. */
export const Tick = ({ size = 132 }: { size?: number }) => (
  <span className="tick" style={{ width: size, height: size }} aria-hidden="true"><i /><svg viewBox="0 0 161 161"><circle cx="80.500" cy="80.500" r="80.500" /><path d="M39 81 69 109 124 48" pathLength="1" /></svg></span>
);
const BITS = Array.from({ length: 20 }, (_, i) => ({
  '--x': `${Math.cos(2.4 * i) * (90 + (i % 5) * 26)}px`, '--y': `${Math.sin(2.4 * i) * (80 + (i % 4) * 22) - 40}px`, '--r': `${67 * i}deg`,
  background: ['#007bff', '#26ae88', '#ffc107', '#9ec9ff'][i % 4], animationDelay: `${0.28 + (i % 6) * 0.02}s`,
}) as React.CSSProperties);
export const Confetti = () => <span className="bits" aria-hidden="true">{BITS.map((s, i) => <i key={i} style={s} />)}</span>;

/** A plain drawing, not any particular make: we don't have pictures of the cars we list. */
export function Ride({ scooter }: { scooter: boolean }) {
  const wheel = (cx: number, cy: number, r: number) => <g key={cx}><circle cx={cx} cy={cy} r={r} fill="#14171b" /><circle cx={cx} cy={cy} r={r * 0.62} fill="#aab4bf" /><circle cx={cx} cy={cy} r={r * 0.42} fill="#59626c" />
    <path d={`M${cx - r * 0.6} ${cy}h${r * 1.2}M${cx} ${cy - r * 0.6}v${r * 1.2}`} stroke="#aab4bf" strokeWidth={r * 0.14} /></g>;
  return (
    <svg viewBox="0 0 320 150" aria-hidden="true">
      <defs><linearGradient id="paint" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fff" /><stop offset=".55" stopColor="#e4e9ee" /><stop offset="1" stopColor="#a5afba" /></linearGradient>
        <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#54606d" /><stop offset="1" stopColor="#1b2129" /></linearGradient></defs>
      <ellipse cx="160" cy="137" rx={scooter ? 92 : 138} ry="7" fill="#000" opacity=".35" />
      {scooter ? <>
        <path d="M106 116h84l20-62" fill="none" stroke="#7d8894" strokeWidth="9" strokeLinejoin="round" />
        <path d="M84 100c4-24 20-34 44-34h34c4 0 6 3 5 7l-9 33h36c8-20 12-38 14-58l12-2c5 26 9 44 24 62-14 0-22 6-25 18H92c-8 0-12-10-8-26Z" fill="url(#paint)" />
        <path d="M96 60h66c5 0 5 8 0 9l-54 4c-10 0-18-11-12-13Z" fill="#1b2129" /><path d="M196 34h26M209 34l3 18" stroke="#1b2129" strokeWidth="6" strokeLinecap="round" /><path d="M222 58l9 2" stroke="#9fd2ff" strokeWidth="5" strokeLinecap="round" />
        {wheel(104, 116, 21)}{wheel(240, 116, 21)}
      </> : <>
        <path d="M14 104c-3-14 0-26 9-32 5-22 24-42 55-48 38-7 82-5 108 4 20 7 38 22 54 36 28 3 50 8 58 18 5 7 7 15 6 24-1 5-4 8-9 8H24c-5 0-9-4-10-10Z" fill="url(#paint)" />
        <path d="M46 66c6-18 22-30 46-33 14-2 28-2 38-2v36l-78 3c-5 0-7-1-6-4Z" fill="url(#glass)" /><path d="M138 31c20 0 38 3 50 8 13 6 24 15 33 24 2 2 1 3-2 3l-81 1Z" fill="url(#glass)" />
        <path d="M134 70v40M58 76h64M144 76h78" stroke="#8d98a4" strokeWidth="1.500" opacity=".7" /><path d="M108 82h12M150 82h12" stroke="#7d8894" strokeWidth="4" strokeLinecap="round" />
        <path d="M282 78c9 2 14 6 16 11l-22-3c-3-1 1-9 6-8Z" fill="#cfe8ff" /><path d="M20 74c5-2 11-2 12 1l-3 13-13 1c-1-6 0-12 4-15Z" fill="#e5384a" />
        <path d="M100 113h120" stroke="#4d5762" strokeWidth="6" strokeLinecap="round" />
        {wheel(74, 113, 24)}{wheel(246, 113, 24)}
      </>}
    </svg>
  );
}
