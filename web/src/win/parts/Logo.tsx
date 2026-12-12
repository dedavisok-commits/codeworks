import { useEffect, useState } from 'react';

/** CodeWorks logo: `</>` with flair. Three variants; the chosen one is remembered (Settings › Logo). */
export type LogoVariant = 'spark' | 'prism' | 'orbit';

export function logoVariant(): LogoVariant {
  try { const v = localStorage.getItem('cw-logo'); if (v === 'spark' || v === 'prism' || v === 'orbit') return v; } catch { /* none */ }
  return 'spark';
}

export default function Logo({ size = 28, variant: fixed }: { size?: number; variant?: LogoVariant }) {
  const [chosen, setChosen] = useState<LogoVariant>(logoVariant());
  useEffect(() => { const h = () => setChosen(logoVariant()); window.addEventListener('cw-logo', h); return () => window.removeEventListener('cw-logo', h); }, []);
  const variant = fixed ?? chosen;
  const id = `cw-${variant}-${size}`;
  if (variant === 'prism') {
    // Sharp chevrons in a rainbow-glass tile.
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" aria-label="CodeWorks">
        <defs>
          <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#7c3aed" /><stop offset=".5" stopColor="#2563eb" /><stop offset="1" stopColor="#06b6d4" /></linearGradient>
          <linearGradient id={`${id}-shine`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".45" /><stop offset=".5" stopColor="#fff" stopOpacity="0" /></linearGradient>
        </defs>
        <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
        <rect x="2" y="2" width="60" height="30" rx="15" fill={`url(#${id}-shine)`} />
        <path d="M24 20 12 32l12 12M40 20l12 12-12 12" stroke="#fff" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M36 16 28 48" stroke="#fde047" strokeWidth="5" strokeLinecap="round" />
      </svg>
    );
  }
  if (variant === 'orbit') {
    // Brackets with an orbiting ring: "code that runs on its own".
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" aria-label="CodeWorks">
        <defs><linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#0f172a" /><stop offset="1" stopColor="#1e3a8a" /></linearGradient>
          <linearGradient id={`${id}-ring`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#22d3ee" /><stop offset="1" stopColor="#f472b6" /></linearGradient></defs>
        <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
        <ellipse cx="32" cy="32" rx="25" ry="10" stroke={`url(#${id}-ring)`} strokeWidth="3" fill="none" transform="rotate(-25 32 32)" />
        <path d="M25 21 14 32l11 11M39 21l11 11-11 11" stroke="#fff" strokeWidth="5.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M35 18 29 46" stroke="#22d3ee" strokeWidth="4.5" strokeLinecap="round" />
        <circle cx="53" cy="21" r="3.5" fill="#f472b6" />
      </svg>
    );
  }
  // spark (default): bold orange→pink→purple tile, white chevrons, a lightning slash and a spark.
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-label="CodeWorks">
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f97316" /><stop offset=".55" stopColor="#ec4899" /><stop offset="1" stopColor="#7c3aed" /></linearGradient>
        <filter id={`${id}-glow`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
      <g filter={`url(#${id}-glow)`}>
        <path d="M23 20 11 32l12 12M41 20l12 12-12 12" stroke="#fff" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M36 14 29 32h7l-6 18" stroke="#fde047" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <path d="M52 9l1.6 3.4L57 14l-3.4 1.6L52 19l-1.6-3.4L47 14l3.4-1.6z" fill="#fff" />
    </svg>
  );
}
