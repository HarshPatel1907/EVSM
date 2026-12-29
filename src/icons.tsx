import type { Connector } from '../shared/domain.ts';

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

export function Mark({ size = 32, ink = 'var(--navy)' }: { size?: number; ink?: string }) {
  return (
    <svg width={size} height={size * 1.25} viewBox="12 7 40 50" aria-hidden="true">
      <path d="M32 7C20.400 7 12 15.600 12 26.400 12 40 32 57 32 57s20-17 20-30.600C52 15.600 43.600 7 32 7Z" fill="var(--electric)" />
      <path d="M22.500 16h20L34 26.200h7.500L24.500 42l4.300-11.400h-7.300L30 21.400h-9.600Z" fill={ink} />
    </svg>
  );
}
export function Logo({ light = false, size = 24 }: { light?: boolean; size?: number }) {
  return (
    <span className="row" style={{ gap: 9, fontWeight: 700, fontSize: size * 0.85, letterSpacing: '-.02em', color: light ? '#fff' : 'var(--navy)' }}>
      <Mark size={size} />ZapStation
    </span>
  );
}
