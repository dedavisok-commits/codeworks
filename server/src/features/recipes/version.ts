import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../config.js';

/** The version this CodeWorks runs: the VERSION file a built copy carries, else package.json's (the same answer as
 *  routes/setup.ts codeworksVersion, without importing a route module and everything it pulls in). */
let cache: string | null = null;
export function codeworksVersion(): string {
  if (cache !== null) return cache;
  let v = '';
  try { v = fs.readFileSync(path.join(REPO_ROOT, 'VERSION'), 'utf8').trim().slice(0, 64); } catch { /* none: package.json's */ }
  if (!v) { try { v = String((JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version?: unknown }).version ?? ''); } catch { v = ''; } }
  return (cache = v || 'unknown');
}
