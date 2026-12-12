import type { FullConfig } from '@playwright/test';
import { keepResultsPrivate, readRecentRow, RECENT_SAVED, startMintedList, TEST_RESULTS } from './helpers';

/**
 * Before an e2e run (not run by `--list`):
 * 1. The results folders become private (0700): failed tests leave traces there that hold the run's cookies.
 * 2. The run's private list of minted sessions is made (helpers.ts startMintedList). Every session the specs mint goes
 *    into it, and global-teardown.ts deletes exactly those: this server can't sign in with the password, so the e2e
 *    mints its sessions, and each would otherwise last a day after its last use.
 * 3. The server's recent folders (what New session's Folder box offers first) are noted. The specs run against the owner's
 *    live CodeWorks and every session they start is recorded there, so global-teardown.ts takes the run's own sessions
 *    back out of the list afterwards.
 * If 1 or 2 fails the run stops before any test, and the teardown still runs.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  keepResultsPrivate([TEST_RESULTS, ...config.projects.map((p) => p.outputDir)]);
  startMintedList();
  try {
    process.env[RECENT_SAVED] = JSON.stringify({ row: await readRecentRow() });
  } catch (e) {
    delete process.env[RECENT_SAVED]; // never tidy against a list from somewhere else
    console.log(`[e2e] Couldn't read the recent folders before the run, so they won't be tidied after it (${(e as Error).message}).`);
  }
}
