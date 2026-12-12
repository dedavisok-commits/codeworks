/**
 * Secret scan: reading the status replies and the words of the dialog. Nothing here ever holds a secret's value: a
 * finding is a rule, a file, a line and a fingerprint.
 */
export interface Blocked { fingerprint: string; rule: string; title: string; file: string; line: number; action: 'commit' | 'push'; at: number }
export interface AllowedFp { fingerprint: string; rule: string; file: string; at: number }
export interface ScanStatus { project: string; sandbox: boolean; recent: Blocked[]; allowed: AllowedFp[] }

const FP = /^[0-9a-f]{12}$/;
const str = (x: unknown, n = 1000) => (typeof x === 'string' ? x.slice(0, n) : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
const list = (x: unknown): Array<Record<string, unknown>> => (Array.isArray(x) ? x.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object') : []);

/** Reads the reply field by field (an older or newer CodeWorks never throws). */
export function cleanScanStatus(v: unknown): ScanStatus | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.project !== 'string') return null;
  return {
    project: o.project, sandbox: o.sandbox === true,
    recent: list(o.recent).filter((e) => FP.test(str(e.fingerprint, 20))).map((e) => ({ fingerprint: str(e.fingerprint, 12), rule: str(e.rule, 60), title: str(e.title, 120), file: str(e.file), line: num(e.line), action: e.action === 'push' ? 'push' : 'commit', at: num(e.at) })),
    allowed: list(o.allowed).filter((e) => FP.test(str(e.fingerprint, 20))).map((e) => ({ fingerprint: str(e.fingerprint, 12), rule: str(e.rule, 60), file: str(e.file), at: num(e.at) })),
  };
}

/** The tracked key files: the first 20 by name, and how many git tracks in all (never fewer than are listed). */
export function cleanTracked(v: unknown): { readable: boolean; files: string[]; total: number } {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string').slice(0, 20).map((f) => f.slice(0, 300)) : [];
  return { readable: o.readable === true, files, total: Math.max(num(o.total), files.length) };
}

/** One blocked finding in a line. */
export const blockedLine = (b: Blocked): string => `${b.title} in ${b.file}, line ${b.line}`;

/** The button's label: how many findings wait for a look. */
export const buttonLabel = (s: ScanStatus | null): string => (s && s.recent.length ? `Secret scan (${s.recent.length})` : 'Secret scan');
