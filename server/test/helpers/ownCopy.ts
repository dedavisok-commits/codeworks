import fs from 'node:fs';
import path from 'node:path';
import type { KV } from '../../src/lib/db.js';
import { projectKey, readRecords, saveRecords, setCopiesRoot, type OwnCopy } from '../../src/features/own-copies/record.js';

/**
 * A recorded own copy of `project` (features/own-copies) made by hand, without git: the copy folder under `copiesDir` with a `.git`
 * file pointing into the project's `.git` (what resolveProjectDir's checkoutOf reads), and its row in kv `ownCopies`. The project
 * gets a `.git` folder when it has none. Returns the record (real paths).
 */
export function fakeOwnCopy(kv: KV, project: string, copiesDir: string, name = 'copy-1'): OwnCopy {
  const proj = fs.realpathSync(project);
  const root = fs.realpathSync(copiesDir);
  setCopiesRoot(root);
  const gitDir = path.join(proj, '.git', 'worktrees', name);
  fs.mkdirSync(gitDir, { recursive: true });
  const copy = path.join(root, projectKey(proj), name);
  fs.mkdirSync(copy, { recursive: true });
  fs.writeFileSync(path.join(copy, '.git'), `gitdir: ${gitDir}\n`);
  const rec: OwnCopy = { name, path: fs.realpathSync(copy), project: proj, branch: `cw/${name}`, base: 'x', from: 'main', at: Date.now() };
  saveRecords(kv, { ...readRecords(kv), [rec.path]: rec });
  return rec;
}
