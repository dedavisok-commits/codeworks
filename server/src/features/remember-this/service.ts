import { isMetaPrompt } from '../../lib/transcript.js';
import { hasUnsafeChar } from '../../lib/promptData.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { looksSecret } from '../../lib/secretish.js';

/**
 * Remember this: lines the owner typed to sessions of ONE project that say the same correction more than once. Everything
 * here is a pure function of text already read from CodeWorks' own transcript index (collect.ts does the reading), so it is testable
 * without a server. No AI call: lines are compared by the words they share.
 *
 * Candidates: a message that begins "Not yet:" (what the Before and after view sends; the note after the prefix is the line), or a
 * short message whose first line starts like a correction (no, don't, stop, again, always, never, instead, I said ...). Anything that
 * looks like a key or password, holds hidden characters or is long is dropped before it is ever compared or shown.
 */

export const NOT_YET_PREFIX = 'Not yet:';
const MAX_LINE = 300;
const MAX_MESSAGE = 600;
const MAX_CANDIDATES = 600;
export const MAX_SUGGESTIONS = 5;
export const DEFAULT_MIN = 2;
const CUE = /^(no\b|nope\b|don'?t\b|do not\b|dont\b|stop\b|again\b|always\b|never\b|instead\b|please (?:don'?t|do not|stop|always|never)\b|i (?:said|told you|asked)\b|not like that\b|that'?s not\b)/i;

export interface Said { text: string; ts: number; session: string }
export interface Candidate extends Said { line: string; notYet: boolean; tokens: Set<string> }

const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'that', 'this', 'with', 'not', 'but', 'are', 'was', 'were', 'have', 'has', 'had', 'its', "it's", 'can', 'will', 'just', 'from', 'than', 'then', 'them', 'they', 'what', 'when', 'where', 'which', 'would', 'should', 'could', 'about', 'into', 'out', 'any', 'all', 'one', 'now', 'still', 'yet', 'please', 'dont', "don't", 'again', 'instead', 'always', 'never', 'stop', 'said', 'told', 'asked', 'like', 'also', 'more', 'some', 'there', 'here', 'too', 'very', 'does', 'did', 'doing', 'make', 'made', 'every', 'each', 'anywhere', 'anything']);

