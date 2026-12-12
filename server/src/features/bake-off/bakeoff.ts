import crypto from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import { runCommand, KeyedRuns, MAX_TIMEOUT_MS } from '../../lib/commandRunner.js';
import { buildFailed, testsPassed } from '../../lib/errorParse.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { isClean } from '../../profile/index.js';
import { limitsOf, STALE_MS } from '../../services/accountLimits.js';
import { accountById, type AccountId } from '../../services/accounts.js';
import { MODELS } from '../../services/sessions.js';
import type { SessionView } from '../../lib/state.js';
import { tokenUsage } from '../../services/tokenUsage.js';
import { fuelHoldAccount } from '../fuel-stop/hold.js';
import { featureOn } from '../loader.js';
import { hardGit, MAX_COPIES, meta, ownCopies, type OwnCopy } from '../own-copies/copies.js';
import { byId, newId, put, type BakeOff, type JudgeResult, type Lane } from './store.js';

/**
 * The Bake-off: one task tried in two or three own copies at once, each lane with its own model,
 * effort and optional extra line, all from one base commit; a side-by-side view; a judge command CodeWorks itself runs in
 * each copy (never the lane's session); and Land, which is own copies' Merge of the copy the person picks.
 *
 * What it never does: rank lanes or call one "best", make an AI call of its own, or start without the person having seen
 * the cost preview (Start carries the preview's one-use token, held here, bound to the project, the lanes and the account).
 * Lanes are never coordinator sessions (a coordinator runs a second Opus coder behind it).
 */

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
export const MIN_LANES = 2;
export const MAX_LANES = 3;
export const MAX_TASK = 20_000;
export const MAX_NOTE = 300;
export const MAX_JUDGE = 500;
/** How long the judge command may run in one copy. */
export const JUDGE_MS = MAX_TIMEOUT_MS;
/** The judge's output kept per lane (the last lines, masked). */
export const TAIL_CHARS = 4000;
/** The models a lane may use: the ones New session offers (sessions.ts MODELS). */
export const LANE_MODELS: readonly string[] = MODELS;
export const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Token totals of everything that ran in a folder (tokenUsage, from the session logs), or null when unknown in USAGE_MS. */
export const USAGE_MS = 3000;
type UsageFn = (dir: string) => Promise<{ total: number; sessions: number } | null>;
let usageOverride: UsageFn | null = null;
/** Tests: what the session logs say (null: the real reader). */
export function setUsageForTests(f: UsageFn | null): void { usageOverride = f; }
async function usageOf(dir: string): Promise<{ total: number; sessions: number } | null> {
  if (usageOverride) return usageOverride(dir);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      tokenUsage.forProject(dir).then((u) => ({ total: u.project.total, sessions: u.sessions })),
      new Promise<null>((r) => { timer = setTimeout(() => r(null), USAGE_MS); }),
    ]);
  } catch { return null; } finally { if (timer) clearTimeout(timer); }
}

export interface LaneAsk { model: string; effort: string; note: string }

/** One lane of the start form, read strictly. */
export function laneAsk(x: unknown): LaneAsk {
  const v = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const model = typeof v.model === 'string' ? v.model.trim() : '';
  const effort = typeof v.effort === 'string' ? v.effort.trim() : '';
  const note = typeof v.note === 'string' ? v.note.trim() : '';
  if (!LANE_MODELS.includes(model)) throw fail(400, `Each lane's model is one of ${LANE_MODELS.join(', ')}.`);
  if (!(EFFORTS as readonly string[]).includes(effort)) throw fail(400, `Effort is one of ${EFFORTS.filter(Boolean).join(', ')}, or left empty.`);
  if (note.length > MAX_NOTE || /[\0\r]/.test(note)) throw fail(400, `A lane's extra line is at most ${MAX_NOTE} characters.`);
  return { model, effort, note };
}

/** A judge command as typed: one line of up to MAX_JUDGE characters, or null for none. */
export function judgeCommand(x: unknown): string | null {
  if (x === undefined || x === null || x === '') return null;
  if (typeof x !== 'string') throw fail(400, 'The judge command must be text.');
  const c = x.trim();
  if (!c) return null;
  if (c.length > MAX_JUDGE || /[\0\n\r]/.test(c)) throw fail(400, `The judge command is one line of up to ${MAX_JUDGE} characters.`);
  return c;
}

/* --------------------------------------------------- the cost preview -------------------------------------------------- */

