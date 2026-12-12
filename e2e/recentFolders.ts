/**
 * The server's recent folders (what New session's Folder box offers first) and how an e2e run hands them back. The specs
 * run against the live CodeWorks, and every session they start is noted there, so global-teardown.ts (helpers.ts
 * tidyRecent) takes the run's own entries back out. Pure: no database, no browser (server/test/e2eRecentFolders.test.ts).
 */

/** A folder a session was started in, as the server keeps it: kv 'recentFolders', newest first (server/src/services/sessions.ts). */
export interface RecentFolder { path: string; at: number; root?: boolean }

/**
 * How many the server keeps of each kind: project folders (root) and other folders, MAX_RECENT_FOLDERS of each
 * (server/src/services/sessions.ts noteRecent).
 */
export const MAX_RECENT = 15;

/** The entries the server would read from a 'recentFolders' row (Sessions.recentFolders), or null when it isn't a list. */
export function recentList(text: string): RecentFolder[] | null {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(v)) return null;
  return v.filter((r): r is RecentFolder => !!r && typeof r === 'object' && typeof (r as RecentFolder).path === 'string' && typeof (r as RecentFolder).at === 'number');
}

/**
 * The recent folders after an e2e run: the run's own entries go, and every other entry stays as it was.
 *  - The run's own: entries new since the run began that are in the test project (`isTest`), or whose folder is gone
 *    again (`exists`: the throwaway projects the specs make outside it and delete before the run ends).
 *  - Every entry from before the run is put back as it was (time, kind and place), even one the run's starts pushed off
 *    the end or one whose folder is gone now: the run doesn't tidy anyone else's list.
 *  - A start someone else made while the run went on stays, newest first; when it was a folder already in the list, its
 *    new entry replaces the old one, as the server does.
 *  - Only when such starts outnumber the room left are the oldest dropped, by the server's own limits (MAX_RECENT of each
 *    kind), as the server would have dropped them.
 */
export function recentAfterRun(before: RecentFolder[], now: RecentFolder[], o: { exists(p: string): boolean; isTest(p: string): boolean }): RecentFolder[] {
  const had = (r: RecentFolder) => before.some((b) => b.path === r.path && b.at === r.at);
  const others = now.filter((r) => !had(r) && !o.isTest(r.path) && o.exists(r.path));
  const out: RecentFolder[] = [];
  for (const r of [...others, ...before].sort((a, b) => b.at - a.at)) {
    if (!out.some((x) => x.path === r.path)) out.push(r);
  }
  let roots = 0, folders = 0;
  return out.filter((r) => (r.root ? ++roots : ++folders) <= MAX_RECENT);
}
