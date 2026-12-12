import chokidar from 'chokidar';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { listProjectDirs, scanRootsOf } from './projects.js';
import { hashBytes, readRegularFile } from './boardWatcher.js';

let refreshHook: (() => void) | null = null;
/** Ask the running watcher to pick up newly created docs/diagrams folders. */
export function requestDiagramWatcherRefresh() { refreshHook?.(); }

/** A diagram's text may be at most 512 KB; anything bigger on disk is not broadcast. */
const MAX_WATCHED_BYTES = 512 * 1024;

/**
 * Watch docs/diagrams/*.mmd in every project under the configured roots and broadcast {t:'file'} messages. Unlike the Design
 * board's watcher it announces the server's own writes too: a second window on the same diagram has to hear of them, and
 * the window that saved tells its own save by the hash.
 */
export function startDiagramWatcher(ctx: Ctx): { close: () => Promise<void>; refresh: () => void } {
  // Folder -> which folder it is, so one deleted and made again is watched anew. The inode alone won't do: ext4 hands a new
  // folder the number the old one just gave up.
  const watched = new Map<string, string>();
  let first = true;
  const watcher = chokidar.watch([], {
    ignoreInitial: true, depth: 0, followSymlinks: false, ignored: (p) => /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(p),
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
  });

  const handle = (kind: 'add' | 'change' | 'unlink') => (file: string) => {
    if (!file.endsWith('.mmd')) return; // layouts and temp files are not announced
    const dir = path.dirname(file); // <project>/docs/diagrams
    const project = path.dirname(path.dirname(dir));
    let hash = '';
    if (kind !== 'unlink') {
      // Only real files, never through a symlink, and never more than a diagram may hold.
      const buf = readRegularFile(file, MAX_WATCHED_BYTES);
      if (!buf) return;
      hash = hashBytes(buf);
    }
    ctx.bus.broadcast({ t: 'file', project, path: `docs/diagrams/${path.basename(file)}`, kind, hash });
  };
  watcher.on('add', handle('add')).on('change', handle('change')).on('unlink', handle('unlink'));
  watcher.on('error', () => undefined);

  const refresh = () => {
    for (const p of listProjectDirs(scanRootsOf(ctx.settings.get()))) {
      // Watch each docs/diagrams directory (direct children only). One that appears later (Claude made it, or it was
      // deleted and made again) is picked up by the 30 s refresh, or at once when the diagrams route creates it. Files
      // already in such a folder were never seen as added, so they are announced here: the window's list shows them.
      const dir = path.join(p.path, 'docs', 'diagrams');
      let which: string | null = null;
      try { const st = fs.statSync(dir); which = `${st.ino}:${st.birthtimeMs}`; } catch { /* no folder */ }
      const had = watched.get(dir);
      if (which === had || (which === null && had === undefined)) continue;
      if (had !== undefined) { void watcher.unwatch(dir); watched.delete(dir); }
      if (which === null) continue;
      watched.set(dir, which);
      watcher.add(dir);
      if (!first) {
        let names: string[] = [];
        try { names = fs.readdirSync(dir); } catch { /* gone again */ }
        for (const f of names) if (f.endsWith('.mmd')) handle('add')(path.join(dir, f));
      }
    }
    first = false;
  };
  refresh();
  refreshHook = refresh;
  const timer = setInterval(refresh, 30_000);
  timer.unref();
  return { close: async () => { refreshHook = null; clearInterval(timer); await watcher.close(); }, refresh };
}
