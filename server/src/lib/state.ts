import type { CwEvent } from './events.js';
import { carriesOn, isTurnEnd, stillRunning } from './helperRules.js';
import { ELICITATION_OVER, PASSIVE_HOOK_KINDS } from './hearEvents.js';

export type SessionStatus = 'working' | 'needs_input' | 'idle' | 'done' | 'failed';

export interface SubagentInfo {
  id: string;
  type: string;
  /** The task Claude gave it (its Agent call's description), '' until CodeWorks has seen it (services/sessions.ts fills it). */
  description: string;
  startedAt: number;
  activity: string;
}

export interface SessionView {
  /** Claude session id (uuid). */
  id: string;
  /** tmux session name when CodeWorks hosts it. */
  tmux?: string;
  project: string;
  cwd: string;
  name?: string;
  model?: string;
  permissionMode?: string;
  /** Launched with Bypass in its mode cycle (--allow-dangerously-skip-permissions). */
  bypassAvailable?: boolean;
  /** The effort level it was launched with (--effort), when CodeWorks started it with one. */
  effortAtStart?: string;
  status: SessionStatus;
  since: number;
  activity: string;
  /** `waitingFor`: Claude Code's own word for what a box session waits for (from its box's `claude agents` list). */
  needs?: { kind: string; message: string; tool?: string; detail?: string; waitingFor?: string; at: number };
  /**
   * The last error. `type` (only from a StopFailure): Claude Code's typed name for it (overloaded, rate_limit...), which tells a
   * fault at Anthropic from one in the account (features/claude-status). Absent for a failed tool and for a message that isn't a name.
   */
  lastError?: { message: string; at: number; type?: string };
  subagents: SubagentInfo[];
  /**
   * Helpers a turn's end closed out because its list didn't name them (lib/helperRules.ts), newest last, at most
   * MAX_CLOSED_HELPERS: one that then shows it is alive (a tool call of its own) goes back on the running list with the
   * task it had. A helper started by a background helper is never named in that list, so this is how it stays shown.
   */
  closedHelpers?: SubagentInfo[];
  usage?: { inputTokens: number; outputTokens: number; cacheRead: number; cacheCreate: number; contextTokens: number; contextWindow?: number; at: number };
  tasks: Array<{ id: string; subject: string; status: string }>;
  /** When Claude's own task list last changed (the progress meter shows whichever source is newer). */
  tasksAt?: number;
  /** Absolute path of this session's step checklist (CodeWorks-started sessions). */
  taskFile?: string;
  /** Started with "Interview me": the owner's idea and the spec file Claude keeps (absolute path). */
  interview?: { idea: string; spec: string; /** Right-sized specs: quick or full; left out = standard */ size?: 'quick' | 'standard' | 'full'; /** Explain it back: this interview asks about a diff and `spec` is the report */ mode?: 'explain'; diff?: string };
  startedAt: number;
  lastEventAt: number;
  source: 'codeworks' | 'external';
  /**
   * A Claude session opened it (services/helperEnd.ts), so it is a helper, not one of the owner's. `of`: the tmux name of the
   * session that opened it. `kept`: it became his (he typed in it, or the like), so CodeWorks never closes it. `closedAt`:
   * when CodeWorks closed it because it had finished, and `was` the tmux name it had. Left out for the owner's own sessions.
   */
  helper?: { of: string; kept?: true; closedAt?: number; was?: string };
  /** Closed to give its memory back, conversation kept on disk (features/sleep/): `at` when, `auto` the timer did it. Left out for a session that runs or ended. */
  asleep?: { at: number; auto?: true };
  /**
   * It works in its own copy of its project (features/own-copies/copies.ts): a git worktree CodeWorks made, on its own branch.
   * Set at its start, and on a resume or restart in that copy; the copy's folder, not wherever Claude moved to since.
   */
  ownCopy?: { name: string; path: string; project: string; branch: string; base: string };
  /** The box it runs on (Settings › Other boxes id); absent means this server itself. */
  host?: string;
  /** The Claude account it runs on (services/accounts.ts): '2' claude2; absent means Main. */
  account?: '1' | '2';
  /** Its box couldn't be reached at the last check: the session is left exactly as it was, not taken for ended. */
  hostDown?: boolean;
  /**
   * When CodeWorks marked it ended because its tmux session vanished (missing from tmux's list at two checks in a row):
   * the time of that check, the same for every session it ended. The title bar's alert shows when two or more share one.
   * Cleared when it is linked back, runs in a pane again, or the owner dismisses the alert.
   */
  vanishedAt?: number;
  /** Lost with its tmux session (the vanish above): when, and what it was doing (its status just before it was marked ended). Unlike vanishedAt it survives Got it; cleared when it runs again, is linked back, or the Recovery screen is dismissed (features/recovery/). */
  lost?: { at: number; was: string };
  /**
   * A box session's main-thread tool calls that started and haven't finished yet (from its copied log), oldest first: what
   * its needs-you message names. Never set for a session on this server (its hooks say what a permission prompt is for).
   */
  pendingTools?: Array<{ id: string; summary: string }>;
  /**
   * Started by CodeWorks' own automatic tests (its folder is the test project, lib/testRuns.ts): the web app keeps it out
   * of what is meant for the owner. Set from the folder each time the list is read; absent for every other session.
   */
  test?: boolean;
  /**
   * The owner hid this session (or its folder) from CodeWorks' lists, tabs and alerts (Sessions.isHidden). Set each time
   * the list is read; absent otherwise. Hiding never stops or touches the session.
   */
  hidden?: boolean;
  /**
   * When Claude last finished a turn (its Stop, or a box's list saying it went from busy to idle; this box's `claude
   * agents` list only for a session that has gone quiet, as its poll can be behind), and when Ask Claude
   * last recorded an answer from it. Each device compares them with when it last had the session's tab in front, to
   * mark the tabs that finished while the owner was on another one.
   */
  turnEndedAt?: number;
  answeredAt?: number;
  /**
   * The main thread's tool call running now (from its PreToolUse until its PostToolUse or failure), with when it started:
   * what the status line's "Running: npm test · 6 min" counts from. For a question (AskUserQuestion), its first question's
   * text, which the line shows while Claude waits for the answer. Cleared at the turn's end.
   */
  running?: { summary: string; at: number; id?: string; question?: string };
  /**
   * Handoff in one flow (routes/handoffs.ts): the handoff file CodeWorks asked this session to write (its full path,
   * named when Handoff was pressed), when it asked, when the file appeared, and the session started from it. Home offers
   * End for this one once `next` runs, and the title bar's context alert leaves it out.
   */
  handoff?: SessionHandoff;
}

