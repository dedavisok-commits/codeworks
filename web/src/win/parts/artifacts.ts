import { api } from '../../lib/api';

/**
 * The Artifacts window's data side: the shapes the server's window routes
 * answer with, the fetchers, the one check an address passes before it is opened, search and sort of the list, and the
 * window's kept state. Everything an answer carries is treated as untrusted text: the cleaners drop what is malformed.
 */

/** The server's rule for the address of an artifact (server/src/services/artifacts.ts): only these are stored, and only these are opened. */
const ARTIFACT_URL = /^https:\/\/claude\.ai\/(artifact|code\/artifact)\/([A-Za-z0-9_-]{6,64})\/?$/;

/** The address is a claude.ai artifact link and nothing else (no other host, no other scheme, no query or fragment). */
export function isClaudeArtifactUrl(url: unknown): url is string {
  return typeof url === 'string' && ARTIFACT_URL.test(url);
}

export type PageKind = 'html' | 'md';
export type SortMode = 'newest' | 'oldest' | 'title' | 'versions';

export const SORT_LABELS: Record<SortMode, string> = {
  newest: 'Newest first', oldest: 'Oldest first', title: 'Title A–Z', versions: 'Most versions',
};
export const SORT_MODES = Object.keys(SORT_LABELS) as SortMode[];

export interface LatestVersion { n: number; at: number; sessionName: string; version: string; linkOnly: boolean; source: 'publish' | 'transcript' }
export interface ArtifactSummary {
  id: string; url: string; title: string; description: string; versions: number; updatedAt: number; createdAt: number; isNew: boolean; latest: LatestVersion;
}
export interface ArtifactVersion {
  n: number; at: number; sessionId: string; sessionName: string; version: string; label: string; title: string; source: 'publish' | 'transcript'; linkOnly: boolean;
  page: { kind: PageKind; bytes: number } | null; fileCount: number;
  /** The version whose page this one shows (an earlier one when this publish's own page wasn't kept), and what wasn't kept and why. */
  pageFrom: number; skipped: Array<{ path: string; why: string }>;
  /** Made from one of claude.ai's ready-made types. */
  typed: boolean;
}
export interface ArtifactRecord { id: string; url: string; title: string; description: string; createdAt: number; updatedAt: number; versions: ArtifactVersion[] }
export interface BackfillState { state: 'never' | 'running' | 'done'; found: number }
export interface ArtifactList { artifacts: ArtifactSummary[]; backfill: BackfillState }
export interface ArtifactPage { kind: PageKind | 'none'; html: string; missing: string[]; bytes: number }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** A text, or a number written out (a version label may arrive as either). */
const strn = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : str(v));
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

function cleanSummary(raw: unknown): ArtifactSummary | null {
  const r = obj(raw);
  const id = str(r.id);
  if (!id) return null;
  const l = obj(r.latest);
  return {
    id, url: str(r.url), title: str(r.title) || id, description: str(r.description), versions: Math.max(1, num(r.versions)),
    updatedAt: num(r.updatedAt), createdAt: num(r.createdAt), isNew: r.isNew === true,
    latest: {
      n: num(l.n), at: num(l.at) || num(r.updatedAt), sessionName: str(l.sessionName), version: strn(l.version),
      linkOnly: l.linkOnly === true, source: l.source === 'transcript' ? 'transcript' : 'publish',
    },
  };
}

export function cleanList(raw: unknown): ArtifactList {
  const r = obj(raw);
  const b = obj(r.backfill);
  const state = b.state === 'running' || b.state === 'done' ? b.state : 'never';
  return {
    artifacts: (Array.isArray(r.artifacts) ? r.artifacts : []).map(cleanSummary).filter((a): a is ArtifactSummary => !!a),
    backfill: { state, found: num(b.found) },
  };
}

function cleanVersion(raw: unknown): ArtifactVersion | null {
  const r = obj(raw);
  const n = num(r.n);
  if (n < 1) return null;
  const p = obj(r.page);
  const kind = p.kind === 'md' ? 'md' : p.kind === 'html' ? 'html' : null;
  return {
    n, at: num(r.at), sessionId: str(r.sessionId), sessionName: str(r.sessionName), version: strn(r.version), label: strn(r.label), title: str(r.title),
    source: r.source === 'transcript' ? 'transcript' : 'publish', linkOnly: r.linkOnly === true || !kind,
    page: kind ? { kind, bytes: num(p.bytes) } : null, fileCount: Array.isArray(r.files) ? r.files.length : 0,
    pageFrom: kind ? num(p.from) || n : 0, typed: r.typed === true,
    skipped: (Array.isArray(r.skipped) ? r.skipped : []).slice(0, 50).map(obj).filter((x) => str(x.path) && str(x.why)).map((x) => ({ path: str(x.path).slice(0, 200), why: str(x.why).slice(0, 200) })),
  };
}

/** Its versions newest first by when they were published (as the server's item route): links found later in old
 *  transcripts get higher numbers than copies caught before them, so the number alone doesn't say which is newer. */
export function cleanRecord(raw: unknown): ArtifactRecord | null {
  const r = obj(raw);
  const id = str(r.id);
  if (!id) return null;
  const versions = (Array.isArray(r.versions) ? r.versions : []).map(cleanVersion).filter((v): v is ArtifactVersion => !!v).sort((a, b) => b.at - a.at || b.n - a.n);
  return { id, url: str(r.url), title: str(r.title) || id, description: str(r.description), createdAt: num(r.createdAt), updatedAt: num(r.updatedAt), versions };
}

