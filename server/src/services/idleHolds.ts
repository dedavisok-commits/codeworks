import type { Ctx } from '../ctx.js';
import type { SessionView } from '../lib/state.js';
import { profile } from '../profile/index.js';
import { askClaude } from './askClaude.js';
import { consoleJobs } from './consoleJobs.js';
import { pickerOnScreen } from './openAsk.js';
import { argsOfPid, type StarterRecord } from './sessions.js';
import { dialogOpen, inputBoxEmpty } from './submit.js';
import { handsOffOf, slugOf } from './tempSpace.js';
import { claudeWorking, handoffHold, nextJob, upNext } from './upNext.js';
import { waitingOnYou } from './waitingOnYou.js';

/**
 * The "is it safe to close this session" checks, for any session. They were written for helper sessions
 * (services/helperEnd.ts) and are split out here so Sleep (features/sleep/) asks exactly the same questions. A check that
 * can't be made keeps the session open, so a mistake leaves a session running and never closes one. Helper behaviour is
 * unchanged: helperEnd.ts calls these with its StarterRecord.
 */

/** Why a session stays open now. */
export type IdleHold = 'kept' | 'desk' | 'box' | 'status' | 'not-reported' | 'question' | 'helpers' | 'background' | 'handoff' | 'busy' | 'too-soon'
  | 'waiting-on-you' | 'ask-claude' | 'console-job' | 'up-next' | 'cannot-tell' | 'terminal-open' | 'dead-pane' | 'working' | 'unsent-text'
  | 'pinned' | 'loop';

export interface HoldFacts {
  now: number;
  idleMs: number;
  /** When the owner last touched the session at all (a draft in the message box counts), or undefined. */
  typedAt?: number;
  /** CodeWorks is typing in this session now. */
  locked?: boolean;
  /** An assistant's always-on desks and the like (tempSpace.ts handsOffOf). */
  desk?: boolean;
  /** Helpers this one opened that still run. */
  ownHelpers?: number;
}

/**
 * Whether it has reported back: a turn of this conversation ended since it was started or reopened. Read from the view,
 * which a lost Stop hook can't leave unsaid: the agents list ends the turn too (lib/state.ts).
 */
export function reportedBack(v: Pick<SessionView, 'turnEndedAt'>, rec: Pick<StarterRecord, 'at'>): boolean {
  return v.turnEndedAt !== undefined && v.turnEndedAt >= rec.at;
}

/** When the session last did anything: the moment its idle time counts from. */
export function idleSince(v: Pick<SessionView, 'since' | 'lastEventAt' | 'turnEndedAt'>, typed?: number): number {
  return Math.max(v.since, v.lastEventAt, v.turnEndedAt ?? 0, typed ?? 0);
}

/**
 * The checks that need nothing but what CodeWorks already holds, cheapest first, for any session. `helper` is the
 * helper part (its record): kept first, "has it reported back" after the question checks. Null: go on to the closer look.
 */
export function sessionHoldOf(v: SessionView, f: HoldFacts, helper?: Pick<StarterRecord, 'at' | 'kept'>): IdleHold | null {
  if (helper?.kept) return 'kept';
  if (f.desk) return 'desk';
  // A box's sessions are watched another way (no hooks, its screen and logs over SSH), so CodeWorks doesn't judge them "finished".
  if (v.host) return 'box';
  if (v.status !== 'idle') return v.status === 'needs_input' ? 'question' : 'status'; // working, ended, or a failed turn he should see
  if (v.needs) return 'question';
  if (helper && !reportedBack(v, helper)) return 'not-reported';
  if (v.subagents.length) return 'background';
  if (((v as SessionView & { background?: string[] }).background ?? []).length) return 'background';
  if (f.ownHelpers) return 'helpers';
  // A handoff under way stays open until its file is picked up; one that carried on in a new session is finished here.
  const handoff = handoffHold(v.handoff, f.now);
  if (handoff && handoff !== 'continued') return 'handoff';
  if (f.locked) return 'busy';
  if (f.now - idleSince(v, f.typedAt) < f.idleMs) return 'too-soon';
  return null;
}