/**
 * Which way a handoff goes ("Handoff: continue here, fresh"): `fresh` (the default in the web app) clears
 * this very session once the file is written and carries on here, `new` is the older path, a new session started from the
 * file. A request from before this existed has no mode and counts as `new`.
 */
export type HandoffMode = 'fresh' | 'new';
/**
 * How far a fresh handoff got (services/handoffFresh.ts): `clearing` while CodeWorks sends /clear and then the handoff to the
 * session, `done` once the handoff went in as the new conversation's first message, `failed` with `why` in plain words
 * (the Conversation window shows it and offers the new-session path instead). No `fresh` yet means still waiting for the
 * file to be written and Claude's turn to end.
 */
export interface FreshHandoff { state: 'waiting' | 'clearing' | 'done' | 'failed'; at: number; why?: string; waiting?: FreshWaiting }
/**
 * Why a fresh handoff that is ready to go still waits (state `waiting`): unsent words in Claude's input line (`draft`), a
 * question or prompt open (`dialog`), or no input line to be seen (`input`, Claude busy or starting). The Conversation
 * window says so instead of a bare "clearing…".
 */
export type FreshWaiting = 'draft' | 'dialog' | 'input';
/**
 * `turnEndAt`: the first end of Claude's turn after the file was written (a fresh handoff's, kept so a restart doesn't lose
 * it); `saidAt`: when the owner sent a message of his own to the session after the handoff was asked for (handoffFresh.ts
 * then never clears it).
 */
