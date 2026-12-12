import type { Ctx } from '../ctx.js';
import type { CwEvent } from '../lib/events.js';
import { fmtMinutes } from '../lib/estimate.js';
import { retryLine, stripSidePanel } from '../lib/prompt.js';
import { stopOf } from '../lib/promptAtlas.js';
import { isClean } from '../profile/index.js';
import { redact } from './stepDetail.js';
import { HOOK_KINDS } from '../lib/normalize.js';
import type { SessionView } from '../lib/state.js';
import { tmuxFor } from './sessionTmux.js';
import { todoTracker } from './todo.js';
import { ownerPattern } from '../lib/owner.js';

/**
 * "May be stuck". With several sessions working, one that has hung or is
 * going round in circles looks the same as one working hard. This watches every working session for five signs and
 * says which it saw; the title bar shows them with Open and Stop Claude, and the session's tab gets a small mark. It
 * never acts by itself: it only ever reads (the events, the step checklist, the bottom of Claude's screen).
 *
 * The five signs, each only while the session is working (not idle, not waiting for the owner, not ended; the stop sign also
 * for a session CodeWorks started in the last 10 minutes that nothing has been heard from yet, which sits idle at the first-run
 * screens before Claude Code's first hook):
 *   quiet     nothing from Claude for 15 minutes, with no command running (a helper started with the Agent tool doesn't
 *             count as a command: its own steps are heard, so a silent one is just as quiet)
 *   failing   the same command (the same tool call, same input) failed 3 times in a row, with nothing finishing well
 *             in between, in Claude's own thread or in one helper's
 *   retrying  an "API error … retrying" line has sat on Claude's screen for a minute, with nothing heard since
 *   over      the step being worked on in the session's checklist is at 3 times its estimate (working time only),
 *             unless its Who line names the owner: such a step may be waiting on him ("the owner picks, Claude applies"),
 *             and a session chatting with him while it waits isn't Claude overrunning
 *   stop      (the prompt atlas) the screen ends in a dialog that waits for an answer and CodeWorks has no card of its
 *             own for: one the atlas lists with a notice (the Bypass Permissions warning, an MCP form) or one nobody listed,
 *             sitting there a minute with nothing heard. It shows a masked copy of the screen and presses nothing.
 *
 * What it knows of a session's running commands it learns from the events since CodeWorks started: a session that has
 * sent nothing since then gets no "quiet" sign (a command may have been running from before), only the others.
 */

export type StuckKind =
  | 'quiet'
  | 'failing'
  | 'retrying'
  | 'over'
  | 'stop';
export interface StuckSign {
  kind: StuckKind;
  /** What was seen, in plain words. */
  text: string;
  /** Since when (the last thing heard, the first failure, when the line was first seen, when the step was first over). */
  since: number;
  /** Stays the same while it is the same sign: what Not stuck hides, and what a notification is sent for once. */
  key: string;
  /** stop: the bottom of Claude's screen, with what looks secret taken out line by line first (kept in memory only). */
  screen?: string;
  /** stop: the prompt atlas row it is (lib/promptAtlas.ts); absent for a screen nobody listed. */
  row?: string;
}
export interface StuckState { at: number; sessions: Record<string, StuckSign[]> }

export const QUIET_MS = 15 * 60_000;
export const SAME_FAILS = 3;
/** How long an API retry line must sit on the screen, with nothing heard, to count. */
export const RETRY_MS = 60_000;
/** The screen is only looked at once nothing has been heard for this long (a session that keeps sending isn't stalled). */
export const LOOK_AFTER_MS = 30_000;
export const OVER_TIMES = 3;
/** How long the same unanswered dialog must sit on the screen, with nothing heard, to count (the same wait the retry line has). */
export const STOP_MS = 60_000;
/** A session started by CodeWorks this recently and not heard from at all is at its first-run screens (see signsOf). */
export const FIRST_START_MS = 10 * 60_000;
const SCREEN_LINES = 30;
const SCREEN_CHARS = 3000;
export const CHECK_EVERY_MS = 30_000;
const MAX_WATCHED = 500;
const MAX_DISMISSED = 50;
const AGENT_TOOLS = new Set(['Agent', 'Task']);

