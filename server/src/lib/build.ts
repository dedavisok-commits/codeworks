import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WEB_DIST } from '../config.js';

let cache: { mtime: number; tag: string } | null = null;
/** Tag of the web bundle currently on disk (hash of index.html). Open apps compare it on each (re)connect. */
export function buildTag(): string {
  try {
    const f = path.join(WEB_DIST, 'index.html');
    const mtime = fs.statSync(f).mtimeMs;
    if (!cache || cache.mtime !== mtime) cache = { mtime, tag: crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 12) };
    return cache.tag;
  } catch { return 'dev'; }
}