export function cleanPage(raw: unknown): ArtifactPage {
  const r = obj(raw);
  const kind = r.kind === 'html' || r.kind === 'md' ? r.kind : 'none';
  return { kind, html: kind === 'none' ? '' : str(r.html), missing: (Array.isArray(r.missing) ? r.missing : []).filter((m): m is string => typeof m === 'string'), bytes: num(r.bytes) };
}

/* ---------------- fetchers ---------------- */

const q = (project: string, extra = '') => `project=${encodeURIComponent(project)}${extra}`;

export async function fetchArtifacts(project: string): Promise<ArtifactList> {
  return cleanList(await api<unknown>(`/api/artifacts?${q(project)}`));
}
export async function fetchArtifact(project: string, id: string): Promise<ArtifactRecord | null> {
  return cleanRecord(await api<unknown>(`/api/artifacts/item?${q(project, `&id=${encodeURIComponent(id)}`)}`));
}
export async function fetchArtifactPage(project: string, id: string, n: number): Promise<ArtifactPage> {
  return cleanPage(await api<unknown>(`/api/artifacts/page?${q(project, `&id=${encodeURIComponent(id)}&n=${n}`)}`));
}
/** Opening an artifact marks it seen (the "new" badge goes). A failure is not worth a message: the badge just stays. */
export async function postSeen(project: string, id: string): Promise<void> {
  try { await api('/api/artifacts/seen', { body: { project, id } }); } catch { /* the badge stays until the next look */ }
}

/* ---------------- search and sort ---------------- */

/** Everything a search looks in for one row: title, description, session, link and the version label (the latest one's). */
function haystack(a: ArtifactSummary): string {
  return [a.title, a.description, a.latest.sessionName, a.url, a.id, a.latest.version].join('\n').toLowerCase();
}

/** Every word typed must be found somewhere in the row (case ignored). Empty search keeps all. */
export function filterArtifacts(list: ArtifactSummary[], query: string): ArtifactSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((a) => { const h = haystack(a); return words.every((w) => h.includes(w)); });
}

export function sortArtifacts(list: ArtifactSummary[], mode: SortMode): ArtifactSummary[] {
  const byTitle = (a: ArtifactSummary, b: ArtifactSummary) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  const out = list.slice();
  switch (mode) {
    case 'oldest': return out.sort((a, b) => a.updatedAt - b.updatedAt || byTitle(a, b));
    case 'title': return out.sort((a, b) => byTitle(a, b) || b.updatedAt - a.updatedAt);
    case 'versions': return out.sort((a, b) => b.versions - a.versions || b.updatedAt - a.updatedAt);
    default: return out.sort((a, b) => b.updatedAt - a.updatedAt || byTitle(a, b));
  }
}

/* ---------------- kept state ---------------- */

export interface KeptState { id: string; n: number | null; q: string; sort: SortMode; earlier: boolean; split: number }
export const DEFAULT_KEPT: KeptState = { id: '', n: null, q: '', sort: 'newest', earlier: false, split: 36 };

/** Kept per window, for as long as this browser tab lives, so a CodeWorks restart and reconnect puts the window back as it was. */
export const keptKey = (winId: string) => `cw-artifacts:${winId}`;

export function loadKept(winId: string): KeptState {
  try {
    const raw = sessionStorage.getItem(keptKey(winId));
    if (!raw) return { ...DEFAULT_KEPT };
    const r = obj(JSON.parse(raw));
    const split = num(r.split);
    return {
      id: str(r.id), n: typeof r.n === 'number' && r.n >= 1 ? Math.floor(r.n) : null, q: str(r.q).slice(0, 200),
      sort: SORT_MODES.includes(r.sort as SortMode) ? (r.sort as SortMode) : 'newest', earlier: r.earlier === true,
      split: split >= 15 && split <= 85 ? split : DEFAULT_KEPT.split,
    };
  } catch { return { ...DEFAULT_KEPT }; }
}

export function saveKept(winId: string, kept: KeptState): void {
  try { sessionStorage.setItem(keptKey(winId), JSON.stringify(kept)); } catch { /* storage blocked: the window just starts fresh next time */ }
}

/** Why a version kept only its link, in the window's words. */
export function linkOnlyText(v: Pick<ArtifactVersion, 'source' | 'skipped'> & { typed?: boolean }): string {
  if (v.source === 'transcript') return 'Only the link was kept for this one (published before CodeWorks kept copies).';
  if (v.typed) return "Only the link was kept for this one (a page made from one of claude.ai's ready-made types).";
  if (v.skipped.some((x) => x.path === '*')) return "Only the link was kept for this one (this project's space for saved copies is full).";
  if (v.skipped.length) return "Only the link was kept for this one (its page couldn't be kept: see below).";
  return "Only the link was kept for this one (a page made from one of claude.ai's ready-made types).";
}

/** The line naming what wasn't kept with a version, or '' (the first few, then how many more). */
export function skippedText(skipped: Array<{ path: string; why: string }>): string {
  const real = skipped.filter((x) => x.path !== '*');
  if (!real.length) return '';
  const shown = real.slice(0, 3).map((x) => `${x.path} (${x.why})`).join(', ');
  return `Not kept with this version: ${shown}${real.length > 3 ? `, and ${real.length - 3} more` : ''}.`;
}