interface Run { key: string; what: string; tool: string; count: number; since: number }
interface Watch {
  /** Its running commands are known (something was heard from it since CodeWorks started). */
  known: boolean;
  heardAt: number;
  /** Tool calls started and not finished yet (not Agent/Task), by id. */
  running: Map<string, { agent: string; tool: string }>;
  /** The latest run of failures of one tool call, per thread (main, or a helper's id). */
  runs: Map<string, Run>;
  /** When an API retry line was first seen on the screen, with nothing heard since. */
  retry: { since: number; line: string } | null;
  /**
   * When the same dialog nobody answers was first seen on the screen, when a look last still saw it, what it is and a
   * masked copy of the screen. It is kept (not cleared) when other things are heard, so its key stays the same and a person
   * is told once; the sign needs a look that saw it AFTER the last thing heard.
   */
  stop: { since: number; confirmedAt: number; row: string | null; text: string; screen: string } | null;
  /** The last Notification hook of a kind that isn't "idle" (its type), a second ear for a waiting screen; cleared by any other event. */
  notice: { type: string; at: number } | null;
  /** When each over-estimate step was first seen over (key → time). */
  overSeen: Map<string, number>;
}

const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.slice(0, max) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const oneLine = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

export { retryLine } from '../lib/prompt.js';

/**
 * The bottom of Claude's screen for the stuck box: the last lines, each masked whole first (a key on a line takes the line
 * out), then cut to the size at a line break. Never saved anywhere.
 */
export function maskedScreen(screen: string): string {
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const bottom = lines.slice(-SCREEN_LINES);
  const masked = redact(bottom.join('\n')).split('\n');
  if (masked.length !== bottom.length) return masked.join('\n').slice(-SCREEN_CHARS);
  // A key wrapped onto the next line is no key to the line-by-line check there: the line after a changed one goes too.
  const out = bottom.map((l, i) => (masked[i] !== l ? masked[i] : i > 0 && masked[i - 1] !== bottom[i - 1] && l ? HIDDEN_NEXT : l));
  const text = out.join('\n');
  return text.length <= SCREEN_CHARS ? text : text.slice(text.length - SCREEN_CHARS).replace(/^[^\n]*\n/, '');
}
const HIDDEN_NEXT = '[hidden: it may continue the line above]';

/** What one tool call was, for "the same command": its tool and its input. */
function callOf(p: Record<string, unknown>): { key: string; what: string; tool: string } {
  const tool = str(p.tool_name, 80) || 'tool';
  const input = obj(p.tool_input);
  const cmd = str(input.command);
  const what = cmd || str(input.file_path) || str(input.url) || str(input.pattern) || '';
  let raw = cmd;
  if (!raw) { try { raw = JSON.stringify(input).slice(0, 4000); } catch { raw = ''; } }
  return { key: `${tool}\0${raw}`, what, tool };
}

export interface SignInput {
  v: SessionView;
  w: Watch | undefined;
  /** The step being worked on in the session's own checklist, with its working time (TodoTracker.facts). */
  step: { n: number; text: string; workMin: number; estimateMin: number | null; who?: string } | null;
  now: number;
}

/**
 * A session CodeWorks started this recently, sitting idle with nothing heard from Claude at all: it is still at the screens
 * before Claude Code's first hook (the Bypass Permissions warning, the first-run text style, login), which no hook can tell of.
 * Not a session that has been heard from, however idle: its screen is its own.
 */
function firstStart(v: SessionView, w: Watch | undefined, now: number): boolean {
  return v.status === 'idle' && !!v.tmux && !w?.known && now - v.startedAt <= FIRST_START_MS;
}

/**
 * The stop sign: the dialog has sat on the screen for a minute with nothing heard. The minute counts from the later of when
 * it was first seen and the last thing heard (a hook arriving while the dialog stands doesn't end the sign for good, nor
 * change its key), and a look must have seen it AFTER the last thing heard (the answer may have been given meanwhile).
 */
