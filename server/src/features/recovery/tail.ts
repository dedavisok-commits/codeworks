import fs from 'node:fs';

/**
 * What a conversation file says about its size: the file's bytes, and the tokens of its last reply's input side (what a resume
 * sends again in its first request), read from the last 256 KB only. Null for what can't be read: nothing is invented.
 */
const TAIL_BYTES = 256 * 1024;
const MAX_LINE = 1024 * 1024;

const cache = new Map<string, { mtimeMs: number; size: number; out: { bytes: number; tokens: number | null } }>();
const CACHE_MAX = 200;

/** Read by (file, mtime, size): the card is asked again every few seconds and a conversation file only changes when it is written. */
export function sizeOf(file: string): { bytes: number; tokens: number | null } | null {
  try {
    const st = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.out;
    const out = readTail(file);
    if (out) { cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, out }); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string); }
    return out;
  } catch { return null; }
}

function readTail(file: string): { bytes: number; tokens: number | null } | null {
  let fd: number | null = null;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const len = Math.min(st.size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    const lines = buf.toString('utf8').split('\n');
    if (st.size > len) lines.shift(); // the first line is cut
    let tokens: number | null = null;
    for (let i = lines.length - 1; i >= 0 && tokens === null; i--) {
      const l = lines[i];
      if (l.length < 20 || l.length > MAX_LINE || !l.includes('"usage"')) continue;
      try {
        const u = (JSON.parse(l) as { message?: { usage?: Record<string, unknown> } }).message?.usage;
        if (!u) continue;
        const n = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((a, k) => a + (typeof u[k] === 'number' ? u[k] as number : 0), 0);
        if (n > 0) tokens = n;
      } catch { /* a cut or odd line */ }
    }
    return { bytes: st.size, tokens };
  } catch { return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
}