export interface Preview {
  lanes: number;
  /** The account every lane starts on (the one New session would pick now), and its name. */
  account: AccountId;
  accountName: string;
  /** Its 5-hour and weekly windows (percent used, when each resets), or null when there is no reading. */
  fiveHour: { percent: number; resetsAt: string } | null;
  week: { percent: number; resetsAt: string } | null;
  readingAt: number | null;
  /** The reading is older than STALE_MS, or missing. */
  stale: boolean;
  /** Fuel stop is holding new work on this account: why, or null. */
  hold: string | null;
  /** Past sessions in this project and the tokens they used on average, or null: no estimate yet. */
  history: { sessions: number; avgTokens: number } | null;
  /** Plain words, as the window shows them. */
  lines: string[];
  /** Start must send this back: one use, about TOKEN_MS, for this project, this many lanes and this account. */
  token: string;
}

/** How long a preview's token stays good. */
export const TOKEN_MS = 10 * 60_000;
const tokens = new Map<string, { project: string; lanes: number; account: AccountId; until: number }>();
/** Preview tokens held at most (the oldest go first). */
export const MAX_TOKENS = 200;
/** Tests: how many preview tokens are held. */
export const previewTokensForTests = (): number => tokens.size;
/** The token a Start sends: used once, then gone (a second Start with it is refused), and only for what it was given for. */
export function takeToken(token: unknown, want: { project: string; lanes: number; account: AccountId }, now = Date.now()): boolean {
  for (const [k, v] of tokens) if (v.until < now) tokens.delete(k);
  if (typeof token !== 'string') return false;
  const t = tokens.get(token);
  if (!t) return false;
  tokens.delete(token);
  return t.until >= now && t.project === want.project && t.lanes === want.lanes && t.account === want.account;
}

/** "6:20pm" on the server's own clock (its time zone), with the day too when it is not today; '' when it can't be read. */
function resetAt(resetsAt: string, now: number): string {
  const d = new Date(resetsAt);
  if (!resetsAt || Number.isNaN(d.getTime())) return '';
  const clock = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '').toLowerCase();
  return d.toDateString() === new Date(now).toDateString() ? clock : `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${clock}`;
}

export async function preview(ctx: Ctx, project: string, lanes: number, now = Date.now()): Promise<Preview> {
  if (!Number.isInteger(lanes) || lanes < MIN_LANES || lanes > MAX_LANES) throw fail(400, `A bake-off has ${MIN_LANES} or ${MAX_LANES} lanes.`);
  const account = await ctx.sessions.preferredAccount();
  const accountName = accountById(account).name;
  const l = limitsOf(ctx, account);
  const stale = !l || now - l.at > STALE_MS;
  const hold = fuelHoldAccount(ctx, account)?.text ?? null;
  let history: Preview['history'] = null;
  const u = await usageOf(project);
  if (u && u.sessions > 0 && u.total > 0) history = { sessions: u.sessions, avgTokens: Math.round(u.total / u.sessions) };
  const lines: string[] = [`Every lane starts on the ${accountName} account.`];
  const win = (w: { percent: number; resetsAt: string } | null | undefined, name: string) => {
    if (!w) return `${name}: no reading.`;
    const back = resetAt(w.resetsAt, now);
    return `${name}: ${Math.round(w.percent)}% used${back ? `, resets ${back}` : ''}.`;
  };
  lines.push(win(l?.fiveHour, 'Its 5-hour window'), win(l?.week, 'Its weekly window'));
  if (stale) lines.push(l ? `That reading is ${Math.round((now - l.at) / 60_000)} minutes old, so the windows may be fuller now.` : 'CodeWorks has no usage reading for it yet, so it cannot say how full the windows are.');
  if (hold) lines.push(`Fuel stop is holding new work on this account: ${hold}`);
  lines.push(`${lanes} lanes draw these windows about ${lanes} times as fast as one session doing the task.`);
  lines.push(history ? `Past sessions in this project used about ${history.avgTokens.toLocaleString('en-US')} tokens each on average (${history.sessions} sessions). A task can take far more or less.` : 'No estimate yet: this project has no past sessions to go by.');
  const token = crypto.randomBytes(18).toString('hex');
  // Expired tokens go on every preview too (not only on Start), and at most MAX_TOKENS are held, the oldest going first.
  for (const [k, v] of tokens) if (v.until < now) tokens.delete(k);
  while (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value!);
  tokens.set(token, { project, lanes, account, until: now + TOKEN_MS });
  return { lanes, account, accountName, fiveHour: l?.fiveHour ?? null, week: l?.week ?? null, readingAt: l?.at ?? null, stale, hold, history, lines, token };
}