function stopSigns(w: Watch | undefined, now: number): StuckSign[] {
  const st = w?.stop;
  if (!w || !st || st.confirmedAt < w.heardAt || now - Math.max(st.since, w.heardAt) < STOP_MS) return [];
  const type = w.notice && now - w.notice.at < 10 * 60_000 ? w.notice.type.replace(/[^\w.-]/g, '').slice(0, 60) : '';
  const from = Math.max(st.since, w.heardAt);
  return [{ kind: 'stop', text: `${st.text}, ${fmtMinutes((now - from) / 60_000)}${type ? ` (Claude Code also sent a "${type}" notice)` : ''}`, since: st.since, key: `stop:${st.since}`, screen: st.screen, ...(st.row ? { row: st.row } : {}) }];
}

/** The signs one session shows right now (pure, apart from remembering when a step was first seen over). */
export function signsOf({ v, w, step, now }: SignInput): StuckSign[] {
  if (v.hostDown || v.test) return [];
  if (v.status !== 'working') return firstStart(v, w, now) ? stopSigns(w, now) : [];
  const out: StuckSign[] = [];
  if (w?.known && w.running.size === 0 && now - w.heardAt >= QUIET_MS) {
    out.push({ kind: 'quiet', text: `Nothing from Claude for ${fmtMinutes((now - w.heardAt) / 60_000)}, and no command running`, since: w.heardAt, key: `quiet:${w.heardAt}` });
  }
  for (const [thread, r] of w?.runs ?? []) {
    if (r.count < SAME_FAILS) continue;
    const who = thread === 'main' ? '' : 'A helper: ';
    const what = r.tool === 'Bash' ? `the same command failed ${r.count} times in a row` : `the same ${r.tool} call failed ${r.count} times in a row`;
    const text = `${who}${who ? what : what[0].toUpperCase() + what.slice(1)}${r.what ? `: ${oneLine(r.what, 120)}` : ''}`;
    out.push({ kind: 'failing', text, since: r.since, key: `failing:${thread}:${r.since}` });
  }
  if (w?.retry && w.heardAt <= w.retry.since && now - w.retry.since >= RETRY_MS) {
    out.push({ kind: 'retrying', text: `An API error, retrying, has sat on its screen for ${fmtMinutes((now - w.retry.since) / 60_000)}: ${w.retry.line}`, since: w.retry.since, key: `retrying:${w.retry.since}` });
  }
  out.push(...stopSigns(w, now));
  if (step && !new RegExp(`\\b${ownerPattern()}\\b`, 'i').test(step.who ?? '') && step.estimateMin !== null && step.estimateMin > 0 && step.workMin >= OVER_TIMES * step.estimateMin) {
    const key = `over:${step.n}:${step.text}`;
    let since = w?.overSeen.get(key);
    if (since === undefined) { since = now; w?.overSeen.set(key, now); }
    out.push({ kind: 'over', text: `Step ${step.n} has had ${fmtMinutes(step.workMin)} of work, ${OVER_TIMES} times its estimate of ${fmtMinutes(step.estimateMin)}: ${oneLine(step.text, 120)}`, since, key });
  }
  return out;
}

export interface StuckOptions {
  now?: () => number;
  /** Claude's screen for a session (tests); by default its pane through tmux, the box's own for a box session. */
  readScreen?: (v: SessionView) => Promise<string>;
  /** The step being worked on (tests); by default the To-do tracker's. */
  stepOf?: (v: SessionView) => SignInput['step'];
}

export class Stuck {
  private watches = new Map<string, Watch>();
  private dismissed = new Map<string, Set<string>>();
  private lastSent = '';
  private interval: NodeJS.Timeout | null = null;
  private checking = false;
  private readonly now: () => number;
  private readonly readScreen: (v: SessionView) => Promise<string>;
  private readonly stepOf: (v: SessionView) => SignInput['step'];
  state: StuckState = { at: 0, sessions: {} };