export interface SessionHandoff { file: string; askedAt: number; writtenAt?: number; next?: string; mode?: HandoffMode; fresh?: FreshHandoff; turnEndAt?: number; saidAt?: number; check?: HandoffCheck }
/**
 * What the cold-start check (features/handoff-check/) found in the handoff file as it was at `mtime`/`size`: `blocks` hold a fresh
 * clear (until `override`, the person's Clear anyway), `warns` are shown only. Plain words.
 */
export interface HandoffCheck { mtime: number; size: number; at: number; blocks: string[]; warns: string[]; override?: true; /** When the person pressed Ask Claude to fix it (latest few): that prompt, and the turn it starts, are CodeWorks' own, not the person carrying on. */ fixAts?: number[] }

/** needs.kind of a box session waiting for the owner, as its box's `claude agents` said (cleared by that list too). */
export const BOX_WAITING = 'waiting';
/** Most pending tool calls kept per box session (the oldest go first). */
const MAX_PENDING_TOOLS = 64;
/** Most closed-out helpers remembered per session (the oldest go first). */
const MAX_CLOSED_HELPERS = 20;
/** This box's `claude agents` list saying idle ends a turn only after this long with no event from the session (3 polls). */
export const LIST_QUIET_MS = 15_000;

const NEEDS_TYPES = /permission|elicitation|question|input|ask/i;

/** Claude Code's typed error names are lower-case words with underscores; a box session's "error" can be a whole message. */
const ERROR_NAME = /^[a-z][a-z_]{2,39}$/;