/* ------------------------------------------------------- start ------------------------------------------------------- */

/**
 * Start a bake-off: one own copy per lane, made one after another from the commit the project is on (all must start from
 * the same one, or every copy is taken back), then one session per copy with the same task (plus its lane's line), never a
 * coordinator. A lane whose session can't start has its copy taken back; the bake-off keeps the lanes that started.
 */
export async function start(ctx: Ctx, project: string, ask: { task: string; lanes: LaneAsk[]; judge: string | null; account: AccountId }): Promise<{ bakeoff: BakeOff; problems: string[] }> {
  if (!featureOn('own-copies')) throw fail(409, 'A bake-off runs each lane in an own copy, and Own-copy sessions is turned off. Turn it on in Settings › Features first.');
  const oc = ownCopies(ctx);
  const why = await oc.copyProblem(project);
  if (why) throw fail(400, why);
  if (oc.ofProject(project).length + ask.lanes.length > MAX_COPIES) throw fail(409, `This project would have more than ${MAX_COPIES} own copies. Merge or remove some first.`);
  const id = newId();
  const copies: OwnCopy[] = [];
  const takeBack = async (c: OwnCopy) => { try { await oc.remove(await oc.verified(c.path, { gone: true })); } catch { /* left: it shows in the Own copy tab */ } };
  try {
    for (let i = 0; i < ask.lanes.length; i++) copies.push(await oc.make(project, { name: `bake-${id.slice(0, 6)}-${i + 1}` }));
  } catch (e) { for (const c of copies) await takeBack(c); throw e; }
  if (new Set(copies.map((c) => c.base)).size !== 1) {
    for (const c of copies) await takeBack(c);
    throw fail(409, "The project's commit changed while the copies were being made, so they would not start equal. Nothing was started; try again.");
  }
  const lanes: Lane[] = [];
  const problems: string[] = [];
  // The record is saved as soon as a lane's session runs, and again after each one, so a restart during Start never leaves
  // running lanes that no bake-off knows about.
  const b: BakeOff = { id, project, task: ask.task, base: copies[0].base, lanes, judge: ask.judge, at: Date.now(), account: ask.account };
  let saved = false;
  for (let i = 0; i < copies.length; i++) {
    const c = copies[i];
    const a = ask.lanes[i];
    try {
      // One snapshot is enough for one moment: lanes after the first don't take another.
      const s = await ctx.sessions.start({ project: c.path, ownCopy: c, allowFolder: true, model: a.model, ...(a.effort ? { effort: a.effort } : {}), prompt: a.note ? `${ask.task}\n\n${a.note}` : ask.task, coordinator: false, account: ask.account, ...(i > 0 ? { snapshot: false } : {}) });
      lanes.push({ copy: c.path, name: c.name, branch: c.branch, sessionId: s.sessionId, tmux: s.tmux, model: a.model, effort: a.effort, note: a.note });
      // The record can be seen and acted on while Start runs (Keep, a judge command or result, from another tab), so what is
      // stored now is read and kept: only the lane list grows, each stored lane keeping its own marks.
      // A record gone after the first save was removed meanwhile (Delete project during Start): it is not put back.
      const cur = byId(ctx.kv, id);
      if (cur || !saved) put(ctx.kv, { ...(cur ?? b), lanes: lanes.map((x) => ({ ...cur?.lanes.find((y) => y.copy === x.copy), ...x })) });
      saved = true;
    } catch (e) {
      problems.push(`Lane ${i + 1} (${a.model}) didn't start: ${(e as Error).message.slice(0, 300)}`);
      await takeBack(c);
    }
  }
  if (!lanes.length) throw fail(400, problems.join(' '));
  return { bakeoff: byId(ctx.kv, id) ?? { ...b, lanes }, problems };
}

/* ------------------------------------------------------ the view ----------------------------------------------------- */

export interface LaneView extends Lane {
  status: string;
  exists: boolean;
  commits: number;
  uncommitted: number;
  files: number;
  added: number;
  removed: number;
  tokens: number | null;
  /** From the start to the session's last event (ms), or null. */
  tookMs: number | null;
  /** The judge's result is for an older commit than the copy has now. */
  judgeStale?: boolean;
  problem?: string;
}

/** `git diff --numstat <base>` in the copy: files changed, lines added and removed (binary files count as files only). */
export function numstat(out: string): { files: number; added: number; removed: number } {
  let files = 0, added = 0, removed = 0;
  for (const line of out.split('\n')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(line);
    if (!m || m[3] === '.codeworks' || m[3].startsWith('.codeworks/')) continue;
    files++;
    if (m[1] !== '-') added += Number(m[1]);
    if (m[2] !== '-') removed += Number(m[2]);
  }
  return { files, added, removed };
}

