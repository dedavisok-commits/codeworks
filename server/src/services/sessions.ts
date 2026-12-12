import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Bus } from '../lib/bus.js';
import type { EventStore, KV } from '../lib/db.js';
import type { CwEvent, NewCwEvent } from '../lib/events.js';
import { PASSIVE_HOOK_KINDS } from '../lib/hearEvents.js';
import { ALL_HOOK_KINDS, HOOK_KINDS, mayBeProject, projectOf, type ProjectRoots } from '../lib/normalize.js';
import { applyAgentState, applyEvent, BOX_WAITING, newSession, type SessionStatus, type SessionView } from '../lib/state.js';
import { freeName, type Tmux, type TmuxSession } from './tmux.js';
import { ENDED_GRACE_MS, paneKeyEnv, SessionKeys } from './sessionKeys.js';
import type { PaneToSearch } from './callerProcess.js';
import type { BoxTmux, BoxTmuxes } from './remote/tmux.js';
import { HostUnreachable, RemoteCommandError, type SshBox } from './remote/ssh.js';
import { BOX_ID, type Box } from './remote/boxes.js';
import { boxHasConversation, checkBoxFolder, dropStartPrompt, LAUNCH_WITH_PROMPT, saveStartPrompt } from './remote/boxStart.js';
import { boxOfSession } from './remote/boxOfSession.js';
import type { Health } from '../ctx.js';
import type { SettingsStore } from './settings.js';
import { isAllowedRoot, SENSITIVE_SEGMENT } from '../routes/projects.js';
import { copiesRoot, loadOwnCopies, ownCopyAt } from '../features/own-copies/record.js';
import { scanRootsOf } from './projects.js';
import { CLAUDE_DIR, COPIES_DIR, DATA_DIR, FOLDER_SESSIONS_DIR, REPO_ROOT } from '../config.js';
import { FolderProbe, lockedSentence, pathProblem } from '../lib/folderSafety.js';
import { isTrustPrompt, parsePrompt, type ParsedPrompt } from '../lib/prompt.js';
import { autoRowFor, type AtlasAuto, type AtlasRow } from '../lib/promptAtlas.js';
import { interviewNote, interviewPrompt, MAX_IDEA, specPathFor } from './interview.js';
import { markTest } from '../lib/testRuns.js';
import { inputBoxEmpty, sendText } from './submit.js';
import { accountOfPid, accounts, accountById, isAccountId, loginState, SECOND, SIGNIN_PREFIX, type AccountId, type LoginState } from './accounts.js';
import { realTypedAt, typedAt } from './typing.js';
import { claudeTooOldForCoordinator, COORDINATOR_AGENT, COORDINATOR_MIN_CLAUDE, coordinatorInterviewNote, coordinatorNote, coordinatorFlags } from './coordinator.js';

/** kv: what each conversation was last launched as in CodeWorks (true: a coordinator session), by its id (2026-11-22). */
export const KV_COORDINATOR_KINDS = 'coordinatorKinds';
export const MAX_COORDINATOR_KINDS = 5000;
import { askedHelper, isHelperCall, isTurnEnd, launchedHelper, takeAsked, type AskedHelper } from '../lib/helperRules.js';
import { owner, ownerPossessive, boxName } from '../lib/owner.js';
import { isClean, profile } from '../profile/index.js';
import { readLoginScreen, type LoginScreen } from './signinHelper.js';
import { cleanCode } from './claudeLogin.js';
import { sessionLocks } from './sessionLocks.js';
import type { LaunchPartsInput, MergedLaunch } from '../features/launch.js';
import { emptyLaunch, launchGuardFile, launchSettingsFile, LAUNCH_DIR, OWNS_LAUNCH_DIR, PART_OFF, removeLaunchSettings, sweepLaunchDir, writeLaunchScript, writeLaunchSettings } from '../features/launchFiles.js';
import { DEFAULT_SIZE, type SpecSize } from '../features/right-sized-specs/sizes.js';
import { explainNote, explainPrompt } from '../features/explain-it-back/note.js';

/** An interview's own record, kept apart from the session list (which forgets finished sessions after a day). */
export interface InterviewRecord { idea: string; spec: string; at: number; /** the interview's depth; left out = standard. Kept for its life, so a resumed Quick interview comes back Quick. */ size?: SpecSize; /** Explain it back: this "interview" asks about a diff and `spec` is the report; `diff` is the diff file (absolute) */ mode?: 'explain'; diff?: string; /** earlier session ids of this interview (/clear) */ prev?: string[]; /** Change: question id → new answer */ changes?: Record<string, string> }
const MAX_INTERVIEWS = 300;

export const MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const;
export const PERMISSION_MODES = ['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'] as const;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export interface StartOptions {
  /** The folder to start in (absolute): inside a project, or (allowFolder) any folder Claude can work in. */
  project: string;
  /**
   * POST /api/sessions and Restart with Bypass only: a folder outside every project may be started too, as a folder
   * session (lib/folderSafety.ts pickWhy decides which). Interview me and New project never set it: they stay project-only.
   */
  allowFolder?: boolean;
  /** Restart with Bypass of a folder session: the state folder it already has (checklist and uploads carry over). */
  stateDir?: string;
  model?: string;
  permissionMode?: string;
  prompt?: string;
  resume?: string;
  name?: string;
  /** false = the owner unticked "Take a snapshot at start". Default true. */
  snapshot?: boolean;
  /** Start with Claude Code Remote Control (drive it from the Claude app / claude.ai). */
  remoteControl?: boolean;
  /**
   * Start on this box (an id from Settings › Other boxes) instead of this server: `project` is then a path on the box
   * (Sessions.startOnBox). Left out: this server, exactly as before boxes.
   */
  box?: string;
  /** Put Bypass in the session's Shift+Tab mode cycle (--allow-dangerously-skip-permissions). It still starts in permissionMode. Unset: the owner's setting. */
  allowBypass?: boolean;
  /** Effort level to start with (--effort). */
  effort?: string;
  /** Start fresh under this id (a restart of a session that never saved a conversation, so there is nothing to resume). */
  sessionId?: string;
  /** The name Claude Code (and Remote Control) shows when the owner set none: a restart keeps the one it had. Never saved as the owner's name. */
  displayName?: string;
  /** "Interview me": Claude interviews the owner about this idea and writes a spec (services/interview.ts). Replaces `prompt`. */
  interview?: { idea: string; /** Quick or full; left out = standard */ size?: SpecSize; /** Ask about a diff; `report` and `diff` are absolute paths in <project>/.codeworks/explain/ */ explain?: { report: string; diff: string; summary: string } };
  /**
   * The Claude account to run on (services/accounts.ts): '1' Main, '2' claude2. Left out: a resume keeps the account the
   * conversation last ran on in CodeWorks, anything else starts on Main. Not for boxes (they have their own login).
   */
  account?: AccountId;
  /**
   * Sign-in sessions only (Sessions.startSignin; never set from a request body): this start may run on a signed-out
   * account, because logging in is what it is for. Every other start on a signed-out claude2 is still refused.
   */
  signin?: boolean;
  /**
   * Own-copy sessions (features/own-copies/copies.ts): the copy CodeWorks just made for this start, whose folder is `project`. A
   * resume or restart in a recorded copy finds it by its folder, so this is only for the first start.
   */
  ownCopy?: { name: string; path: string; project: string; branch: string; base: string };
  /**
   * A coordinator session (services/coordinator.ts): an Opus coordinator the owner talks to, with an Opus main coder in the
   * background. It always runs on Opus. Left out: a resume keeps what the conversation was last launched with in
   * CodeWorks, anything else starts as an ordinary session.
   */
  coordinator?: boolean;
  /**
   * A resume whose kind the window had no record of (POST /api/sessions coordinator: 'settings'): coordinatorFor then uses
   * CodeWorks' lasting record of the conversation (kv coordinatorKinds), and only with none, Settings' default (2026-11-22).
   */
  coordinatorDefault?: true;
  /**
   * The Claude session that asked for this start (routes: callingPaneOf), which makes it a helper. Left out: the owner's, or
   * nobody could tell. Only a brand-new conversation takes it: a resume never makes a conversation a helper.
   */
  starter?: { tmux: string; id: string };
  /**
   * A repeating job's run (features/repeats): the session is a helper of that job, not of a Claude session. Set only by the
   * repeats service, never from a request body. Only a brand-new conversation takes it.
   */
  repeat?: { id: string; name: string };
  /**
   * Each feature's New session value by feature id (POST /api/sessions body.parts, sized by features/launch.ts
   * launchOptionsFrom), handed to its launch part as `options`. A restart passes the saved ones again (LaunchInfo.parts).
   */
  parts?: Record<string, unknown>;
}

/**
 * A session a Claude session opened (kv 'sessionStarters', by session id). `by`: the tmux name of the
 * session that opened it, then. `byId`: that session's id, kept current across its /clear, which finds its tmux name now.
 * `at`: when this conversation was started or reopened: a turn ended after that is how CodeWorks knows it has reported
 * back. `born`: when the helper was opened, which /clear and a reopening don't move. `pastIds`: the conversations it ran
 * before a /clear, whose open items are still its own. `kept`: when and how it became the owner's.
 * `closedAt`, `was`: when CodeWorks closed it as finished, and its tmux name. `repeat`: set when a repeating job's run opened it
 * (features/repeats): `by` then reads "repeat <name>" and `byId` "repeat:<id>", which no session id equals.
 */
export interface StarterRecord { by: string; byId: string; at: number; born: number; pastIds?: string[]; kept?: { at: number; why: KeptWhy }; closedAt?: number; was?: string; repeat?: { id: string; name: string } }
/** What made a helper the owner's: typed in it, gave it a job, named it, reopened it, moved or restarted it, attached a terminal. */
export type KeptWhy = 'typed' | 'job' | 'named' | 'reopened' | 'restarted' | 'attached';
/** How a relaunch differs from a plain restart: Restart with Bypass, a move to the other account, Emergency off, or Sleep (nothing changes). */
export interface RelaunchHow { effort?: string; bypass?: true; move?: (to: AccountId) => void; force?: true }
/** Everything a relaunch (or a wake from Sleep) needs, read while the session still ran (Sessions.relaunchPlan). */
export interface RelaunchPlan {
  v: SessionView & { launch?: LaunchInfo };
  tmuxName: string;
  pane: { pid?: number; startPath?: string };
  /** The start() options that bring the same conversation back with everything it was launched with. JSON-safe. */
  start: StartOptions;
  cwd: string;
  hasConversation: boolean;
  account: AccountId;
  /** The relaunch's own question "was anything saved?", asked again after the pane closes (a Claude that was closing may just have saved). */
  conversation?: (id: string) => boolean;
}
/** What a sleeping session needs to wake exactly as it was: when, the pane it had, whether the timer did it, and its start options. */
export interface SleepRecord { at: number; was: string; auto?: boolean; start: StartOptions }
/** Helpers remembered at most; past this, the ones opened longest ago are forgotten (a forgotten one shows as the owner's). */
const MAX_STARTERS = 500;

/** CodeWorks sessions keep a step checklist the progress meter reads (SPEC-2.0 › Progress meters). */
/** Each session gets its own checklist file at an absolute path, so sessions sharing a folder don't overwrite each other. */
export const taskFileFor = (cwd: string, sessionId: string) => path.join(cwd, '.codeworks', `task-${sessionId.slice(0, 8)}.md`);
/**
 * Each step carries Claude's own When/How/Who/ETA lines: the To-do & plan window shows them beside what
 * CodeWorks saw itself (lib/checklist.ts reads them; plain `- [ ] step` lines still count).
 */
export const taskNote = (file: string) =>
  `REQUIRED (${ownerPossessive()} standing rule): this session runs inside CodeWorks, and ${owner()} follows your progress in its To-do & plan ` +
  'window. Before you start any task with more than one step, write its steps as a Markdown checklist to ' +
  `\`${file}\` (replace the file for each new task). Under each step put four indented detail lines in plain words:\n` +
  '- [ ] Add the nightly cleanup script\n' +
  '  - When: after step 2\n' +
  '  - How: a bash script scripts/cleanup.sh, run by cron every night at 02:00\n' +
  '  - Who: Claude, with an Opus subagent writing its tests\n' +
  '  - ETA: 20 min\n' +
  'When is where the step falls (or what it waits for), How is what you will build or do, Who is you or the subagent (its ' +
  'type and model), ETA is how long the step itself should take once started. Tick each step (`- [x]`) as soon as you finish ' +
  'it, and keep the detail lines of the steps ahead true when the plan changes. Keep the file to the real steps and their ' +
  'details. If the project has PLAN.md (or docs/PLAN.md), keep its checkboxes current too; an item there may carry the same ' +
  `lines, and \`Who: ${owner()}\` marks one that waits on them. This is not optional: CodeWorks checks it during and after every ` +
  'turn that changes files.';

/**
 * Waiting On You (services/waitingOnYou.ts): how a project session's Claude puts what the owner must do himself in front of
 * him, with its links and steps, through the bridge mod's tools. Only for sessions of a project on this box that load
 * the mod (a folder session has no project's window; a box session's mod can't reach CodeWorks). Kept short: it is in
 * every such session's system prompt.
 */
export const waitingNote = (): string =>
  `CodeWorks has a Waiting On You window for this project. Whenever ${owner()} has to do something themselves (a sign-in, a ` +
  'purchase, a step on a device or account, a decision, running something on another machine, a prompt to paste into ' +
  'another session), add it with mcp__codeworks-bridge__waiting_on_you_add: every URL in urls, the exact steps in steps, ' +
  'and a plain-words explanation of what and why in details (check mcp__codeworks-bridge__waiting_on_you_list first so ' +
  'it is not added twice); tell them in your reply too. When CodeWorks hands you a Waiting On You note, answer it with ' +
  'mcp__codeworks-bridge__waiting_on_you_update.';

const BRIDGE_MOD = path.join(REPO_ROOT, 'mods', 'codeworks-bridge');

/** Appended to the system prompt when the owner opts out of the start-of-session snapshot for one session. */
export const skipSnapshotNote = (): string => profile().skipSnapshotNote.replace(/\{owner\}/g, owner());

/**
 * A session started in a folder that isn't a project keeps its step checklist and the files the owner sends
 * in a folder of its own, outside that folder and outside CodeWorks' data (config.ts FOLDER_SESSIONS_DIR). Its system
 * prompt says so.
 */
/** What a session in its own copy is told (features/own-copies/copies.ts). */
export const ownCopyNote = (c: { path: string; project: string; branch: string }) =>
  `You work in your own copy of this project: ${c.path}, a git worktree on branch ${c.branch}, made by CodeWorks so another session in ${c.project} can't overwrite your edits (or you theirs). ` +
  `Edit, run and commit only here, on ${c.branch}; never edit files in ${c.project} itself and never switch this copy to another branch. ` +
  `Commit your work as you finish each part: ${owner()} merges the copy's commits into the project from the Changes window, and only commits are merged. ` +
  'The copy shares the project\'s ports, databases and other services: it separates files only.';

export const folderNote = (taskFile: string, stateDir: string) =>
  `This folder isn't a CodeWorks project. Your step checklist is ${taskFile} (not in this folder), and files ${owner()} sends arrive in ${path.join(stateDir, 'uploads')}/. ` +
  "Don't create a .codeworks folder here.";

/**
 * How many recent folders New session's Folder box and the folder browser offer. Project folders themselves (which New
 * session lists as Projects anyway) are kept on a count of their own, so starting many projects never pushes the other
 * folders out.
 */
export const MAX_RECENT_FOLDERS = 15;
/** A folder a session was started in (kv 'recentFolders', newest first). root: it is a project folder itself. */
export interface RecentFolder { path: string; at: number; root?: true }

/** What a session needing the owner says while Claude Code asks whether to trust its folder (see Sessions.watchTrust). */
export const TRUST_NEEDS = 'Claude Code asks whether to trust this folder before it starts. Answer in the Conversation window.';

/**
 * needs.kind of a box session's question read off its screen (Sessions.applyScreenPrompt, fed by remote/screenWatch.ts):
 * a box has no hooks to say a permission prompt is open. Only applyScreenPrompt sets it and only it clears it.
 */
export const SCREEN_PROMPT = 'screen_prompt';

/**
 * needs.kind of a question read off the screen of a session on this box (Sessions.noteAskOnScreen): its hooks normally
 * say a question is open, but they can miss it (CodeWorks restarted just then, or the session's key is refused).
 */
export const ASK_SCREEN = 'ask_screen';

/**
 * What a question read off a box session's screen says on its worksheet, in the words the hooks' needs use
 * (lib/state.ts: "Allow: …" for a permission prompt): the folder-trust question as the trust watch says it, a prompt
 * offering "Yes" as a permission (what it is for from the lines of its box, such as "Bash command" and the command), and
 * any other numbered choice as Claude asking a question.
 */
export function screenPromptNeeds(p: ParsedPrompt): { message: string; detail?: string } {
  if (isTrustPrompt(p)) return { message: TRUST_NEEDS };
  const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const question = clean(p.question).slice(0, 200);
  if (p.choices.some((c) => /^Yes\b/i.test(c.label))) {
    const lines = p.context.map(clean).filter((l) => l && l !== question);
    const [what, ...rest] = lines;
    const detail = rest.slice(0, 2).join(' ').slice(0, 200);
    const message = what ? `Allow: ${what}${detail ? `: ${detail}` : ''}`.slice(0, 240) : 'Claude is asking for your permission';
    return { message, ...(detail ? { detail } : {}) };
  }
  return { message: question ? `Claude asks: ${question}` : 'Claude is asking you a question' };
}

/** What a box session's launch event says: feature launch parts (features/launch.ts) run only on this server, as mods do. */
export const PARTS_NOT_ON_BOXES = "Feature launch parts aren't used on other boxes";

/** Why Restart with Bypass is refused for a session on another box (the route and Sessions.restartWithBypass say the same). */
export const bypassOnBoxRefusal = (box: string) =>
  `Restart with Bypass isn't available yet for sessions on another box (this one runs on ${box}); nothing was restarted.`;

/**
 * What CodeWorks launched a session with, kept on its view (and across /clear) so a restart launches it the same way.
 * kind: 'project' (inside a project folder) or 'folder' (any other folder; stateDir is its own folder).
 */
/**
 * The study session's environment for its shell guard: CLAUDE_CODE_SHELL_PREFIX (every shell command goes through it) and
 * EDITOR and VISUAL (the prompt editor, Ctrl+G and /memory). Without these Claude Code falls back to vi, whose `:!` runs
 * any command and skips the guard; with them the "editor" is the guard, which refuses a file name (exit 126) and opens
 * nothing.
 */
export function studyGuardEnv(guard: string): Record<string, string> {
  return { CLAUDE_CODE_SHELL_PREFIX: guard, EDITOR: guard, VISUAL: guard };
}

/**
 * Exam mode's read-only study start (Sessions.studyFor): the built-in tools it keeps, the tools it refuses (--disallowedTools),
 * the hooks block for --settings, its note (the whole appended prompt: the checklist, Waiting On You and other notes ask for
 * writes it can't make), and its shell guard: the script, made from the launch's whole settings, that Claude Code runs
 * every shell command through (CLAUDE_CODE_SHELL_PREFIX), so only those settings' hooks run and the person's own `!`
 * commands are refused. `until`: when the exam ends (epoch ms), for the words of a refusal. `skipped`: what of the account's
 * own hooks could not be carried into the study session, in plain words (a cw_launch_skip event each).
 */
export interface StudyLaunch { tools: string[]; disallowed: string[]; hooks: Record<string, unknown>; note: string; shellGuard: (settings: Record<string, unknown>) => string; until?: number; skipped?: string[] }

/**
 * Why a start on another box is refused during an exam (Sessions.startOnBox): a study session needs its guard and settings
 * files beside its Claude, and those are written on this server only, so a box session would start with every tool.
 */
export function examBoxRefusal(until?: number): string {
  const end = until === undefined ? '' : ` until ${String(new Date(until).getHours()).padStart(2, '0')}:${String(new Date(until).getMinutes()).padStart(2, '0')}`;
  return `An exam is on${end}, so sessions start only as read-only study sessions, and those can't start on another box yet; start it on ${boxName()} instead, or after the exam ends. Nothing was started.`;
}

/** Why a start is refused when an exam is on but its read-only study start could not be made (Sessions.studyFor threw). */
export function studyFailedRefusal(e: unknown): string {
  return `Exam mode: ${String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 240)}. Nothing was started.`;
}

export interface LaunchInfo { cwd: string; model: string; effort?: string; remoteControl: boolean; snapshot: boolean; display: string; kind?: 'project' | 'folder'; stateDir?: string; /** '2': claude2 (absent: Main) */ account?: AccountId; /** true: a coordinator session; false: a plain one (recorded since 2026-11-22); absent: from before, a plain one (the web app's Resume then takes Settings' default, web/src/win/parts/actions.ts coordinatorOf) */ coordinator?: boolean; /** true: started as exam mode's read-only study session (its coordinator and Remote Control, as asked, were left out of that launch) */ study?: boolean; /** the Mods window's mods it loaded, and the project they were on for (services/mods) */ mods?: { project: string; keys: string[] }; /** each feature launch part's New session value and what it carries to the next restart (features/launch.ts; absent: none) */ parts?: Record<string, { options?: unknown; carry?: unknown }> }
/**
 * The session view plus what only this service keeps: how it was launched, the effort level its hook events last
 * reported (payload.effort.level), and the background work its last turn left running (Stop's background_tasks and
 * session_crons). Saved with the view.
 */
type View = SessionView & { launch?: LaunchInfo; effortNow?: string; background?: string[] };

/** What the background list says for something a turn started, until its Stop gives the real list. */
const STARTED_THIS_TURN = 'background work started this turn';
/**
 * Whether this tool call leaves something running after the turn: a background command, a Monitor, a wake-up or a schedule.
 * A background subagent isn't one of these: subagents are tracked live.
 */
function startsBackground(p: Record<string, unknown>): boolean {
  const tool = typeof p.tool_name === 'string' ? p.tool_name : '';
  const input = (p.tool_input ?? {}) as Record<string, unknown>;
  return (input.run_in_background === true && tool !== 'Agent' && tool !== 'Task') || /^(Monitor|ScheduleWakeup|CronCreate|Workflow)$/.test(tool);
}

/** A process's start time (field 22 of /proc/<pid>/stat, in clock ticks since boot), or '' when it is gone. */
export function procStart(pid: number, procDir = '/proc'): string {
  try {
    const stat = fs.readFileSync(path.join(procDir, String(pid), 'stat'), 'utf8');
    // Fields after the name in brackets (which may hold anything): state is field 3, so start time (22) is the 20th.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
  } catch { return ''; }
}