/** What the session's screen says, as a hold (null: nothing in the way). The screen is the last word: hooks can be missed. */
export function screenHoldOf(screen: string): IdleHold | null {
  if (/^Pane is dead/m.test(screen)) return 'dead-pane'; // reconcile takes it from here
  if (claudeWorking(screen)) return 'working';
  if (pickerOnScreen(screen) || dialogOpen(screen)) return 'question';
  const box = inputBoxEmpty(screen);
  return box === true ? null : box === false ? 'unsent-text' : 'cannot-tell';
}

/** The terminals attached to a session, from tmux's list-clients output of #{client_control_mode}, one line each. */
export function clientsOf(out: string): { control: number; plain: number } {
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
  const control = lines.filter((l) => l === '1').length;
  return { control, plain: lines.length - control };
}

/** What is in the words a session was launched with: its `-n` / `--name` name, for an assistant's desks. */
export function launchNameOf(args: string[]): string | undefined {
  for (let i = 0; i + 1 < args.length; i++) if (args[i] === '-n' || args[i] === '--name') return args[i + 1];
  return undefined;
}

/** Whether this is an always-on background session (a desk) and the like, by name and folder (tempSpace.ts handsOffOf). */
export function isDesk(ctx: Ctx, v: SessionView): boolean {
  return handsOffOf(v, v.id, slugOf(v.cwd), { nameOf: (id) => ctx.sessions.nameOf(id) }) === 'desk';
}

/**
 * What in CodeWorks' own lists is still waiting on this session. A list that can't be read counts as waiting.
 * `ids`: the conversations that count as this session (its own, and those before a /clear); `born`: when it was opened.
 */
export function listsHoldOf(ctx: Ctx, v: SessionView, ids: string[] = [v.id], born = 0): IdleHold | null {
  try {
    if (waitingOnYou(ctx).openFor(v, born, ids)) return 'waiting-on-you';
    const ask = askClaude(ctx);
    const file = ask.fileOf(v);
    if (file && ask.read(file).questions.some((q) => q.status === 'open' || q.status === 'helper')) return 'ask-claude';
    if (consoleJobs(ctx).activeFor(v)) return 'console-job'; // a job doesn't outlive its conversation (ConsoleJobs.load)
    const u = upNext(ctx);
    const queue = u.fileOf(v);
    if (queue && nextJob(u.read(queue).jobs)) return 'up-next';
    return null;
  } catch { return 'cannot-tell'; }
}

/** The terminals attached to a session now (control mode and plain). Throws when tmux can't say. */
export async function clientsNow(ctx: Ctx, name: string): Promise<{ control: number; plain: number }> {
  return clientsOf(await ctx.tmux.tmux(['list-clients', '-t', `=${name}`, '-F', '#{client_control_mode}']));
}

/**
 * Whether a terminal is attached, the session turns out to be a desk, or the screen stands in the way. `plain`: what an
 * attached real terminal (`tmux attach`) holds it for ('kept' for a helper, which then becomes his).
 */
export async function paneHoldOf(ctx: Ctx, v: SessionView, name: string, o: { plain: IdleHold; clients?: (c: { control: number; plain: number }) => void }): Promise<IdleHold | null> {
  try {
    const pid = await ctx.sessions.panePidOf(v);
    if (pid === undefined) return 'cannot-tell';
    const prefix = profile().automaticSessionPrefix;
    if (prefix && launchNameOf(argsOfPid(pid) ?? [])?.startsWith(prefix)) return 'desk';
    const clients = await clientsNow(ctx, name);
    o.clients?.(clients);
    if (clients.plain) return o.plain;
    if (clients.control) return 'terminal-open';
    return screenHoldOf(await ctx.tmux.screen(name));
  } catch { return 'cannot-tell'; }
}
