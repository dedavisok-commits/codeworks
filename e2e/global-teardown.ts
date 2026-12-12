import { forgetMinted, RECENT_SAVED, tidyRecent } from './helpers';

/**
 * After an e2e run (it also runs when the setup or the run failed or was stopped):
 * 1. Delete the sessions the run minted, exactly those, by the ids in the list global-setup.ts made (helpers.ts
 *    forgetMinted); no other session is touched. Then the list and its folder go.
 * 2. Take the run's own entries back out of the server's recent folders, which global-setup.ts noted before it
 *    (recentFolders.ts recentAfterRun): the run's test-project entries and its throwaway projects (gone again) go.
 *    Every entry from before the run stays as it was, in its place, even one the run pushed off the end of the list;
 *    folders someone else started sessions in during the run stay too.
 */
export default async function globalTeardown(): Promise<void> {
  try {
    const r = await forgetMinted();
    if (r?.minted) console.log(`[e2e] Deleted the sessions this run minted (${r.deleted} of ${r.minted} were still there).`);
  } catch (e) {
    console.log(`[e2e] Couldn't delete the sessions this run minted (${(e as Error).message}).`);
  }

  const saved = process.env[RECENT_SAVED];
  delete process.env[RECENT_SAVED];
  if (!saved) return; // nothing was noted before the run: leave the list as it is
  try {
    const row = (JSON.parse(saved) as { row?: unknown }).row;
    if (row !== null && typeof row !== 'string') return;
    const r = await tidyRecent(row);
    if (!r) console.log("[e2e] The recent folders aren't a list CodeWorks can read, so they were left as they are.");
    else if (r.changed) {
      const list = (paths: string[]) => (paths.length ? paths.join(', ') : 'nothing');
      console.log(`[e2e] Recent folders tidied after the run: took out ${list(r.removed)}; put back ${list(r.restored)}.`);
    }
  } catch (e) {
    console.log(`[e2e] Couldn't tidy the recent folders after the run (${(e as Error).message}).`);
  }
}