/** A claude process's arguments from /proc, or null when that pid is gone or isn't claude. */
export function argsOfPid(pid: number | string, procDir = '/proc'): string[] | null {
  try {
    const args = fs.readFileSync(path.join(procDir, String(pid), 'cmdline'), 'utf8').split('\0').filter(Boolean);
    return /(^|\/)claude$/.test(args[0] ?? '') ? args : null;
  } catch { return null; }
}

/**
 * The launch arguments of the Claude process running this session (read from /proc), or null when none is found. With
 * `tmuxName`, only the process CodeWorks started in that pane counts (CODEWORKS_TMUX in its environment), never a second
 * copy of the conversation started in another window.
 */
export function launchArgs(sessionId: string, procDir = '/proc', tmuxName?: string): string[] | null {
  let pids: string[];
  try { pids = fs.readdirSync(procDir).filter((n) => /^\d+$/.test(n)); } catch { return null; }
  for (const pid of pids) {
    const args = argsOfPid(pid, procDir);
    if (!args || !args.some((a, k) => (a === '--session-id' || a === '--resume') && args[k + 1] === sessionId)) continue;
    if (tmuxName !== undefined) {
      try { if (!fs.readFileSync(path.join(procDir, pid, 'environ'), 'utf8').split('\0').includes(`CODEWORKS_TMUX=${tmuxName}`)) continue; } catch { continue; }
    }
    return args;
  }
  return null;
}
const flagValue = (args: string[], flag: string) => { const i = args.indexOf(flag); return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined; };

/** A model as start() takes it: an alias, or the alias inside a full id ('claude-sonnet-5-5' → 'sonnet'). */
export function modelAlias(model: string | undefined): string | undefined {
  const m = model?.toLowerCase() ?? '';
  return MODELS.find((a) => m === a) ?? MODELS.find((a) => m.includes(a));
}
const isEffort = (x: unknown): x is string => typeof x === 'string' && (EFFORTS as readonly string[]).includes(x);

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** A start on a box that can't be reached (503), in the words every such refusal uses. */
const boxDown = (box: Pick<Box, 'id' | 'label'>, why: string) =>
  httpError(503, `${box.label} (${box.id}) can't be reached right now (${why}). CodeWorks tries again every 30 seconds; Settings › Other boxes shows its state.`);
/** Why a box couldn't be reached, without HostUnreachable's own "Box <id> can't be reached: " opening. */
const unreachableWhy = (e: unknown) => {
  if (e instanceof HostUnreachable && e.detail) return e.detail;
  return (e as Error).message.replace(/^Box \S+ can't be reached:? ?/, '') || 'no answer';
};

/** tmux's answer for a session that isn't there: none by that name, or no tmux server running at all. */
const TMUX_GONE = /can't find session|session not found|no server running|error connecting to/i;

/** What a session on a box taken off Settings' box list says when it ends (reconcile, kill). */
export const TAKEN_OFF = 'The box was taken off the list in Settings; anything still running there was left as it was';

/** p, or `fail()` thrown once `ms` has passed (p itself goes on; its result is then ignored). */
function withTimeout<T>(p: Promise<T>, ms: number, fail: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(fail()), ms); });
  p.catch(() => undefined); // a late failure after the limit is no one's business
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** A hook event from Claude Code itself (not one CodeWorks made: a launch, a note, usage read from the transcript). */
const fromHook = (e: CwEvent) => ALL_HOOK_KINDS.has(e.kind) || typeof (e.payload as { hook_event_name?: unknown } | null)?.hook_event_name === 'string';
/**
 * A hook event that shows Claude itself is running. Not InstructionsLoaded, ConfigChange or FileChanged (lib/hearEvents.ts
 * PASSIVE_HOOK_KINDS): a rules file loaded at start or a settings file changed says nothing about the folder-trust question.
 */
const provesRunning = (e: CwEvent) => fromHook(e) && (HOOK_KINDS.has(e.kind) || !ALL_HOOK_KINDS.has(e.kind));

/**
 * The project folder that holds `dir` (or is it) and its name: the innermost of the Android apps in roots.apps and the
 * direct child of a root holding it. The same answer projectForCwd (routes/mod.ts) gives, without listing every root:
 * only the one child of each root that could hold it is looked at. Null when `dir` isn't in a project: outside every
 * root, a root itself (~/projects), or a hidden or dependency folder of one.
 */