  constructor(private readonly ctx: Pick<Ctx, 'bus' | 'snapshot' | 'sessions' | 'tmux' | 'kv'>, o: StuckOptions = {}) {
    this.now = o.now ?? Date.now;
    this.readScreen = o.readScreen ?? ((v) => tmuxFor(ctx, v.tmux!).screen(v.tmux!));
    this.stepOf = o.stepOf ?? ((v) => todoTracker(ctx as Ctx).facts(v, this.now())?.running ?? null);
    ctx.snapshot.stuck = this.state;
  }

  /** Every CodeWorks event: what was last heard, which commands are running, runs of the same failure. */
  onEvent(e: CwEvent): void {
    try {
      if (!e.session_id || (!HOOK_KINDS.has(e.kind) && e.kind !== 'usage' && e.kind !== 'cw_session_failed')) return;
      if (e.kind === 'session_end' || e.kind === 'cw_session_failed') { this.watches.delete(e.session_id); this.dismissed.delete(e.session_id); return; }
      const w = this.watch(e.session_id);
      w.heardAt = Math.max(w.heardAt, e.ts);
      w.retry = null;
      const p = obj(e.payload);
      const thread = e.agent === 'main' ? 'main' : str(p.agent_id, 80) || e.agent;
      const id = str(p.tool_use_id, 120);
      const tool = str(p.tool_name, 80);
      // A Notification's type (permission_prompt, elicitation_dialog, agent_needs_input...) is heard whatever the screen's words.
      const noticeType = e.kind === 'notification' ? str(p.notification_type, 80) : '';
      w.notice = noticeType && noticeType !== 'idle_prompt' ? { type: noticeType, at: e.ts } : null;
      switch (e.kind) {
        case 'pre_tool_use':
          if (!AGENT_TOOLS.has(tool)) w.running.set(id || `${thread}:${tool}`, { agent: thread, tool });
          break;
        case 'permission_denied':
          // Refused, so it never ran and no PostToolUse follows. Not a failed call, so it doesn't count toward a run of failures.
          if (!w.running.delete(id || `${thread}:${tool}`) && !id) {
            for (const [k, r] of w.running) if (r.agent === thread && r.tool === tool) { w.running.delete(k); break; }
          }
          break;
        case 'post_tool_use':
        case 'tool_failure': {
          if (!w.running.delete(id || `${thread}:${tool}`) && !id) {
            for (const [k, r] of w.running) if (r.agent === thread && r.tool === tool) { w.running.delete(k); break; }
          }
          if (e.kind === 'post_tool_use' || p.is_interrupt === true) { w.runs.delete(thread); break; }
          const c = callOf(p);
          const r = w.runs.get(thread);
          if (r && r.key === c.key) r.count++;
          else w.runs.set(thread, { ...c, count: 1, since: e.ts });
          break;
        }
        case 'subagent_stop':
          for (const [k, r] of w.running) if (r.agent === thread || r.agent === str(p.agent_id, 80)) w.running.delete(k);
          w.runs.delete(str(p.agent_id, 80));
          break;
        case 'prompt':
        case 'stop':
        case 'stop_failure':
          // A new turn, or the turn ended: whatever ran in it is over.
          w.running.clear();
          w.runs.clear();
          break;
      }
    } catch { /* never into hook ingest */ }
  }

