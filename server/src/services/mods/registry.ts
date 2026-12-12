import fs from 'node:fs';
import path from 'node:path';
import type { HistoryEntry, Job, ModRecord, Registry } from './types.js';

/**
 * The Mods window's state: which mods are frozen and checked, the jobs under way, and which
 * mods are on for which project, with each project's history. One JSON file in MODS_DIR, written whole to a temp file
 * and renamed over the old one, so a crash mid-write never leaves half a file. Private (0600): it is CodeWorks' record
 * of what runs in the owner's sessions.
 *
 * A file that can't be read as a registry is kept aside (registry.json.bad-<time>) and the registry starts empty: with
 * no record, no mod loads anywhere, which is the safe way to fail.
 */

/** History entries kept per project, newest last. */
export const HISTORY_MAX = 200;
/** Finished (failed or cancelled) jobs kept for their cards, newest last. */
export const DONE_JOBS_MAX = 20;

export const emptyRegistry = (): Registry => ({ version: 1, mods: {}, jobs: [], projects: {} });

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

export class RegistryFile {
  private data: Registry;
  constructor(private readonly file: string) {
    this.data = this.load();
  }

  private load(): Registry {
    let raw: string;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch { return emptyRegistry(); }
    try {
      const d = JSON.parse(raw) as unknown;
      if (isObj(d) && d.version === 1 && isObj(d.mods) && Array.isArray(d.jobs) && isObj(d.projects)) {
        const r = d as unknown as Registry;
        // A job that was running when CodeWorks stopped can't carry on: its download and child process are gone.
        for (const j of r.jobs) {
          if (j.stage === 'queued' || j.stage === 'downloading' || j.stage === 'checking' || j.stage === 'reviewing') {
            j.stage = 'failed'; j.stageAt = Date.now();
            j.error = `CodeWorks restarted while this was under way. Push and release ${j.kind === 'update' ? 'Check for updates' : 'Install'} to start it again.`;
          }
        }
        return r;
      }
    } catch { /* below */ }
    try { fs.renameSync(this.file, `${this.file}.bad-${Date.now()}`); } catch { /* leave it */ }
    return emptyRegistry();
  }

  get(): Registry { return this.data; }

  save(): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  mod(key: string): ModRecord | undefined { return Object.hasOwn(this.data.mods, key) ? this.data.mods[key] : undefined; }

  project(p: string): { on: string[]; history: HistoryEntry[] } {
    if (!Object.hasOwn(this.data.projects, p)) this.data.projects[p] = { on: [], history: [] };
    return this.data.projects[p];
  }

  /** The projects (real paths) a mod is on for. */
  onIn(key: string): string[] {
    return Object.entries(this.data.projects).filter(([, s]) => s.on.includes(key)).map(([p]) => p).sort();
  }

  note(project: string, e: HistoryEntry): void {
    const h = this.project(project).history;
    h.push(e);
    if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
  }

  job(id: string): Job | undefined { return this.data.jobs.find((j) => j.id === id); }

  /** Drop a job's card; keep only the newest finished ones. */
  dropJob(id: string): void {
    this.data.jobs = this.data.jobs.filter((j) => j.id !== id);
  }

  trimJobs(): void {
    const done = this.data.jobs.filter((j) => j.stage === 'failed' || j.stage === 'cancelled');
    if (done.length <= DONE_JOBS_MAX) return;
    const drop = new Set(done.slice(0, done.length - DONE_JOBS_MAX).map((j) => j.id));
    this.data.jobs = this.data.jobs.filter((j) => !drop.has(j.id));
  }
}

/** The registry file inside a mods folder. */
export const registryPath = (modsDir: string) => path.join(modsDir, 'registry.json');