/** A light stem: a trailing -ing, -ed or -s dropped from a longer word, so asking, asked and asks match ask. */
function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** The words of a line that count when two lines are compared: lower case, no short or common words, a trailing s dropped. */
export function tokensOf(line: string): Set<string> {
  const out = new Set<string>();
  for (const w of line.slice(0, MAX_LINE).toLowerCase().split(/[^a-z0-9']+/)) {
    if (!w || w.length > 30 || STOP.has(w)) continue; // a word over 30 characters is a blob, not a word (and the dismiss route would refuse it)
    if (w.length < 3 && !/^\d+$/.test(w)) continue;
    out.add(stem(w));
  }
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
}
/** How much of `a` is in `b`. */
export function contained(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size) return 0;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / a.size;
}

/** The correction line in one message, or null. Reads only the start of the message. */
export function correctionLine(raw: string): { line: string; notYet: boolean } | null {
  if (typeof raw !== 'string' || !raw.trim() || isMetaPrompt(raw)) return null;
  const head = raw.slice(0, 2000).trimStart();
  let line: string; let notYet = false;
  if (head.slice(0, NOT_YET_PREFIX.length).toLowerCase() === NOT_YET_PREFIX.toLowerCase()) {
    notYet = true;
    line = head.slice(NOT_YET_PREFIX.length).trimStart().split('\n', 1)[0];
  } else {
    if (raw.length > MAX_MESSAGE) return null;
    line = head.split('\n', 1)[0];
    if (!CUE.test(line.slice(0, 40))) return null;
  }
  line = line.replace(/\s+/g, ' ').trim();
  if (line.length < 8 || line.length > MAX_LINE || hasUnsafeChar(line, '') || looksSecret(line)) return null;
  return { line, notYet };
}

export function candidatesOf(said: Said[]): Candidate[] {
  const out: Candidate[] = [];
  for (const s of said) {
    const c = correctionLine(s.text);
    if (!c) continue;
    const tokens = tokensOf(c.line);
    if (tokens.size < 2) continue;
    out.push({ ...s, line: c.line, notYet: c.notYet, tokens });
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

export interface Group { tokens: Set<string>; members: Candidate[] }
/** Greedy grouping in time order: a line joins the first group whose first line shares at least half of its words (Jaccard). */
export function groupCandidates(cands: Candidate[], threshold = 0.5): Group[] {
  const groups: Group[] = [];
  for (const c of [...cands].sort((a, b) => a.ts - b.ts)) {
    const g = groups.find((x) => jaccard(x.tokens, c.tokens) >= threshold);
    if (g) g.members.push(c); else groups.push({ tokens: c.tokens, members: [c] });
  }
  return groups;
}

export interface Suggestion {
  /** The proposed line: the line said most often (the latest of equals), cut to 200 characters. */
  line: string;
  count: number; sessions: number; notYet: number;
  /** Up to 4 of the latest quotes, masked and cut. */
  quotes: Array<{ text: string; at: number; session: string; notYet: boolean }>;
  /** The words that identify the group (at most 12): what "Not a rule" remembers. */
  tokens: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);
const show = (s: string, n = 200) => redactThenCut(s, n, { lineCut: 'ellipsis' }).text || '(hidden: it looks like a key or password)';

export function suggestionOf(g: Group): Suggestion {
  const counts = new Map<string, { n: number; last: number; line: string }>();
  for (const m of g.members) {
    const k = norm(m.line);
    const e = counts.get(k);
    if (e) { e.n++; e.last = Math.max(e.last, m.ts); } else counts.set(k, { n: 1, last: m.ts, line: m.line });
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n || b.last - a.last)[0];
  const latest = [...g.members].sort((a, b) => b.ts - a.ts).slice(0, 4);
  return {
    line: cut(show(best.line, 400), 200), count: g.members.length, sessions: new Set(g.members.map((m) => m.session)).size, notYet: g.members.filter((m) => m.notYet).length,
    quotes: latest.map((m) => ({ text: show(m.line), at: m.ts, session: m.session.slice(0, 8), notYet: m.notYet })),
    tokens: [...g.tokens].sort().slice(0, 12),
  };
}

export interface Built { suggestions: Suggestion[]; moreHidden: number; dismissedHidden: number; coveredHidden: number }
/**
 * The list to show: groups said at least `min` times, minus those already covered by `existing` (lines of CLAUDE.md and memory: most of
 * the proposal's words are in one line) and those the person said "Not a rule" to (`dismissed`: word sets), the most-said first, at most
 * MAX_SUGGESTIONS.
 */
export function buildSuggestions(said: Said[], opts: { min?: number; existing?: Array<ReadonlySet<string>>; dismissed?: Array<ReadonlySet<string>> } = {}): Built {
  const min = Math.max(2, Math.min(10, opts.min ?? DEFAULT_MIN));
  const groups = groupCandidates(candidatesOf(said)).filter((g) => g.members.length >= min);
  let coveredHidden = 0; let dismissedHidden = 0;
  const keep: Suggestion[] = [];
  for (const g of groups) {
    const s = suggestionOf(g);
    const t = new Set(s.tokens);
    if (opts.dismissed?.some((d) => jaccard(d, t) >= 0.6)) { dismissedHidden++; continue; }
    if (t.size >= 3 && opts.existing?.some((e) => contained(t, e) >= 0.8)) { coveredHidden++; continue; }
    keep.push(s);
  }
  keep.sort((a, b) => b.count - a.count || b.quotes[0].at - a.quotes[0].at);
  return { suggestions: keep.slice(0, MAX_SUGGESTIONS), moreHidden: Math.max(0, keep.length - MAX_SUGGESTIONS), dismissedHidden, coveredHidden };
}

/** The word sets of the lines of a text (CLAUDE.md, a memory note), for the "already covered" check: lines of 3 or more words, at most 5000. */
export function lineTokenSets(text: string, max = 5000): Array<Set<string>> {
  const out: Array<Set<string>> = [];
  for (const l of text.split('\n', 5000)) {
    if (out.length >= max) break;
    if (l.length > 1000) continue;
    const t = tokensOf(l);
    if (t.size >= 3) out.push(t);
  }
  return out;
}
