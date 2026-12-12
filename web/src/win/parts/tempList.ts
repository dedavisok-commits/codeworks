import type { TempDetail, TempList, TempRow } from '../../lib/types';
import { api } from '../../lib/api';
import { ago } from './actions';
import { holdText } from './upNext';
import { MAX_REMOVABLE, fmtBytes, isPlainPath, shareLabel, tempCleanupPrompt } from './tempSpace';

/**
 * The Temp space list (server/src/services/tempList.ts): every session folder across all projects, biggest first, in the
 * Temp gauge's and the top bar's popups. The server decides who may be asked (and decides it again on every send); this
 * is what the popup says about each row, who "Clean up the top 5" picks, and the request itself.
 */

export const TOP_COUNT = 5;

export const STATE_WORD: Record<TempRow['state'], string> = { running: 'Running', idle: 'Idle', ended: 'Ended', unsure: "Can't tell" };

type Label = (id: string) => string | null;

/** What a row's session is called: its label when CodeWorks knows it, else its id, with the folder it ran in when that isn't the project's own. */
export function rowName(r: TempRow, label: Label): string {
  const known = label(r.id) ?? r.name;
  if (known) return known;
  const t = shareLabel(r, () => null, r.project);
  return r.state === 'ended' ? t : t.replace(/^Ended session/, 'Session');
}

/** The request this row's Clean up last sent: its own, or its stand-in's. */
export const requestOf = (r: TempRow): TempRow['request'] => r.request ?? r.instead?.request;

/** Whose Clean up this row's is: the session itself, the running session that stands in for an ended one, or nobody. */
export function targetOf(r: TempRow, label: Label): { id: string; name: string } | null {
  if (r.can) return { id: r.id, name: rowName(r, label) };
  if (r.instead) return { id: r.instead.id, name: label(r.instead.id) ?? r.instead.name };
  return null;
}

/** An ended session's folder its stand-in's request will name for removal (Temp cleanup's own test: a name it can quote exactly). */
const removableFolder = (r: TempRow) => !!r.instead?.removable && !r.instead.later && isPlainPath(r.folder);

/**
 * The rows with what one request can really name: it names the MAX_REMOVABLE biggest folders a stand-in may remove, so
 * the ones after those are marked `later`: they come once those have gone.
 */
export function capRemovable(rows: TempRow[]): TempRow[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    if (!r.instead || !removableFolder(r)) return r;
    const n = (seen.get(r.instead.id) ?? 0) + 1;
    seen.set(r.instead.id, n);
    return n > MAX_REMOVABLE ? { ...r, instead: { ...r.instead, later: true as const } } : r;
  });
}

/** The line under a row: what became of its request, why it has no button, or what will happen when it is pressed. */
export function rowNote(r: TempRow, label: Label, now = Date.now()): string | null {
  const q = requestOf(r);
  // For an ended row these are about its stand-in, so they say who.
  const who2 = r.instead ? `${label(r.instead.id) ?? r.instead.name}: ` : '';
  if (q?.state === 'waiting') return `${who2}Request waiting its turn. ${holdText(q.hold ?? null, now) ?? 'It goes as soon as the session is free.'}`;
  if (q?.state === 'failed') return `${who2}The request didn't send. Look at this session's Up next window: nothing else goes there until you do.`;
  if (r.why) return r.why;
  if (r.instead) {
    const start = `${q?.state === 'sent' ? `Asked ${ago(q.at, now)}. ` : ''}It has ended, so it can't be told anything. Clean up goes to ${label(r.instead.id) ?? r.instead.name}, its project's running session`;
    if (removableFolder(r)) return `${start}, which may remove this folder.`;
    if (r.instead.later) return `${start}. A request names only the ${MAX_REMOVABLE} biggest folders it may remove, so this one takes another press once those have gone.`;
    if (r.instead.removable) return `${start}, but this folder's name is unusual, so the request can't name it.`;
    return `${start}. Pressing now won't clear this folder: it can be removed once it has been left alone long enough, so press again in ${r.instead.inDays ?? 1} ${r.instead.inDays === 1 ? 'day' : 'days'}.`;
  }
  if (q?.state === 'sent') return `Asked ${ago(q.at, now)}.`;
  if (r.doing === 'working') return 'Working now: the request waits its turn and goes when this turn ends.';
  if (r.doing === 'asking') return "It's asking you something: the request waits until that's answered.";
  if (r.doing === 'failed') return 'Its last turn failed: the request waits until it can go.';
  return null;
}

export interface TempPick { target: string; name: string; bytes: number; project: string | null; forEnded?: string }

/**
 * What "Clean up the top 5" sends: going down the list, biggest first, each row its own Clean up would go to, each session
 * once, up to `n`. An ended session's row counts only when its stand-in's request can name its folder: otherwise pressing
 * it frees nothing of that row's size. Left out: hidden sessions (he put them out of the way), and any session with a
 * request still waiting, one that didn't send, one still working on it, or one sent since the last measurement (its size
 * doesn't show that yet).
 */
export function topPicks(l: Pick<TempList, 'rows'>, walkedAt: number, label: Label, n = TOP_COUNT): TempPick[] {
  const out: TempPick[] = [];
  const fresh = (q: TempRow['request']) => !!q && (q.state !== 'sent' || !!q.open || q.at >= walkedAt);
  const asked = new Set(l.rows.flatMap((r) => [...(fresh(r.request) ? [r.id] : []), ...(r.instead && fresh(r.instead.request) ? [r.instead.id] : [])]));
  for (const r of capRemovable(l.rows)) {
    if (out.length >= n) break;
    if (r.hidden || r.handsOff || (!r.can && !removableFolder(r))) continue;
    const t = targetOf(r, label);
    if (!t || asked.has(t.id) || out.some((p) => p.target === t.id)) continue;
    out.push({ target: t.id, name: t.name, bytes: r.bytes, project: r.projectName, ...(r.can ? {} : { forEnded: rowName(r, label) }) });
  }
  return out;
}

/** "acme › Login fix: 1.2 GB", or "acme › Login fix, for Ended session 1a2b3c4d: 900 MB". */
export function pickLine(p: TempPick): string {
  return `${p.project ? `${p.project} › ` : ''}${p.name}${p.forEnded ? `, for ${p.forEnded}` : ''}: ${fmtBytes(p.bytes)}`;
}

export interface CleanupResult { already?: boolean; hold?: Parameters<typeof holdText>[0] }

/**
 * Line the request up for one session. The measurement is that session's own, read fresh by its id, whoever the window
 * belongs to: its folder, its sizes and its project's ended folders go into its own request.
 */
export async function sendTempCleanup(id: string, now = Date.now()): Promise<CleanupResult> {
  const path = `/api/temp-space/session/${encodeURIComponent(id)}`;
  const d = await api<TempDetail>(path);
  return api<CleanupResult>(`${path}/cleanup`, { body: { text: tempCleanupPrompt(d, now, { fromList: true }) } });
}
