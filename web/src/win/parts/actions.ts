import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { go } from '../nav';
import { useWorkbook } from '../workbook';
import { post } from '../screens/bus';
import { SCREEN } from '../screens/protocol';
import type { SessionView, Settings } from '../../lib/types';
import { resumeCheck, type FolderMate } from './folderMates';
import { PROFILE } from '../../profile';
import { featureOnNow, featuresNow } from '../../features/state';

/**
 * Open a session's worksheet under the Sessions tab (adds the tab if needed) and switch to it. On an extra screen
 * main does that, as it has the tabs, and this screen follows.
 */
export async function openSheet(p: { sessionId: string; tmux?: string; cwd: string; interview?: boolean }) {
  if (SCREEN > 1) { post({ t: 'open-sheet', sheet: { sessionId: p.sessionId, tmux: p.tmux, cwd: p.cwd, interview: p.interview } }); return; }
  await useWorkbook.getState().open(p);
  go({ page: 'sessions' });
}

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const effortOk = (x: unknown): x is string => typeof x === 'string' && EFFORT_LEVELS.includes(x);

/**
 * The effort level and Remote Control a resumed session comes back with: what it last ran with, the way Restart with
 * Bypass does. Effort is the level it last ran at (what Claude last reported or the Effort menu last set), else the one
 * CodeWorks launched it with; Remote Control is on if CodeWorks last launched it with it. Only what isn't known (a
 * session CodeWorks no longer remembers, a day after its last activity, or one it never started) takes the Settings
 * defaults.
 */
export function resumeSettings(live: SessionView | undefined, st: Pick<Settings, 'defaultEffort' | 'remoteControl'> | null | undefined): { effort: string; remoteControl: boolean } {
  const effort = [live?.effortNow, live?.launch?.effort, live?.effortAtStart].find(effortOk) ?? st?.defaultEffort ?? 'high';
  const remoteControl = live?.launch && typeof live.launch.remoteControl === 'boolean' ? live.launch.remoteControl : st?.remoteControl === true;
  return { effort, remoteControl };
}

/**
 * What a Resume, Continue last, Move or handoff sends about the Coordinator kind: `true` for a conversation launched as a
 * Coordinator session; nothing for one launched plain (it stays plain); and `'settings'` for one this window has no record
 * of (from before CodeWorks recorded plain starts, 2026-11-22, or one whose record the window no longer has): the server
 * then uses its own lasting record of the conversation, and only when it has none either, Settings › Start sessions as
 * Coordinator sessions (services/sessions.ts
 * coordinatorFor, which also keeps helpers, other boxes and claude2 conversations plain). A helper a Claude session opened,
 * a session on another box and one on the second account get nothing here either.
 */
export function coordinatorOf(live: SessionView | undefined, st?: Pick<Settings, 'coordinator'> | null, helper?: unknown): { coordinator?: true | 'settings' } {
  const was = live?.launch?.coordinator;
  if (was === true) return { coordinator: true };
  if (was === false || helper || live?.helper || live?.host || live?.account === '2') return {};
  return st?.coordinator === true ? { coordinator: 'settings' } : {};
}

/**
 * `{ parts }`: each feature's New session value a session was launched with (its launch record's parts; server
 * features/launch.ts), so Resume and Move start every feature launch part with it again. A feature that is off now is
 * left out (until the list of features has loaded, none is: the server drops those quietly). Nothing when none is left.
 */
export function partsOf(live: SessionView | undefined): { parts?: Record<string, unknown> } {
  const saved = live?.launch?.parts;
  if (!saved || typeof saved !== 'object') return {};
  const known = featuresNow() !== null;
  const parts: Record<string, unknown> = {};
  for (const [id, p] of Object.entries(saved)) if (p && typeof p === 'object' && p.options !== undefined && (!known || featureOnNow(id))) parts[id] = p.options;
  return Object.keys(parts).length ? { parts } : {};
}

/**
 * Everything a session carries into the next one: its model and mode (as it runs now, not a fresh Opus in manual) plus
 * its effort and Remote Control (resumeSettings), `coordinator: true` when it comes back as a Coordinator session
 * (coordinatorOf; left out otherwise), and its feature launch parts' values (partsOf; left out when
 * none). Resume uses it, and so does a new session started from its handoff.
 */
export function carrySettings(live: SessionView | undefined, st: Pick<Settings, 'defaultEffort' | 'remoteControl' | 'defaultModel' | 'defaultMode'> & Partial<Pick<Settings, 'coordinator'>> | null | undefined): { model: string; permissionMode: string; effort: string; remoteControl: boolean; coordinator?: true | 'settings'; parts?: Record<string, unknown> } {
  const model = live?.model && /opus|sonnet|haiku/i.test(live.model) ? (/haiku/i.test(live.model) ? 'haiku' : /sonnet/i.test(live.model) ? 'sonnet' : 'opus') : st?.defaultModel ?? 'opus';
  const permissionMode = live?.permissionMode === 'default' ? 'manual' : live?.permissionMode ?? st?.defaultMode ?? 'auto';
  const coordinator = coordinatorOf(live, st);
  // A Coordinator session runs on Opus (the server says so too), so one that comes back as one is shown and sent as Opus.
  return { model: coordinator.coordinator === true ? 'opus' : model, permissionMode, ...resumeSettings(live, st), ...coordinator, ...partsOf(live) };
}