export function projectFolderOf(dir: string, roots: ProjectRoots): { name: string; path: string } | null {
  let real: string;
  try { real = fs.realpathSync(dir); } catch { return null; }
  const found: Array<{ name: string; path: string }> = [];
  for (const a of roots.apps ?? []) {
    try { const p = fs.realpathSync(a.path); if (real === p || real.startsWith(p + path.sep)) found.push({ name: a.name, path: p }); } catch { /* gone */ }
  }
  for (const r of roots) {
    let root: string;
    try { root = fs.realpathSync(r); } catch { continue; }
    if (!real.startsWith(root + path.sep)) continue;
    const name = real.slice(root.length + 1).split(path.sep)[0];
    const p = path.join(root, name);
    try { if (!mayBeProject(name) || !fs.lstatSync(p).isDirectory()) continue; } catch { continue; }
    found.push({ name, path: p });
  }
  return found.sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

/** Where a session would start: the folder's real path, and the project it is in ('project') or none ('folder'). */
export interface SessionFolder { real: string; kind: 'project' | 'folder'; project?: { name: string; path: string } }

/** A folder session's own state folder (from how it was launched), or undefined for every other session. */
export function folderSessionDir(v: SessionView | undefined): string | undefined {
  const l = (v as View | undefined)?.launch;
  return l?.kind === 'folder' && l.stateDir ? l.stateDir : undefined;
}

/**
 * mkdir -p with mode 0700 where no part of the path, existing or made, is a link or anything but a folder (a planted
 * link must not send a folder session's files somewhere else). Returns the path.
 */
export function makePrivateDir(dir: string): string {
  let cur = '/';
  for (const part of path.resolve(dir).split('/').filter(Boolean)) {
    cur = path.join(cur, part);
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (!st) {
      try { fs.mkdirSync(cur, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      st = fs.lstatSync(cur);
    }
    if (st.isSymbolicLink()) throw httpError(400, `${cur} is a link; CodeWorks keeps a folder session's files only in real folders.`);
    if (!st.isDirectory()) throw httpError(400, `${cur} is not a folder.`);
  }
  return path.resolve(dir);
}

/**
 * Is `copy` a git worktree of the repository in `project`? Its `.git` is a plain file "gitdir: <path>" whose real path is
 * inside the project's own .git folder (a real folder, not a link). Read from the files only: no git is run.
 */
export function checkoutOf(copy: string, project: string): boolean {
  try {
    const dot = path.join(copy, '.git');
    const st = fs.lstatSync(dot);
    if (!st.isFile() || st.size > 4096) return false;
    const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
    if (!m) return false;
    const gitDir = fs.realpathSync(path.resolve(copy, m[1].trim()));
    const own = path.join(project, '.git');
    const ost = fs.lstatSync(own);
    if (ost.isSymbolicLink() || !ost.isDirectory()) return false;
    return gitDir.startsWith(fs.realpathSync(own) + path.sep);
  } catch { return false; }
}

/** Why a restart is refused while background work runs (for the owner, plainly). */
export function backgroundRefusal(work: string[]): string {
  const shown = work.slice(0, 3).join('; ') + (work.length > 3 ? `; and ${work.length - 3} more` : '');
  return `Claude still has work running in the background in this session (${shown}). Restarting would stop it. Wait until it finishes, or stop it first, then restart.`;
}

/**
 * Sessions on other boxes: each box's tmux, and where a dropped event is counted.
 * Left out (tests, or before index.ts wires it) or with no boxes, Sessions works exactly as it did before boxes.
 */
export interface SessionsRemote {
  boxes?: BoxTmuxes;
  /** CodeWorks' health counters: an event refused for coming from the wrong box is noted in lastError. */
  health?: Health;
  /** A box's held SSH connection (remote/connections.ts), for the checks a start on it runs there. */
  ssh?: (id: string) => BoxSsh | undefined;
  /**
   * Whether Prepare box has set the box up, at the address, user and port it has now (remote/manager.ts isPrepared):
   * sessions start only on a prepared box.
   */
  prepared?: (box: Box) => boolean;
  /**
   * Whether Other boxes is switched on (features/remote-boxes); absent: on. Off, no session starts on a box, and reconcile
   * doesn't ask the boxes: their sessions are only marked not reachable (hostDown), never ended, until it is on again.
   */
  enabled?: () => boolean;
}

/** What a start on a box needs of its connection: commands, and its state (remote/ssh.ts SshBox). */
export type BoxSsh = Pick<SshBox, 'run'> & Partial<Pick<SshBox, 'status' | 'ensureConnected'>>;

/**
 * A dead pane reconcile found, until it is removed: its name, its box (none: this server), its session, when first seen,
 * and the tmux session's created time (another created time under the same name is another pane; left out by CodeWorks
 * before it kept it, and then not compared). killNoted: a failed kill of it on this server was noted in health.
 */
interface DeadPane { name: string; host?: string; id?: string; at: number; created?: number; killNoted?: true }
const deadKey = (name: string, host: string | undefined) => `${host ?? ''}\n${name}`;

/** A session's tmux name that was missing from its tmux's list at the last check (the one before this). */
interface MissingPane { name: string; host?: string; id: string }
/** How a mapped tmux session looked at the last check that listed it: tmux's own id for it and when it was created. */
interface PaneSeen { id: string; created: number; tmuxId?: string }
/**
 * A session CodeWorks marked ended because its tmux session vanished, kept (kv 'vanishedPanes', for a day) so that it is
 * linked back if that same tmux session (same tmux id and created time) shows up again. (Entries saved before 2026-10-16
 * also carry the status it had then; it is no longer used.)
 */
interface VanishedPane { name: string; host?: string; id: string; created: number; tmuxId?: string; at: number }
/** How long a vanished session can still be linked back. */
const VANISHED_KEEP_MS = 24 * 3600_000;
/** Most sessions whose waiting Agent/Task calls are kept (the least recently asked go first). */
const MAX_ASKED_SESSIONS = 200;

/** A folder path as hidden folders keep it: absolute, normalised, no trailing slash ('' when it isn't absolute). */
export function normFolder(p: string | undefined): string {
  if (!p || !p.startsWith('/')) return '';
  const n = path.posix.normalize(p).replace(/\/+$/, '');
  return n || '/';
}

/** Holds live SessionViews keyed by Claude session id and the tmux ↔ Claude mapping. */
export class Sessions {
  private views = new Map<string, SessionView>();
  private tmuxMap: Record<string, string>; // tmux name → claude session id
  /** tmux name → the box it runs on, for sessions on other boxes only (kv 'tmuxHost'); a name not here is on this server. */
  private tmuxHost: Record<string, string>;
  /** Events refused because they came from another box than their session's (see ingest). */
  droppedCrossHost = 0;
  /** Each CodeWorks pane's own key on this box (services/sessionKeys.ts); routes/hooks.ts checks calls against it. */
  keys: SessionKeys;
  /**
   * tmux names starts on this box have picked and not yet mapped, with when: two starts at once never pick the same name
   * (nextName skips these), and a pane being created keeps its key through a reconcile. One a failed start left behind
   * stops counting after a minute.
   */
  private startingNames = new Map<string, number>();
  private starting(): string[] {
    const now = Date.now();
    for (const [n, at] of this.startingNames) if (now - at > 60_000) this.startingNames.delete(n);
    return [...this.startingNames.keys()];
  }
  /** Sessions being restarted or moved: the pane they ran in, until start() maps the new one (paneFor). */
  private restartingFrom = new Map<string, string>();
  private pushTimer: NodeJS.Timeout | null = null;
  /** Features' launch parts, merged (features/launch.ts); index.ts sets it. Default: no feature adds anything. */
  launchParts: (input: LaunchPartsInput) => Promise<MergedLaunch> = async () => emptyLaunch();
  /**
   * Exam mode's study start (features/exam-mode): what a start on this box becomes while an exam's read-only
   * study session is on (its service sets it, and puts this default back when it stops), or null for a start as usual.
   * A study session is still the project's own session, with fewer tools. It throws only when an exam is on and its study
   * start could not be made, and then the start is refused (fail closed), here and on another box. A start on another box
   * is refused while it says an exam is on (startOnBox, examBoxRefusal): the study launch exists here only.
   */
  studyFor: (input: { sessionId: string; cwd: string; kind: 'project' | 'folder'; account: AccountId }) => StudyLaunch | null = () => null;

  constructor(
    private store: EventStore,
    private kv: KV,
    private bus: Bus,
    private tmux: Tmux,
    private settings: SettingsStore,
    /** Where folder sessions get their own folders (config.ts FOLDER_SESSIONS_DIR; tests use a temp folder). */
    public stateBase: string = FOLDER_SESSIONS_DIR,
    private remote: SessionsRemote = {},
  ) {
    this.tmuxMap = kv.get<Record<string, string>>('tmuxMap', {});
    this.tmuxHost = kv.get<Record<string, string>>('tmuxHost', {});
    // Each pane's own key (services/sessionKeys.ts).
    this.keys = new SessionKeys(kv, path.join(DATA_DIR, 'session-keys'));
    this.names = kv.get<Record<string, string>>('sessionNames', {});
    this.starters = kv.get<Record<string, StarterRecord>>('sessionStarters', {});
    const sl = kv.get<unknown>('sleepers', {});
    this.sleepers = sl && typeof sl === 'object' && !Array.isArray(sl) ? sl as Record<string, SleepRecord> : {};
    this.interviews = kv.get<Record<string, InterviewRecord>>('interviews', {});
    loadOwnCopies(kv);
    const lf = kv.get<unknown>('launchFiles', {});
    this.launchFiles = lf && typeof lf === 'object' && !Array.isArray(lf) ? Object.fromEntries(Object.entries(lf).filter(([, f]) => typeof f === 'string')) as Record<string, string> : {};
    const hs = kv.get<unknown>('hiddenSessions', {});
    this.hiddenIds = hs && typeof hs === 'object' && !Array.isArray(hs) ? Object.fromEntries(Object.keys(hs).map((k) => [k, true as const])) : {};
    const hf = kv.get<unknown>('hiddenFolders', []);
    this.hiddenDirs = Array.isArray(hf)
      ? hf.flatMap((h: { path?: unknown; below?: unknown }) => { const p = typeof h?.path === 'string' ? normFolder(h.path) : ''; return p ? [{ path: p, below: h.below === true }] : []; })
      : [];
    for (const v of kv.get<SessionView[]>('sessionViews', [])) this.views.set(v.id, v);
    // A sleeper with no view can't be found or woken: forget it. And a view marked asleep with no record is just an ended session.
    for (const id of Object.keys(this.sleepers)) if (!this.views.has(id)) delete this.sleepers[id];
    for (const v of this.views.values()) if (v.asleep && !this.sleepers[v.id]) delete v.asleep;
    for (const d of kv.get<DeadPane[]>('deadPanes', [])) this.deadSince.set(deadKey(d.name, d.host), d);
    for (const p of kv.get<VanishedPane[]>('vanishedPanes', [])) this.vanished.set(deadKey(p.name, p.host), p);
    // The panes this box ran before keys came keep the shared key a while: the mapped ones and those that may be linked back.
    this.keys.beginCompat([...Object.keys(this.tmuxMap).filter((n) => !(n in this.tmuxHost)), ...[...this.vanished.values()].filter((p) => !p.host).map((p) => p.name)]);
  }

  /**
   * Record an event, fold it into state, and fan it out. A session belongs to one box: an event that says it comes from
   * another box than its session's (a box's hook for a this server session id, or this box's hook for a box session) is
   * dropped, counted and never applied, so no box can change what CodeWorks shows for a session that isn't its own. Its
   * returned id is then 0 (nothing was recorded). CodeWorks' own events (notes, usage, launches) name no box and are
   * stamped with their session's.
   */
  ingest(e: NewCwEvent, from?: { pane: string } | { shared: true }): CwEvent {
    const known = e.session_id ? this.views.get(e.session_id) : undefined;
    if (known && (e.host !== undefined || fromHook(e as CwEvent)) && e.host !== known.host) {
      this.droppedCrossHost++;
      if (this.remote.health) {
        const from = e.host ? `box ${e.host}` : 'this box';
        this.remote.health.lastError = { message: `Dropped a ${e.kind} event from ${from} for a session on ${known.host ? `box ${known.host}` : 'this box'}`, at: Date.now() };
      }
      return { ...e, id: 0 };
    }
    // Only a box's log copy (remote/logs.ts) hands in events that already name their box; CodeWorks' own are stamped here.
    const fromBoxLog = e.host !== undefined && !e.kind.startsWith('cw_');
    if (known?.host && e.host === undefined) e = { ...e, host: known.host };
    const saved = this.store.add(e);
    if (saved.session_id) this.followClear(saved, from);
    if (saved.session_id) {
      let v = this.views.get(saved.session_id);
      // A rules file loaded, a settings change or a watched file for a session CodeWorks doesn't know is stored and shown, but
      // never makes a session of its own (they come from a watcher of any folder, and prove nothing about a session).
      if (!v && !PASSIVE_HOOK_KINDS.has(saved.kind)) {
        v = newSession(saved.session_id, { project: saved.project, startedAt: saved.ts, name: this.names[saved.session_id], ...(saved.host ? { host: saved.host } : {}) }, saved.ts);
        this.views.set(v.id, v);
      }
      // A line from a box's log copy for a session that has ended (closed, or its pane found gone) is late: the copy runs
      // every 2 s and can still be catching up after the kill. It goes on the timeline but never brings the session back
      // to life (status, needs-you, activity, pending tools).
      const late = !!v && fromBoxLog && !v.tmux && (v.status === 'done' || v.status === 'failed');
      if (v && !late) {
        // Claude itself is running: its folder-trust question is behind it, however it was answered.
        if (provesRunning(saved)) this.trustDone(v);
        const asking = v.needs?.kind === 'elicitation';
        applyEvent(v, saved);
        // An MCP question is over: its sign-in link (a one-time one, perhaps) isn't kept in the rows any longer.
        if (asking && v.needs?.kind !== 'elicitation') { try { this.store.scrubLinks(v.id); } catch { /* the rows are pruned after 30 days anyway */ } }
        this.noteLive(v, saved);
        this.noteHelperTask(v, saved);
      }
    }
    this.bus.emitEvent(saved);
    this.schedulePush();
    return saved;
  }

  /** The main thread's effort level and, at the end of each turn, the background work still running (for restarts). */
  private noteLive(v: View, e: CwEvent) {
    if (e.agent !== 'main') return;
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const level = (p.effort as { level?: unknown } | undefined)?.level;
    if (isEffort(level)) v.effortNow = level;
    // What a turn left running is known from its Stop, so a Stop that is lost would hide it: anything this turn started in the
    // background stands in the list until a Stop says what still runs, so a helper isn't closed by mistake (backgroundWork,
    // which refuses restarts, leaves it out).
    if (e.kind === 'pre_tool_use' && startsBackground(p) && !(v.background ?? []).includes(STARTED_THIS_TURN)) v.background = [...(v.background ?? []), STARTED_THIS_TURN];
    if (e.kind === 'stop') v.background = v.background?.filter((b) => b !== STARTED_THIS_TURN);
    if (e.kind === 'stop' && Array.isArray(p.background_tasks)) {
      // Subagents are tracked live from SubagentStart/SubagentStop (v.subagents); a list from the last Stop would outlive them.
      const tasks = (p.background_tasks as Array<Record<string, unknown>>).filter((t) => t && t.type !== 'subagent')
        .map((t) => `${String(t.type || 'task')}: ${String(t.description || t.command || t.id || '').slice(0, 80)}`);
      const crons = Array.isArray(p.session_crons) ? (p.session_crons as Array<Record<string, unknown>>).map((c) => `scheduled wake-up: ${String(c.prompt || c.schedule || '').slice(0, 80)}`) : [];
      v.background = [...tasks, ...crons];
    }
    if (e.kind === 'session_end') v.background = undefined;
  }

  /**
   * Per session, Claude's Agent/Task calls whose helper hasn't started yet (kept until the turn ends, for at most
   * MAX_ASKED_SESSIONS sessions; a session's entry goes when the list forgets the session).
   */
  private askedHelpers = new Map<string, AskedHelper[]>();

  /**
   * The task each running helper was given, for the Status & helpers window: the description of the Agent/Task call that
   * started it, matched the way the To-do & plan window matches them (lib/helperRules.ts).
   */
  private noteHelperTask(v: SessionView, e: CwEvent) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    if (isHelperCall(e) && e.kind === 'pre_tool_use') {
      const q = this.askedHelpers.get(v.id) ?? [];
      q.push(askedHelper(p));
      this.askedHelpers.delete(v.id); // set again at the end: the oldest entries are the ones dropped past the cap
      this.askedHelpers.set(v.id, q.slice(-20));
      while (this.askedHelpers.size > MAX_ASKED_SESSIONS) this.askedHelpers.delete(this.askedHelpers.keys().next().value as string);
    } else if (isHelperCall(e) && (e.kind === 'post_tool_use' || e.kind === 'tool_failure')) {
      const l = launchedHelper(p);
      const q = this.askedHelpers.get(v.id);
      const k = q && l.toolUseId ? q.findIndex((x) => x.toolUseId === l.toolUseId) : -1;
      if (q && k >= 0) q.splice(k, 1); // no helper started from it
      const a = l.agentId ? v.subagents.find((x) => x.id === l.agentId) : undefined;
      if (a && !a.description && l.description) a.description = l.description;
    } else if (e.kind === 'subagent_start') {
      const from = takeAsked(this.askedHelpers.get(v.id) ?? [], typeof p.agent_type === 'string' ? p.agent_type : '');
      const a = v.subagents.find((x) => x.id === p.agent_id);
      if (a && from && !a.description) a.description = from.description;
    } else if (isTurnEnd(e) || e.kind === 'session_end' || e.kind === 'cw_session_failed') {
      this.askedHelpers.delete(v.id);
    }
  }

  /**
   * The effort level the owner just set from the window's Effort menu (`/effort` typed for him and confirmed on screen): it is
   * the level the session runs at now, so a Resume later brings it back at it even if Claude sent no event after it.
   */
  noteEffortSet(id: string, level: string) {
    const v = this.get(id) as View | undefined;
    if (!v || !isEffort(level)) return;
    v.effortNow = level;
    this.schedulePush();
  }

  /** What would stop if this session's Claude were closed now: its subagents, and background commands or scheduled wake-ups its last turn left. */
  backgroundWork(id: string): string[] {
    const v = this.get(id) as View | undefined;
    if (!v) return [];
    // Not what merely started this turn: after a lost Stop or a failed turn it stands for a while, and a restart mustn't wait on it.
    return [...new Set([...v.subagents.map((a) => `subagent: ${(a.description || a.type).slice(0, 80)}`), ...(v.background ?? []).filter((b) => b !== STARTED_THIS_TURN)])];
  }

  /**
   * /clear ends the conversation (SessionEnd reason "clear") and starts a new one (SessionStart source "clear") in the
   * same tmux pane. Hooks don't say which pane they came from, so match by folder within a few seconds, and only when
   * exactly one CodeWorks pane fits; then move the pane, worksheet and name over to the new id.
   */
  private cleared = new Map<string, { at: number; cwd: string; oldId: string; host?: string }>();
  /**
   * `from`: who sent the hook (routes/hooks.ts). A pane's key moves only its own pane; the shared key only a pane that has
   * no key of its own (one from before session keys): a process can't take over another pane with a made-up
   * "SessionStart, clear" in the seconds after that pane really cleared.
   */
  private followClear(e: CwEvent, from?: { pane: string } | { shared: true }) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    if (e.kind === 'session_end' && p.reason === 'clear') {
      const tmux = Object.keys(this.tmuxMap).find((t) => this.tmuxMap[t] === e.session_id);
      const v = this.views.get(e.session_id!);
      if (tmux && v?.cwd) this.cleared.set(tmux, { at: e.ts, cwd: v.cwd, oldId: e.session_id!, host: this.tmuxHost[tmux] });
      return;
    }
    if (e.kind !== 'session_start' || p.source !== 'clear' || this.views.has(e.session_id!)) return;
    const cwd = typeof p.cwd === 'string' ? p.cwd : '';
    // Only a pane on the box the new conversation reports from: the same folder path on two boxes is two folders.
    const mayMove = (t: string) => !from || ('pane' in from ? from.pane === t : !this.keys.has(t));
    const fits = [...this.cleared].filter(([t, c]) => Math.abs(e.ts - c.at) < 15_000 && c.cwd === cwd && c.host === e.host && mayMove(t));
    for (const [t, c] of this.cleared) if (Date.now() - c.at > 60_000) this.cleared.delete(t);
    if (fits.length !== 1) return;
    const [tmux, c] = fits[0];
    this.cleared.delete(tmux);
    this.movePane(tmux, c.oldId, e.session_id!, e.ts, c.host, e.project);
  }

  /**
   * Move a pane (tmux name, worksheet, name, interview) from the conversation it ran to the new one its Claude started
   * (/clear). The new conversation's view is made here, on the pane's box (host), carrying what the old one was launched
   * with; one already seen for that id (a box's) is given the pane and the same details.
   */
  private movePane(tmux: string, oldId: string, newId: string, ts: number, host: string | undefined, project: string) {
    const old = this.views.get(oldId);
    const v = this.views.get(newId) ?? newSession(newId, { project, startedAt: ts, name: this.names[oldId], ...(host ? { host } : {}) }, ts);
    if (old) {
      // The same process carries on: how it was launched, its effort and its background work stay with it.
      const o = old as View;
      Object.assign(v, { tmux, cwd: old.cwd, project: old.project, model: old.model, permissionMode: old.permissionMode, source: old.source, taskFile: old.taskFile, bypassAvailable: old.bypassAvailable, effortAtStart: old.effortAtStart, interview: old.interview, launch: o.launch, effortNow: o.effortNow, background: o.background, account: old.account });
      old.tmux = undefined;
    }
    if (this.names[oldId]) this.setName(newId, this.names[oldId]);
    // /clear is the same pane carrying on: a helper stays a helper, a new conversation hasn't reported anything yet, and the
    // helpers this session opened still know it.
    let moved = false;
    if (Object.hasOwn(this.starters, oldId)) {
      const was = this.starters[oldId];
      this.starters[newId] = { ...was, at: ts, pastIds: [...(was.pastIds ?? []), oldId].slice(-20) };
      delete this.starters[oldId];
      moved = true;
    }
    for (const r of Object.values(this.starters)) if (r.byId === oldId) { r.byId = newId; moved = true; }
    if (moved) this.saveStarters();
    // /clear is the same pane carrying on: a session the owner hid stays hidden under its new id.
    if (this.hiddenIds[oldId] && !this.hiddenIds[newId]) {
      this.hiddenIds[newId] = true;
      this.kv.set('hiddenSessions', this.hiddenIds);
    }
    const iv = this.interviews[oldId];
    if (iv) this.saveInterview(newId, { ...iv, prev: [...(iv.prev ?? []), oldId], at: Date.now() });
    this.views.set(v.id, v);
    this.tmuxMap[tmux] = newId;
    this.kv.set('tmuxMap', this.tmuxMap);
    this.bus.emit('broadcast', { t: 'rebind', from: oldId, to: newId, tmux });
  }

  /** Sessions whose codeworks-bridge mod reported usage recently: the transcript tailer stays quiet for them. */
  private modUsageAt = new Map<string, number>();
  noteModUsage(id: string, now = Date.now()) { this.modUsageAt.set(id, now); }
  modReportsUsage(id: string, now = Date.now()): boolean { return now - (this.modUsageAt.get(id) ?? 0) < 10 * 60_000; }

  /** Interviews by session id (services/interview.ts), kept across restarts and resumes. */
  private interviews: Record<string, InterviewRecord> = {};
  private startingSpecs = new Set<string>();
  interviewOf(id: string): InterviewRecord | undefined { return this.interviews[id]; }
  /** Change in the Interview window: remember the new answer for that question. */
  setInterviewChange(id: string, questionId: string, answer: string) {
    const r = this.interviews[id];
    if (!r) return;
    r.changes = { ...r.changes, [questionId]: answer.slice(0, 2000) };
    this.kv.set('interviews', this.interviews);
  }
  private saveInterview(id: string, r: InterviewRecord | undefined) {
    if (r) this.interviews[id] = r; else delete this.interviews[id];
    const ids = Object.keys(this.interviews);
    if (ids.length > MAX_INTERVIEWS) for (const old of ids.sort((a, b) => this.interviews[a].at - this.interviews[b].at).slice(0, ids.length - MAX_INTERVIEWS)) delete this.interviews[old];
    this.kv.set('interviews', this.interviews);
  }

  /** The owner's own names for sessions (worksheet tab names), kept across restarts. */
  private names: Record<string, string> = {};
  setName(id: string, name: string) {
    const clean = name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    if (clean) this.names[id] = clean; else delete this.names[id];
    this.kv.set('sessionNames', this.names);
    const v = this.views.get(id);
    if (v) { v.name = clean || undefined; this.schedulePush(); }
  }
  nameOf(id: string): string | undefined { return Object.hasOwn(this.names, id) ? this.names[id] : undefined; } // an id comes from a folder name too: "constructor" is no name

  /** Handoff in one flow (routes/handoffs.ts): what was asked of this session, and how far it got. */
  setHandoff(id: string, h: SessionView['handoff']) {
    const v = this.views.get(id) ?? this.views.get(this.tmuxMap[id] ?? '');
    if (!v) return;
    if (h) v.handoff = h; else delete v.handoff;
    this.schedulePush();
  }

  /**
   * Sessions and folders the owner hid from CodeWorks' lists, tabs and alerts (kv 'hiddenSessions', 'hiddenFolders').
   * Hiding only changes what is shown: it never stops, kills or touches a session. A folder entry with below=false hides
   * that folder exactly; with below=true it also hides every folder under it.
   */
  private hiddenIds: Record<string, true>;
  private hiddenDirs: Array<{ path: string; below: boolean }>;

  /** Sessions Claude sessions opened (StarterRecord), by session id. */
  private starters: Record<string, StarterRecord> = {};
  /** Sessions put to sleep (features/sleep/), by session id; kept in CodeWorks' own database so a restart doesn't lose them. */
  private sleepers: Record<string, SleepRecord> = {};
  private saveStarters() {
    const ids = Object.keys(this.starters);
    if (ids.length > MAX_STARTERS) for (const old of ids.sort((a, b) => this.starters[a].at - this.starters[b].at).slice(0, ids.length - MAX_STARTERS)) delete this.starters[old];
    this.kv.set('sessionStarters', this.starters);
  }
  /** What is recorded about who opened this session, or undefined (a session of the owner's). */
  starterOf(id: string): StarterRecord | undefined {
    const sid = this.views.has(id) ? id : (this.tmuxMap[id] ?? id);
    return Object.hasOwn(this.starters, sid) ? this.starters[sid] : undefined;
  }
  /** A start's say on who the session belongs to. A restart or move is the same session, so it changes nothing. */
  private noteStarter(id: string, o: StartOptions) {
    if (this.restarting.has(id)) return;
    const rec = this.starterOf(id);
    if (o.resume) {
      if (!rec) return;
      // Reopened: it has to finish a turn again before it counts as done, and the owner reopening it makes it his.
      delete rec.closedAt; delete rec.was;
      rec.at = Date.now();
      if (!o.starter && !rec.kept) rec.kept = { at: Date.now(), why: 'reopened' };
      this.saveStarters();
      return;
    }
    if (o.starter) { const now = Date.now(); this.starters[id] = { by: o.starter.tmux, byId: o.starter.id, at: now, born: now }; this.saveStarters(); }
    else if (o.repeat) { const now = Date.now(); this.starters[id] = { by: `repeat ${o.repeat.name}`, byId: `repeat:${o.repeat.id}`, at: now, born: now, repeat: o.repeat }; this.saveStarters(); }
  }
  /** The owner took this helper on (`id`: a session id or tmux name), so it is his from now on. Does nothing for any other session. */
  keepHelper(id: string, why: KeptWhy) {
    const rec = this.starterOf(id);
    if (!rec || rec.kept) return;
    rec.kept = { at: Date.now(), why };
    this.saveStarters();
    this.schedulePush();
  }
  /** Every helper running in a pane now, with its record. */
  runningHelpers(): Array<{ v: SessionView; rec: StarterRecord }> {
    return [...this.views.values()].flatMap((v) => {
      const rec = this.starterOf(v.id);
      return rec && v.tmux && v.status !== 'done' && this.tmuxMap[v.tmux] === v.id ? [{ v: this.get(v.id)!, rec }] : [];
    });
  }
  /** Close a finished helper (services/helperEnd.ts): as the End button closes a session, and it says so on its timeline. */
  async closeHelper(tmuxName: string, activity: string): Promise<void> {
    const id = this.tmuxMap[tmuxName];
    const rec = this.starterOf(id ?? '');
    const v = this.views.get(id ?? '');
    if (!id || !rec || !v) return;
    await this.kill(tmuxName, activity);
    rec.closedAt = Date.now();
    rec.was = tmuxName;
    this.saveStarters();
    this.ingest({ ts: Date.now(), session_id: id, project: v.project, agent: 'main', kind: 'cw_helper_closed', summary: activity, payload: { tmux: tmuxName, by: rec.by } });
  }
  /** Set or clear a session view's helper mark from its record (left out for a session of the owner's). */
  private markHelper(v: SessionView): SessionView {
    const mark = this.helperMark(v.id);
    if (mark) v.helper = mark; else delete v.helper;
    return v;
  }
  /** What a session's lists say about who opened it (SessionView.helper), or undefined for a session of the owner's. */
  helperMark(id: string): SessionView['helper'] {
    const rec = this.starterOf(id);
    // The starter by its id: a restart or a move gives it a new tmux name.
    return rec && { of: this.views.get(rec.byId)?.tmux ?? rec.by, ...(rec.kept ? { kept: true as const } : {}), ...(rec.closedAt ? { closedAt: rec.closedAt, was: rec.was } : {}) };
  }
  /** The running panes on this box, for finding which of them made a request (callerProcess.ts callingPaneOf). */
  panesToSearch(): PaneToSearch[] {
    return Object.entries(this.tmuxMap).filter(([name]) => !(name in this.tmuxHost)).flatMap(([tmux, id]) => {
      const v = this.views.get(id);
      return v && v.tmux === tmux && v.status !== 'done' ? [{ tmux, id, pid: () => this.panePidOf(v) }] : [];
    });
  }

  /** Set or clear a session view's hidden mark (left out entirely when it isn't hidden), like markTest does for tests. */
  private markHidden(v: SessionView): SessionView {
    if (this.isHidden(v)) v.hidden = true; else delete v.hidden;
    return v;
  }

  /** The folder a session counts as being in: the one CodeWorks started it in, else where Claude is now. */
  private folderOfView(v: SessionView): string {
    return (v as View).launch?.cwd || v.cwd || '';
  }

  /** Whether a folder is covered by a hidden-folder entry. */
  isFolderHidden(folder: string | undefined): boolean {
    const f = normFolder(folder);
    if (!f) return false;
    return this.hiddenDirs.some((h) => f === h.path || (h.below && f.startsWith(h.path + '/')));
  }

  /** Whether this session is hidden: its id is, or its folder is covered by a hidden-folder entry. */
  isHidden(v: SessionView): boolean {
    // A box's folder of the same name is another project there, so a hidden folder only covers this server's own sessions.
    return !!this.hiddenIds[v.id] || (!v.host && this.isFolderHidden(this.folderOfView(v)));
  }

  /**
   * Whether a past session (a history row: its id and folder) is hidden. `onBox` says (only asked when a hidden folder
   * matches) whether the row ran on another box: like isHidden, a hidden folder never covers a box's folder of the same name.
   */
  isHiddenRow(id: string, cwd: string | undefined, onBox?: () => unknown): boolean {
    if (this.hiddenIds[id]) return true;
    return this.isFolderHidden(cwd) && !(onBox && onBox());
  }

  setHidden(id: string, hidden: boolean) {
    if (hidden) this.hiddenIds[id] = true; else delete this.hiddenIds[id];
    this.kv.set('hiddenSessions', this.hiddenIds);
    this.schedulePush();
  }

  hiddenSessionIds(): string[] { return Object.keys(this.hiddenIds); }

  hiddenFolders(): Array<{ path: string; below: boolean }> { return this.hiddenDirs.map((h) => ({ ...h })); }

  /** Hide or show a folder (path absolute). A folder has one entry: hiding it again with the other below setting replaces it, and showing it removes it. */
  setFolderHidden(folder: string, below: boolean, hidden: boolean) {
    const p = normFolder(folder);
    if (!p) return;
    this.hiddenDirs = this.hiddenDirs.filter((h) => h.path !== p);
    if (hidden) this.hiddenDirs.push({ path: p, below });
    this.kv.set('hiddenFolders', this.hiddenDirs);
    this.schedulePush();
  }

  /** Show everything again (hidden sessions and hidden folders). */
  clearHidden() {
    this.hiddenIds = {};
    this.hiddenDirs = [];
    this.kv.set('hiddenSessions', this.hiddenIds);
    this.kv.set('hiddenFolders', this.hiddenDirs);
    this.schedulePush();
  }

  /** Every session, newest first, each with its test mark and hidden mark brought up to date (lib/testRuns.ts, hiding). */
  list(): SessionView[] {
    return [...this.views.values()].map((v) => this.markCopy(this.markHelper(this.markHidden(markTest(v))))).sort((a, b) => b.lastEventAt - a.lastEventAt);
  }

  get(id: string): SessionView | undefined {
    const v = this.views.get(id) ?? this.views.get(this.tmuxMap[id] ?? '');
    return v && this.markCopy(this.markHelper(this.markHidden(markTest(v))));
  }

  /**
   * Its own copy (features/own-copies/copies.ts), from the folder CodeWorks started it in: set while that folder is a recorded copy,
   * left out otherwise (a copy removed since, or a session in the project itself). Sessions on other boxes have none.
   */
  private markCopy(v: SessionView): SessionView {
    const c = v.host ? null : ownCopyAt(this.folderOfView(v));
    if (c) v.ownCopy = { name: c.name, path: c.path, project: c.project, branch: c.branch, base: c.base }; else delete v.ownCopy;
    return v;
  }

  claudeIdFor(tmuxName: string): string | undefined {
    return this.tmuxMap[tmuxName];
  }

  /**
   * The pane a session runs in now, for checking a caller's key against the session it names (routes/hooks.ts): `id` as
   * get() takes it (a session id, or a tmux name), and the tmux name mapped to that session, or undefined when no pane
   * runs it. `box` says the pane is on another box.
   */
  /**
   * True when the session `id` (a session id or a tmux name) is one CodeWorks knows in another project than the
   * conversation pane `pane` runs now (routes/hooks.ts claimRefusal: a pane's key never speaks for it).
   */
  /** The project of the conversation this pane runs now, or undefined when it runs none CodeWorks knows. */
  projectOfPane(pane: string): string | undefined {
    return this.views.get(this.tmuxMap[pane] ?? '')?.project;
  }

  startedHere(id: string): boolean {
    return this.views.get(this.views.has(id) ? id : (this.tmuxMap[id] ?? id))?.source === 'codeworks';
  }

  otherProject(pane: string, id: string): boolean {
    const mine = this.views.get(this.tmuxMap[pane] ?? '');
    const v = this.views.get(this.views.has(id) ? id : (this.tmuxMap[id] ?? id));
    return !!(mine?.project && v?.project && mine.project !== v.project);
  }

  paneFor(id: string): { name: string; box: boolean } | undefined {
    if (!id) return undefined;
    const sid = this.views.has(id) ? id : (this.tmuxMap[id] ?? id);
    const name = Object.keys(this.tmuxMap).find((t) => this.tmuxMap[t] === sid);
    if (name) return { name, box: name in this.tmuxHost };
    // A restart or move between closing the old pane and mapping the new one: still that pane's session, nobody else's.
    const from = this.restartingFrom.get(sid);
    return from ? { name: from, box: false } : undefined;
  }

  /** Validate that `dir` is (inside) a configured project root and exists. Returns its realpath. */
  resolveProjectDir(dir: string): string {
    const real = fs.realpathSync(dir);
    // An own copy (features/own-copies): CodeWorks' own folder outside every project, accepted only for a copy it recorded
    // (its folder or inside it), whose project itself passes this check; nothing else there. No credentials or settings
    // folder inside the copy either.
    const copy = ownCopyAt(real);
    if (copy) {
      const base = copiesRoot() ?? path.resolve(COPIES_DIR);
      if (!copy.path.startsWith(base + path.sep)) throw new Error('Folder is not inside a configured project root');
      this.resolveProjectDir(copy.project);
      let copyReal = '';
      try { copyReal = fs.realpathSync(copy.path); } catch { /* gone */ }
      if (copyReal !== copy.path) throw new Error("That own copy's folder isn't the one CodeWorks made");
      // Still a checkout of its project's repository: its .git is a file naming a folder inside the project's .git (read,
      // not asked of git, since every file route passes here). The own-copies routes ask git itself (copies.ts verified).
      if (!checkoutOf(copy.path, copy.project)) throw new Error("That own copy's folder is no longer a checkout of its project");
      if (SENSITIVE_SEGMENT.test(real.slice(copy.path.length))) throw new Error('That folder holds credentials or configuration and is not available here');
      if (!fs.statSync(real).isDirectory()) throw new Error('Not a directory');
      return real;
    }
    const roots = this.settings.get().projectRoots.filter((r) => isAllowedRoot(r) && fs.existsSync(r)).map((r) => fs.realpathSync(r));
    if (!roots.some((r) => real === r || real.startsWith(r + path.sep))) throw new Error('Folder is not inside a configured project root');
    if (SENSITIVE_SEGMENT.test(real)) throw new Error('That folder holds credentials or configuration and is not available here');
    if (!fs.statSync(real).isDirectory()) throw new Error('Not a directory');
    return real;
  }

  /**
   * A folder inside a project that a session may start in: resolveProjectDir, and never a folder the folder browser
   * locks (<project>/.git, .android and the other login and key folders: lib/folderSafety.ts lockedWhy). Returns its
   * real path. resolveProjectDir itself, which gates every file route, stays as it is.
   */
  private projectStartDir(dir: string, probe = new FolderProbe()): string {
    const real = this.resolveProjectDir(dir);
    const locked = probe.lockedWhy(real);
    if (locked) throw httpError(400, lockedSentence(locked));
    // In an own copy, the same folder of the project is checked too (its .git, its key folders), and the project itself.
    const copy = ownCopyAt(real);
    if (copy) {
      for (const p of [copy.project, path.join(copy.project, path.relative(copy.path, real))]) {
        const why = probe.lockedWhy(p) ?? probe.skippedWhy(p);
        if (why) throw httpError(400, lockedSentence(why));
      }
      const skipped = probe.skippedWhy(real);
      if (skipped) throw httpError(400, lockedSentence(skipped));
    }
    return real;
  }

  /**
   * Where a session would start: the folder's real path, and whether it is inside a project folder ('project', an
   * ordinary project session) or not ('folder'). Throws in plain words: 400 for a path that can't be used, 404 for a
   * folder that is gone.
   */
  folderOf(dir: unknown): SessionFolder {
    const bad = pathProblem(dir);
    if (bad) throw httpError(400, bad);
    let real: string;
    try { real = fs.realpathSync(dir as string); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw httpError(404, 'That folder no longer exists');
      if (code === 'ENOTDIR') throw httpError(400, 'That is a file, not a folder');
      if (code === 'EACCES') throw httpError(400, "CodeWorks can't open that folder");
      throw httpError(400, `CodeWorks can't use that folder (${code ?? (e as Error).message})`);
    }
    // Where a link leads gets the same check as the path typed: Claude Code prints the real path in its questions.
    const badReal = pathProblem(real);
    if (badReal) throw httpError(400, badReal);
    // An own copy belongs to its project (it is outside every project root): a project session there.
    const copy = ownCopyAt(real);
    const project = projectFolderOf(copy ? copy.project : real, scanRootsOf(this.settings.get())) ?? undefined;
    return project ? { real, kind: 'project', project } : { real, kind: 'folder' };
  }

  /**
   * Why a session can't start in this folder (null: it can), as start() decides: a folder inside a project must pass
   * projectStartDir, any other folder pickWhy (lib/folderSafety.ts).
   */
  startWhy(f: SessionFolder, probe = new FolderProbe()): string | null {
    if (f.kind === 'folder') return probe.pickWhy(f.real);
    try { this.projectStartDir(f.real, probe); return null; } catch (e) { return (e as Error).message; }
  }

  /**
   * Everything start() checks about the folder before anything is made or launched, in one place, so the check
   * Restart with Bypass runs before it closes the pane is exactly start()'s. Throws in plain words (400, 404 when the
   * folder is gone). asFolder: a restart of a folder session, which stays one even if a project now holds its folder.
   */
  private startCheck(project: unknown, o: { allowFolder?: boolean; asFolder?: boolean; interview?: boolean }): { kind: 'project' | 'folder'; cwd: string } {
    const at = this.folderOf(project);
    const kind = o.asFolder ? 'folder' : at.kind;
    if (kind === 'project') return { kind, cwd: this.projectStartDir(at.real) };
    if (!o.allowFolder || o.interview) throw httpError(400, o.interview ? 'Interviews start in a project folder.' : 'That folder is not inside a project.');
    const why = new FolderProbe().pickWhy(at.real);
    if (why) throw httpError(400, why);
    return { kind, cwd: at.real };
  }

  /**
   * A folder session's own folder, <stateBase>/<first 8 of its session id>, with uploads/ in it: made 0700, no part of
   * it a link, and never inside CodeWorks' or Claude Code's own data (checked before anything is made, and again on
   * what was made). Returns its path.
   */
  stateDirFor(dir: string): string {
    const d = path.resolve(dir);
    if (path.dirname(d) !== path.resolve(this.stateBase) || !/^[0-9a-f]{8}$/i.test(path.basename(d))) throw httpError(400, "That isn't a folder session's own folder.");
    const insideOwn = (p: string) => {
      for (const own of [DATA_DIR, CLAUDE_DIR, SECOND.dir]) {
        let r: string;
        try { r = fs.realpathSync(own); } catch { r = path.resolve(own); }
        for (const o of new Set([r, path.resolve(own)])) if (p === o || p.startsWith(o + path.sep)) return own;
      }
      return null;
    };
    // makePrivateDir refuses a link at every level, so what it makes is where `d` says: checking `d` first is enough.
    const before = insideOwn(d);
    if (before) throw httpError(400, `A folder session's own folder can't be inside ${before}.`);
    makePrivateDir(d);
    const after = insideOwn(fs.realpathSync(d));
    if (after) throw httpError(400, `A folder session's own folder can't be inside ${after}.`);
    makePrivateDir(path.join(d, 'uploads'));
    return d;
  }

  /** Folders sessions were started in, newest first (New session's Folder box, the folder browser's Recent). */
  recentFolders(): RecentFolder[] {
    return this.kv.get<RecentFolder[]>('recentFolders', []).filter((r) => r && typeof r.path === 'string' && typeof r.at === 'number');
  }
  /**
   * Remember a start in `real` (its real path; root: it is a project folder itself), newest first and once per folder.
   * Folders that no longer exist are dropped, so they never take a place from real ones. Up to MAX_RECENT_FOLDERS
   * other folders are kept, and as many project folders besides.
   */
  private noteRecent(real: string, root: boolean) {
    const probe = new FolderProbe();
    // Where a recorded folder leads now (walked: nothing in a network or add-on drive is touched); null when it's gone.
    const now = (p: string) => { const w = probe.walk(p); return w.skipped ? p : w.error || w.rest.length ? null : w.real; };
    const seen = new Set([real]);
    const list: RecentFolder[] = [{ path: real, at: Date.now(), ...(root ? { root: true as const } : {}) }];
    for (const r of this.recentFolders()) {
      const where = pathProblem(r.path) ? null : now(r.path);
      if (where === null || seen.has(where) || seen.has(r.path)) continue;
      seen.add(where);
      list.push(r);
    }
    let folders = 0, roots = 0;
    this.kv.set('recentFolders', list.filter((r) => (r.root ? ++roots : ++folders) <= MAX_RECENT_FOLDERS));
  }

  /** Where the copies of the boxes' logs are (undefined: STATE_DIR/remote, as remote/logs.ts writes them; tests move it). */
  remoteLogsDir: string | undefined = undefined;

  /** The box a conversation belongs to (its view's, else a box's log copy holding it), or undefined for this server's. */
  boxOfConversation(id: string): string | undefined {
    return boxOfSession({ remoteLogsDir: this.remoteLogsDir, sessions: { get: (x) => this.views.get(x) } }, id);
  }

  /**
   * A resume is refused (409) while the conversation already runs in a CodeWorks pane, on any box: a second Claude on the
   * same log would fight the first. Only a conversation that is really live counts: its view has a pane, it hasn't ended,
   * and that pane is still mapped to it. After /exit the pane keeps its name until reconcile's next pass (up to 10 s), and
   * a Resume then starts it again in a new pane; reconcile removes the old one without touching the new.
   */
  private refuseRunning(id: string) {
    const known = this.views.get(id);
    if (known?.tmux && known.status !== 'done' && this.tmuxMap[known.tmux] === id) throw httpError(409, `That conversation is already running in CodeWorks (${known.host ? `on ${known.host}` : `on ${boxName()}`}, ${known.tmux}); nothing was started.`);
  }

  /** Whether claude2 exists on this box, and an account's login state (services/accounts.ts; tests replace them). */
  hasSecondAccount: () => boolean = () => accounts().length > 1;
  accountLogin: (id: AccountId) => Promise<LoginState> = (id) => loginState(id);
  /** The same, asked afresh (skips the one-minute cache, which then holds the new answer). */
  accountRefresh: (id: AccountId) => Promise<LoginState> = (id) => loginState(id, true);
  /** The account a start that names none runs on (Settings › Claude accounts › default; index.ts wires it). */
  preferredAccount: () => Promise<AccountId> = async () => '1';
  /**
   * The `claude --version` answer CodeWorks knows for a box, if any (a coordinator session there needs Claude Code
   * COORDINATOR_MIN_CLAUDE or later): what the last Prepare box found (index.ts wires it). Without one, the box's Claude
   * reports any error in its own pane.
   */
  boxClaudeVersion: (box: Box) => string | undefined = () => undefined;

  /**
   * The account a start on this box runs on: the one asked for, else (a resume) the one the conversation last ran on in
   * CodeWorks, else the default the owner picked in Settings (`preferredAccount`; a resume or restart of a conversation CodeWorks
   * doesn't know stays on Main, it never moves by itself). claude2 is refused before anything starts when it doesn't exist or isn't signed in (a signed-out
   * Claude would only show its login screen in the pane).
   */
  private async accountFor(o: StartOptions): Promise<AccountId> {
    if (o.account !== undefined && !isAccountId(o.account)) throw httpError(400, 'That is not one of the Claude accounts (1 or 2).');
    const known = o.resume ? (this.views.get(o.resume) as View | undefined) : undefined;
    const account: AccountId = o.account ?? known?.launch?.account ?? known?.account ?? (o.resume || o.sessionId ? '1' : await this.preferredAccount());
    if (account === '2') {
      if (!this.hasSecondAccount()) throw httpError(400, "There is no second Claude account on this box (~/.claude2 doesn't exist); nothing was started.");
      // A relaunch (Restart with Bypass, a move) checked the login before it closed the pane: asking again now could only
      // strand the session (a slow or failed answer after the pane is gone).
      const sid = o.resume ?? o.sessionId;
      if (sid && this.restarting.has(sid)) return account;
      if (o.signin) return account; // signing in is what this start is for
      if (!(await this.accountLogin('2')).loggedIn) throw httpError(409, `${accountById('2').name} isn't signed in, so nothing was started. Sign it in first (run claude2 in a terminal and type /login).`);
    }
    return account;
  }

  /**
   * Whether a start is a coordinator session (services/coordinator.ts): as asked, else (a resume) what the conversation
   * was last launched with in CodeWorks, the way its account is kept. Claude Code keeps the agent choice across --resume
   * only while the agent is still defined, so a resume of a coordinator session must pass the flags again.
   */
  private coordinatorFor(o: StartOptions, onBox = false): boolean {
    if (o.coordinator !== undefined) return o.coordinator === true;
    if (!o.resume) return false;
    const v = this.views.get(o.resume) as View | undefined;
    const rec = v?.launch?.coordinator;
    if (typeof rec === 'boolean') return rec;
    // The lasting record outlives the view (ended views go after a day): what it was last launched as in CodeWorks.
    const kept = this.coordinatorKinds()[o.resume];
    if (typeof kept === 'boolean') return kept;
    // No record either way (a conversation from before 2026-11-22, or one CodeWorks never launched): Settings' default, when
    // the window asked for it, never for a helper a Claude session opened, a session on another box, or the second account
    // (claude2's background coders must never become coordinators: one coordinator for CodeWorks).
    if (!o.coordinatorDefault || onBox || v?.helper || v?.host || Object.hasOwn(this.starters, o.resume)) return false;
    if ((o.account ?? v?.launch?.account ?? v?.account) === '2') return false;
    return this.settings.get().coordinator === true;
  }

  /** What each conversation was last launched as (true: a coordinator session), kept in kv so it outlives the view. */
  private coordinatorKinds(): Record<string, boolean> {
    const k = this.kv.get<Record<string, unknown> | null>(KV_COORDINATOR_KINDS, null);
    const out: Record<string, boolean> = {};
    if (k && typeof k === 'object') for (const [id, b] of Object.entries(k)) if (typeof b === 'boolean') out[id] = b;
    return out;
  }

  /** Record what a conversation is launched as (newest last; at most MAX_COORDINATOR_KINDS kept). */
  private noteCoordinatorKind(id: string, coordinator: boolean) {
    const k = this.coordinatorKinds();
    delete k[id];
    k[id] = coordinator;
    const ids = Object.keys(k);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_COORDINATOR_KINDS))) delete k[old];
    this.kv.set(KV_COORDINATOR_KINDS, k);
  }


  async start(o: StartOptions): Promise<{ tmux: string; sessionId: string }> {
    // The name a start holds (startingNames) is let go when it ends, started or not: by then it is mapped, or free again.
    const held: string[] = [];
    // What a start that fails must take back (the merged settings file it wrote).
    const undo: Array<() => void> = [];
    try { return await this.startHere(o, held, undo); } catch (e) {
      for (const u of undo) { try { u(); } catch { /* best effort */ } }
      throw e;
    } finally { for (const n of held) this.startingNames.delete(n); }
  }

  private async startHere(o: StartOptions, held: string[], undo: Array<() => void> = []): Promise<{ tmux: string; sessionId: string }> {
    if (o.box !== undefined) return await this.startOnBox(o);
    if (o.resume !== undefined && /^[0-9a-f-]{36}$/i.test(o.resume)) {
      this.refuseRunning(o.resume);
      // A box's conversation (History of a past box session) resumes on its box, never here: its log, folder and files
      // are on the box, and the same path on this server is another folder (or nothing).
      const box = this.boxOfConversation(o.resume);
      if (box) throw httpError(409, `That conversation ran on ${box}, so it can't be continued on ${boxName()}; start it on ${box} instead (New session, box ${box}). Nothing was started.`);
    }
    const askedCoordinator = this.coordinatorFor(o);
    const { kind, cwd } = this.startCheck(o.project, { allowFolder: o.allowFolder, asFolder: !!o.stateDir, interview: !!o.interview });
    const roots = scanRootsOf(this.settings.get());
    const project = projectOf(cwd, roots);
    // An own copy (features/own-copies/copies.ts): the one just made for this start, or the recorded copy a resume or restart
    // starts in. Its session is told where it is and that its work stays on the copy's branch.
    const copyRec = kind === 'project' ? (o.ownCopy ?? ownCopyAt(cwd)) : null;
    const ownCopy = copyRec ? { name: copyRec.name, path: copyRec.path, project: copyRec.project, branch: copyRec.branch, base: copyRec.base } : undefined;
    let mode = o.permissionMode && (PERMISSION_MODES as readonly string[]).includes(o.permissionMode) ? o.permissionMode : 'manual';
    let sessionId: string;
    if (o.resume) {
      if (!/^[0-9a-f-]{36}$/i.test(o.resume)) throw new Error('Invalid session id');
      sessionId = o.resume;
    } else {
      if (o.sessionId !== undefined && !/^[0-9a-f-]{36}$/i.test(o.sessionId)) throw new Error('Invalid session id');
      sessionId = o.sessionId ?? crypto.randomUUID();
    }
    // A folder session's checklist and uploads live in its own folder, never in the folder it works in.
    const stateDir = kind === 'folder' ? this.stateDirFor(o.stateDir ?? path.join(this.stateBase, sessionId.slice(0, 8))) : undefined;
    const account = await this.accountFor(o);
    // Exam mode's read-only study session: --restricted with a short tool list. --restricted reads only --settings (and
    // managed settings), so the hook block goes into this launch's settings file, or CodeWorks would not hear the session.
    // Fail closed: studyFor throws only when an exam is on and its study start could not be made (study.ts studyStart),
    // and then nothing starts, rather than a session with every tool during the exam.
    let study: StudyLaunch | null;
    try { study = this.studyFor({ sessionId, cwd, kind, account }); } catch (e) { throw httpError(503, studyFailedRefusal(e)); }
    // A study session is never a coordinator (its agents would carry the tools it is kept from).
    const coordinator = !study && askedCoordinator;
    // A coordinator session runs on Opus whatever was asked for: its agents are Opus, and the model shown agrees.
    const model = coordinator ? 'opus' : o.model && (MODELS as readonly string[]).includes(o.model) ? o.model : 'opus';
    // Feature launch parts (features/launch.ts): every on feature's part, merged. A restart hands each part what it
    // carried at the last launch. Nothing here ever stops the start: a failure starts the session without them.
    const restarting = this.restarting.has(sessionId);
    const partsProject = kind === 'project' ? projectFolderOf(cwd, roots)?.path ?? null : null;
    const saved = restarting ? (this.views.get(sessionId) as View | undefined)?.launch?.parts ?? {} : {};
    const partsIn: Record<string, { options?: unknown; carry?: unknown }> = {};
    for (const id of new Set([...Object.keys(o.parts ?? {}), ...Object.keys(saved)])) {
      const options = o.parts && Object.hasOwn(o.parts, id) ? o.parts[id] : undefined;
      const carry = Object.hasOwn(saved, id) ? saved[id]?.carry : undefined;
      partsIn[id] = { ...(options !== undefined ? { options } : {}), ...(carry !== undefined ? { carry } : {}) };
    }
    let fx: MergedLaunch;
    const fileTag = this.launchFileTag(sessionId);
    try {
      fx = await this.launchParts({ sessionId, cwd, project: partsProject, kind, account, resume: !!o.resume, restart: restarting, coordinator, parts: partsIn, ...(fileTag ? { fileTag } : {}) });
    } catch (e) {
      fx = { ...emptyLaunch(), skipped: [{ id: 'all', why: `feature launch parts failed: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200)}` }] };
    }
    if (fx.settingsFile) { const f = fx.settingsFile; undo.push(() => removeLaunchSettings(f, this.launchDir)); }
    // A study session takes no feature environment or extra folders either (they could widen what it may reach).
    if (study) fx = { ...fx, env: {}, addDirs: [] };
    // The study session's shell guard (StudyLaunch.shellGuard), given to Claude Code as CLAUDE_CODE_SHELL_PREFIX and as
    // its prompt editor (studyGuardEnv).
    let studyGuard: string | null = null;
    // The settings file the study session's guard sits beside: recorded for the pane (noteLaunchFile) even when the
    // settings themselves could not be written, so the sweep never takes the guard away mid-session.
    let studyFile: string | null = null;
    if (study) {
      // --restricted refuses Bypass, so a study session never starts in it nor offers it.
      if (mode === 'bypassPermissions') mode = 'manual';
      // What of the account's own hooks could not come along (studyHooks): said, never quiet.
      for (const why of study.skipped ?? []) fx = { ...fx, skipped: [...fx.skipped, { id: 'exam-mode', why }] };
      let settings: Record<string, unknown> = { hooks: study.hooks };
      let file = fx.settingsFile ?? '';
      try {
        file ||= launchSettingsFile(fileTag ? `${sessionId}-${fileTag}` : sessionId, this.launchDir);
        let base: Record<string, unknown> = {};
        if (fx.settingsFile) { try { const j = JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')) as unknown; if (j && typeof j === 'object' && !Array.isArray(j)) base = j as Record<string, unknown>; } catch { /* written fresh */ } }
        // Nothing from a feature's settings that lets it reach further: no allow rules (a feature's folders to read) and
        // no extra folders. Its deny rules stay.
        const perms = base.permissions && typeof base.permissions === 'object' && !Array.isArray(base.permissions) ? { ...(base.permissions as Record<string, unknown>) } : undefined;
        if (perms) { delete perms.allow; delete perms.additionalDirectories; }
        settings = { ...base, ...(perms ? { permissions: perms } : {}), hooks: study.hooks };
        writeLaunchSettings(file, settings);
        if (!fx.settingsFile) undo.push(() => removeLaunchSettings(file, this.launchDir));
        fx = { ...fx, settingsFile: file };
      } catch (e) {
        fx = { ...fx, skipped: [...fx.skipped, { id: 'exam-mode', why: `the hook block for the study session could not be written, so CodeWorks may not hear it: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160)}` }] };
      }
      // Beside the settings file, and removed with it (launchFiles.ts). It allows exactly the settings Claude was given.
      // Fail closed: without its guard a study session would run the person's own ! shell commands, so nothing starts.
      try {
        const guard = launchGuardFile(file);
        if (fx.settingsFile !== file) undo.push(() => removeLaunchSettings(file, this.launchDir));
        writeLaunchScript(guard, study.shellGuard(fx.settingsFile === file ? settings : {}));
        studyGuard = guard;
        studyFile = file;
      } catch (e) {
        throw httpError(503, `An exam is on, and the read-only study session's shell guard could not be written (${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160)}), so nothing was started.`);
      }
    }
    // Picked and held in the same step, so a start running alongside picks another name.
    let name = await this.nextName(project);
    for (let i = 0; i < 5 && this.starting().includes(name); i++) name = await this.nextName(project);
    if (this.starting().includes(name)) throw httpError(409, 'Other sessions are starting in this project right now; nothing was started. Try again.');
    this.startingNames.set(name, Date.now());
    held.push(name);
    // Main runs without CLAUDE_CONFIG_DIR: when CodeWorks itself was started with one (a test copy run from a claude2
    // session), `env -u` drops it, as tmux's -e can only add variables.
    const argv = account !== '2' && process.env.CLAUDE_CONFIG_DIR !== undefined ? ['env', '-u', 'CLAUDE_CONFIG_DIR', 'claude'] : ['claude'];
    if (o.resume) argv.push('--resume', o.resume);
    else argv.push('--session-id', sessionId);
    const display = o.name?.trim().slice(0, 60) || o.displayName?.trim().slice(0, 60) || name;
    argv.push('--model', model, '--permission-mode', mode, '--name', display);
    // The bridge mod (usage limits, context fill) loads only for CodeWorks sessions; the owner's global config is untouched.
    const bridge = fs.existsSync(path.join(BRIDGE_MOD, '.claude-plugin', 'plugin.json'));
    if (bridge) argv.push('--plugin-dir', BRIDGE_MOD);
    // The Mods window's mods on for this project (services/mods): each frozen, checked and fingerprinted, one --plugin-dir
    // each, for this launch only. Folder sessions get none; so do sessions on other boxes (startOnBox) and any session
    // started outside CodeWorks. A failure here never stops the start: the session then starts without them.
    // A study session (exam mode) loads no Mods and no feature plugin folders: --tools limits built-in tools only.
    const modsAt = kind === 'project' && !study ? projectFolderOf(cwd, roots) : null;
    let mods: { project: string; keys: string[] } | undefined;
    if (modsAt) {
      try {
        const m = this.modsForLaunch(modsAt.path);
        for (const d of m.dirs) argv.push('--plugin-dir', d);
        if (m.keys.length) mods = { project: modsAt.path, keys: m.keys };
      } catch { /* started without them */ }
    }
    if (!study) for (const d of fx.pluginDirs) argv.push('--plugin-dir', d);
    // A study session is never reachable by Remote Control (claude.ai or the phone app): it stays in the room.
    const remoteControl = o.remoteControl === true && !study;
    if (remoteControl) argv.push('--remote-control', display);
    // Bypass must be allowed at launch for Claude Code to offer it later; starting in Bypass needs it too.
    // The owner's "Allow Bypass mode" setting is the default for every start path (Interview, History, New project, Resume…):
    // Claude Code offers Bypass only when the session was launched with it, and it can't be added to a running session.
    const bypass = !study && ((o.allowBypass ?? this.settings.get().allowBypass !== false) || mode === 'bypassPermissions');
    if (bypass) argv.push('--allow-dangerously-skip-permissions');
    // Both lists are one argument each and a flag follows each, so neither swallows what comes after it.
    if (study) argv.push('--restricted', '--tools', study.tools.join(','), '--disallowedTools', study.disallowed.join(','), '--strict-mcp-config');
    // Claude Code (2.1.316 to 2.1.322 at least) records a conversation's system prompt on its first request and reuses it on
    // every resume, whatever a later launch appends (--system-prompt-snapshot, on by default). A study start turns that off:
    // its prompt (with the study note) is made fresh and never recorded, so a resume after the exam has no study note, and
    // a conversation begun before the exam gets the study note now. Checked on the real test server, 2026-11-11.
    if (study) argv.push('--system-prompt-snapshot', 'off');
    const effortAtStart = o.effort && (EFFORTS as readonly string[]).includes(o.effort) ? o.effort : undefined;
    if (effortAtStart) argv.push('--effort', effortAtStart);
    if (coordinator) argv.push(...coordinatorFlags());
    // Restart with Bypass carries the same session on, so it keeps the checklist it has (after a /clear, the one named
    // for the conversation it was launched as): its step checklist and its Up next list stay the same.
    const kept = this.restarting.has(sessionId) ? this.views.get(sessionId)?.taskFile : undefined;
    const keep = !!kept && path.dirname(kept) === path.join(cwd, '.codeworks') && /^task-[0-9A-Za-z_-]{1,64}\.md$/.test(path.basename(kept));
    const taskFile = stateDir ? path.join(stateDir, 'task.md') : keep ? kept! : taskFileFor(cwd, sessionId);
    // Claude may write its checklist and read the uploads there without asking, wherever the folder itself is.
    if (stateDir) argv.push('--add-dir', stateDir);
    for (const d of fx.addDirs) argv.push('--add-dir', d);
    const idea = o.interview && !o.resume ? o.interview.idea.trim().slice(0, MAX_IDEA) : '';
    if (o.interview && !o.resume && !idea) throw new Error('Describe your idea first');
    // A resumed interview gets its instructions again (an appended system prompt lasts only as long as the process).
    // Interviews belong to projects: a folder session never carries one.
    const prior = o.resume && !stateDir ? this.interviews[o.resume] ?? (this.views.get(o.resume)?.interview && { ...this.views.get(o.resume)!.interview!, at: Date.now() }) : undefined;
    let interview: InterviewRecord | undefined = prior;
    const explain = idea ? o.interview?.explain : undefined;
    if (explain) {
      // Explain it back: the report and the diff are the two files the route made, and nothing else (inside this project's .codeworks/explain).
      const dir = path.join(cwd, '.codeworks', 'explain') + path.sep;
      const report = path.resolve(explain.report), diffFile = path.resolve(explain.diff);
      if (!report.startsWith(dir) || !diffFile.startsWith(dir)) throw httpError(400, 'The explain files must be in .codeworks/explain of the project.');
      interview = { idea, spec: report, at: Date.now(), mode: 'explain', diff: diffFile };
      this.startingSpecs.add(interview.spec);
      this.saveInterview(sessionId, interview);
    } else if (idea) {
      // The name is reserved now, not when Claude first writes the file: two running interviews never share one. An ended
      // interview holds its name only through its file (if it never wrote one, the name is free again).
      const taken = new Set([...this.startingSpecs, ...Object.entries(this.interviews).filter(([id]) => this.views.get(id)?.tmux).map(([, r]) => r.spec)]);
      interview = { idea, spec: specPathFor(cwd, idea, (p) => fs.existsSync(p) || taken.has(p)), at: Date.now(), ...(o.interview?.size && o.interview.size !== DEFAULT_SIZE ? { size: o.interview.size } : {}) };
      this.startingSpecs.add(interview.spec); // until this session's view has its tmux pane
      this.saveInterview(sessionId, interview);
    }
    // A study session is told only that it is one: the step checklist, Waiting On You, coordinator, own copy, interview and
    // feature notes all ask for writes or tools it doesn't have (so its To-do & plan window stays empty during the exam).
    argv.push('--append-system-prompt', study ? study.note : [taskNote(taskFile), coordinator ? coordinatorNote() : '', stateDir ? folderNote(taskFile, stateDir) : bridge ? waitingNote() : '', ownCopy ? ownCopyNote(ownCopy) : '', o.snapshot === false ? skipSnapshotNote() : '', interview ? (interview.mode === 'explain' && interview.diff ? explainNote(path.relative(cwd, interview.spec), path.relative(cwd, interview.diff)) : interviewNote(path.relative(cwd, interview.spec), interview.size)) : '', interview && coordinator ? coordinatorInterviewNote() : '', fx.promptNote].filter(Boolean).join('\n\n'));
    if (fx.settingsFile) argv.push('--settings', fx.settingsFile);
    // A study session takes no feature's extra arguments either (they could widen what it may do).
    if (!study) argv.push(...fx.args);
    const prompt = idea ? (explain ? explainPrompt(explain.summary, path.relative(cwd, interview!.diff!)) : interviewPrompt(idea)) : o.prompt;
    if (prompt && !o.resume) argv.push('--', prompt);
    // The pane's own key (services/sessionKeys.ts): only its file's path goes in the environment, never the key itself (a
    // tmux -e value shows in ps). The hooks and the bridge mod read the file.
    // A start that fails (tmux refuses the name) puts back whatever key the name had: it never takes another pane's.
    const dropInterview = () => { if (idea) { this.saveInterview(sessionId, undefined); this.startingSpecs.delete(interview!.spec); } };
    let key: ReturnType<SessionKeys['issue']>;
    try { key = this.keys.issue(name); } catch (e) { dropInterview(); throw e; }
    try {
      await this.tmux.create(name, cwd, argv, { ...fx.env, CODEWORKS_TMUX: name, ...paneKeyEnv(key.file), COLORTERM: 'truecolor', ...(account === '2' ? { CLAUDE_CONFIG_DIR: SECOND.dir } : {}), ...(studyGuard ? studyGuardEnv(studyGuard) : {}) });
    } catch (e) { key.settle(false); dropInterview(); throw e; }
    key.settle(true);
    const paneFile = fx.settingsFile ?? studyFile;
    if (paneFile || Object.values(this.launchFiles).length) this.noteLaunchFile(name, paneFile);
    this.tmuxMap[name] = sessionId;
    this.kv.set('tmuxMap', this.tmuxMap);
    this.claudePanes.delete(name);
    await this.learnPane(name, 'only');
    const v: View = this.views.get(sessionId) ?? newSession(sessionId);
    // A launch or resume starts the handoff story over: an old request, file or "carried on in" belongs to the run before.
    delete v.handoff;
    if (interview) { v.interview = { idea: interview.idea, spec: interview.spec, ...(interview.size && interview.size !== DEFAULT_SIZE ? { size: interview.size } : {}), ...(interview.mode ? { mode: interview.mode, ...(interview.diff ? { diff: interview.diff } : {}) } : {}) }; this.startingSpecs.delete(interview.spec); if (prior) this.saveInterview(sessionId, { ...prior, at: Date.now() }); }
    // The records keep what was asked (a coordinator, Remote Control), so a restart after the exam starts the session as
    // it was; a study start only left them out of this launch (`study` says so).
    const launch: LaunchInfo = { cwd, model, effort: effortAtStart, remoteControl: o.remoteControl === true, snapshot: o.snapshot !== false, display, kind, ...(stateDir ? { stateDir } : {}), ...(account === '2' ? { account } : {}), coordinator: askedCoordinator, ...(study ? { study: true } : {}), ...(mods ? { mods } : {}), ...(Object.keys(fx.parts).length ? { parts: fx.parts } : {}) };
    this.noteCoordinatorKind(sessionId, askedCoordinator);
    Object.assign(v, { account: account === '2' ? account : undefined, taskFile, bypassAvailable: bypass, effortAtStart, tmux: name, cwd, project, model, permissionMode: mode, source: 'codeworks', status: 'idle', since: Date.now(), activity: o.resume ? 'Resuming session' : 'Starting Claude Code', launch, effortNow: undefined, background: undefined, vanishedAt: undefined, lost: undefined });
    if (ownCopy) v.ownCopy = ownCopy; else delete v.ownCopy;
    // Started again by any road (Wake, Resume in History): it is no longer asleep.
    if (v.asleep || this.sleepers[sessionId]) { delete v.asleep; delete this.sleepers[sessionId]; this.kv.set('sleepers', this.sleepers); }
    this.views.set(sessionId, v);
    this.noteStarter(sessionId, o);
    if (o.name?.trim()) this.setName(sessionId, o.name.trim()); // after the view exists, so the name shows at once
    // A restart names the saved parts it left out because their feature is off now.
    const dropped = restarting ? fx.skipped.filter((x) => x.why === PART_OFF && Object.hasOwn(saved, x.id)).map((x) => x.id) : [];
    const used = Object.keys(fx.parts);
    this.ingest({ ts: Date.now(), session_id: sessionId, project, agent: 'main', kind: 'cw_session_launch', summary: `Launched ${o.resume ? 'resumed ' : ''}session ${name} (${model}, ${mode})${study ? ' as a read-only study session (exam mode)' : ''}${dropped.length ? `; left out the launch parts of ${dropped.join(', ')} (turned off)` : ''}`, payload: { tmux: name, cwd, model, mode, resume: o.resume ?? null, snapshot: o.snapshot !== false, kind, account, ...(coordinator ? { coordinator: true } : {}), ...(this.restarting.has(sessionId) ? { restart: true } : {}), ...(used.length ? { parts: used } : {}), ...(dropped.length ? { partsDropped: dropped } : {}), ...(study ? { study: { tools: study.tools } } : {}) } });
    for (const x of fx.skipped) if (!(x.why === PART_OFF && dropped.includes(x.id))) this.ingest({ ts: Date.now(), session_id: sessionId, project, agent: 'main', kind: 'cw_launch_skip', summary: x.id === 'all' ? `Started without feature launch parts: ${x.why}` : `Left out the launch part of ${x.id}: ${x.why}`, payload: { feature: x.id, why: x.why } });
    for (const c of fx.conflicts) this.ingest({ ts: Date.now(), session_id: sessionId, project, agent: 'main', kind: 'cw_launch_conflict', summary: `Feature launch parts clashed: ${c}`, payload: { conflict: c } });
    this.noteRecent(cwd, kind === 'project' && projectFolderOf(cwd, roots)?.path === cwd);
    this.watchTrust(sessionId, name, !o.resume);
    return { tmux: name, sessionId };
  }

  /** How the sign-in session types /login (how often it looks for the prompt, for how long) and how it watches the login. */
  signinTiming = { everyMs: 1000, forMs: 300_000, watchEveryMs: 10_000, watchForMs: 15 * 60_000 };

  /**
   * Sign in: a CodeWorks session on account `id` in ~ (it carries the rules CLAUDE.md; ~ is the owner's own),
   * named "sign in · <the account's name>", for when a login has expired (Settings › Claude accounts › Sign in). It skips
   * the signed-out refusal, for this start only. A signed-out account shows Claude's own login screen when it launches; a
   * signed-in one gets /login typed and submitted once its prompt is ready. If one is already open for the account it is
   * returned instead of starting another. While it is open the account's login state is read afresh every few seconds, so
   * Settings and the start pages see the new login as soon as it lands.
   */
  async startSignin(id: AccountId): Promise<{ tmux: string; sessionId: string; cwd: string; again?: boolean }> {
    if (!isAccountId(id)) throw httpError(400, 'That is not one of the Claude accounts (1 or 2).');
    if (id === '2' && !this.hasSecondAccount()) throw httpError(404, "There is no second Claude account on this box (~/.claude2 doesn't exist).");
    const label = `${SIGNIN_PREFIX}${accountById(id).name}`;
    for (const [sid, v] of this.views) if (v.tmux && v.status !== 'done' && v.status !== 'failed' && this.names[sid]?.startsWith(SIGNIN_PREFIX) && (v.account ?? '1') === id) return { tmux: v.tmux, sessionId: sid, cwd: v.cwd, again: true };
    const before = await this.accountRefresh(id);
    const r = await this.start({ project: profile().signinFolder, allowFolder: true, account: id, name: label, snapshot: false, signin: true });
    if (before.loggedIn) void this.typeWhenReady(r.sessionId, r.tmux, '/login');
    this.watchLogin(id, r.sessionId, r.tmux, before.loggedIn);
    return { ...r, cwd: profile().signinFolder };
  }

  /** Type `text` into a new session's input line and press Enter, once Claude's prompt is ready (and the trust question, if any, is answered). */
  private async typeWhenReady(sessionId: string, tmuxName: string, text: string) {
    const began = Date.now();
    const until = began + this.signinTiming.forMs;
    let t: Tmux;
    try { t = this.tmuxOf(tmuxName); } catch { return; }
    // Once the owner has typed in this session himself, the helper's turn is over: it must never type into his own use of it.
    const hesUsingIt = () => (typedAt(tmuxName) ?? 0) >= began;
    while (Date.now() < until) {
      const v = this.views.get(sessionId);
      if (!v || v.tmux !== tmuxName || v.status === 'done' || v.status === 'failed') return;
      if (hesUsingIt()) return;
      let screen: string;
      try { screen = await t.screen(tmuxName); } catch { return; }
      if (hesUsingIt()) return;
      if (!/^Pane is dead/m.test(screen) && inputBoxEmpty(screen) === true) {
        await sendText(t, tmuxName, text, { submit: true, dismiss: false }).catch(() => undefined);
        return;
      }
      await new Promise((r) => setTimeout(r, this.signinTiming.everyMs));
    }
  }

  /** While a sign-in session is open, ask for the account's login state afresh every few seconds, and once more when it closes. */
  private watchLogin(id: AccountId, sessionId: string, tmuxName: string, wasIn = false) {
    const until = Date.now() + this.signinTiming.watchForMs;
    const tick = async () => {
      const v = this.views.get(sessionId);
      const open = !!v && v.tmux === tmuxName && v.status !== 'done' && v.status !== 'failed';
      const st = await this.accountRefresh(id).catch(() => undefined);
      // A signed-out account that is signed in now (the code typed or pasted by hand): the sign-in is over.
      if (open && !wasIn && st?.loggedIn) await this.signinOver(sessionId, tmuxName);
      if (open && Date.now() < until) { const h = setTimeout(() => void tick(), this.signinTiming.watchEveryMs); h.unref?.(); }
    };
    const h = setTimeout(() => void tick(), this.signinTiming.watchEveryMs);
    h.unref?.();
  }

  /**
   * Sign-in sessions whose sign-in is over (by session id; in memory only): the account is signed in and the login prompt
   * has gone. The owner may go on using such a session as an ordinary one, so the helper is done with it for good: if
   * "Paste code here if prompted >" shows on its screen later (a /login of his own, or the words in a reply), no bar comes
   * back and Send is refused (the review of 2026-11-09).
   */
  private signinsOver = new Set<string>();
  /** The sign-in in `sessionId` is over when its login prompt no longer waits (the account was just seen signed in). */
  private async signinOver(sessionId: string, tmuxName: string) {
    let waiting = true;
    try { waiting = readLoginScreen(await this.loginScreenText(tmuxName)).waiting; } catch { /* can't read it: not over yet */ }
    if (!waiting) this.signinsOver.add(sessionId);
  }

  /** After a login code is sent: how long the paste settles before Enter, and when the account's login is read again. */
  signinCodeTiming = { settleMs: 300, checksMs: [3000, 8000, 15000, 30000] };

  /**
   * The account of an open CodeWorks sign-in session (Settings › Claude accounts › Sign in) on this box, by its tmux name;
   * null for any other session. The sign-in helper (services/signinHelper.ts) serves only these.
   */
  signinAccount(tmuxName: string): AccountId | null {
    if (this.hostOf(tmuxName)) return null;
    const sid = this.tmuxMap[tmuxName];
    const v = sid ? this.views.get(sid) : undefined;
    if (!sid || !v || v.tmux !== tmuxName || v.host || v.status === 'done' || v.status === 'failed') return null;
    if (this.signinsOver.has(sid)) return null; // signed in already: now an ordinary session, never typed into by the helper
    if (!this.nameOf(sid)?.startsWith(SIGNIN_PREFIX)) return null;
    return v.account === '2' ? '2' : '1';
  }

  /** What a sign-in session's screen shows now: Claude Code's login prompt waiting, and the sign-in address. Null for any other session. */
  async signinScreen(tmuxName: string): Promise<LoginScreen | null> {
    if (!this.signinAccount(tmuxName)) return null;
    return readLoginScreen(await this.loginScreenText(tmuxName));
  }
  /** A sign-in session's screen, with the lines tmux wrapped joined again when its tmux can (Tmux.screenJoined). */
  private loginScreenText(tmuxName: string): Promise<string> {
    const t = this.tmuxOf(tmuxName) as Tmux & { screenJoined?: (n: string) => Promise<string> };
    return t.screenJoined ? t.screenJoined(tmuxName) : t.screen(tmuxName);
  }

  /**
   * Put a login code into a sign-in session's waiting login prompt (the sign-in helper's Send): pasted through a tmux
   * buffer (bracketed, as Claude Code asked; never on a command line), then Enter, then the account's login is read again
   * a few times so Settings and the gauge show the new login. Only while the prompt waits with nothing typed at it.
   * The code is a one-time secret: it is never logged, recorded as an event or kept, and no error carries it.
   */
  async sendSigninCode(tmuxName: string, raw: unknown): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const account = this.signinAccount(tmuxName);
    if (!account) return { ok: false, status: 404, error: 'That is not an open CodeWorks sign-in session.' };
    const code = cleanCode(raw);
    if (!code) return { ok: false, status: 400, error: 'Paste the code the sign-in page gave you: one piece of text, no spaces.' };
    const t = this.tmuxOf(tmuxName);
    const now = readLoginScreen(await this.loginScreenText(tmuxName));
    if (!now.waiting) return { ok: false, status: 409, error: "Claude Code isn't waiting for a login code in this session right now. Look at the Terminal window." };
    if (now.typed) return { ok: false, status: 409, error: 'Something is already typed at the login prompt. Clear it in the Terminal window (Backspace), then press Send again.' };
    await t.paste(tmuxName, code);
    await new Promise((r) => setTimeout(r, this.signinCodeTiming.settleMs));
    await t.sendKeys(tmuxName, ['Enter']);
    const sid = this.tmuxMap[tmuxName];
    for (const ms of this.signinCodeTiming.checksMs) {
      // Signed in, and the prompt gone: the sign-in is over (signinsOver). A wrong code leaves the prompt or the account
      // signed out, so the helper stays.
      const h = setTimeout(() => void this.accountRefresh(account).then((st) => (st.loggedIn && sid ? this.signinOver(sid, tmuxName) : undefined)).catch(() => undefined), ms);
      h.unref?.();
    }
    return { ok: true };
  }

  /**
   * A box sessions may start on now, or why not in plain words: on Settings' box list (404 otherwise), prepared by Prepare
   * box (409), and connected (503; a box that isn't is asked to connect once, as the box manager would within 30 s).
   * Returns the box, its connection and its tmux.
   */
  async readyBox(id: unknown): Promise<{ box: Box; ssh: BoxSsh; tmux: BoxTmux }> {
    if (typeof id !== 'string' || !BOX_ID.test(id) || id === 'local') throw httpError(400, 'That is not a box id.');
    if (this.remote.enabled && !this.remote.enabled()) throw httpError(404, 'Other boxes is turned off (Settings › Features).');
    const box = (this.settings.get().boxes ?? []).find((b) => b.id === id);
    if (!box) throw httpError(404, `There is no box "${id}" in Settings › Other boxes.`);
    const name = `${box.label} (${box.id})`;
    if (!this.remote.prepared?.(box)) throw httpError(409, `${name} hasn't been prepared yet: press Prepare box for it in Settings › Other boxes first.`);
    const ssh = this.remote.ssh?.(id);
    const tmux = this.remote.boxes?.tmux(id);
    const down = (why: string) => boxDown(box, why);
    if (!ssh || !tmux) throw down('CodeWorks has no connection to it');
    if (!ssh.status?.().connected) {
      if (!ssh.ensureConnected) throw down('not connected');
      try { await ssh.ensureConnected(); } catch (e) { throw down(unreachableWhy(e)); }
    }
    return { box, ssh, tmux };
  }

  /**
   * Start a session on a box. Project sessions only, for now: no folder sessions,
   * interviews or extra folders. The folder is checked on the box (remote/boxStart.ts checkBoxFolder); the session is
   * named '<box id>:<project>' (tmux cw-<box id>-<project>-<n>) and created in the box's tmux. Claude starts as on
   * this server except: no --plugin-dir (the bridge mod has no way to reach CodeWorks from a box), the snapshot note's
   * opt-out when the box has no snap, and a starting message that goes to the box on stdin (never on a command line).
   * The tmux name is mapped to the box, and the view carries the box, before the launch event is recorded, so nothing
   * about it is ever looked up on this server. Resume needs the conversation's log on the box.
   */
  private async startOnBox(o: StartOptions): Promise<{ tmux: string; sessionId: string }> {
    // Exam mode: the read-only study launch (its guard, its settings file, --restricted) is made on this server only, so
    // while an exam is on a box start (new, resumed or restarted) is refused before anything reaches the box. As in
    // startHere, a studyFor that throws (an exam is on, its study start could not be made) refuses the start too.
    let study: StudyLaunch | null;
    try { study = this.studyFor({ sessionId: o.resume ?? o.sessionId ?? '', cwd: o.project, kind: 'project', account: '1' }); } catch (e) { throw httpError(503, studyFailedRefusal(e)); }
    if (study) throw httpError(409, examBoxRefusal(study.until));
    const { box, ssh, tmux } = await this.readyBox(o.box);
    if (o.interview) throw httpError(400, `Interviews start on ${boxName()} only for now.`);
    if (o.stateDir) throw httpError(400, 'Sessions on other boxes start in a project, not as folder sessions, for now.');
    const coordinator = this.coordinatorFor(o, true);
    const boxClaude = coordinator ? this.boxClaudeVersion(box) : undefined;
    if (claudeTooOldForCoordinator(boxClaude)) throw httpError(400, `${box.label} (${box.id}) has Claude Code ${/\d+\.\d+\.\d+/.exec(boxClaude!)![0]}, and coordinator sessions need ${COORDINATOR_MIN_CLAUDE.join('.')} or later; update Claude Code there, then press Prepare box again in Settings › Other boxes so CodeWorks sees the new version. Nothing was started.`);
    const { cwd, project: proj } = await checkBoxFolder(ssh, box, o.project);
    const project = `${box.id}:${proj.name}`;
    const model = coordinator ? 'opus' : o.model && (MODELS as readonly string[]).includes(o.model) ? o.model : 'opus';
    const mode = o.permissionMode && (PERMISSION_MODES as readonly string[]).includes(o.permissionMode) ? o.permissionMode : 'manual';
    let sessionId: string;
    if (o.resume) {
      if (!/^[0-9a-f-]{36}$/i.test(o.resume)) throw new Error('Invalid session id');
      sessionId = o.resume;
      // A conversation CodeWorks shows on another box (or on this server) that still runs there is never taken over here.
      // Nor one already running in a CodeWorks pane on this same box: a second Claude on its log would fight the first.
      this.refuseRunning(sessionId);
      // claude --resume reads the log on the box: without it Claude would exit at once.
      if (!(await boxHasConversation(ssh, box, sessionId))) throw httpError(404, `${box.label} (${box.id}) has no saved conversation with that id, so it can't be resumed there; nothing was started.`);
    } else {
      if (o.sessionId !== undefined && !/^[0-9a-f-]{36}$/i.test(o.sessionId)) throw new Error('Invalid session id');
      sessionId = o.sessionId ?? crypto.randomUUID();
    }
    let name: string;
    try { name = await this.nextName(project, box.id); } catch (e) {
      // The box stopped answering between readyBox and here: said as every other "can't be reached" is.
      if (e instanceof HostUnreachable) throw boxDown(box, unreachableWhy(e));
      throw e;
    }
    const argv = ['claude'];
    if (o.resume) argv.push('--resume', o.resume);
    else argv.push('--session-id', sessionId);
    // One line: it goes on the box's command line (quoted), where a new line has no business.
    const display = (o.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || (o.displayName ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || name;
    argv.push('--model', model, '--permission-mode', mode, '--name', display);
    if (o.remoteControl) argv.push('--remote-control', display);
    const bypass = (o.allowBypass ?? this.settings.get().allowBypass !== false) || mode === 'bypassPermissions';
    if (bypass) argv.push('--allow-dangerously-skip-permissions');
    const effortAtStart = o.effort && (EFFORTS as readonly string[]).includes(o.effort) ? o.effort : undefined;
    if (effortAtStart) argv.push('--effort', effortAtStart);
    if (coordinator) argv.push(...coordinatorFlags());
    // The checklist is a path on the box, in the project there (Claude writes it on the box).
    const taskFile = taskFileFor(cwd, sessionId);
    // A box without the snap command takes no snapshot, and its rules (Prepare box) ask for none, so its Claude is told
    // nothing about one: SKIP_SNAPSHOT_NOTE speaks of this server's snapshot and /data. On a box with snap it goes in only
    // when the owner unticked "Take a snapshot at start".
    const skipSnapshot = o.snapshot === false || !box.hasSnap;
    const snapNote = box.hasSnap && o.snapshot === false;
    argv.push('--append-system-prompt', [taskNote(taskFile), coordinator ? coordinatorNote() : '', snapNote ? skipSnapshotNote() : ''].filter(Boolean).join('\n\n'));
    const prompt = !o.resume && o.prompt?.trim() ? o.prompt : '';
    const promptFile = prompt ? await saveStartPrompt(ssh, box, prompt) : null;
    const command = promptFile ? ['sh', '-c', LAUNCH_WITH_PROMPT, promptFile, ...argv] : argv;
    try {
      await tmux.create(name, cwd, command, { CODEWORKS_TMUX: name, COLORTERM: 'truecolor' });
    } catch (e) {
      if (promptFile) await dropStartPrompt(ssh, promptFile);
      if (e instanceof HostUnreachable) throw boxDown(box, `${unreachableWhy(e)}; it stopped answering while the session was starting, and nothing was started there that CodeWorks knows of`);
      throw e;
    }
    // Mapped to its box before anything else can look it up (the launch event, the trust watch, reconcile).
    this.noteHost(name, box.id);
    this.tmuxMap[name] = sessionId;
    this.kv.set('tmuxMap', this.tmuxMap);
    const v: View = this.views.get(sessionId) ?? newSession(sessionId);
    delete v.handoff; // as on this server: a resume starts the handoff story over
    const launch: LaunchInfo = { cwd, model, effort: effortAtStart, remoteControl: o.remoteControl === true, snapshot: !skipSnapshot, display, kind: 'project', coordinator };
    this.noteCoordinatorKind(sessionId, coordinator);
    Object.assign(v, { host: box.id, hostDown: undefined, taskFile, bypassAvailable: bypass, effortAtStart, tmux: name, cwd, project, model, permissionMode: mode, source: 'codeworks', status: 'idle', since: Date.now(), activity: o.resume ? 'Resuming session' : 'Starting Claude Code', launch, effortNow: undefined, background: undefined, vanishedAt: undefined, lost: undefined });
    this.views.set(sessionId, v);
    this.noteStarter(sessionId, o);
    if (o.name?.trim()) this.setName(sessionId, o.name.trim());
    this.ingest({ ts: Date.now(), session_id: sessionId, project, agent: 'main', kind: 'cw_session_launch', summary: `Launched ${o.resume ? 'resumed ' : ''}session ${name} on ${box.id} (${model}, ${mode})${o.parts && Object.keys(o.parts).length ? `. ${PARTS_NOT_ON_BOXES}` : ''}`, payload: { tmux: name, cwd, model, mode, resume: o.resume ?? null, snapshot: !skipSnapshot, kind: 'project', box: box.id, ...(coordinator ? { coordinator: true } : {}), launchParts: PARTS_NOT_ON_BOXES } });
    this.watchTrust(sessionId, name);
    return { tmux: name, sessionId };
  }

  /** How CodeWorks watches a new session's pane for Claude Code's folder-trust question: how often, for how long. */
  trustWatch = { everyMs: 1000, forMs: 60_000 };
  /** The running watches, by session id: each one's stop. */
  private trustWatches = new Map<string, () => void>();

  /**
   * Claude Code asks whether to trust a folder before it starts there (every session in the home folder, where it never
   * saves the answer), and no hook event says so. So for up to a minute after a start CodeWorks reads the pane about
   * once a second, until Claude's first hook event arrives or the session ends. While the question is on screen the
   * session needs the owner (needs.kind 'trust') and the Conversation window offers its two answers; when it goes away, the
   * session goes back to the status it had. CodeWorks never answers it. `firstRun` (a start that isn't a resume): the same
   * look also takes the prompt atlas's one `auto` screen, Claude Code's text style screen on a client server (pressAuto), the one key pressed here.
   */
  private watchTrust(id: string, tmuxName: string, firstRun = false) {
    this.trustWatches.get(id)?.(); // a restart watches its new pane instead
    let t: Partial<Tmux>;
    try { t = this.tmuxOf(tmuxName); } catch { return; } // its box is off the list: nothing to read
    if (typeof t.screen !== 'function') return;
    const until = Date.now() + this.trustWatch.forMs;
    const every = this.trustWatch.everyMs;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let before: SessionStatus = 'idle';
    const began = Date.now();
    let autoLooks = 0; // looks in a row that saw the very same screen (its text) the prompt atlas lets a key be pressed on
    let autoId = '';
    let autoText = '';
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      if (this.trustWatches.get(id) === stop) this.trustWatches.delete(id);
    };
    const tick = async () => {
      timer = undefined;
      const v = this.views.get(id);
      if (stopped) return;
      if (!v || v.tmux !== tmuxName || v.status === 'done' || v.status === 'failed') {
        // Ended (or moved to another pane): nothing is asked here any more.
        if (v?.needs?.kind === 'trust') { v.needs = undefined; this.schedulePush(); }
        return stop();
      }
      let screen: string;
      try { screen = await t.screen!(tmuxName); } catch { return stop(); } // the pane is gone
      if (stopped) return;
      // A pane whose Claude exited ("No, exit") keeps its last screen: that is no question.
      const asking = !/^Pane is dead/m.test(screen) && isTrustPrompt(parsePrompt(screen));
      if (asking && v.needs?.kind !== 'trust') {
        before = v.status === 'needs_input' ? 'idle' : v.status;
        v.status = 'needs_input'; v.since = Date.now(); v.needs = { kind: 'trust', message: TRUST_NEEDS, at: Date.now() };
        this.schedulePush();
      } else if (!asking && v.needs?.kind === 'trust') {
        v.needs = undefined;
        if (v.status === 'needs_input') { v.status = before; v.since = Date.now(); }
        this.schedulePush();
      }
      if (firstRun) {
        // The prompt atlas (lib/promptAtlas.ts) says which screen a key may be pressed on and every condition for it.
        const row = !asking ? autoRowFor(screen) : null;
        const ok = !!row && (isClean() || !row.auto.cleanEditionOnly);
        // The screen must hold still: the same text as the look before, not just the same kind of screen.
        const text = screen.replace(/[ \t]+$/gm, '');
        if (ok) { autoLooks = row.id === autoId && text === autoText ? autoLooks + 1 : 1; autoId = row.id; autoText = text; } else { autoLooks = 0; autoId = ''; autoText = ''; }
        if (ok && autoLooks >= row.auto.looks) await this.pressAuto(id, tmuxName, t, began, row);
        if (stopped) return;
      }
      // After the minute, a question still on screen stays shown until it is answered or Claude's first hook event.
      if (Date.now() >= until) return stop();
      timer = setTimeout(() => void tick().catch(stop), every);
      timer.unref?.();
    };
    this.trustWatches.set(id, stop);
    timer = setTimeout(() => void tick().catch(stop), every);
    timer.unref?.();
  }

  /** Sessions CodeWorks has pressed a key on by itself: once per session in all (not once per screen), whatever the screen does next. */
  private autoPressed = new Set<string>();

  /**
   * The one key CodeWorks presses by itself, on a screen the prompt atlas gives an `auto` entry (today only Claude Code's
   * text style screen, on client servers): a client's first session stops there,
   * and no setting skips that screen alone. The conditions are the row's fields: the screen held still for `looks` looks (the
   * caller), once per session, not if the client has typed in this session (then it is theirs to answer), not while something
   * else types in it. It goes straight to tmux, so it counts as nobody's typing (services/typing.ts). It never throws: it
   * runs in a timer, where an error would end CodeWorks.
   */
  private async pressAuto(id: string, tmuxName: string, t: Partial<Tmux>, began: number, row: AtlasRow & { auto: AtlasAuto }) {
    if (this.autoPressed.has(id) || (realTypedAt(tmuxName) ?? 0) >= began || sessionLocks.has(tmuxName) || typeof t.sendKeys !== 'function') return;
    // The look took a moment: the pane's name may have gone to another session since.
    const v = this.views.get(id);
    if (!v || v.tmux !== tmuxName || v.status === 'done' || v.status === 'failed') return;
    this.autoPressed.add(id);
    while (this.autoPressed.size > MAX_ASKED_SESSIONS) this.autoPressed.delete(this.autoPressed.values().next().value as string);
    sessionLocks.add(tmuxName);
    try {
      await t.sendKeys(tmuxName, [...row.auto.keys]);
      this.ingest({ ts: Date.now(), session_id: id, project: v.project, agent: 'main', kind: 'note', summary: row.auto.note, payload: {} });
    } catch { /* the pane went, or the note couldn't be saved: nothing more to do */ } finally { sessionLocks.delete(tmuxName); }
  }

  /** Claude's first hook event: the folder-trust question is behind it (answered here, in the Terminal, or never asked). */
  private trustDone(v: SessionView) {
    this.trustWatches.get(v.id)?.();
    if (v.needs?.kind !== 'trust') return;
    v.needs = undefined;
    if (v.status === 'needs_input') { v.status = 'idle'; v.since = Date.now(); }
  }

  /** The status a box session had before applyScreenPrompt raised its needs-you, to go back to when the question goes. */
  private screenBefore = new Map<string, SessionStatus>();

  /**
   * A question read off a box session's screen (remote/screenWatch.ts calls this when it changes; null: none any more).
   * A box has no hooks to report a permission prompt, and its `claude agents` list says only "waiting", so the prompt
   * itself raises needs-you (kind SCREEN_PROMPT, worded by screenPromptNeeds as a local PermissionRequest's is) and
   * clears it when it goes. Only for sessions on a box (host set): this server's sessions are left to their hooks. Needs
   * set by other means (the folder-trust watch, a 'blocked' agent) are never replaced or cleared here; the plain
   * "waiting" from `claude agents` gives way to the fuller question. Pushes when something changed. The watch sends a
   * question again while it stands and the worksheet doesn't show it, so one held back here by another need is raised
   * once that need clears; and null for a session whose screen-raised needs-you outlived its question (a restart).
   */
  applyScreenPrompt(sessionId: string, prompt: ParsedPrompt | null): void {
    const v = this.views.get(sessionId);
    if (!v || !v.host) return;
    const mine = v.needs?.kind === SCREEN_PROMPT;
    if (prompt && prompt.choices.length) {
      if (v.status === 'done' || v.status === 'failed') return;
      if (v.needs && !mine && v.needs.kind !== BOX_WAITING) return;
      const { message, detail } = screenPromptNeeds(prompt);
      if (mine && v.needs!.message === message && v.needs!.detail === detail && v.status === 'needs_input') return;
      if (!mine) this.screenBefore.set(v.id, v.status === 'needs_input' ? 'working' : v.status);
      const now = Date.now();
      v.needs = { kind: SCREEN_PROMPT, message, ...(detail ? { detail } : {}), at: now };
      if (v.status !== 'needs_input') { v.status = 'needs_input'; v.since = now; }
      this.schedulePush();
      return;
    }
    const before = this.screenBefore.get(v.id);
    this.screenBefore.delete(v.id);
    if (!mine) return;
    v.needs = undefined;
    if (v.status === 'needs_input') { v.status = before ?? 'working'; v.since = Date.now(); }
    this.schedulePush();
  }

  /** The status a session had before noteAskOnScreen raised its needs-you. */
  private askBefore = new Map<string, SessionStatus>();

  /**
   * A picker seen on the screen of a session on this box (GET /api/sessions/:id/open-ask; `question`: its first question,
   * '' when it can't be read, null: no picker any more). A session already showing needs-you is left alone, and a
   * needs-you raised here goes when the picker goes, or with the session's next hook, as any other.
   */
  noteAskOnScreen(sessionId: string, question: string | null): void {
    const v = this.views.get(sessionId);
    if (!v || v.host) return;
    const mine = v.needs?.kind === ASK_SCREEN;
    if (question === null) {
      const before = this.askBefore.get(v.id);
      this.askBefore.delete(v.id);
      if (!mine) return;
      v.needs = undefined;
      if (v.status === 'needs_input') { v.status = before ?? 'working'; v.since = Date.now(); }
      this.schedulePush();
      return;
    }
    if (v.status === 'needs_input' || v.status === 'done' || v.status === 'failed') return;
    this.askBefore.set(v.id, v.status);
    const now = Date.now();
    v.needs = { kind: ASK_SCREEN, message: 'Claude is asking you a question', ...(question ? { detail: question.slice(0, 500) } : {}), at: now };
    v.status = 'needs_input';
    v.since = now;
    this.schedulePush();
  }

  /**
   * The pid of the first process in a CodeWorks session's tmux pane on this box (Claude, as CodeWorks starts it), or
   * undefined (no pane, or the session runs on another box). services/callerProcess.ts checks a bridge call against it.
   */
  async panePidOf(v: SessionView): Promise<number | undefined> {
    const name = v.tmux;
    if (!name || this.tmuxHost[name]) return undefined;
    let rec = this.claudePanes.get(name);
    // Not recorded (a session adopted after a restart): the session's first pane, the one tmux made with it (pane ids only
    // grow, and remain-on-exit keeps it while the session lives), never whichever pane is active now.
    if (!rec) {
      rec = await this.learnPane(name, 'first');
      if (!rec) return undefined;
    }
    try {
      // The recorded pane, by its id: it must still be in this session and still run the process it ran then (the same
      // pid with the same start time, so a reused pid can't pass). Spaces between the fields: a tmux client without a
      // UTF-8 locale prints a tab as "_".
      const out = (await this.tmux.tmux(['display-message', '-p', '-t', rec.paneId, '#{pane_pid} #{session_name}'])).trim();
      const m = /^(\d+) (.+)$/.exec(out);
      if (!m || m[2] !== name || Number(m[1]) !== rec.pid || procStart(rec.pid) !== rec.start) { this.claudePanes.delete(name); return undefined; }
      return rec.pid;
    } catch { this.claudePanes.delete(name); return undefined; }
  }

  /**
   * The pane CodeWorks started Claude in, by session name (this box only, in memory): its tmux pane id, the pid of its
   * process and that process's start time. Recorded when CodeWorks makes the session; services/callerProcess.ts binds
   * bridge calls to it.
   */
  private claudePanes = new Map<string, { paneId: string; pid: number; start: string }>();

  /** Reads and records a session's pane: the only one ('only', right after new-session) or its first ('first'). */
  private async learnPane(name: string, which: 'only' | 'first'): Promise<{ paneId: string; pid: number; start: string } | undefined> {
    try {
      const out = await this.tmux.tmux(['list-panes', '-s', '-t', `=${name}`, '-F', '#{pane_id} #{pane_pid}']);
      const panes = out.split('\n').map((l) => /^%(\d+) (\d+)$/.exec(l.trim())).filter((m): m is RegExpExecArray => !!m)
        .map((m) => ({ n: Number(m[1]), paneId: `%${m[1]}`, pid: Number(m[2]) })).sort((a, b) => a.n - b.n);
      if (!panes.length || (which === 'only' && panes.length !== 1)) return undefined;
      const start = procStart(panes[0].pid);
      if (!start) return undefined;
      const rec = { paneId: panes[0].paneId, pid: panes[0].pid, start };
      this.claudePanes.set(name, rec);
      return rec;
    } catch { return undefined; }
  }

  /** The pane's first process (Claude, as CodeWorks starts it) and the folder the pane was started in, from tmux. */
  private async paneOf(tmuxName: string): Promise<{ pid?: number; startPath?: string }> {
    try {
      const t: Partial<Tmux> = this.tmuxOf(tmuxName);
      if (typeof t.tmux !== 'function') return {};
      const [pid, startPath] = (await t.tmux(['display-message', '-p', '-t', `=${tmuxName}:`, '#{pane_pid}\t#{pane_start_path}'])).replace(/\n$/, '').split('\t');
      return { pid: /^\d+$/.test(pid ?? '') ? Number(pid) : undefined, startPath: startPath || undefined };
    } catch { return {}; }
  }

  /**
   * Sessions Restart with Bypass is relaunching right now (from closing the pane to the new launch): the same session
   * carrying on, not an end, so Up next (services/upNext.ts) neither pauses their jobs nor treats the relaunch as a
   * Resume (its launch event says `restart: true`).
   */
  readonly restarting = new Set<string>();

  /**
   * A session launched without Bypass can't be given it while running (Claude Code only offers it to sessions launched
   * with --allow-dangerously-skip-permissions). Restart the same conversation with it allowed and switched on, keeping
   * what it was launched with: its launch folder (not wherever Claude last cd'd), model, Remote Control, the snapshot
   * choice, an interview's instructions, and its name (the owner's, or the one Claude Code already showed). Effort is the
   * level it runs at now (`effort`, what the owner's window shows; else what its hook events last reported; else its launch
   * level). Refuses while background work would be lost, and checks everything that can fail before closing the pane.
   */
  async restartWithBypass(tmuxName: string, hasConversation: (id: string) => boolean = () => true, now: { effort?: string } = {}): Promise<{ tmux: string; sessionId: string; cwd: string }> {
    return await this.relaunch(tmuxName, hasConversation, { effort: now.effort, bypass: true });
  }

  /**
   * Move a running session to the other Claude account (services/accounts.ts): the same conversation, restarted the way
   * Restart with Bypass restarts it, on the other account, keeping its mode and whether Bypass is in its mode cycle. The
   * other account must exist and be signed in, checked before the pane is closed.
   */
  async moveAccount(tmuxName: string, hasConversation: (id: string) => boolean = () => true, now: { effort?: string } = {}): Promise<{ tmux: string; sessionId: string; cwd: string; account: AccountId }> {
    let to: AccountId = '1';
    const r = await this.relaunch(tmuxName, hasConversation, { effort: now.effort, move: (a) => (to = a) });
    return { ...r, account: to };
  }

  /**
   * Restart a session keeping its conversation and everything it was launched with (the Mods window's Restart session
   * and Emergency off): it starts again with the mods on for its project now. Same checks as Restart with Bypass.
   */
  async restart(tmuxName: string, hasConversation: (id: string) => boolean = () => true, now: { effort?: string; force?: boolean } = {}): Promise<{ tmux: string; sessionId: string; cwd: string }> {
    return await this.relaunch(tmuxName, hasConversation, { effort: now.effort, ...(now.force ? { force: true as const } : {}) });
  }

  /**
   * The merged settings file each running pane was launched with (kv 'launchFiles', by tmux name): removed when its pane
   * ends (kill, reconcile). A /clear keeps the pane, so it keeps the file its Claude read.
   */
  private launchFiles: Record<string, string>;
  /** The folder of the merged settings files (features/launchFiles.ts; tests use their own, with the merge's `dir`). */
  launchDir = LAUNCH_DIR;
  /**
   * A tag for this launch's settings file when another running pane still holds the file named by this session id (that
   * pane's Claude was launched as this id and went on, after a /clear, as another): it gets a file of its own instead of
   * rewriting the one that pane read. Undefined when the plain name is free (or held by the pane this restart replaces).
   */
  private launchFileTag(sessionId: string): string | undefined {
    let file: string;
    try { file = launchSettingsFile(sessionId, this.launchDir); } catch { return undefined; }
    const replacing = this.restartingFrom.get(sessionId);
    const held = Object.entries(this.launchFiles).some(([n, f]) => f === file && n !== replacing && this.tmuxMap[n] !== undefined);
    return held ? Date.now().toString(36) : undefined;
  }
  private noteLaunchFile(name: string, file: string | null) {
    for (const [n, f] of Object.entries(this.launchFiles)) if (n === name || f === file) delete this.launchFiles[n];
    if (file) this.launchFiles[name] = file;
    this.kv.set('launchFiles', this.launchFiles);
  }
  /** Remove the settings files of panes no longer running (`live`: the names still running or starting), and strays. */
  private sweepLaunchFiles(live: ReadonlySet<string>) {
    let dirty = false;
    for (const [n, f] of Object.entries(this.launchFiles)) if (!live.has(n)) { removeLaunchSettings(f, this.launchDir); delete this.launchFiles[n]; dirty = true; }
    if (dirty) this.kv.set('launchFiles', this.launchFiles);
    if (OWNS_LAUNCH_DIR) sweepLaunchDir(new Set(Object.values(this.launchFiles)), Date.now(), this.launchDir);
  }

  /** The Mods window's mods for a project's launch (services/mods; routes/mods.ts wires it). None until then. */
  modsForLaunch: (project: string) => { dirs: string[]; keys: string[] } = () => ({ dirs: [], keys: [] });

  /**
   * CodeWorks' sessions running on this box, with the project their mods were looked up for and the mods they loaded
   * (the Mods window's This project tab).
   */
  liveMods(): Array<{ tmux: string; sessionId: string; name: string; project: string | null; mods: string[] }> {
    const roots = scanRootsOf(this.settings.get());
    const out: Array<{ tmux: string; sessionId: string; name: string; project: string | null; mods: string[] }> = [];
    for (const [id, v] of this.views as Map<string, View>) {
      // Running means its pane is still its own: a turn that failed (an API error) leaves Claude running, mods loaded.
      if (!v.tmux || v.host || this.tmuxHost[v.tmux] || v.status === 'done' || this.tmuxMap[v.tmux] !== id) continue;
      const project = v.launch?.mods?.project ?? (v.launch?.kind === 'folder' ? null : projectFolderOf(v.launch?.cwd ?? v.cwd, roots)?.path ?? null);
      out.push({ tmux: v.tmux, sessionId: id, name: this.names[id] ?? v.launch?.display ?? v.tmux, project, mods: v.launch?.mods?.keys ?? [] });
    }
    return out;
  }

  /** Restart with Bypass (`bypass`) or a move to the other account (`move`, told the account it moves to). */
  private async relaunch(tmuxName: string, hasConversation: (id: string) => boolean, how: RelaunchHow): Promise<{ tmux: string; sessionId: string; cwd: string }> {
    const plan = await this.relaunchPlan(tmuxName, hasConversation, how);
    await this.closeForRelaunch(plan, how);
    return await this.reopen(plan);
  }

  /**
   * The first part of a relaunch, pulled apart from the rest for Sleep: every check and every fact the new
   * launch needs, read while the session still runs. Nothing is closed; a refusal leaves the session running.
   */
  async relaunchPlan(tmuxName: string, hasConversation: (id: string) => boolean, how: RelaunchHow): Promise<RelaunchPlan> {
    const v = this.get(tmuxName) as View | undefined;
    if (!v || v.tmux !== tmuxName) throw new Error('That session is not running in CodeWorks');
    const now = { effort: how.effort };
    // Its launch details come from /proc on this box, and a start on a box comes later.
    // A box's sessions run on that box's own login, so they have no account to move to.
    if (this.tmuxHost[tmuxName] || v.host) throw httpError(400, how.move ? `This session runs on ${this.tmuxHost[tmuxName] ?? v.host}, which uses its own Claude login; only sessions on ${boxName()} can move between accounts.` : bypassOnBoxRefusal((this.tmuxHost[tmuxName] ?? v.host)!));
    // Emergency off (the Mods window) restarts even while background work runs: that work may be the mod's.
    const busy = how.force ? [] : this.backgroundWork(v.id);
    if (busy.length) throw Object.assign(new Error(backgroundRefusal(busy)), { statusCode: 409 });
    if (!/^[0-9a-f-]{36}$/i.test(v.id)) throw new Error('Invalid session id');
    // Emergency off stops it wherever it was, so it hasn't finished: a helper stays open, the owner's to look at.
    if (how.force) this.keepHelper(v.id, 'restarted');
    const pane = await this.paneOf(tmuxName);
    // This pane's own Claude process (after /clear its argv still names the old id), else the one with this id in this pane.
    const args = (pane.pid !== undefined ? argsOfPid(pane.pid) : null) ?? launchArgs(v.id, '/proc', tmuxName) ?? [];
    const rec = v.launch;
    const folder = rec?.cwd ?? pane.startPath;
    if (!folder) throw new Error("Couldn't tell which folder this session was started in; nothing was restarted.");
    // Before the kill, everything start() will check (startCheck), so a refusal leaves the session running. A folder
    // session restarts as one (its folder rechecked with pickWhy, its own folder still usable). A project session
    // restarts only as a project session: never quietly as a folder session. A session from before CodeWorks recorded
    // the kind (or with no launch record) restarts as what its folder is now: a project session inside a project, else a
    // folder session if its folder may be one.
    const at = this.folderOf(folder);
    const asFolder = rec?.kind === 'folder' || (rec?.kind !== 'project' && at.kind === 'folder');
    let cwd: string;
    let stateDir: string | undefined;
    if (asFolder) {
      cwd = this.startCheck(folder, { allowFolder: true, asFolder: true }).cwd;
      stateDir = this.stateDirFor(rec?.stateDir ?? path.join(this.stateBase, v.id.slice(0, 8)));
    } else {
      cwd = this.projectStartDir(folder); // "not inside a configured project root" when the roots changed
      if (at.kind !== 'project') throw httpError(400, "This session's folder isn't inside a project any more, so it can't be restarted here; nothing was restarted. Close it and continue it from History.");
      this.startCheck(folder, {}); // start()'s own check, the same way
    }
    const model = rec?.model ?? modelAlias(flagValue(args, '--model')) ?? modelAlias(v.model);
    const effort = (isEffort(now.effort) ? now.effort : undefined) ?? v.effortNow ?? rec?.effort ?? flagValue(args, '--effort') ?? v.effortAtStart;
    const remoteControl = rec ? rec.remoteControl : args.includes('--remote-control');
    const snapshot = rec ? rec.snapshot : !(flagValue(args, '--append-system-prompt') ?? '').includes(skipSnapshotNote());
    // A coordinator session restarts as one (its agents are defined again, or Claude Code would drop the agent choice).
    const coordinator = rec ? rec.coordinator === true : flagValue(args, '--agent') === COORDINATOR_AGENT;
    const custom = this.names[v.id];
    const displayName = custom ? undefined : rec?.display ?? flagValue(args, '--name') ?? tmuxName;
    // The account it runs on now (its launch record, else its process's environment), and the one it restarts on.
    const from: AccountId = rec?.account ?? v.account ?? (pane.pid !== undefined ? accountOfPid(pane.pid) : null) ?? '1';
    const account: AccountId = how.move ? (from === '2' ? '1' : '2') : from;
    await this.accountFor({ project: cwd, account }); // refused here, the session still running
    how.move?.(account);
    const permissionMode = how.bypass ? 'bypassPermissions' : v.permissionMode ?? flagValue(args, '--permission-mode') ?? 'manual';
    const allowBypass = how.bypass ? true : v.bypassAvailable ?? args.includes('--allow-dangerously-skip-permissions');
    // Each feature launch part's New session value, given again (start() hands each part its saved carry, too).
    const parts = rec?.parts ? Object.fromEntries(Object.entries(rec.parts).filter(([, p]) => p?.options !== undefined).map(([id, p]) => [id, p.options])) : {};
    const start: StartOptions = {
      // No conversation saved yet (nothing was said): `--resume` would exit at once, so start fresh under the same id.
      ...(hasConversation(v.id) ? { resume: v.id } : { sessionId: v.id }),
      project: cwd, model, permissionMode, allowBypass, name: custom, displayName, effort, remoteControl, snapshot, account, coordinator,
      ...(Object.keys(parts).length ? { parts } : {}),
      ...(asFolder ? { allowFolder: true, stateDir } : {}),
    };
    return { v, tmuxName, pane, start, cwd, hasConversation: hasConversation(v.id), account, conversation: hasConversation };
  }

  /**
   * The middle of a relaunch: close the pane without marking the session ended, so its worksheet stays open and follows
   * it to the new pane. It stays `restarting` until reopen() ends the window.
   */
  private async closeForRelaunch(plan: RelaunchPlan, how: RelaunchHow): Promise<void> {
    const { v, tmuxName, pane } = plan;
    this.restarting.add(v.id);
    try { await this.tmux.kill(tmuxName); } catch (e) { this.restarting.delete(v.id); throw e; }
    delete this.tmuxMap[tmuxName];
    // Until the new pane is mapped the session stays the old pane's (paneFor), and no other start may take that name.
    this.restartingFrom.set(v.id, tmuxName);
    this.startingNames.set(tmuxName, Date.now());
    try {
      this.kv.set('tmuxMap', this.tmuxMap);
      v.tmux = undefined; v.activity = how.move ? `Moving to ${accountById(plan.account).name}` : how.bypass ? 'Restarting with Bypass allowed' : 'Restarting';
      // The old Claude finishes writing the conversation before the new one reads it (up to 5 s).
      for (let i = 0; i < 50 && pane.pid !== undefined && argsOfPid(pane.pid); i++) await new Promise((r) => setTimeout(r, 100));
      // The old pane's key goes once its Claude is gone (its last hooks still had it); start() then issues the new pane's.
      this.keys.revoke(tmuxName);
    } catch (e) { this.endRelaunchWindow(v.id, tmuxName); throw e; }
  }

  private endRelaunchWindow(id: string, tmuxName: string) { this.restarting.delete(id); this.restartingFrom.delete(id); this.startingNames.delete(tmuxName); }

  /**
   * The last part of a relaunch: start the same conversation again from the plan. Also how Sleep wakes a session
   * (`wake`: the session was closed a while ago, so there is no relaunch window to end and no old pane to name).
   */
  async reopen(plan: RelaunchPlan, wake = false): Promise<{ tmux: string; sessionId: string; cwd: string }> {
    const { v, tmuxName, cwd } = plan;
    if (wake) this.restarting.add(v.id);
    try {
      let opts = plan.start;
      // A restart looks again after the old pane closed: the old Claude finishes writing the conversation first.
      if (!wake && plan.conversation) {
        const { resume: _r, sessionId: _s, ...rest } = opts;
        opts = { ...rest, ...(plan.conversation(v.id) ? { resume: v.id } : { sessionId: v.id }) };
      }
      const r = await this.start(opts);
      this.endRelaunchWindow(v.id, tmuxName);
      return { ...r, cwd };
    } catch (e) {
      this.endRelaunchWindow(v.id, tmuxName);
      // Say so on its worksheet instead of leaving it "Restarting" with no pane.
      const why = `${wake ? 'Wake' : 'Restart'} failed: ${(e as Error).message}`.slice(0, 300);
      this.ingest({ ts: Date.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'cw_session_failed', summary: why, payload: { tmux: tmuxName } });
      v.status = 'failed'; v.since = Date.now(); v.needs = undefined; v.activity = why;
      this.schedulePush();
      throw e;
    }
  }

  /**
   * The start() options that bring an ended session's conversation back the way it was launched (Recovery): from its
   * saved launch record, nothing guessed. start() runs its own checks on them (startCheck, the account, the launch parts), so a
   * folder that has become unusable is refused there. Null for a session CodeWorks has no folder for, or on another box.
   */
  resumeOptionsOf(id: string): StartOptions | null {
    const v = this.views.get(id) as View | undefined;
    if (!v || v.host || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rec = v.launch;
    const folder = rec?.cwd ?? v.cwd;
    if (!folder) return null;
    const asFolder = rec?.kind === 'folder';
    const parts = rec?.parts ? Object.fromEntries(Object.entries(rec.parts).filter(([, p]) => p?.options !== undefined).map(([k, p]) => [k, p.options])) : {};
    return {
      resume: id, project: folder,
      ...(rec?.model ? { model: rec.model } : {}), ...(v.permissionMode ? { permissionMode: v.permissionMode } : {}),
      ...(v.bypassAvailable !== undefined ? { allowBypass: v.bypassAvailable } : {}),
      ...((v.effortNow ?? rec?.effort) ? { effort: v.effortNow ?? rec?.effort } : {}), remoteControl: rec?.remoteControl === true, snapshot: rec?.snapshot !== false,
      ...(rec?.account ? { account: rec.account } : {}), ...(rec?.coordinator ? { coordinator: true } : {}),
      ...(this.names[id] ? { name: this.names[id] } : rec?.display ? { displayName: rec.display } : {}),
      ...(Object.keys(parts).length ? { parts } : {}),
      ...(asFolder ? { allowFolder: true, ...(rec?.stateDir ? { stateDir: rec.stateDir } : {}) } : {}),
    };
  }

  /** Forget what a session was lost with (the Recovery screen was dismissed for it). */
  clearLost(id: string): boolean {
    const v = this.views.get(id);
    if (!v?.lost) return false;
    delete v.lost;
    this.schedulePush();
    return true;
  }

  /* ---------------- Sleep (features/sleep/) ---------------- */

  /** What is saved for a sleeping session, or undefined. */
  sleeperOf(id: string): SleepRecord | undefined { return Object.hasOwn(this.sleepers, id) ? this.sleepers[id] : undefined; }
  /** Every sleeping session's id. */
  sleepingIds(): string[] { return Object.keys(this.sleepers); }

  /**
   * Put a running session to sleep: close its Claude the way the End button does, keep the conversation on disk and
   * everything it was launched with in CodeWorks' database, and mark the view asleep. The checks are Restart's (it
   * refuses while background work runs, and for a session on another box); the caller has made the idle checks. A
   * session with nothing said yet can't sleep (there is nothing to resume).
   */
  async sleepSession(tmuxName: string, hasConversation: (id: string) => boolean, o: { auto?: boolean; activity?: string } = {}): Promise<{ id: string; at: number }> {
    const plan = await this.relaunchPlan(tmuxName, hasConversation, {});
    if (!plan.hasConversation) throw httpError(400, 'Nothing has been said in this session yet, so there is no conversation to wake it with. Sleep left it running.');
    const id = plan.v.id;
    const at = Date.now();
    this.sleepers[id] = { at, was: tmuxName, ...(o.auto ? { auto: true } : {}), start: plan.start };
    this.kv.set('sleepers', this.sleepers);
    // Marked before the pane closes, so Up next never sees a moment when it has neither a pane nor the mark (that reads as ended).
    const v = this.views.get(id);
    if (v) v.asleep = { at, ...(o.auto ? { auto: true as const } : {}) };
    try {
      await this.kill(tmuxName, o.activity ?? 'Asleep: closed to free its memory. Wake it to carry on.');
    } catch (e) { delete this.sleepers[id]; this.kv.set('sleepers', this.sleepers); if (v) delete v.asleep; throw e; }
    // The old Claude finishes writing the conversation before anyone can wake it (up to 5 s), as a restart waits.
    for (let i = 0; i < 50 && plan.pane.pid !== undefined && argsOfPid(plan.pane.pid); i++) await new Promise((r) => setTimeout(r, 100));
    this.ingest({ ts: Date.now(), session_id: id, project: plan.v.project, agent: 'main', kind: 'cw_session_asleep', summary: o.activity ?? 'Asleep: closed to free its memory.', payload: { tmux: tmuxName, auto: !!o.auto } });
    this.schedulePush();
    return { id, at };
  }

  private waking = new Set<string>();
  /** Wake a sleeping session: the same conversation and settings, started again. It keeps the helper record (a wake is not a Resume by the owner). */
  async wakeSession(id: string): Promise<{ tmux: string; sessionId: string; cwd: string }> {
    const rec = this.sleeperOf(id);
    const v = this.views.get(id);
    if (!rec || !v) throw httpError(404, 'That session is not asleep.');
    if (this.waking.has(id)) throw httpError(409, 'That session is already waking.');
    this.waking.add(id);
    try {
      const plan: RelaunchPlan = { v, tmuxName: '', pane: {}, start: rec.start, cwd: rec.start.project, hasConversation: true, account: rec.start.account ?? '1' };
      const r = await this.reopen(plan, true);
      this.ingest({ ts: Date.now(), session_id: id, project: v.project, agent: 'main', kind: 'cw_session_woke', summary: 'Woke from sleep: the same conversation, started again.', payload: { tmux: r.tmux } });
      return r;
    } finally { this.waking.delete(id); }
  }

  async kill(tmuxName: string, activity = 'Closed from CodeWorks'): Promise<void> {
    const host = this.tmuxHost[tmuxName];
    if (host && this.boxTakenOff(host)) {
      // Nothing to contact: the box is no longer CodeWorks' to reach. Its session ends here, as reconcile would end it.
      if (this.forgetTakenOff(host, (n) => n === tmuxName)) {
        this.kv.set('tmuxMap', this.tmuxMap);
        this.kv.set('tmuxHost', this.tmuxHost);
        this.hostsDirty = false;
        this.schedulePush();
      }
      return;
    }
    // Other boxes switched off: CodeWorks doesn't reach any box, so nothing can be closed there. The box is still listed
    // and its session stays as it is, mapped, until the switch is on again.
    if (host && this.boxesOff()) {
      const box = (this.settings.get().boxes ?? []).find((b) => b.id === host) ?? { id: host, label: host };
      throw httpError(409, `Other boxes is turned off (Settings › Features), so CodeWorks doesn't reach ${box.label} (${box.id}) and nothing was closed there. Turn it on to close this session.`);
    }
    try {
      await this.tmuxOf(tmuxName).kill(tmuxName);
    } catch (e) {
      // On a box that can't be reached the session stays as it is (nothing was closed), and the owner is told so in the words
      // every unreachable box uses (503).
      if (host && e instanceof HostUnreachable) {
        const box = (this.settings.get().boxes ?? []).find((b) => b.id === host) ?? { id: host, label: host };
        throw boxDown(box, `${unreachableWhy(e)}; nothing was closed there`);
      }
      // The box answered that the tmux session isn't there (it already ended, or its tmux server did): it is closed.
      if (!(host && e instanceof RemoteCommandError && TMUX_GONE.test(e.stderr))) throw e;
    }
    const id = this.tmuxMap[tmuxName];
    const v = id ? this.views.get(id) : undefined;
    if (v) { v.status = 'done'; v.since = Date.now(); v.activity = activity; v.tmux = undefined; v.hostDown = undefined; }
    if (id) this.closedAt.set(id, Date.now());
    if (!host) this.keys.revoke(tmuxName);
    if (Object.hasOwn(this.launchFiles, tmuxName)) { removeLaunchSettings(this.launchFiles[tmuxName], this.launchDir); delete this.launchFiles[tmuxName]; this.kv.set('launchFiles', this.launchFiles); }
    delete this.tmuxMap[tmuxName];
    this.kv.set('tmuxMap', this.tmuxMap);
    this.forgetHost(tmuxName);
    this.schedulePush();
  }

  /** When sessions were closed from CodeWorks in the last ENDED_GRACE_MS, by session id (memory only). */
  private closedAt = new Map<string, number>();
  /**
   * True when this session was closed from CodeWorks a moment ago: a Claude being closed sends its last hooks after its
   * pane has gone, and one from before session keys sends them with the shared key (routes/hooks.ts claimRefusal).
   */
  justClosed(id: string): boolean {
    const now = Date.now();
    for (const [k, at] of this.closedAt) if (now - at >= ENDED_GRACE_MS) this.closedAt.delete(k);
    return this.closedAt.has(id);
  }

  /** The box a tmux session runs on, or undefined for this server. */
  hostOf(tmuxName: string): string | undefined { return this.tmuxHost[tmuxName]; }

  /** Record that this tmux session runs on that box (a start there). */
  noteHost(tmuxName: string, host: string) {
    this.tmuxHost[tmuxName] = host;
    this.kv.set('tmuxHost', this.tmuxHost);
  }

  private forgetHost(tmuxName: string) {
    if (!(tmuxName in this.tmuxHost)) return;
    delete this.tmuxHost[tmuxName];
    this.kv.set('tmuxHost', this.tmuxHost);
  }

  /**
   * Whether this box was taken off Settings' box list (not merely down). Without the box dependency (tests, older code)
   * nothing can tell, so no box counts as taken off.
   */
  private boxTakenOff(host: string): boolean {
    const b = this.remote.boxes;
    if (!b) return false;
    return !(b.listed ? b.listed() : b.ids()).includes(host);
  }

  /**
   * Sessions on a box taken off the list: marked done and their names forgotten, without contacting anything (whatever
   * still runs there is left as it was). `which` narrows it to some of that box's names. True when one was forgotten;
   * the caller saves tmuxMap; tmuxHost is marked dirty.
   */
  private forgetTakenOff(host: string, which: (name: string) => boolean = () => true): boolean {
    let changed = false;
    for (const [name, h] of Object.entries(this.tmuxHost)) {
      if (h !== host || !which(name)) continue;
      const id = this.tmuxMap[name];
      const v = id ? this.views.get(id) : undefined;
      if (v) {
        v.tmux = undefined; v.hostDown = undefined;
        // As when a pane ends (reconcileOn): a session that failed keeps saying why.
        if (v.status !== 'failed') { v.status = 'done'; v.since = Date.now(); v.needs = undefined; v.activity = TAKEN_OFF; }
      }
      delete this.tmuxMap[name];
      delete this.tmuxHost[name];
      this.hostsDirty = true;
      changed = true;
    }
    // Its dead panes waiting to be removed are left on the box too: nothing is sent to a box taken off the list.
    let dropped = false;
    for (const [k, d] of this.deadSince) if (d.host === host && which(d.name)) { this.deadSince.delete(k); dropped = true; }
    if (dropped) this.saveDead();
    return changed;
  }

  /** Other boxes is switched off (features/remote-boxes); absent: on. */
  private boxesOff(): boolean { return !!this.remote.enabled && !this.remote.enabled(); }

  /**
   * The tmux a session's pane lives in: this server's own, or its box's. A box no longer on the list (or not reachable
   * through the registry) throws HostUnreachable, so nothing is ever sent to this server's tmux in its place.
   */
  private tmuxOf(tmuxName: string): Tmux {
    const host = this.tmuxHost[tmuxName];
    if (!host) return this.tmux;
    if (this.boxesOff()) throw new HostUnreachable(host, 'Other boxes is turned off (Settings › Features)');
    const t = this.remote.boxes?.tmux(host);
    if (!t) throw new HostUnreachable(host, 'that box is not on the box list');
    return t;
  }

  /**
   * The tmux a session's pane lives in, for the routes that read its screen or type into it: this server's own for a name
   * not mapped to a box, else that box's (throws HostUnreachable for a box no longer on the list). See
   * services/sessionTmux.ts, which the routes go through.
   */
  tmuxFor(tmuxName: string): Tmux { return this.tmuxOf(tmuxName); }

  /** Every box that has, or may have, CodeWorks sessions: the boxes on the list and any box a session is mapped to. */
  private boxIds(): string[] {
    return [...new Set([...(this.remote.boxes?.ids() ?? []), ...Object.values(this.tmuxHost)])];
  }

  /**
   * The next free tmux name for a session of this project, on this server or (host) on that box ('<box>:<project>' or a
   * bare project name → cw-<box>-<project>-<n>). With boxes, a name is never one in use anywhere: on this box, on any
   * box that answers, or remembered for a box that doesn't, because a local project named like '<box>-<x>' would
   * otherwise get a box session's name. Throws HostUnreachable when the box it is for can't be reached. With no boxes and
   * no box sessions it is exactly Tmux.nextName.
   */
  async nextName(project: string, host?: string): Promise<string> {
    const boxes = this.boxIds();
    if (!host && !boxes.length) {
      // A name missing from tmux at one check is still this session's until the next check confirms it is gone (reconcile),
      // so a new session never takes it in between.
      const waiting = [...this.missing.values()].filter((m) => !m.host && this.tmuxMap[m.name] === m.id).map((m) => m.name);
      // Nor a name another start holds right now (it is not in tmux until that start creates it).
      if (!waiting.length) {
        const first = await this.tmux.nextName(project);
        if (!this.starting().includes(first)) return first;
      }
      return freeName('cw-', project, new Set([...(await this.tmux.list()).map((x) => x.name), ...waiting, ...this.starting()]));
    }
    const label = host && !project.startsWith(`${host}:`) ? `${host}:${project}` : project;
    const taken = new Set([...Object.keys(this.tmuxMap), ...Object.keys(this.tmuxHost), ...this.starting()]);
    // Every box at once, each given nextNameBoxMs: a box that doesn't answer in time counts with the names remembered for
    // it (already in `taken`), so a start never waits on a box longer than that. Only a start on that box itself fails.
    const limit = this.nextNameBoxMs;
    const lists = [...new Set([...boxes, ...(host ? [host] : [])])].map(async (id) => {
      const t = this.remote.boxes?.tmux(id);
      try {
        if (!t) throw new HostUnreachable(id, 'that box is not on the box list');
        // The box being started on gets SshBox.run's own time limit: its list must answer for the start to go ahead, and
        // a slow box that does answer is still a box to start on. Only the other boxes are held to the naming limit.
        const listed = id === host ? await t.list() : await withTimeout(t.list({ timeoutMs: limit }), limit, () => new HostUnreachable(id, `it didn't answer within ${Math.round(limit / 100) / 10} s`));
        for (const s of listed) taken.add(s.name);
      } catch (e) {
        if (id === host) throw e; // a session can't start on a box that doesn't answer
      }
    });
    const [here] = await Promise.all([this.tmux.list(), ...lists]);
    for (const s of here) taken.add(s.name);
    return freeName('cw-', label, taken);
  }

  /** How long nextName waits on each box's tmux list (tests make it short). */
  nextNameBoxMs = 3000;

  /** Called after CodeWorks sends input so the UI reacts before the next hook arrives. */
  markAnswered(tmuxName: string) {
    const v = this.get(tmuxName);
    if (v && v.status === 'needs_input') { v.status = 'working'; v.since = Date.now(); v.needs = undefined; this.schedulePush(); }
  }

  /** Sessions where the owner answered "No" to Claude Code's folder-trust question: when Claude Code then closes, that's done, not a crash. */
  private trustDeclined = new Set<string>();
  noteTrustDeclined(tmuxName: string) {
    const v = this.get(tmuxName);
    if (v) this.trustDeclined.add(v.id);
  }

  /**
   * Dead panes reconcile has seen and not yet removed, by box and name (deadKey), kept apart from tmuxMap: a dead pane's
   * name leaves tmuxMap on the pass that finds it, and the pane is removed on a later pass (kv 'deadPanes', so a restart
   * doesn't leave it behind).
   */
  private deadSince = new Map<string, DeadPane>();
  private saveDead() { this.kv.set('deadPanes', [...this.deadSince.values()]); }
  /** Boxes whose tmux list is still running from an earlier pass (a slow box is skipped, not queued). */
  private reconciling = new Set<string>();
  /** tmuxHost lost a name during reconcile and must be saved. */
  private hostsDirty = false;
  /** Names missing from their tmux's list at the last check, by deadKey: the next check that misses them too ends them. */
  private missing = new Map<string, MissingPane>();
  /** Each mapped name's tmux session as the last check that listed it saw it, by deadKey. */
  private paneSeen = new Map<string, PaneSeen>();
  /** Sessions ended because their tmux session vanished, by deadKey, until linked back or a day has passed. */
  private vanished = new Map<string, VanishedPane>();
  private saveVanished() { this.kv.set('vanishedPanes', [...this.vanished.values()]); }
  /**
   * Reconcile with tmux: drop tmux names that no longer exist, mark their sessions done. This server's sessions are checked
   * against its own tmux; then each box's against that box's tmux. A box that can't be reached changes nothing about its
   * sessions (they are marked hostDown, never done, and keep their names); one that answers is handled like this box.
   * A tmux session that is simply not listed any more ends its session only at the second check in a row that misses it
   * (a dead pane, Claude having exited, ends it at once), and one that shows up again later is linked back. When
   * this server's tmux can't be asked at all, nothing about its sessions changes on that pass.
   */
  async reconcile(): Promise<void> {
    // The vanishedAt of every session this pass ends by vanishing, here and on the boxes: they vanished at once.
    const at = Date.now();
    // The names this pass may end are the ones that lived here before the list was asked for: a session started while the
    // list was on its way isn't in it yet, and must not be taken for one that ended.
    const local = this.snapshotNames(undefined);
    let here: TmuxSession[] | null = null;
    const listedAt = Date.now();
    try {
      here = await this.tmux.list();
    } catch (e) {
      // Not tmux saying no server runs (Tmux.list takes that as no sessions): the check itself failed, so it tells nothing.
      // Nor does it stand between two misses: a name missed before it must be missed at two good checks in a row again.
      this.forgetMisses(undefined);
      if (this.remote.health) this.remote.health.lastError = { message: `Couldn't list ${boxName()}'s tmux sessions, so none was marked ended: ${(e as Error).message.split('\n')[0]}`.slice(0, 300), at: Date.now() };
    }
    let changed = here ? await this.reconcileOn(this.tmux, here, local, undefined, at) : false;
    // A pane that ended takes its key with it, as reconcile decided: a dead pane at once, one tmux left out only once it is
    // ended and can no longer be linked back (services/sessionKeys.ts sweep). A pane starting now keeps its key too.
    if (here) {
      const live = new Set([
        ...here.filter((t) => !t.dead).map((t) => t.name),
        ...Object.keys(this.tmuxMap).filter((n) => !(n in this.tmuxHost)),
        ...[...this.vanished.values()].filter((p) => !p.host).map((p) => p.name),
        ...this.starting(),
      ]);
      this.keys.sweep(live, listedAt);
      this.sweepLaunchFiles(live);
    }
    // Only boxes that have CodeWorks sessions or dead panes to remove: a box with neither has nothing to reconcile, so it
    // costs no SSH call.
    const hosts = new Set([...Object.values(this.tmuxHost), ...[...this.deadSince.values()].flatMap((d) => (d.host ? [d.host] : []))]);
    const results = await Promise.all([...hosts].map((id) => this.reconcileBox(id, at)));
    changed = results.some(Boolean) || changed;
    // Forget finished external sessions after 24h so the list stays readable.
    const cutoff = Date.now() - 24 * 3600_000;
    // A session lost with its tmux session counts from the loss, so one idle for a day before a reboot still reaches Recovery.
    for (const [id, v] of this.views) if (!v.tmux && !v.asleep && Math.max(v.lastEventAt, v.lost?.at ?? 0) < cutoff) { this.views.delete(id); changed = true; }
    for (const id of this.askedHelpers.keys()) if (!this.views.has(id)) this.askedHelpers.delete(id);
    for (const [k, p] of this.vanished) if (Date.now() - p.at > VANISHED_KEEP_MS || !this.views.has(p.id)) { this.vanished.delete(k); this.vanishedDirty = true; }
    // Names no longer mapped to the session they were noted for (closed, moved, or their box taken off the list).
    for (const [k, m] of this.missing) if (this.tmuxMap[m.name] !== m.id) this.missing.delete(k);
    for (const [k, p] of this.paneSeen) if (this.tmuxMap[k.slice(k.indexOf('\n') + 1)] !== p.id) this.paneSeen.delete(k);
    if (this.vanishedDirty) { this.vanishedDirty = false; this.saveVanished(); }
    if (changed) { this.kv.set('tmuxMap', this.tmuxMap); this.schedulePush(); }
    if (this.hostsDirty) { this.hostsDirty = false; this.kv.set('tmuxHost', this.tmuxHost); }
  }

  /** Forget the misses noted on this tmux (undefined: this server's), after a check of it that failed. */
  private forgetMisses(host: string | undefined) {
    for (const [k, m] of this.missing) if (m.host === host) this.missing.delete(k);
  }

  /** vanished changed during reconcile and must be saved. */
  private vanishedDirty = false;

  /**
   * The owner dismissed the title bar's "sessions vanished" alert for the check at `at`: those sessions stop counting for it.
   * They can still be linked back. True when one was cleared.
   */
  dismissVanished(at: number): boolean {
    let changed = false;
    for (const v of this.views.values()) if (v.vanishedAt === at) { delete v.vanishedAt; changed = true; }
    if (changed) this.schedulePush();
    return changed;
  }

  /** One box's part of reconcile (the pass started at `at`). True when something changed. */
  private async reconcileBox(host: string, at: number): Promise<boolean> {
    if (this.reconciling.has(host)) return false;
    // Taken off Settings' list: its sessions end here and their names go, and nothing is sent to the box.
    if (this.boxTakenOff(host)) return this.forgetTakenOff(host);
    // Other boxes switched off: CodeWorks holds no connection, so it can't tell what runs there. Its sessions stay as they
    // are, said not reachable, and are checked again once the switch is on.
    if (this.remote.enabled && !this.remote.enabled()) { this.forgetMisses(host); return this.markHostDown((name) => this.tmuxHost[name] === host, true); }
    this.reconciling.add(host);
    const mine = (name: string) => this.tmuxHost[name] === host;
    const before = this.snapshotNames(host);
    try {
      const t = this.remote.boxes?.tmux(host);
      let all;
      try {
        if (!t) throw new HostUnreachable(host, 'that box is not on the box list');
        all = await t.list();
      } catch (e) {
        if (!(e instanceof HostUnreachable) && this.remote.health) {
          this.remote.health.lastError = { message: `Box ${host}: couldn't list its tmux sessions: ${(e as Error).message}`.slice(0, 300), at: Date.now() };
        }
        // Couldn't tell what runs there: leave its sessions exactly as they are, only saying the box didn't answer. A miss
        // noted before it no longer counts: two misses must come at two good checks in a row.
        this.forgetMisses(host);
        return e instanceof HostUnreachable ? this.markHostDown(mine, true) : false;
      }
      const up = this.markHostDown(mine, false);
      return (await this.reconcileOn(t, all, before, host, at)) || up;
    } finally {
      this.reconciling.delete(host);
    }
  }

  /**
   * The tmux names mapped now to this box (undefined: this server), with their sessions, as a test for later: a name passes
   * only while it is still mapped to the same session on the same box.
   */
  private snapshotNames(host: string | undefined): (name: string) => boolean {
    const snap = new Map<string, string>();
    for (const [name, id] of Object.entries(this.tmuxMap)) if (this.tmuxHost[name] === host) snap.set(name, id);
    return (name) => snap.has(name) && this.tmuxMap[name] === snap.get(name) && this.tmuxHost[name] === host;
  }

  /** Set or clear hostDown on the views of these tmux names. True when one changed. */
  private markHostDown(names: (name: string) => boolean, down: boolean): boolean {
    let changed = false;
    for (const [name, id] of Object.entries(this.tmuxMap)) {
      const v = this.views.get(id);
      if (!names(name) || !v || !!v.hostDown === down) continue;
      if (down) v.hostDown = true; else delete v.hostDown;
      changed = true;
    }
    return changed;
  }

  /**
   * reconcile over one tmux (this box's, host undefined, or box host's) and the names that live there, given its session
   * list, for the pass that started at `at`. True when the name map changed.
   */
  private async reconcileOn(tmux: Tmux, all: Awaited<ReturnType<Tmux['list']>>, ours: (name: string) => boolean, host: string | undefined, at: number): Promise<boolean> {
    // A pane whose program exited (Claude typed `exit`, crashed) is kept by remain-on-exit. Once the session it
    // belonged to is gone, remove the dead tmux session so its worksheet closes and nothing types into a corpse.
    // If Claude died without saying goodbye (no SessionEnd: crash, failed start), keep its last words as the reason and
    // mark it failed (its worksheet stays open to show why); remove the pane after a minute.
    const deadNow = new Set(all.filter((x) => x.dead).map((x) => x.name));
    let deadChanged = false;
    // A pane already gone (closed by hand, its tmux restarted) or no longer dead has nothing left to remove.
    for (const [k, d] of this.deadSince) if (d.host === host && !deadNow.has(d.name)) { this.deadSince.delete(k); deadChanged = true; }
    for (const d of all.filter((x) => x.dead)) {
      const key = deadKey(d.name, host);
      let seen = this.deadSince.get(key);
      // The same name with another created time is another pane (a session started or resumed under the name after the
      // one seen here went): it is looked at afresh, so a second crash is reported too.
      if (seen && seen.created !== undefined && typeof d.created === 'number' && seen.created !== d.created) {
        this.deadSince.delete(key);
        deadChanged = true;
        seen = undefined;
      }
      if (!seen) {
        const id = this.tmuxMap[d.name];
        if (!id || !ours(d.name)) continue;
        const v = this.views.get(id);
        this.deadSince.set(key, { name: d.name, ...(host ? { host } : {}), id, at: Date.now(), ...(typeof d.created === 'number' ? { created: d.created } : {}) });
        deadChanged = true;
        if (v && this.trustDeclined.delete(v.id)) {
          v.status = 'done'; v.since = Date.now(); v.needs = undefined;
          v.activity = 'Claude Code closed: you answered No when it asked whether to trust this folder.';
        } else if (v && v.status !== 'done' && (!v.tmux || v.tmux === d.name)) {
          // Not when the conversation already runs in another pane (resumed after /exit before this pass): that one is live.
          // Reported once per pane: a pane already in deadSince never gets here again, so it isn't a second failure. A
          // session that failed for another reason (an API error ending a turn) and then crashed is still reported.
          const last = (await tmux.screen(d.name).catch(() => '')).split('\n').map((l) => l.trim()).filter((l) => l && !/^Pane is dead/i.test(l)).slice(-4).join(' · ');
          this.ingest({ ts: Date.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'cw_session_failed', summary: `Claude exited unexpectedly${last ? ': ' + last.slice(0, 300) : ''}`, payload: { tmux: d.name }, ...(v.host ? { host: v.host } : {}) });
          v.status = 'failed'; v.activity = `Claude exited unexpectedly${last ? ': ' + last.slice(0, 300) : ''}`;
        }
        continue;
      }
      // The name now belongs to another session (this pane was closed and the name started again): not this pane.
      const owner = this.tmuxMap[d.name];
      if (owner && owner !== seen.id) { this.deadSince.delete(key); deadChanged = true; continue; }
      if (Date.now() - seen.at < 60_000 && this.views.get(seen.id ?? '')?.status === 'failed') continue;
      // Forgotten only once the pane is gone: a kill that failed (a box that dropped) is tried again on the next pass,
      // instead of the pane being taken for one that just died. On this server a failure isn't a network blip, so the first
      // one is noted in health (once per pane, not on every pass).
      try {
        // By tmux's id for this dead pane's session, not its name: a session started under the freed name since the list
        // was read is another session, and must never be the one killed.
        if (d.id) await tmux.killId(d.id); else await tmux.kill(d.name);
        this.deadSince.delete(key); deadChanged = true;
      } catch (e) {
        if (!host && !seen.killNoted && this.remote.health) {
          seen.killNoted = true;
          deadChanged = true;
          this.remote.health.lastError = { message: `Couldn't remove the dead tmux session ${d.name}: ${(e as Error).message.split('\n')[0]}`.slice(0, 300), at: Date.now() };
        }
      }
    }
    if (deadChanged) this.saveDead();
    const live = new Map(all.filter((x) => !x.dead).map((s) => [s.name, s]));
    const listed = new Set(all.map((s) => s.name));
    let changed = false;
    // A name that went missing and was then closed, moved or taken by another session since has nothing left to confirm.
    for (const [k, m] of this.missing) if (m.host === host && this.tmuxMap[m.name] !== m.id) this.missing.delete(k);
    for (const [k, p] of this.paneSeen) if (k.startsWith(`${host ?? ''}\n`) && this.tmuxMap[k.slice(k.indexOf('\n') + 1)] !== p.id) this.paneSeen.delete(k);
    for (const [name, id] of Object.entries(this.tmuxMap)) {
      if (!ours(name)) continue;
      const key = deadKey(name, host);
      const v = this.views.get(id);
      const running = live.get(name);
      if (running) {
        this.missing.delete(key);
        this.paneSeen.set(key, { id, created: running.created, ...(running.id ? { tmuxId: running.id } : {}) });
        if (v && !v.tmux) { v.tmux = name; changed = true; }
        continue;
      }
      // A dead pane (Claude exited) ends its session at once. A name tmux doesn't list at all may be one check gone wrong,
      // so it ends only when the check before missed it too.
      const vanishing = !listed.has(name);
      if (vanishing && this.missing.get(key)?.id !== id) { this.missing.set(key, { name, ...(host ? { host } : {}), id }); continue; }
      this.missing.delete(key);
      const seen = this.paneSeen.get(key);
      this.paneSeen.delete(key);
      delete this.tmuxMap[name];
      if (name in this.tmuxHost) { delete this.tmuxHost[name]; this.hostsDirty = true; }
      // A view that moved on to another pane (resumed after /exit) keeps that pane and its status.
      if (v && (!v.tmux || v.tmux === name)) {
        if (vanishing) {
          // Kept so the same tmux session is linked back if it shows up again (never without knowing which one it was).
          if (seen) { this.vanished.set(key, { name, ...(host ? { host } : {}), id, created: seen.created, ...(seen.tmuxId ? { tmuxId: seen.tmuxId } : {}), at: Date.now() }); this.vanishedDirty = true; }
          v.vanishedAt = at;
          v.lost = { at, was: v.status }; // before the status below overwrites it
        }
        v.tmux = undefined; if (v.status !== 'failed') { v.status = 'done'; }
      }
      changed = true;
    }
    return this.linkBack(all, host) || changed;
  }

  /**
   * Link back a session that was ended because its tmux session vanished, when that same tmux session (same tmux id and
   * created time) is listed running again under its name and nothing else has taken either since: not the name, and not
   * the conversation (resumed in another pane, it stays there). It comes back idle, with no needs-you: what it was doing
   * when it vanished may be long over (a question answered in its terminal meanwhile), and its next event or check sets
   * what it is doing now. True when one was.
   */
  private linkBack(all: TmuxSession[], host: string | undefined): boolean {
    let changed = false;
    for (const s of all) {
      const key = deadKey(s.name, host);
      const p = this.vanished.get(key);
      if (!p || s.dead) continue;
      const same = s.created === p.created && (p.tmuxId === undefined || s.id === p.tmuxId);
      const v = this.views.get(p.id);
      // Another tmux session under that name, the name mapped again, or the session gone: nothing to link back.
      if (!same || this.tmuxMap[s.name] || !v || v.host !== host) { this.vanished.delete(key); this.vanishedDirty = true; continue; }
      if (v.tmux || Object.values(this.tmuxMap).includes(p.id)) {
        if (this.remote.health) this.remote.health.lastError = { message: `The tmux session ${s.name} showed up again, but its conversation already runs in ${v.tmux ?? 'another pane'}; it wasn't linked back. Two Claudes may now be working on that conversation: close one.`.slice(0, 300), at: Date.now() };
        this.vanished.delete(key); this.vanishedDirty = true;
        continue;
      }
      this.tmuxMap[s.name] = p.id;
      if (host) { this.tmuxHost[s.name] = host; this.hostsDirty = true; }
      v.tmux = s.name;
      if (v.status === 'done') { v.status = 'idle'; v.since = Date.now(); v.needs = undefined; }
      delete v.vanishedAt; delete v.lost;
      this.paneSeen.set(key, { id: p.id, created: s.created, ...(s.id ? { tmuxId: s.id } : {}) });
      this.vanished.delete(key); this.vanishedDirty = true;
      changed = true;
    }
    return changed;
  }

  /**
   * Fold one `claude agents --json` record in. `box`: the box whose `claude agents` listed it (undefined: this box); a
   * record only ever changes a session on the box that reported it.
   */
  applyAgent(rec: { sessionId?: string; state?: string; status?: string; cwd?: string; name?: string; kind?: string; waitingFor?: string }, box?: string, account?: AccountId) {
    if (!rec.sessionId) return;
    const v = this.views.get(rec.sessionId) as View | undefined;
    if (!v) return; // only track sessions we have seen events for or launched
    if (v.host !== box) return;
    // `account`: the Claude account whose list this came from (this box's two lists, agents.ts). A session CodeWorks
    // launched keeps its launch account, and the other account's list is ignored for it (for a few seconds after a move
    // the old account still lists the conversation); one CodeWorks didn't start takes the account that lists it.
    if (account !== undefined && box === undefined && (v.launch?.account ?? v.account ?? '1') !== account) {
      if (v.launch) return;
      v.account = account === '2' ? account : undefined;
      this.schedulePush();
    }
    if (rec.name && !v.name) v.name = rec.name;
    // What the windows show of it: its status and what it needs the owner for (a box session's needs-you message changes
    // with the list while its status stays needs_input).
    const shown = () => JSON.stringify([v.status, v.needs?.kind ?? null, v.needs?.message ?? null]);
    const before = shown();
    applyAgentState(v, rec.state ?? rec.status ?? '', Date.now(), rec.waitingFor);
    if (before !== shown()) this.schedulePush();
  }

  /** Box panes' first process (Claude: tmux runs it directly), by deadKey, with the session the pane was mapped to then. */
  private panePids = new Map<string, { pid: number; id: string }>();

  /**
   * /clear in a session on a box. No hooks reach CodeWorks from a box, so followClear never sees it; the box's own
   * `claude agents` list does: a record whose pid is the pid of one of that box's CodeWorks panes, under another session
   * id than the pane's, means that pane's Claude now runs a new conversation. The pane, its name and the worksheet move
   * to the new id as followClear moves them (the old conversation is done, as after a /clear here), so the log copy
   * follows the new conversation's file. Only panes on the box that listed the record; pane pids are read once per pane
   * (tmux display-message through the box's tmux) and kept while the pane stays mapped to the same session.
   */
  async followBoxClear(box: string, recs: ReadonlyArray<{ sessionId?: string; pid?: number }>): Promise<void> {
    const mapped = new Set(Object.values(this.tmuxMap));
    const fresh = recs.filter((r) => typeof r.pid === 'number' && Number.isInteger(r.pid) && r.pid > 0 && typeof r.sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(r.sessionId) && !mapped.has(r.sessionId));
    for (const [k, e] of this.panePids) {
      const [h, name] = k.split('\n');
      if (this.tmuxHost[name] !== h || this.tmuxMap[name] !== e.id) this.panePids.delete(k);
    }
    if (!fresh.length) return;
    const names = Object.keys(this.tmuxHost).filter((n) => this.tmuxHost[n] === box && this.tmuxMap[n]);
    const byPid = new Map<number, string>();
    for (const name of names) {
      const key = deadKey(name, box);
      let e = this.panePids.get(key);
      if (!e) {
        const id = this.tmuxMap[name];
        const { pid } = await this.paneOf(name);
        // The pane may have moved while its pid was read: keep it only for the session it was read for.
        if (pid === undefined || this.tmuxMap[name] !== id || this.tmuxHost[name] !== box) continue;
        e = { pid, id };
        this.panePids.set(key, e);
      }
      byPid.set(e.pid, name);
    }
    const pids = new Map<number, number>();
    for (const r of fresh) pids.set(r.pid!, (pids.get(r.pid!) ?? 0) + 1);
    let moved = false;
    for (const r of fresh) {
      const name = byPid.get(r.pid!);
      if (!name || pids.get(r.pid!) !== 1) continue; // not a CodeWorks pane, or two conversations under one pid
      const oldId = this.tmuxMap[name];
      const newId = r.sessionId!;
      const entry = this.panePids.get(deadKey(name, box));
      if (!oldId || oldId === newId || this.tmuxHost[name] !== box || entry?.id !== oldId) continue;
      if (Object.values(this.tmuxMap).includes(newId)) continue;
      const known = this.views.get(newId);
      if (known && known.host !== box) continue; // a conversation of another box (or this one) is never moved here
      const old = this.views.get(oldId);
      const now = Date.now();
      this.movePane(name, oldId, newId, now, box, old?.project ?? known?.project ?? '');
      if (old) { old.status = 'done'; old.since = now; old.needs = undefined; old.hostDown = undefined; old.activity = 'Cleared with /clear: the conversation goes on as a new session in the same pane'; }
      entry.id = newId;
      moved = true;
    }
    if (moved) this.schedulePush();
  }

  /**
   * A session that `claude agents` no longer lists as running, with no CodeWorks tmux and no events for 2 minutes,
   * has exited without a SessionEnd (killed, crashed, closed terminal). Stop showing it as working / needing the owner.
   * Only this box's `claude agents` calls it, so sessions on other boxes are never touched here; `liveIds` is both
   * accounts' lists together, and it isn't called at all in a round where either list failed (agents.ts).
   */
  reapMissing(liveIds: Set<string>, now = Date.now()) {
    let changed = false;
    for (const v of this.views.values()) {
      if (v.host || v.tmux || liveIds.has(v.id) || v.status === 'done' || v.status === 'failed') continue;
      if (now - v.lastEventAt < 120_000) continue;
      v.status = 'done'; v.since = now; v.needs = undefined; v.subagents = []; v.activity = 'Session is no longer running';
      changed = true;
    }
    if (changed) this.schedulePush();
  }

  schedulePush() {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      this.bus.broadcast({ t: 'sessions', sessions: this.list() });
      // The newest 100, and always the sleeping ones: a sleeper's view is how it is found and woken.
      const all = this.list();
      this.kv.set('sessionViews', [...all.filter((v) => v.asleep), ...all.filter((v) => !v.asleep)].slice(0, Math.max(100, all.filter((v) => v.asleep).length)).filter((v, i, a) => a.indexOf(v) === i));
    }, 150);
  }
}
