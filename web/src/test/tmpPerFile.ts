import fs from 'node:fs';
import path from 'node:path';
import { afterAll } from 'vitest';
import { removeTree } from '../../../server/test/tmpRun.ts';

/**
 * Runs before each test file (vite.config.ts › test.setupFiles): the file gets a temp folder of its own inside the run's
 * (server/test/tmpRun.ts, which vite.config.ts uses too), named in TMPDIR so os.tmpdir() and the programs the tests
 * start use it, and the folder is removed when the file's tests end, with whatever the file made in it.
 */
const root = process.env.CODEWORKS_TEST_TMP_ROOT;
if (root && fs.existsSync(root)) {
  const mine = fs.mkdtempSync(path.join(root, 'f-'));
  process.env.TMPDIR = mine;
  afterAll(() => removeTree(mine));
}
