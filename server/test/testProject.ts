import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A throwaway projects folder with an empty project named "test" in it, in the test file's own temp folder (TMPDIR, see
 * tmpPerFile.ts), for a test that starts sessions in a real folder: never a folder of the machine the tests run on.
 */
export function testProject(): { root: string; project: string } {
  const root = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwproj-'))), 'www');
  const project = path.join(root, 'test');
  fs.mkdirSync(project, { recursive: true });
  return { root, project };
}