function setStatus(s: SessionView, status: SessionStatus, ts: number) {
  if (s.status !== status) {
    s.status = status;
    s.since = ts;
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** The session state machine. Pure: mutates and returns `s`. */
export function applyEvent(s: SessionView, e: CwEvent): SessionView {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  // A rules file loaded, a settings file or a watched file changed: shown in Activity, no change to the session.
  if (PASSIVE_HOOK_KINDS.has(e.kind)) return s;
  s.lastEventAt = Math.max(s.lastEventAt, e.ts);
  if (str(p.cwd)) s.cwd = str(p.cwd);
  if (e.project) s.project = e.project;
  if (str(p.permission_mode)) s.permissionMode = str(p.permission_mode);
  const isSub = e.agent !== 'main';
  const agentId = str(p.agent_id);

  switch (e.kind) {
    case 'session_start':
      s.running = undefined;
      setStatus(s, 'idle', e.ts);
      s.activity = 'Session started';
      if (str(p.model)) s.model = str(p.model);
      break;
    case 'prompt':
      setStatus(s, 'working', e.ts);
      s.needs = undefined;
      s.running = undefined;
      s.activity = e.summary;
      break;
    case 'pre_tool_use':
      if (isSub) {
        const sub = s.subagents.find((a) => a.id === agentId) ?? reviveHelper(s, e, agentId);
        if (sub) sub.activity = e.summary;
        // A subagent's tool call does not resolve a main-thread prompt.
        if (s.status !== 'needs_input') setStatus(s, 'working', e.ts);
      } else {
        if (s.host) {
          s.pendingTools = [...(s.pendingTools ?? []), { id: str(p.tool_use_id), summary: e.summary }].slice(-MAX_PENDING_TOOLS);
        }
        if (s.host && s.status === 'needs_input' && s.needs?.kind === BOX_WAITING) {
          // A box session's tool call read from its log after its box's list said it waits (the log is copied every 2 s, the
          // list read every 5 s): still waiting, and now the message can say for what.
          s.needs = { ...s.needs, message: boxWaitingMessage(s.needs.waitingFor, pendingSummary(s)) };
        } else if (!s.host && s.status === 'needs_input' && s.needs?.kind !== 'permission_request') {
          // Answering a permission prompt is followed by the same tool running; a new pre_tool_use means the turn moved on.
          // Not for a box session: its log lines are read up to seconds late, so a tool call read now may come from before
          // the question its screen shows (only the screen watch, the box's list or the turn's end clear that one), and
          // its status stays needs_input here, which must never be left without the needs-you it is for.
          s.needs = undefined;
        }
        if (s.status !== 'needs_input') setStatus(s, 'working', e.ts);
        s.activity = e.summary;
        const question = firstQuestion(p);
        s.running = { summary: e.summary, at: e.ts, ...(str(p.tool_use_id) ? { id: str(p.tool_use_id) } : {}), ...(question ? { question } : {}) };
      }
      if (!isSub) trackTasks(s, p, false, e.ts);
      break;
    case 'post_tool_use':
      if (!isSub) { endPending(s, p); endRunning(s, p); }
      if (!isSub && s.status === 'needs_input') { s.needs = undefined; setStatus(s, 'working', e.ts); }
      if (isSub) {
        const sub = s.subagents.find((a) => a.id === agentId) ?? reviveHelper(s, e, agentId);
        if (sub) sub.activity = e.summary;
      }
      if (!isSub) trackTasks(s, p, true, e.ts);
      break;
    case 'tool_failure':
      if (!isSub) { endPending(s, p); endRunning(s, p); }
      if (!isSub && s.status === 'needs_input') { s.needs = undefined; setStatus(s, 'working', e.ts); }
      s.lastError = { message: e.summary, at: e.ts };
      break;
    case 'permission_denied':
      // Auto mode refused the call: it will never run and never get its PostToolUse, so it is no longer the one running.
      // Not an error of the session (the denial stands and Claude carries on).
      if (!isSub) { endPending(s, p); endRunning(s, p); }
      break;
    case 'permission_request': {
      const input = (p.tool_input ?? {}) as Record<string, unknown>;
      s.needs = {
        kind: 'permission_request',
        message: e.summary.replace(/^Asking permission: /, 'Allow: '),
        tool: str(p.tool_name),
        detail: str(input.command) || str(input.file_path) || str(input.url) || undefined,
        at: e.ts,
      };
      setStatus(s, 'needs_input', e.ts);
      break;
    }
    case 'elicitation': {
      // An MCP server asks a question mid-task (Elicitation hook): its name, the question and, to sign in, the link.
      // Kept over the Notification of the same question that comes about 6 seconds later, which says less.
      if (s.needs?.kind !== 'permission_request') {
        const url = str(p.url);
        s.needs = { kind: 'elicitation', message: e.summary, ...(url ? { detail: url } : {}), at: e.ts };
      }
      setStatus(s, 'needs_input', e.ts);
      break;
    }
    case 'notification': {
      const type = str(p.notification_type);
      if (ELICITATION_OVER.test(type)) {
        // The question was answered or dropped: the session is no longer waiting for it.
        // Back to what it was doing: working while a tool call is running, else idle (a question can come outside a turn, and
        // a session left "working" with nothing running would be flagged as stuck).
        if (s.status === 'needs_input' && (s.needs?.kind === 'elicitation' || s.needs?.kind === 'elicitation_dialog')) { s.needs = undefined; setStatus(s, s.running ? 'working' : 'idle', e.ts); }
      } else if (type === 'idle_prompt') {
        s.running = undefined;
        setStatus(s, 'idle', e.ts);
        s.activity = 'Waiting for your next prompt';
      } else if (NEEDS_TYPES.test(type) || /permission|needs your|waiting for your input/i.test(str(p.message))) {
        // Keep the richer PermissionRequest detail if it arrived first.
        if (!s.needs || (s.needs.kind !== 'permission_request' && s.needs.kind !== 'elicitation')) s.needs = { kind: type || 'notification', message: str(p.message), at: e.ts };
        setStatus(s, 'needs_input', e.ts);
      }
      break;
    }
    case 'stop':
      if (s.pendingTools) s.pendingTools = [];
      s.running = undefined;
      s.needs = undefined;
      setStatus(s, 'idle', e.ts);
      s.activity = 'Waiting for your next prompt';
      if (!isSub) s.turnEndedAt = e.ts;
      closeOutHelpers(s, e, p);
      break;
    case 'ask_claude_answered':
      s.answeredAt = e.ts;
      break;
    case 'stop_failure':
      if (s.pendingTools) s.pendingTools = [];
      s.running = undefined;
      setStatus(s, 'failed', e.ts);
      s.lastError = { message: e.summary, at: e.ts, ...(ERROR_NAME.test(str(p.error)) ? { type: str(p.error) } : {}) };
      s.activity = e.summary;
      closeOutHelpers(s, e, p);
      break;
    case 'subagent_start':
      if (agentId && !s.subagents.some((a) => a.id === agentId)) {
        s.subagents.push({ id: agentId, type: str(p.agent_type) || 'agent', description: '', startedAt: e.ts, activity: 'Starting' });
      }
      if (s.status !== 'needs_input') setStatus(s, 'working', e.ts);
      break;
    case 'subagent_stop':
      s.subagents = s.subagents.filter((a) => a.id !== agentId);
      if (s.closedHelpers?.length) s.closedHelpers = s.closedHelpers.filter((a) => a.id !== agentId);
      break;
    case 'post_compact':
      // Manual /compact returns to the prompt; auto-compaction happens mid-turn and Claude keeps working.
      if (str(p.trigger) === 'manual') { setStatus(s, 'idle', e.ts); s.activity = 'Context compacted. Waiting for your next prompt'; }
      else { if (s.status !== 'needs_input') setStatus(s, 'working', e.ts); s.activity = 'Context compacted'; }
      break;
    case 'pre_compact':
      s.activity = e.summary;
      break;
    case 'task_created': {
      const id = str(p.task_id) || String(s.tasks.length + 1);
      if (!s.tasks.some((t) => t.id === id)) s.tasks.push({ id, subject: str(p.task_subject) || str(p.subject) || e.summary, status: 'pending' });
      s.tasksAt = e.ts;
      break;
    }
    case 'task_completed': {
      const t = s.tasks.find((x) => x.id === str(p.task_id));
      if (t) t.status = 'completed';
      s.tasksAt = e.ts;
      break;
    }
    case 'session_end':
      if (s.pendingTools) s.pendingTools = [];
      s.running = undefined;
      setStatus(s, 'done', e.ts);
      s.needs = undefined;
      s.subagents = [];
      s.closedHelpers = undefined;
      s.activity = e.summary;
      break;
    case 'usage': {
      const u = p as Record<string, number>;
      s.usage = {
        inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, cacheRead: u.cacheRead ?? 0, cacheCreate: u.cacheCreate ?? 0,
        contextTokens: u.contextTokens ?? 0, contextWindow: u.contextWindow || undefined, at: e.ts,
      };
      if (str((p as Record<string, unknown>).model)) s.model = str((p as Record<string, unknown>).model);
      break;
    }
  }
  return s;
}

/**
 * A turn ended: helpers whose own stopped signal never came are no longer running (lib/helperRules.ts has the rule),
 * and a helper the end-of-turn list gives a task for gets it if CodeWorks hadn't seen one.
 */
function closeOutHelpers(s: SessionView, e: CwEvent, p: Record<string, unknown>) {
  if (!isTurnEnd(e)) return;
  const r = stillRunning(p);
  if (!r) return;
  const closed = s.subagents.filter((a) => !carriesOn(a.id, r));
  s.subagents = s.subagents.filter((a) => carriesOn(a.id, r));
  for (const a of s.subagents) if (!a.description) a.description = r.helpers.get(a.id) ?? '';
  if (closed.length) {
    const ids = new Set(closed.map((a) => a.id));
    s.closedHelpers = [...(s.closedHelpers ?? []).filter((a) => !ids.has(a.id)), ...closed].slice(-MAX_CLOSED_HELPERS);
  }
}

/**
 * A helper's own tool call (PreToolUse/PostToolUse) from one a turn's end closed out: it is alive after all (a foreground
 * helper started by a background one, which the end-of-turn list never names). It goes back on the running list, its
 * type from the event's agent, its task as remembered. Undefined for a helper that was never closed out.
 */
function reviveHelper(s: SessionView, e: CwEvent, agentId: string): SubagentInfo | undefined {
  const k = agentId ? (s.closedHelpers ?? []).findIndex((a) => a.id === agentId) : -1;
  if (k < 0) return undefined;
  const was = s.closedHelpers!.splice(k, 1)[0];
  const colon = e.agent.lastIndexOf(':');
  const named = colon > 0 ? e.agent.slice(0, colon) : ''; // lib/normalize.ts: '<agent_type>:<agent_id>', 'agent:' with no type
  const type = (named !== 'agent' && named) || was.type || 'agent';
  const a: SubagentInfo = { ...was, type };
  s.subagents.push(a);
  return a;
}

/** The first question of an AskUserQuestion call ('' for any other tool), one line, at most 200 characters. */
function firstQuestion(p: Record<string, unknown>): string {
  if (str(p.tool_name) !== 'AskUserQuestion') return '';
  const qs = ((p.tool_input ?? {}) as Record<string, unknown>).questions;
  const q = Array.isArray(qs) ? (qs[0] as Record<string, unknown> | undefined) : undefined;
  return str(q?.question).replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** A main-thread tool call ended: it is no longer the one running (unless a later call, still running, took its place). */
function endRunning(s: SessionView, p: Record<string, unknown>) {
  const id = str(p.tool_use_id);
  if (s.running && (!id || !s.running.id || s.running.id === id)) s.running = undefined;
}

/** A box session's tool call finished (its result was read from the log): it is no longer pending. */
function endPending(s: SessionView, p: Record<string, unknown>) {
  if (!s.pendingTools?.length) return;
  const id = str(p.tool_use_id);
  const i = id ? s.pendingTools.findIndex((t) => t.id === id) : 0;
  if (i >= 0) s.pendingTools = s.pendingTools.filter((_, j) => j !== i);
}

/**
 * The tool call a box session's permission prompt is for: the oldest still pending (Claude Code asks for them in order),
 * or '' when none is (a finished tool's step must never be named).
 */
function pendingSummary(s: SessionView): string {
  return s.pendingTools?.[0]?.summary ?? '';
}

/** Track Claude's task list from TodoWrite / TaskCreate / TaskUpdate tool calls. */
function trackTasks(s: SessionView, p: Record<string, unknown>, post = false, ts = Date.now()) {
  const before = JSON.stringify(s.tasks);
  const tool = str(p.tool_name);
  const input = (p.tool_input ?? {}) as Record<string, unknown>;
  if (tool === 'TodoWrite' && Array.isArray(input.todos) && !post) {
    s.tasks = (input.todos as Array<Record<string, unknown>>).map((t, i) => ({
      id: str(t.id) || String(i + 1), subject: str(t.content) || str(t.subject), status: str(t.status) || 'pending',
    }));
  } else if (tool === 'TaskCreate' && post) {
    const resp = (p.tool_response ?? {}) as Record<string, unknown>;
    const task = (resp.task ?? resp) as Record<string, unknown>;
    const id = str(task.id) || str(resp.taskId) || String(s.tasks.length + 1);
    if (!s.tasks.some((t) => t.id === id)) s.tasks.push({ id, subject: str(input.subject) || str(input.description), status: 'pending' });
  } else if (tool === 'TaskUpdate' && !post) {
    const t = s.tasks.find((x) => x.id === str(input.taskId));
    if (t) {
      if (str(input.status)) t.status = str(input.status);
      if (str(input.subject)) t.subject = str(input.subject);
    }
    if (str(input.status) === 'deleted') s.tasks = s.tasks.filter((x) => x.id !== str(input.taskId));
  }
  if (JSON.stringify(s.tasks) !== before) s.tasksAt = ts;
}

/** What the session is doing, when it says more than "between turns". */
function doingNow(activity: string): string {
  return /^(|Starting up|Session started|Waiting for your next prompt|Prompt: .*|Background task .*|Context compacted.*|Finished responding)$/s.test(activity) ? '' : activity;
}

/**
 * The needs-you message for a box session `claude agents` lists as waiting for the owner. `waitingFor` is Claude Code's own
 * word for it ("permission prompt", "input needed", "dialog open", "sandbox request", …); `doing` is the step of its tool
 * call still pending (read from its log), which says what the permission is for, or '' when no call is pending.
 */
export function boxWaitingMessage(waitingFor: string | undefined, doing: string): string {
  const what = (waitingFor ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  doing = doingNow(doing).slice(0, 200);
  if (/^Using AskUserQuestion\b/.test(doing)) return 'Claude is asking you a question';
  if (/permission/i.test(what)) return doing ? `Allow: ${doing}` : 'Claude is asking for your permission';
  if (/input needed/i.test(what)) return doing ? `Claude needs your input: ${doing}` : 'Claude needs your input';
  if (/dialog/i.test(what)) return 'A question is open in the terminal';
  if (/sandbox/i.test(what)) return doing ? `A sandboxed command needs network access: ${doing}` : 'A sandboxed command needs network access';
  return what ? `Waiting for you: ${what}` : 'Waiting for you';
}

/**
 * A box session's `claude agents` record (one-way for every box). A box has no hooks that
 * reach CodeWorks, so this list, read every 5 s, is what says the session waits for the owner. An interactive session is
 * listed with status busy, waiting (with waitingFor) or idle. The needs-you it sets (kind BOX_WAITING) is cleared by the
 * same list once the session is busy or idle again; a richer one (the folder-trust question read from the pane) is kept.
 */
function applyBoxAgentState(s: SessionView, state: string, ts: number, waitingFor?: string): boolean {
  switch (state) {
    case 'busy':
      if (s.status === 'needs_input') {
        if (s.needs && s.needs.kind !== BOX_WAITING) return true;
        s.needs = undefined;
      }
      setStatus(s, 'working', ts);
      return true;
    case 'waiting': {
      if (s.needs && s.needs.kind !== BOX_WAITING) { setStatus(s, 'needs_input', ts); return true; }
      const message = boxWaitingMessage(waitingFor, pendingSummary(s));
      if (s.needs?.message !== message || s.needs.waitingFor !== waitingFor) {
        s.needs = { kind: BOX_WAITING, message, ...(waitingFor !== undefined ? { waitingFor } : {}), at: s.needs?.at ?? ts };
      }
      setStatus(s, 'needs_input', ts);
      return true;
    }
    case 'idle':
      if (s.status === 'needs_input' && s.needs?.kind === BOX_WAITING) { s.needs = undefined; setStatus(s, 'idle', ts); }
      else if (s.status === 'working') { setStatus(s, 'idle', ts); s.turnEndedAt = ts; }
      return true;
  }
  return false;
}

/**
 * Fold in `claude agents --json` state: a background session's (state working, blocked, done, …) and, for a session on
 * another box, an interactive one's too (status busy, waiting, idle), since a box's hooks can't report.
 */
export function applyAgentState(s: SessionView, state: string, ts: number, waitingFor?: string): SessionView {
  if (s.host && applyBoxAgentState(s, state, ts, waitingFor)) return s;
  switch (state) {
    case 'working': if (s.status !== 'needs_input') setStatus(s, 'working', ts); break;
    case 'blocked':
      setStatus(s, 'needs_input', ts);
      if (!s.needs) s.needs = { kind: 'blocked', message: waitingFor || 'Background session is waiting for you', at: ts };
      break;
    case 'done':
    case 'stopped': setStatus(s, 'done', ts); s.needs = undefined; break;
    case 'failed': setStatus(s, 'failed', ts); break;
    // A session on this box whose hooks report ends its turn with a Stop. The list, read every 5 s, may be a poll behind
    // (it read "idle" just before the next prompt arrived), so its idle is taken as the turn's end only from a session
    // nothing has been heard from for LIST_QUIET_MS (one whose hooks don't report, such as a background one): a stale
    // record must not mark the tab Finished in the middle of a turn.
    case 'idle':
      if (s.status === 'working') {
        const quiet = ts - s.lastEventAt >= LIST_QUIET_MS;
        setStatus(s, 'idle', ts);
        if (quiet) s.turnEndedAt = ts;
      }
      break;
  }
  return s;
}

export function newSession(id: string, init: Partial<SessionView> = {}, ts = Date.now()): SessionView {
  return {
    id, project: '', cwd: '', status: 'idle', since: ts, activity: 'Starting up', subagents: [], tasks: [],
    startedAt: ts, lastEventAt: ts, source: 'external', ...init,
  };
}
