import fs from 'node:fs';
import path from 'node:path';
import { afterAll } from 'vitest';
import { removeTree } from './tmpRun.js';

/**
 * Runs before each test file (vitest.config.ts › setupFiles): the file gets a temp folder of its own inside the run's
 * (test/tmpRun.ts), named in TMPDIR so os.tmpdir() and the programs the tests start use it, and the folder is removed
 * when the file's tests end, with whatever the file made in it.
 *
 * The file's CodeWorks state folder (config.ts STATE_DIR: Waiting On You's lists, folder sessions, ssh sockets ...) is
 * in there too, never the run's shared one: waitingOnYou.test.ts empties its state folder
 * before each test and checks nothing is in it, while helperSessions.test.ts and sessionKeys.test.ts, running at the same
 * time in other workers, add Waiting On You tasks to theirs; sharing one folder, each broke the other on a busy box.
 */
const root = process.env.CODEWORKS_TEST_TMP_ROOT;
if (root && fs.existsSync(root)) {
  const mine = fs.mkdtempSync(path.join(root, 'f-'));
  process.env.TMPDIR = mine;
  process.env.CODEWORKS_STATE_DIR = path.join(mine, 'state');
  afterAll(() => removeTree(mine));
}
