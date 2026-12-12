import type { Ctx } from '../ctx.js';
import { HostUnreachable } from './remote/ssh.js';
import type { Tmux } from './tmux.js';

/**
 * Which tmux to use for a session the routes act on by its tmux name (reading its screen, typing into it, answering its
 * questions). A name CodeWorks mapped to another box goes to that box's tmux, over
 * its SSH connection; every other name goes to this server's own tmux (ctx.tmux), exactly as before boxes. The live
 * Terminal window (ws.ts, termBridge.ts) doesn't come here: it stays on this server only for now.
 */

/** A CodeWorks tmux session name. */
export const TMUX_NAME = /^cw-[a-z0-9_-]+$/i;

/** The box a session runs on could not be reached: the route says so (503) rather than "no such session". */
export function boxUnreachable(box: string, e: unknown): Error & { statusCode: number } {
  const why = e instanceof HostUnreachable ? e.detail : (e as Error).message;
  return Object.assign(new Error(`The box ${box} can't be reached right now${why ? ` (${why})` : ''}, so nothing was sent to its session. CodeWorks tries again every 30 seconds.`), { statusCode: 503 });
}

/** The tmux this session's pane lives in (no check that it is still there). */
export function tmuxFor(ctx: Pick<Ctx, 'tmux' | 'sessions'>, name: string): Tmux {
  return ctx.sessions.hostOf(name) ? ctx.sessions.tmuxFor(name) : ctx.tmux;
}

/**
 * The tmux holding this running session, or null when there is no such session (a name that isn't CodeWorks', or a pane
 * that is gone). For a session on a box that can't be reached it throws boxUnreachable (503): a box that doesn't answer
 * says nothing about whether its session still runs.
 */
export async function runningTmux(ctx: Pick<Ctx, 'tmux' | 'sessions'>, name: string): Promise<Tmux | null> {
  if (!TMUX_NAME.test(name)) return null;
  const box = ctx.sessions.hostOf(name);
  if (!box) return (await ctx.tmux.has(name)) ? ctx.tmux : null;
  let t: Tmux;
  try { t = ctx.sessions.tmuxFor(name); } catch (e) { throw boxUnreachable(box, e); }
  try {
    // Tmux.has() answers false on any failure; here a box that didn't answer must not read as "the session is gone".
    await t.tmux(['has-session', '-t', `=${name}`]);
    return t;
  } catch (e) {
    if (e instanceof HostUnreachable) throw boxUnreachable(box, e);
    return null;
  }
}
