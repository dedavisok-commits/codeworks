import path from 'node:path';
import type { SessionView } from '../lib/state.js';
import { boxOfView } from './remote/sessionBox.js';

/**
 * Who may call the codeworks-bridge mod's routes that change something (Waiting On You's add / update / list, Error
 * cleanup's list / mark). Every session on this box shares one hook token, so the token alone says only "a session on
 * this box": the session id in the body is what the session claims to be. A call is taken only for a session CodeWorks
 * itself started (it has a tmux name), that runs now (not ended), on this box (not a session on another box, whose mod
 * can't reach CodeWorks). A session whose last turn failed (a usage limit, an API error) still runs: its next prompt sets
 * it working again, and the mod's call at that prompt can come before CodeWorks has read the prompt's hook.
 *
 * What this stops: ids of sessions that ended, that CodeWorks never started, that run on another box, or that were made
 * up. What it can't stop: a session that learns another running session's id (from its logs, tmux or ps) can still claim
 * it, since nothing but the shared token comes with the call. What each call changes records the claimed session's id.
 */
export type CallerRefusal = 'unknown' | 'box' | 'not-ours' | 'ended';

export function callerRefusal(v: SessionView | undefined): CallerRefusal | null {
  if (!v) return 'unknown';
  if (boxOfView(v)) return 'box';
  if (!v.tmux) return 'not-ours';
  if (v.status === 'done') return 'ended';
  return null;
}

/**
 * The folder a session CodeWorks started in a project was launched in: the folder holding its <project>/.codeworks/
 * task-*.md. v.cwd follows Claude's cd (every hook event moves it), so it says only where Claude is now; for any other
 * session, v.cwd is all there is.
 */
export function launchFolder(v: Pick<SessionView, 'taskFile' | 'cwd'>): string | undefined {
  const f = v.taskFile;
  if (f && path.isAbsolute(f) && path.basename(path.dirname(f)) === '.codeworks' && /^task-[0-9A-Za-z_-]{1,64}\.md$/.test(path.basename(f))) return path.dirname(path.dirname(f));
  return v.cwd || undefined;
}
