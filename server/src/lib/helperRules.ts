import type { CwEvent } from './events.js';

/**
 * Helpers (subagents): what each one was asked to do, and which ones still run when a turn ends. One rule, used in
 * three places so they never disagree: the session's list of running helpers (lib/state.ts: the Status & helpers
 * window, the helper count, Restart with Bypass), the helpers the To-do & plan window shows on each step
 * (services/todo.ts), and the working-time clock (lib/activity.ts).
 *
 * The rule: a helper normally says it is done with its own "stopped" signal (SubagentStop). That signal sometimes never
 * arrives. At the end of every turn Claude Code lists the background work still running (the Stop hook's
 * background_tasks). A helper CodeWorks still holds as running carries on only if that list names it, or if a workflow
 * is listed as running: a workflow's helpers aren't listed one by one, so while any workflow runs, every helper counts
 * as still running (they may be its). Any other helper ended without its signal and is closed out at the turn's end.
 * A helper started by a background helper is never named in that list, so a closed-out helper that then shows it is
 * alive (a tool call of its own) runs again: lib/state.ts puts it back on the running list and services/todo.ts clears
 * its mark. (lib/activity.ts's clock doesn't bring it back.)
 */

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const obj = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;

/** How the To-do & plan window marks a helper closed out at a turn's end because its own stopped signal never came. */
export const NO_STOP_SIGNAL = 'no stop signal seen';

/** What a turn's end said is still running in the background. */
export interface StillRunning {
  /** Each helper listed by id, with the task it was given ('' when the list gave none). */
  helpers: Map<string, string>;
  /** The ids of the workflows listed as running. */
  workflows: string[];
}

/** A status that says the background job is over (the list should hold only running ones; anything else is left out). */
const ENDED = /^(completed|complete|done|failed|killed|stopped|cancell?ed|error)$/i;

/**
 * The background work a Stop event lists as still running, or null when it carries no list at all (an older Claude
 * Code, a box session's log): then nothing may be closed out.
 */
export function stillRunning(payload: unknown): StillRunning | null {
  const bg = obj(payload).background_tasks;
  if (!Array.isArray(bg)) return null;
  const out: StillRunning = { helpers: new Map(), workflows: [] };
  for (const raw of bg) {
    const t = obj(raw);
    const id = str(t.id, 100);
    if (!id || ENDED.test(str(t.status, 40))) continue;
    const type = str(t.type, 40);
    if (type === 'subagent') out.helpers.set(id, str(t.description));
    else if (/workflow/i.test(type)) out.workflows.push(id);
  }
  return out;
}

/** Whether a helper CodeWorks holds as running still runs after this turn's end (see the rule at the top). */
export function carriesOn(id: string, r: StillRunning): boolean {
  return r.workflows.length > 0 || r.helpers.has(id);
}

/** A turn's end: a main-thread Stop (or its failure) whose list of background work can close helpers out. */
export const isTurnEnd = (e: Pick<CwEvent, 'agent' | 'kind'>) => e.agent === 'main' && (e.kind === 'stop' || e.kind === 'stop_failure');

/* ---------------- the task each helper was given ---------------- */

/** A main-thread Agent/Task call: Claude asking for a helper, waiting for its SubagentStart. */
export interface AskedHelper { toolUseId: string; description: string; type: string; model: string }

/** The main thread calling Agent or Task (the call that starts a helper). */
export function isHelperCall(e: Pick<CwEvent, 'agent' | 'payload'>): boolean {
  const tool = str(obj(e.payload).tool_name, 80);
  return e.agent === 'main' && (tool === 'Agent' || tool === 'Task');
}

/** What Claude asked for in an Agent/Task call (its description is the helper's task; model as Claude wrote it). */
export function askedHelper(p: Record<string, unknown>): AskedHelper {
  const input = obj(p.tool_input);
  return { toolUseId: str(p.tool_use_id, 100), description: str(input.description), type: str(input.subagent_type, 80) || 'general-purpose', model: str(input.model, 80) };
}

/**
 * A helper started (SubagentStart, with its type): take the call it came from out of the waiting ones. Hooks don't
 * say which call started which helper, so it is the first waiting call of its type, else the first waiting call.
 */
export function takeAsked(q: AskedHelper[], type: string): AskedHelper | undefined {
  let k = q.findIndex((x) => x.type === type);
  if (k < 0 && q.length) k = 0;
  return k >= 0 ? q.splice(k, 1)[0] : undefined;
}

/**
 * The Agent/Task call returned (at once for a background helper, at its end otherwise): the helper it started (when the
 * reply names it), its task, and the model it really runs on. A call still waiting with that id never started a helper.
 */
export function launchedHelper(p: Record<string, unknown>): { toolUseId: string; agentId: string; description: string; model: string } {
  const r = obj(p.tool_response);
  return {
    toolUseId: str(p.tool_use_id, 100), agentId: str(r.agentId, 100),
    description: str(r.description) || str(obj(p.tool_input).description), model: str(r.resolvedModel, 80),
  };
}