  /** Look at every working session: the rules, and the bottom of the screen of one that has gone quiet. */
  async check(): Promise<StuckState> {
    if (this.checking) return this.state;
    this.checking = true;
    try {
      const now = this.now();
      const sessions: Record<string, StuckSign[]> = {};
      for (const v of this.ctx.sessions.list()) {
        // One session's trouble (an odd screen, a failing look) never stops the look at the others.
        try {
          if (v.hostDown || v.test || v.hidden) continue;
          const w = this.watches.get(v.id);
          if (v.status !== 'working' && !firstStart(v, w, now)) continue;
          if (v.tmux && now - (w?.heardAt ?? v.lastEventAt) >= LOOK_AFTER_MS) {
            let screen: string | null = null;
            try { screen = await this.readScreen(v); } catch { /* a pane that is gone, a box that doesn't answer */ }
            const ww = w ?? this.watch(v.id, v.lastEventAt, false);
            if (v.status === 'working') {
              const line = screen === null ? null : retryLine(screen);
              if (!line) ww.retry = null;
              else if (!ww.retry) ww.retry = { since: now, line };
              else ww.retry.line = line;
            }
            // A dialog that waits for an answer, with no card of its own (the prompt atlas): seen the same for a minute counts.
            let stop: ReturnType<typeof stopOf> = null;
            try { stop = screen === null ? null : stopOf(screen, isClean()); } catch { stop = null; }
            if (!stop) ww.stop = null;
            else {
              let copy = '';
              try { copy = maskedScreen(screen!); } catch { copy = '[the screen could not be shown]'; }
              if (!ww.stop || ww.stop.row !== (stop.row?.id ?? null)) ww.stop = { since: now, confirmedAt: now, row: stop.row?.id ?? null, text: stop.text, screen: copy };
              else { ww.stop.screen = copy; ww.stop.confirmedAt = now; }
            }
          }
          let step: SignInput['step'] = null;
          try { step = this.stepOf(v); } catch { /* no checklist */ }
          const hidden = this.dismissed.get(v.id);
          const signs = signsOf({ v, w: this.watches.get(v.id), step, now }).filter((s) => !hidden?.has(s.key));
          if (signs.length) sessions[v.id] = signs;
        } catch { /* this session shows nothing this time */ }
      }
      return this.publish({ at: now, sessions });
    } finally { this.checking = false; }
  }

  /** Not stuck: hide the signs this session shows now, until another one shows (on every device). */
  dismiss(id: string): boolean {
    const signs = this.state.sessions[id];
    if (!signs?.length) return false;
    const set = this.dismissed.get(id) ?? new Set<string>();
    for (const s of signs) set.add(s.key);
    this.dismissed.set(id, new Set([...set].slice(-MAX_DISMISSED)));
    const { [id]: _gone, ...rest } = this.state.sessions;
    this.publish({ at: this.now(), sessions: rest });
    return true;
  }

  /** Start the regular look: every 30 seconds. Returns its stop. */
  start(every = CHECK_EVERY_MS): () => void {
    this.interval = setInterval(() => { void this.check().catch(() => undefined); }, every);
    this.interval.unref();
    return () => { if (this.interval) clearInterval(this.interval); this.interval = null; };
  }

  /**
   * The watch of a session. `known`: made for an event, so from now on its running commands are known. Made only to
   * remember its screen (nothing heard from it since CodeWorks started), it isn't: a command may be running from before,
   * so it gets no quiet sign until something is heard.
   */
  private watch(id: string, heardAt = 0, known = true): Watch {
    let w = this.watches.get(id);
    if (!w) {
      w = { known, heardAt, running: new Map(), runs: new Map(), retry: null, stop: null, notice: null, overSeen: new Map() };
      this.watches.set(id, w);
      if (this.watches.size > MAX_WATCHED) this.watches.delete(this.watches.keys().next().value as string);
    } else if (known) w.known = true;
    return w;
  }

  private publish(state: StuckState): StuckState {
    this.state = state;
    this.ctx.snapshot.stuck = state;
    const sig = JSON.stringify(state.sessions);
    if (sig !== this.lastSent) { this.lastSent = sig; this.ctx.bus.broadcast({ t: 'stuck', stuck: state }); }
    return state;
  }
}

const byCtx = new WeakMap<object, Stuck>();

/** This CodeWorks' stuck watch (one per ctx); it hears every event from the bus. The regular look starts with start(). */
export function stuck(ctx: Pick<Ctx, 'bus' | 'snapshot' | 'sessions' | 'tmux' | 'kv'>, o?: StuckOptions): Stuck {
  const had = byCtx.get(ctx);
  if (had) return had;
  const s = new Stuck(ctx, o);
  byCtx.set(ctx, s);
  ctx.bus.on('event', (e: CwEvent) => s.onEvent(e));
  return s;
}
