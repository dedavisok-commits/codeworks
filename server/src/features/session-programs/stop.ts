import type { ProcNode } from './procs.js';

/** What makes a program not CodeWorks' to stop, whatever session's tree it sits in: set from the profile and the process itself. */
export interface SharedRules {
  /** CodeWorks' own process ids (itself and what started it). */
  self: number[];
  /** The profile's prefix of the always-on desks' session names (empty or null where there are none). */
  deskPrefix: string | null;
  /** The profile's desk folders. */
  deskFolders: string[];
}

const escape = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `adb ... fork-server` anywhere in the line, found in one pass (a `.*` regex would rescan the rest after every "adb"). */
function isAdbServer(args: string): boolean {
  const m = /(^|\/)adb\b/.exec(args);
  return !!m && /\bfork-server\b/.test(args.slice(m.index + m[0].length));
}

/**
 * Why a program is not CodeWorks' to stop (plain words), or null. One place for every program that must never be signalled from a
 * session's list: CodeWorks itself, tmux, a daemon several sessions share (the adb server, which forks as a child of the first adb
 * client; stopping it would be the forbidden adb kill-server), and a program of one of the always-on desks (by its -n / --name
 * argument or its working folder, both from the profile). Later daemons are added here. Used by Stop and by the card's `stoppable`.
 */
export function sharedReason(node: ProcNode, rules: SharedRules): string | null {
  if (rules.self.includes(node.pid)) return 'That is CodeWorks itself (or the program that started it). It is never stopped from here.';
  if (node.argsCut) return "That program's command line is longer than CodeWorks reads, so it can't be checked whole, and it isn't stopped from here.";
  if (/^tmux/.test(node.comm)) return "That is tmux, which keeps the sessions alive. It isn't stopped from here.";
  if (isAdbServer(node.args)) return 'That is the adb server, which every session using an Android device shares. Stopping it would cut them all off, so it is not stopped from here.';
  if (rules.deskPrefix && new RegExp(`(^|\\s)(-n|--name)[ =]${escape(rules.deskPrefix)}`).test(node.args)) return "That program belongs to an always-on session, which is never stopped from here.";
  if (node.cwd && rules.deskFolders.some((f) => f && (node.cwd === f || node.cwd!.startsWith(`${f.replace(/\/+$/, '')}/`)))) return "That program runs in an always-on session's folder, so it is never stopped from here.";
  return null;
}

/**
 * Stop and Force stop, the decision as a pure function over the tree read just now, so every refusal is tested with a
 * fake tree and a fake kill (a test never signals a real process). The checks run in this order, and the first that fails is
 * the answer:
 *  1. the program is in the session's tree right now (read again, not trusted from the page);
 *  2. its start time (and name) is the one the page was shown (a reused process number is another program);
 *     Known limit: between the last start-time read and the signal there is a moment a pidfd would close and /proc can't; the
 *     window is a few microseconds and the same user's own programs are all it can reach.
 *  3. it is not the session's own terminal process or anything above it, CodeWorks itself, tmux, a daemon sessions share (the adb
 *     server) or a program of an always-on desk (sharedReason);
 *  4. it belongs to the same user as CodeWorks;
 *  5. a program that looks like one of Claude's own tools needs one more yes (confirmTool);
 *  6. Force stop only after Stop (SIGTERM) was sent to this very program, and it is still there;
 *  7. the start time is read once more right before the signal.
 * Stop sends SIGTERM (a polite request to quit); Force stop sends SIGKILL.
 */
export const FORCE_WINDOW_MS = 10 * 60_000;

export interface StopDeps {
  /** The tree under the session's terminal process, read now (root first). */
  tree(): ProcNode[];
  /** CodeWorks' own user id. */
  uid: number;
  /** The start time of a process, read now ('' when it is gone). */
  startNow(pid: number): string;
  kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  /** Stop presses sent: `<pid>:<start>` → when. */
  termSent: Map<string, number>;
  now(): number;
  rules: SharedRules;
}

export type StopResult =
  | { ok: true; signal: 'SIGTERM' | 'SIGKILL'; node: ProcNode }
  | { ok: false; status: number; error: string; needsConfirm?: true; node?: ProcNode };

const no = (status: number, error: string, extra: { needsConfirm?: true; node?: ProcNode } = {}): StopResult => ({ ok: false, status, error, ...extra });

export function stopProgram(input: { pid: number; start: string; comm?: string; force: boolean; confirmTool: boolean }, d: StopDeps): StopResult {
  const tree = d.tree();
  const node = tree.find((n) => n.pid === input.pid);
  if (!node) return no(404, "That program isn't running under this session any more (or never did). Nothing was stopped.");
  if (node.start !== input.start) return no(409, 'That process number now belongs to a different program than the one you were shown. Nothing was stopped; reload the list.');
  if (node.pid === tree[0]?.pid) return no(403, "That is the session's own terminal program (Claude). Stopping it is what End does, so it isn't offered here.");
  if (input.comm !== undefined && input.comm !== node.comm) return no(409, 'That process number now belongs to a different program than the one you were shown. Nothing was stopped; reload the list.');
  const shared = sharedReason(node, d.rules);
  if (shared) return no(403, shared);
  if (node.uid === null || node.uid !== d.uid) return no(403, "That program doesn't belong to the same user as CodeWorks, so CodeWorks won't signal it.");
  if (node.kind === 'tool' && !input.confirmTool) return no(409, 'That looks like one of Claude\'s own tools (a connector, plugin helper or language server). Stopping it drops that tool for the session. Press again to confirm.', { needsConfirm: true, node });
  const key = `${node.pid}:${node.start}`;
  if (input.force) {
    const at = d.termSent.get(key);
    if (at === undefined || d.now() - at > FORCE_WINDOW_MS) return no(409, 'Press Stop first and give the program a moment to quit; Force stop is only for a program that is still there afterwards, within 10 minutes of its Stop (a restart of CodeWorks forgets the Stops pressed before it).', { node });
  }
  if (d.startNow(node.pid) !== node.start) return no(409, 'The program ended or changed while the request was checked. Nothing was stopped.');
  const signal = input.force ? 'SIGKILL' : 'SIGTERM';
  try { d.kill(node.pid, signal); } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH' ? no(409, 'It had already ended; nothing was stopped.') : no(403, "The system didn't allow that program to be signalled. Nothing was stopped.");
  }
  if (!input.force) {
    d.termSent.set(key, d.now());
    if (d.termSent.size > 200) for (const k of [...d.termSent.keys()].slice(0, 100)) d.termSent.delete(k);
  }
  return { ok: true, signal, node };
}
