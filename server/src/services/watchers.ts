import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { Ctx } from '../ctx.js';
import { listProjectDirs, scanRootsOf } from './projects.js';

const WATCHED = ['PLAN.md', 'docs/PLAN.md', 'STATUS.md'];

/**
 * Watches PLAN.md, docs/PLAN.md and STATUS.md in every project dir. Never walks node_modules or .git,
 * and ignores everything else (boards/*.excalidraw belong to the design-board watcher).
 */
export class ProjectWatchers {
  private watcher: FSWatcher | null = null;
  private rootsKey = '';
  private rescanTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private ctx: Ctx, private debounceMs = 400) {}

  private syncing: Promise<void> = Promise.resolve();

  /** (Re)create the watcher when the roots or the set of project dirs changed. Calls are serialized so two overlapping syncs can't both create a watcher. */
  sync(): Promise<void> {
    this.syncing = this.syncing.then(() => this.syncNow(), () => this.syncNow());
    return this.syncing;
  }

  private async syncNow(): Promise<void> {
    const projects = listProjectDirs(scanRootsOf(this.ctx.settings.get()));
    const files = new Set<string>();
    const dirs = new Set<string>();
    for (const p of projects) {
      dirs.add(p.path);
      files.add(path.join(p.path, 'PLAN.md')).add(path.join(p.path, 'STATUS.md')).add(path.join(p.path, 'docs', 'PLAN.md'));
      if (fs.existsSync(path.join(p.path, 'docs'))) dirs.add(path.join(p.path, 'docs'));
    }
    const key = [...dirs].join('\n');
    if (key === this.rootsKey && this.watcher) return;
    this.rootsKey = key;
    await this.close();
    if (!projects.length) return;
    const byPath = projects.map((p) => p.path);
    // Watch only the project dir and its docs/ dir (depth 0) and ignore every other entry, so
    // node_modules, .git and board files are never read or watched.
    const w = chokidar.watch([...dirs], {
      ignoreInitial: true, depth: 0, persistent: true, atomic: true,
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
      ignored: (p: string) => !files.has(p) && !dirs.has(p),
    });
    const emit = (kind: 'change' | 'add' | 'unlink') => (file: string) => {
      const project = byPath.find((b) => file.startsWith(b + path.sep));
      if (!project) return;
      const rel = path.relative(project, file).split(path.sep).join('/');
      if (!WATCHED.includes(rel)) return;
      this.ctx.bus.broadcast({ t: 'file', project, path: rel, kind });
      this.scheduleRescan();
    };
    w.on('change', emit('change')).on('add', emit('add')).on('unlink', emit('unlink')).on('error', () => undefined);
    this.watcher = w;
  }

  private scheduleRescan() {
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    this.rescanTimer = setTimeout(() => { this.rescanTimer = null; void this.ctx.refreshProjects?.().catch(() => undefined); }, this.debounceMs);
  }

  /** Poll for settings changes (roots, new project folders) every few seconds. */
  start(intervalMs = 5000) {
    void this.sync().catch(() => undefined);
    this.ctx.bus.on('broadcast', (m: { t?: string }) => { if (m.t === 'settings') void this.sync().catch(() => undefined); });
    this.timer = setInterval(() => void this.sync().catch(() => undefined), intervalMs);
    this.timer.unref();
  }

  async close() {
    const w = this.watcher;
    this.watcher = null;
    if (w) await w.close();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    this.timer = this.rescanTimer = null;
    await this.close();
  }
}

export function startProjectWatchers(ctx: Ctx): ProjectWatchers {
  const w = new ProjectWatchers(ctx);
  w.start();
  return w;
}
