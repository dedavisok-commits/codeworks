import type { BoxBrief, SessionView } from '../../lib/types';
import { STATUS } from '../theme';

/**
 * Sessions on other boxes (step 12's checkpoint part): what the web app shows for them.
 * A session's `host` is its box id; absent means this server, and then nothing here changes anything.
 */

/** A box's name as the owner gave it in Settings, else its id (a box taken off the list keeps showing as its id). */
export function boxLabel(boxes: BoxBrief[] | undefined, id: string): string {
  return boxes?.find((b) => b.id === id)?.label?.trim() || id;
}

/** Shown instead of a session's status while its box can't be reached (the session is left as it was). */
export const BOX_UNREACHABLE = 'Box unreachable';

/** A session's status in words: "Box unreachable" while its box is down, else its usual status. */
export function statusText(v: Pick<SessionView, 'status' | 'host' | 'hostDown'>): string {
  return v.host && v.hostDown ? BOX_UNREACHABLE : STATUS[v.status].label;
}

/** What a window that can't work for a box session yet says (it never shows this server's files for a box's path). */
export const notOnBoxYet = (label: string) => `Not available for sessions on ${label} yet`;

/** The Terminal window of a box session: the live terminal over SSH is step 5, the next part. */
export const BOX_TERMINAL_LATER = 'The live terminal for sessions on other boxes comes in the next part. The Conversation window shows what Claude says, and you can answer and send from there.';

/** Pasted, dropped and uploaded files of a box session: saving them on the box comes later. */
export const BOX_FILES_LATER = "Sending files to sessions on other boxes isn't available yet. Typed text still goes as usual.";

/**
 * The windows that read or show the session's folder on this server (or its project, its pages, its dev servers): for a
 * box session the same path on this server is a different folder, so they say they aren't available instead. Changes is
 * the Files window's other tab, so it goes with Files.
 */
export const BOX_BLOCKED_VIEWS: ReadonlySet<string> = new Set(['files', 'changes', 'notepad', 'ideas', 'waitingonyou', 'devconsole', 'artifacts', 'code', 'flowchart', 'plan', 'mods', 'style', 'design', 'rules', 'preview', 'browser']);

/** A box CodeWorks can start a session on now: prepared (Prepare box) and its held connection up. */
export interface BoxStatusBrief { id: string; connected: boolean; prepared: boolean }
export function readyBoxes(boxes: BoxBrief[] | undefined, status: BoxStatusBrief[] | undefined): BoxBrief[] {
  const ok = new Set((status ?? []).filter((x) => x && x.connected === true && x.prepared === true).map((x) => x.id));
  return (boxes ?? []).filter((b) => ok.has(b.id));
}

/** A box's project, as GET /api/boxes/:id/projects lists them. Anything malformed is left out. */
export interface BoxProject { name: string; path: string }
export function boxProjectsOf(r: unknown): BoxProject[] {
  const list = Array.isArray(r) ? r : Array.isArray((r as { projects?: unknown })?.projects) ? (r as { projects: unknown[] }).projects : [];
  return list.filter((p): p is BoxProject => !!p && typeof (p as BoxProject).name === 'string' && typeof (p as BoxProject).path === 'string' && (p as BoxProject).path.startsWith('/'));
}