/** `test`: a session of CodeWorks' own automatic tests (the server marks it from its folder). */
export interface PastSession { id: string; cwd: string; project: string; title: string; lastActivity: number; messageCount: number; snippet?: string; test?: boolean; hidden?: boolean; helper?: SessionView['helper'] }

/**
 * Open a session that CodeWorks hosts, or continue a past/outside conversation in a new CodeWorks session. Before it
 * continues one, other sessions already running in its folder are named and the owner is asked (confirmMates; folderMates.ts).
 * `account`: the Claude account to resume on ('1' Main, '2' claude2); left out, the session keeps the account it last ran
 * on (the server's rule). A session on another box has its own login and never takes one.
 */
export async function openOrContinue(p: { id: string; cwd: string; helper?: unknown }, opts: { confirmOutside?: () => Promise<boolean>; confirmMates?: (mates: FolderMate[]) => Promise<boolean>; account?: '1' | '2' } = {}): Promise<void> {
  const live = useApp.getState().sessions.find((s) => s.id === p.id);
  if (live?.tmux && live.status !== 'done') { await openSheet({ sessionId: live.id, tmux: live.tmux, cwd: live.cwd }); return; }
  // Running in another window (e.g. Windows Terminal) right now: a second copy would fork the conversation.
  if (live && live.status !== 'done' && Date.now() - live.lastEventAt < 15 * 60_000 && opts.confirmOutside && !(await opts.confirmOutside())) return;
  // Other sessions already running in that folder (on the same box): say so first (folderMates.ts).
  if (!(await resumeCheck(p.cwd, live?.host, p.id, opts.confirmMates))) return;
  const st = useApp.getState().settings;
  // Resume as it was (model and mode), not as a fresh manual/Opus session, and at the effort and with the Remote Control
  // it last ran with, not quietly at the Settings defaults.
  const { model, permissionMode, effort, remoteControl, parts } = carrySettings(live, st);
  const { coordinator } = coordinatorOf(live, st, p.helper); // a past helper (Home's row says so) stays plain
  // A session on another box resumes on that box: its folder names a folder there, never the same path on this server.
  const r = await api<{ tmux: string; sessionId: string }>('/api/sessions', { body: { ...(live?.host ? { box: live.host } : opts.account ? { account: opts.account } : {}), project: p.cwd, resume: p.id, model, permissionMode, remoteControl, ...(coordinator ? { coordinator } : {}), ...(parts && !live?.host ? { parts } : {}), allowBypass: st?.allowBypass !== false || live?.bypassAvailable === true || permissionMode === 'bypassPermissions', effort } });
  await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: p.cwd });
}

export async function recent(project?: string, limit = 12): Promise<PastSession[]> {
  const r = await api<{ sessions: PastSession[] }>(`/api/history?limit=${limit}${project ? `&project=${encodeURIComponent(project)}` : ''}`).catch(() => ({ sessions: [] }));
  return r.sessions;
}

/**
 * Continue last: the conversation the owner himself last typed in, overall or for one project (`project` is its name), or null
 * when there is none (server/src/services/lastUsed.ts). Never the newest conversation on the box:
 * that is often an automatic sweep's, which nobody typed in.
 */
export async function lastUsedSession(project?: string): Promise<PastSession | null> {
  const r = await api<{ session: PastSession | null }>(`/api/sessions/last-used${project ? `?project=${encodeURIComponent(project)}` : ''}`).catch(() => ({ session: null }));
  return r?.session ?? null;
}

/**
 * Continue last for every project in one request (Home's project rows; the server reads its history once instead of once
 * per row): { <project name>: the row, or null }. A project that isn't in it has no history. Null when the request failed.
 */
export async function lastUsedAll(): Promise<Record<string, PastSession | null> | null> {
  const r = await api<{ byProject?: Record<string, PastSession | null> }>('/api/sessions/last-used?all=1').catch(() => null);
  return r?.byProject ?? null;
}

/** What both Continue last buttons say they do. */
export const CONTINUE_LAST_TITLE = `Open the last session you typed in (not one that ${PROFILE.autoRunners} ran on its own)`;

/**
 * The question before Continue last resumes a conversation that is still running outside CodeWorks (openOrContinue's
 * confirmOutside; Home's Sessions list asks it with its own dialog). The browser's own box, so the ribbon and a project's
 * row can ask it without a dialog of their own.
 */
export function confirmOutsideRunning(): Promise<boolean> {
  try { return Promise.resolve(window.confirm('This conversation is still running somewhere else (for example Windows Terminal). Resuming it here as well makes two copies that will drift apart. Close the other one first if you can.\n\nResume it here anyway?')); } catch { return Promise.resolve(true); }
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function duration(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