/**
 * A lane's session now: /clear moves the lane's pane to a new conversation id (the old one shows as done), so the one its
 * tmux pane runs now counts, when that session is in the lane's copy; otherwise the id saved at start.
 */
export function laneSession(ctx: Ctx, l: Lane, list = ctx.sessions.list()): SessionView | undefined {
  const now = ctx.sessions.claudeIdFor(l.tmux);
  const moved = now && now !== l.sessionId ? list.find((x) => x.id === now && (x.cwd === l.copy || x.project === l.copy)) : undefined;
  return moved ?? list.find((x) => x.id === l.sessionId);
}

export async function laneView(ctx: Ctx, b: BakeOff, l: Lane): Promise<LaneView> {
  const v = laneSession(ctx, l);
  const out: LaneView = { ...l, status: v?.status ?? 'ended', exists: false, commits: 0, uncommitted: 0, files: 0, added: 0, removed: 0, tokens: null, tookMs: v?.lastEventAt ? Math.max(0, v.lastEventAt - b.at) : null };
  try {
    const oc = ownCopies(ctx);
    const c = await oc.verified(l.copy, { gone: true });
    if (c.exists) {
      const st = await oc.state(c);
      out.exists = true; out.commits = st.commits; out.uncommitted = st.uncommitted;
      const g = await hardGit(c.path);
      if (g) Object.assign(out, numstat((await g.read(['diff', '--no-textconv', '--no-ext-diff', '--numstat', b.base, '--'])).out));
      out.tokens = (await usageOf(c.path))?.total ?? null;
      if (l.judge?.head) out.judgeStale = l.judge.head !== await headOf(c.path) || st.uncommitted > 0;
    }
  } catch (e) { out.problem = (e as Error).message; }
  return out;
}

/** A copy's HEAD commit, or '' when it can't be read. */
async function headOf(dir: string): Promise<string> {
  const r = await meta(dir, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']);
  return r.code === 0 ? r.out.trim() : '';
}

/* ------------------------------------------------------ the judge ---------------------------------------------------- */

/** One press at a time per bake-off: Land and the judge never overlap (taken before the first await). */
const busy = new Set<string>();
export async function withLock<T>(id: string, what: string, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id) || judgeRunning(id)) throw fail(409, `Something else is happening in this bake-off (the judge, or a landing), so ${what} waits. Try again when it is done.`);
  busy.add(id);
  try { return await fn(); } finally { busy.delete(id); }
}

const runs = new KeyedRuns<void>();
export const judgeRunning = (id: string): boolean => !!runs.current(id);

/**
 * The last lines of a run's output, as they are shown: the whole kept output (at most the runner's 64 KB) masked first,
 * then whole lines taken from its end while they fit TAIL_CHARS; a last line longer than that shows its end (cut after
 * masking, so a key is never cut in half before it is masked).
 */
export function tailOf(output: string): string {
  const masked = redactThenCut(output, output.length + 16, { bound: output.length + 16 }).text;
  const lines = masked.split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const keep: string[] = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const len = lines[i].length + (keep.length ? 1 : 0);
    if (n + len > TAIL_CHARS) break;
    keep.unshift(lines[i]); n += len;
  }
  if (!keep.length && lines.length) return lines[lines.length - 1].slice(-TAIL_CHARS);
  return keep.join('\n');
}

export function judgeResult(command: string, r: { exitCode: number | null; timedOut: boolean; spawnError?: string; output: string; ok: boolean; durationMs: number; sandboxed: boolean }, at = Date.now(), head = ''): JudgeResult {
  const tail = tailOf(r.output);
  if (r.spawnError) return { state: 'not-run', exitCode: null, timedOut: false, reading: null, tail, durationMs: r.durationMs, at, command, sandboxed: r.sandboxed, why: r.spawnError.slice(0, 300), head };
  // Read only the end of the output (a summary line is there), so a pattern never runs over a whole long log.
  const end = r.output.slice(-16 * 1024);
  const reading = buildFailed(end) ? 'build failed' : testsPassed(end) ? 'tests passed' : null;
  return { state: r.ok ? 'pass' : 'fail', exitCode: r.exitCode, timedOut: r.timedOut, reading, tail, durationMs: r.durationMs, at, command, sandboxed: r.sandboxed, head };
}

