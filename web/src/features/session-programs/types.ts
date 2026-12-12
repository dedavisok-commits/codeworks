export interface Program {
  pid: number; ppid: number; start: string; comm: string; cmd: string; state: string; rssKb: number | null; cpu: number | null; elapsedSec: number;
  kind: 'terminal' | 'program' | 'tool'; stoppable: boolean; badge?: { kind: 'spinning' | 'silent'; text: string };
}
/** handsOff: true for an always-on session (its programs are listed, never stopped). */
export interface Programs { at: number; handsOff: boolean; root: number; programs: Program[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
/** The server's answer, checked so a partial one never throws in the card. */
export function isPrograms(v: unknown): v is Programs {
  return isObj(v) && typeof v.root === 'number' && Array.isArray(v.programs)
    && v.programs.every((p) => isObj(p) && typeof p.pid === 'number' && typeof p.ppid === 'number' && typeof p.start === 'string' && typeof p.comm === 'string' && typeof p.cmd === 'string');
}

export interface Line { p: Program; depth: number }
/** The programs as an indented list: each under its parent, the terminal first, the busiest first among brothers. A loop or a missing parent can't hang it. */
export function lines(ps: Program[], root: number): Line[] {
  const kids = new Map<number, Program[]>();
  const ids = new Set(ps.map((p) => p.pid));
  for (const p of ps) { const key = ids.has(p.ppid) && p.pid !== root ? p.ppid : -1; const a = kids.get(key) ?? []; a.push(p); kids.set(key, a); }
  for (const a of kids.values()) a.sort((x, y) => (y.cpu ?? 0) - (x.cpu ?? 0) || x.pid - y.pid);
  const out: Line[] = [];
  const seen = new Set<number>();
  const walk = (p: Program, depth: number) => {
    if (seen.has(p.pid) || out.length > 1000) return;
    seen.add(p.pid); out.push({ p, depth });
    for (const c of kids.get(p.pid) ?? []) walk(c, depth + 1);
  };
  const top = ps.find((p) => p.pid === root);
  if (top) walk(top, 0);
  for (const p of kids.get(-1) ?? []) walk(p, 0);
  return out;
}

export const memory = (kb: number | null): string => (kb === null ? '' : kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : kb >= 1024 ? `${Math.round(kb / 1024)} MB` : `${kb} KB`);
export function runFor(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d`;
}
