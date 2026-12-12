import chokidar from 'chokidar';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { listProjectDirs, scanRootsOf } from './projects.js';
import { record as recordHistory } from '../lib/boardHistory.js';

export function hashBytes(buf: Buffer | string): string {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

/** Hash of the last content this server wrote per file; the watcher skips events whose content matches (our own echo). */
const ownWrites = new Map<string, string>();
export function noteOwnWrite(absFile: string, hash: string) { ownWrites.set(absFile, hash); }
let refreshHook: (() => void) | null = null;
/** Ask the running watcher to pick up newly created docs/design folders. */
export function requestWatcherRefresh() { refreshHook?.(); }
export function forgetOwnWrite(absFile: string) { ownWrites.delete(absFile); }

/** Watch docs/design/*.excalidraw in every project under the configured roots and broadcast {t:'file'} messages. */
export function startBoardWatcher(ctx: Ctx): { close: () => Promise<void>; refresh: () => void } {
  const watched = new Set<string>();
  const watcher = chokidar.watch([], {
    ignoreInitial: true, depth: 0, followSymlinks: false, ignored: (p) => /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(p),
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
  });

  const handle = (kind: 'add' | 'change' | 'unlink') => (file: string) => {
    // Boards, and the drawing inbox (<name>.add.json) that Claude sessions drop shapes into.
    const board = file.endsWith('.excalidraw'), inbox = file.endsWith('.add.json');
    if (!board && !inbox) return;
    const dir = path.dirname(file); // <project>/docs/design
    const project = path.dirname(path.dirname(dir));
    let hash = '';
    if (kind !== 'unlink') {
      // Only real files, never through a symlink (a repo could plant docs/design/x.excalidraw -> ~/.ssh/id_ed25519 or
      // /dev/zero), and never more than a board may hold.
      const buf = readRegularFile(file, MAX_WATCHED_BYTES);
      if (!buf) return;
      hash = hashBytes(buf);
      if (ownWrites.get(file) === hash) return;
      // Someone else (a Claude session, git, an editor) changed the board: keep that version in its history too.
      if (board) { try { recordHistory(project, path.basename(file, '.excalidraw'), buf); } catch { /* history is best effort here */ } }
    } else ownWrites.delete(file);
    ctx.bus.broadcast({ t: 'file', project, path: `docs/design/${path.basename(file)}`, kind, hash });
  };
  watcher.on('add', handle('add')).on('change', handle('change')).on('unlink', handle('unlink'));
  watcher.on('error', () => undefined);

  const refresh = () => {
    for (const p of listProjectDirs(scanRootsOf(ctx.settings.get()))) {
      // chokidar 4+ has no globs: watch each docs/design directory (direct children only). A directory that appears
      // later is picked up by the 30s refresh, or immediately when the boards route creates it.
      const dir = path.join(p.path, 'docs', 'design');
      if (watched.has(dir) || !fs.existsSync(dir)) continue;
      watched.add(dir);
      watcher.add(dir);
    }
  };
  refresh();
  refreshHook = refresh;
  const timer = setInterval(refresh, 30_000);
  timer.unref();
  return { close: async () => { refreshHook = null; clearInterval(timer); await watcher.close(); }, refresh };
}

const MAX_WATCHED_BYTES = 25 * 1024 * 1024;

/** The bytes of a regular, single-link file opened without following symlinks, or null (link, device, too big, gone). */
export function readRegularFile(file: string, max: number): Buffer | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > max) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) { const n = fs.readSync(fd, buf, off, st.size - off, off); if (!n) break; off += n; }
    return buf.subarray(0, off);
  } catch { return null; } finally { fs.closeSync(fd); }
}