/**
 * Run the judge command in each lane's copy, one copy at a time (copies may share a database or a port; one run per
 * bake-off at a time), with the command runner: bubblewrap required (no network, only /usr and the copy), a scrubbed
 * environment, a memory HOME and /tmp, a time limit and capped output. The copy is read-only for the run: an own copy's
 * `.git` is a file pointing at the project's repository, which the runner can't protect in a writable run, and a judge that
 * could write could also change what the person lands. A test that writes in the project folder fails; one that writes in
 * /tmp or HOME works. Results land in the record as they come.
 */
export function judge(ctx: Ctx, id: string, command: string): { started: boolean } {
  const b = byId(ctx.kv, id);
  if (!b) throw fail(404, 'No such bake-off.');
  if (busy.has(id)) throw fail(409, 'A copy of this bake-off is being landed. Run the judge after it.');
  if (judgeRunning(id)) return { started: false };
  const { joined } = runs.start(id, async (signal) => {
    for (const l of b.lanes) {
      if (signal.aborted) break;
      let result: JudgeResult;
      try {
        const c = await ownCopies(ctx).verified(l.copy);
        const head = await headOf(c.path);
        const r = await runCommand({ command, cwd: c.path, timeoutMs: JUDGE_MS, sandbox: 'require', writable: false }, { signal });
        // A stopped run (the feature turned off, CodeWorks stopping) is no result: nothing is saved for it.
        if (r.cancelled || signal.aborted) break;
        result = judgeResult(command, r, Date.now(), head);
      } catch (e) {
        if (signal.aborted) break;
        result = { state: 'not-run', exitCode: null, timedOut: false, reading: null, tail: '', durationMs: 0, at: Date.now(), command, sandboxed: false, why: (e as Error).message.slice(0, 300) };
      }
      const now = byId(ctx.kv, id);
      if (!now) break;
      put(ctx.kv, { ...now, lanes: now.lanes.map((x) => (x.copy === l.copy ? { ...x, judge: result } : x)) });
      ctx.bus.broadcast({ t: 'bake-off:changed', project: b.project });
    }
  });
  return { started: !joined };
}
/** Every judge run stops (the feature turned off, CodeWorks stopping). */
export const cancelAllJudges = (): void => { runs.cancelAll(); };

/* ------------------------------------------------------- land -------------------------------------------------------- */

/**
 * Land: own copies' Merge of the copy picked into the project's checked-out branch. Refused while any lane's session is
 * working or waiting on a question, while the judge runs, or once a copy has landed. A clash is undone by Merge itself.
 */
export async function land(ctx: Ctx, id: string, copy: unknown): Promise<{ merged: boolean; into: string; already?: boolean; conflict?: string[]; commit?: string }> {
  return withLock(id, 'landing', () => landNow(ctx, id, copy));
}
async function landNow(ctx: Ctx, id: string, copy: unknown): Promise<{ merged: boolean; into: string; already?: boolean; conflict?: string[]; commit?: string }> {
  if (!featureOn('own-copies')) throw fail(409, 'Landing merges an own copy, and Own-copy sessions is turned off. Turn it on in Settings › Features first.');
  const b = byId(ctx.kv, id);
  if (!b) throw fail(404, 'No such bake-off.');
  if (b.landed) throw fail(409, `This bake-off already landed ${b.lanes.find((l) => l.copy === b.landed!.copy)?.branch ?? 'a copy'}.`);
  const l = b.lanes.find((x) => x.copy === copy);
  if (!l) throw fail(404, "That copy isn't one of this bake-off's lanes.");
  if (judgeRunning(id)) throw fail(409, 'The judge command is still running in the copies. Wait for it to finish.');
  const views = ctx.sessions.list();
  const busy = b.lanes.filter((x) => { const s = laneSession(ctx, x, views)?.status; return s === 'working' || s === 'needs_input'; });
  if (busy.length) throw fail(409, `A lane is still working (${busy.map((x) => x.tmux).join(', ')}). Wait until every lane has stopped, then land.`);
  const oc = ownCopies(ctx);
  const r = await oc.merge(await oc.verified(l.copy));
  if (r.merged || r.already) {
    const now = byId(ctx.kv, id) ?? b;
    put(ctx.kv, { ...now, landed: { copy: l.copy, at: Date.now(), into: r.into, ...(r.commit ? { commit: r.commit } : {}) } });
  }
  return r;
}

/** The words a home session's rules may need (the home edition only): a lane reads the same rules as any session. */
export const goNote = (): string | null => (isClean() ? null
  : "Each lane is a Claude session that reads your rules. If they say nothing is built without a word you type, put that word in the task, or every lane stops and waits.");
