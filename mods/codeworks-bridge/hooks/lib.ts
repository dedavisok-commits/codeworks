// Pure helpers for the codeworks-bridge mod (tested in test/lib.test.ts).

import { CHANGING_TOOLS, changesFiles, isReadOnlyCommand } from './kit/changesFiles.mjs';
import { FALLBACK_OWNER, FALLBACK_STOP_DIRS } from './homeDefaults.ts';

// Which tool calls change files lives in the guard kit (kit/changesFiles.mjs), shared with the Learning dial; the checklist code and its tests read it from here.
export { CHANGING_TOOLS, changesFiles, isReadOnlyCommand };

export const BASE = 'http://127.0.0.1:7600';

/** The key in a key file's text ("Authorization: Bearer <key>", as CodeWorks writes each pane's own), or null. */
export function keyInHeader(text: string): string | null {
  const m = /^\s*authorization\s*:\s*bearer\s+(\S+)\s*$/im.exec(text);
  return m ? m[1] : null;
}
export { FALLBACK_STOP_DIRS };

// ---- The owner's name (CodeWorks keeps DATA_DIR/owner.json = {"name": "..."} current; askClaude.ts loadOwner reads it) ----
let ownerNow = FALLBACK_OWNER;
/** Who this CodeWorks belongs to, in the mod's wording: the name in owner.json, else the home edition's (homeDefaults.ts). */
export const owner = (): string => ownerNow;
/** "Alex's" / "Chris'" / "the owner's". */
export const ownerPossessive = (): string => (ownerNow.endsWith('s') ? `${ownerNow}'` : `${ownerNow}'s`);
/** The text of owner.json → the name, or null when it holds none. */
export function ownerFromJson(text: string): string | null {
  try {
    const n = (JSON.parse(text) as { name?: unknown }).name;
    const name = typeof n === 'string' ? n.trim().slice(0, 60) : '';
    return name || null;
  } catch { return null; }
}
export function setOwner(name: string | null): void { ownerNow = name || FALLBACK_OWNER; }
/** The text of owner.json → the folders above the projects it lists (stopDirs), else none. */
export function stopDirsFromJson(text: string): string[] {
  try {
    const d = (JSON.parse(text) as { stopDirs?: unknown }).stopDirs;
    return Array.isArray(d) ? d.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
  } catch { return []; }
}

export type Usage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  model?: string;
};

export type Context = { tokens?: number; window?: number; percent?: number };

/** Body for POST /api/mod/usage from a turn's usage and the session's live context window. */
export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string };

export function usageBody(sessionId: string, usage: Usage | undefined, context: Context | undefined, costUsd?: number, rateLimits: RateLimit[] = []) {
  const tokens = context?.tokens ?? 0;
  const window = context?.window ?? 0;
  return {
    sessionId,
    model: usage?.model ?? '',
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    cacheRead: usage?.cache_read_input_tokens ?? 0,
    cacheCreate: usage?.cache_creation_input_tokens ?? 0,
    contextTokens: tokens,
    contextWindow: window,
    contextPercent: context?.percent ?? (window ? Math.round((tokens / window) * 100) : 0),
    costUsd: costUsd ?? 0,
    rateLimits: rateLimits.map((r) => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
  };
}

export type Breakdown = {
  categories?: Array<{ name?: string; kind?: string; tokens?: number }>;
  autoCompactThreshold?: number;
  isAutoCompactEnabled?: boolean;
  rawMaxTokens?: number;
};

/**
 * Extra fields for POST /api/mod/usage from /context's breakdown (the free 'summary' estimate): what fills the window,
 * the point auto-compaction runs at, and whether it is on. Empty when there is no breakdown.
 */
export function contextBody(b: Breakdown | undefined) {
  if (!b) return {};
  const categories = (b.categories ?? []).slice(0, 24).map((c) => ({ name: String(c.name ?? '').slice(0, 40), kind: String(c.kind ?? '').slice(0, 16), tokens: Math.max(0, Math.round(Number(c.tokens) || 0)) }));
  return {
    breakdown: categories,
    compactThreshold: Math.max(0, Math.round(Number(b.autoCompactThreshold) || 0)),
    autoCompact: b.isAutoCompactEnabled !== false,
    compactWindow: Math.max(0, Math.round(Number(b.rawMaxTokens) || 0)),
  };
}

/** The one-line band above the prompt. */
export function bandText(s: { connected: boolean; events: number; error: string } | null): string {
  if (!s) return 'CodeWorks: checking…';
  if (!s.connected) return `CodeWorks: disconnected${s.error ? ` (${s.error})` : ''}`;
  return `CodeWorks: connected · ${s.events.toLocaleString('en-US')} events`;
}

export const BOARD_NAME = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;

/** `/cw-board <name>` argument → board name, or an error to show. */
export function parseBoardName(args: string): { name: string } | { error: string } {
  const name = args.trim().replace(/\.excalidraw$/i, '');
  if (!name) return { error: 'Usage: /cw-board <name>   (letters, digits, space, _ or -)' };
  if (!BOARD_NAME.test(name)) return { error: `"${name}" is not a valid board name: use letters, digits, space, _ or - (max 61).` };
  return { name };
}

/** The most of docs/STYLE.md a session's context carries (UTF-8 bytes); the rest stays in the file. */
export const STYLE_CAP = 8 * 1024;

/** UTF-8 byte length of a string (no TextEncoder in the mod's runtime). */
function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * The `projectStyleGuide` context block: a one-line lead telling Claude to follow the guide, then the file's text,
 * capped at STYLE_CAP bytes and cut at a line boundary (one huge line is cut mid-line) with a note pointing at the file.
 */
export function styleGuideBlock(text: string, file: string): string {
  const lead = `This project has a style guide (${file}, made in CodeWorks). Follow it when building or changing any screen: use only its colours, fonts, sizes, spacing and corner radii; ask before adding a new value.`;
  let body = text.replace(/\r\n/g, '\n').trimEnd();
  if (body.length > STYLE_CAP || utf8Length(body) > STYLE_CAP) {
    let kept = '';
    let bytes = 0;
    for (const ch of body) {
      bytes += utf8Length(ch);
      if (bytes > STYLE_CAP) break;
      kept += ch;
    }
    const nl = kept.lastIndexOf('\n');
    body = `${(nl > 0 ? kept.slice(0, nl) : kept).trimEnd()}\n\n[Cut at ${STYLE_CAP / 1024} KB: the rest of the style guide is in ${file}; read it there.]`;
  }
  return `${lead}\n\n${body}`;
}

/**
 * Folders that hold projects rather than being one: the walk up from the session's folder stops below them, so
 * ~/projects/docs/STYLE.md (or /docs/STYLE.md) never applies to every project at once. The user's home folder is one
 * too (styleGuideCandidates' `home`), and the walk also ends at a repository root (see register.tsx).
 */
const STYLE_STOP = new Set(['/']);
/** Folders above the projects (owner.json's stopDirs, loaded as the session starts): the walk never reaches them either. */
let styleStops = new Set<string>(FALLBACK_STOP_DIRS); // until owner.json is read: the home folders (homeDefaults.ts)
export function setStyleStops(dirs: string[]): void { styleStops = new Set(dirs.filter(d => d.startsWith('/')).map(d => `/${pathParts(d).join('/')}`)); }

/** An absolute POSIX path's folder names, with `.`, `..` and repeated slashes resolved. */
function pathParts(path: string): string[] {
  const parts: string[] = [];
  for (const p of path.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return parts;
}

/**
 * Where to look for docs/STYLE.md, nearest first: the session's folder, then up to 4 parents (5 folders in all), so a
 * session started in a sub-folder (web/, server/) still finds its project's guide. Never STYLE_STOP or the user's home
 * folder (`home`, when given) or above them. POSIX paths; [] for a relative cwd.
 */
export function styleGuideCandidates(cwd: string, home?: string): string[] {
  if (!cwd.startsWith('/')) return [];
  const parts = pathParts(cwd);
  const homeDir = home?.startsWith('/') ? `/${pathParts(home).join('/')}` : undefined;
  const out: string[] = [];
  while (out.length < 5) {
    const dir = `/${parts.join('/')}`;
    if (STYLE_STOP.has(dir) || styleStops.has(dir) || dir === homeDir) break;
    out.push(`${dir}/docs/STYLE.md`);
    parts.pop();
  }
  return out;
}

// ---- The step checklist (mandatory for every CodeWorks session) ----

/** The step being worked on, as CodeWorks times it: minutes of Claude's working time so far, and the ETA line's minutes (null: none). */
export type RunningStep = { n: number; text: string; workMin: number; estimateMin: number | null };

/**
 * What CodeWorks says about this session's checklist (POST /api/mod/checklist). When the file counts it also says how
 * many open steps have no ETA line (`missing`) and which step is running (`running`, null when none is).
 */
export type Checklist = { file: string | null; exists?: boolean; done?: number; total?: number; mtime?: number; missing?: number; running?: RunningStep | null };

/** A turn with fewer tool calls than this is a quick one: no end-of-turn check. */
export const MIN_CALLS = 4;
/** Mid-turn (so a checklist doesn't go stale while a long turn works): a turn this old whose checklist hasn't moved for this long gets a reminder. */
export const QUIET_MS = 10 * 60_000;
/** Mid-turn: at most one reminder this often. */
export const REMIND_EVERY_MS = 10 * 60_000;
/** Mid-turn: CodeWorks is asked at most this often. */
export const CHECK_EVERY_MS = 60_000;

/** A step is past its estimate once its work time is over it by half again, and by at least 5 minutes (the server's rule). */
export const overEstimate = (work: number, est: number) => work > est + Math.max(5, est / 2);

/** Minutes in words, as CodeWorks writes them: "25 min", "1 h", "1 h 5 min". */
export function fmtMin(m: number): string {
  const n = Math.max(0, Math.round(m));
  if (n < 60) return `${n} min`;
  return n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n / 60} h`;
}

/** The running step CodeWorks reported, when it is well formed. */
function runningStep(c: Checklist): RunningStep | null {
  const r = c.running;
  if (!r || !Number.isFinite(r.n) || !Number.isFinite(r.workMin)) return null;
  return { n: r.n, text: String(r.text ?? ''), workMin: r.workMin, estimateMin: Number.isFinite(r.estimateMin) ? r.estimateMin : null };
}

/**
 * The line added to each prompt so Claude sees the checklist's state every turn: how far it is, the running step's work
 * time against its estimate, and how many open steps lack an ETA line. Null when there is no file to name.
 */
export function checklistLine(c: Checklist | null): string | null {
  if (!c?.file) return null;
  const state = !c.exists ? 'not written yet'
    : !c.total ? 'written, but with no `- [ ]` steps'
    : c.done === c.total ? `all ${c.total} steps ticked (replace it when you start a new task)`
    : `${c.done} of ${c.total} steps ticked`;
  let extra = '';
  if (c.exists && c.total) {
    const r = runningStep(c);
    if (r) extra += `; step ${r.n} running ${fmtMin(r.workMin)}${r.estimateMin === null ? '' : ` (estimated ${fmtMin(r.estimateMin)})`}`;
    const m = Number.isFinite(c.missing) ? Math.max(0, Math.round(c.missing ?? 0)) : 0;
    if (m) extra += `; ${m} open ${m === 1 ? 'step has' : 'steps have'} no ETA line`;
  }
  return `CodeWorks step checklist (required for every task with more than one step): ${c.file}, ${state}${extra}. ${owner()} follows it in the To-do & plan window: write the steps before you start, each with indented When/How/Who/ETA lines, and tick each as you finish it.`;
}

/**
 * The turn as the checklist checks see it; `mode` is the session's permission mode now. `lastCheck` and `remindedAt`
 * (mid-turn only) are when this turn last asked CodeWorks and last reminded Claude.
 */
export type TurnSoFar = { calls: number; changed: boolean; turnStart: number; mode?: string; lastCheck?: number; remindedAt?: number }

/** Whether a nudge is possible at all, from what the mod counted itself (no need to ask CodeWorks otherwise). Never in plan mode, where Claude can't write the file. */
export function mayNudge(t: TurnSoFar): boolean {
  return t.changed && t.calls >= MIN_CALLS && t.mode !== 'plan';
}

/** At the end of a turn: send Claude back once when it changed things but left the checklist untouched this turn. */
export function needsNudge(t: TurnSoFar, c: Checklist | null): boolean {
  if (!c?.file || !mayNudge(t)) return false;
  return !c.exists || (c.mtime ?? 0) < t.turnStart;
}

export function nudgeText(file: string): string {
  return `CodeWorks: this turn did several steps of work (edits or commands), but your step checklist ${file} was not written or updated. If this task had more than one step, write its steps there now (\`- [ ] step\`, each with indented When/How/Who/ETA lines, ticked \`- [x]\` as done), since ${owner()} follows progress in the To-do & plan window, then finish. If it was a single step, just stop.`;
}

/**
 * Mid-turn, after a main-thread tool call: whether to ask CodeWorks about the checklist now, from the mod's own counts
 * and clock. Only a working turn (as mayNudge) at least QUIET_MS old; CodeWorks is asked at most once every
 * CHECK_EVERY_MS, and Claude reminded at most once every REMIND_EVERY_MS.
 */
export function mayRemind(t: TurnSoFar, now: number): boolean {
  return mayNudge(t) && now - t.turnStart >= QUIET_MS && now - (t.lastCheck ?? 0) >= CHECK_EVERY_MS && now - (t.remindedAt ?? 0) >= REMIND_EVERY_MS;
}

/** Whole minutes in a span of milliseconds. */
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

/**
 * The mid-turn reminder, or null when none is due: the checklist isn't written yet; or it hasn't changed for QUIET_MS
 * of this turn; or the running step is well past its estimate (both of the last two in one message).
 */
export function midTurnText(c: Checklist | null, t: TurnSoFar, now: number): string | null {
  return midTurn(c, t, now)?.text ?? null;
}

/**
 * The mid-turn reminder (midTurnText) with its reasons in short plain words, for CodeWorks to keep beside Claude's
 * track record (POST /api/mod/reminder), since only Claude sees the reminder itself.
 */
export function midTurn(c: Checklist | null, t: TurnSoFar, now: number): { text: string; reasons: string[] } | null {
  if (!c?.file) return null;
  if (!c.exists || !c.total) {
    const worked = minutes(now - t.turnStart);
    return {
      text: `CodeWorks: you have worked ${worked} min this turn and your step checklist ${c.file} ${c.exists ? 'has no `- [ ]` steps yet' : "isn't written yet"}. If this task has more than one step, write it now: each step as \`- [ ] step\` with indented When/How/Who/ETA lines. ${owner()} follows it in the To-do & plan window.`,
      reasons: [c.exists ? `The checklist had no steps after ${worked} min of work this turn` : `The checklist wasn't written after ${worked} min of work this turn`],
    };
  }
  const parts: string[] = [];
  const reasons: string[] = [];
  const quiet = now - Math.max(c.mtime ?? 0, t.turnStart);
  if (quiet >= QUIET_MS) {
    parts.push(c.done === c.total
      // Everything ticked and still working: new work the list doesn't show yet.
      ? `your step checklist ${c.file} has all ${c.total} steps ticked, and you have worked ${minutes(quiet)} min since it last changed. If you are on a new task with more than one step, replace the file with its steps, each with indented When/How/Who/ETA lines.`
      : `your step checklist ${c.file} hasn't changed for ${minutes(quiet)} min while you worked (${c.done ?? 0} of ${c.total} steps ticked). Tick each step you have finished (\`- [x]\`), and correct the When/How/Who/ETA lines of the steps ahead if the plan changed.`);
    reasons.push(c.done === c.total
      ? `All ${c.total} steps were ticked, but work went on for ${minutes(quiet)} min without a new list`
      : `The checklist hadn't changed for ${minutes(quiet)} min of work (${c.done ?? 0} of ${c.total} steps ticked)`);
  }
  const r = runningStep(c);
  if (r && r.estimateMin !== null && overEstimate(r.workMin, r.estimateMin)) {
    const text = r.text.length > 80 ? `${r.text.slice(0, 79)}…` : r.text;
    parts.push(`step ${r.n} ("${text}") has been running ${fmtMin(r.workMin)} (estimated ${fmtMin(r.estimateMin)}). If it is done, tick it; if it needs longer, update its ETA line so ${owner()} sees a true estimate.`);
    reasons.push(`Step ${r.n} ("${text}") had run ${fmtMin(r.workMin)}, estimated ${fmtMin(r.estimateMin)}`);
  }
  return parts.length ? { text: `CodeWorks: ${parts.join(' Also, ')}`, reasons } : null;
}

/** Why the end of a turn was sent back (needsNudge), in short plain words for CodeWorks' record. */
export function nudgeReasons(c: Checklist): string[] {
  return [c.exists ? "The turn changed files but didn't update the checklist" : "The turn changed files but the checklist wasn't written"];
}
