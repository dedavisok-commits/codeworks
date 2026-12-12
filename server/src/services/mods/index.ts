import fs from 'node:fs';
import { languageServerNote } from '../../lib/headroom.js';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { RegistryFile, registryPath } from './registry.js';
import { Catalogue } from './catalogue.js';
import * as store from './store.js';
import * as review from './review.js';
import type { RunDetails } from './review.js';
import { plainCalls } from './plainCalls.js';
import { takeEvalLock } from '../../lib/evalHold.js';
import { planEval, runEval, validateCases, type EvalCase, type EvalOutcome, type EvalPlan } from '../../lib/evalRunner.js';
import { SHELF, SHELF_CHECKED_ON, licenseMismatch, licenseOk, SHELF_PREFIX, shelfRow, shelfRowId, type ShelfEntry } from './shelf.js';
import { runCommand } from '../../lib/commandRunner.js';
import { credentialsFile, evalSandboxCommand } from './evalSandbox.js';
import type {
  CatalogueRow, CatalogueQuery, CataloguePage, CheckDetail, HistoryWhat, Job, LaunchMods, MineState, ModRecord, ModSummary, Pin, PluginCost, ProjectState,
  RunClaude, SessionMods, SourcesState, StaticScan, ValidateReport, Verdict,
} from './types.js';

/**
 * The Mods window's service: Install freezes one exact version of a mod, Claude Code's own
 * check and an Opus review read it, and the owner turns it on for one project. A project's sessions then start with one
 * --plugin-dir per mod on for it (Sessions.modsForLaunch), after a fingerprint check that refuses a mod whose files
 * changed. Nothing here touches the global Claude Code setup: no `claude plugin install`, no marketplaces, no settings.
 *
 * Jobs (install, update) run here in the background, at most MAX_RUNNING at once; the window polls their state.
 */

export const MAX_RUNNING = 2;

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** A running CodeWorks session, as the window lists it. */
export interface LiveSession { tmux: string; sessionId: string; name: string; project: string | null; mods: string[] }

export interface ModsDeps {
  dir: string;
  catalogue?: Pick<Catalogue, 'rows' | 'page' | 'row'> & Partial<Pick<Catalogue, 'defaultBranchOf' | 'pinnedByAnthropic'>>;
  runClaude?: RunClaude;
  /** The Starter shelf (tests replace it). */
  shelf?: ShelfEntry[];
  /** `claude plugin details` for the cost line (tests replace it; the default is sandboxed). */
  runDetails?: RunDetails;
  /** The environment the Opus check runs in (the default Claude account's). */
  reviewEnv?: () => Promise<NodeJS.ProcessEnv>;
  /** CodeWorks' running sessions on this box with the project they were started in and the mods they loaded. */
  sessions?: () => LiveSession[];
  /** Restart a session keeping its conversation. */
  restart?: (tmux: string, o?: { force?: boolean }) => Promise<{ tmux: string; sessionId: string }>;
  /** Stop processes still running from a mod's frozen folder after Emergency off (tests replace it). */
  killLeftovers?: (dir: string) => number;
  fetch?: typeof fetch;
  now?: () => number;
  home?: string;
  /** Tests replace the pieces; the defaults are the real store and check. */
  store?: Partial<typeof store>;
  review?: Partial<typeof review>;
}

/** `claude <args>`: argument arrays only, output capped, a timeout and an abort signal (Cancel). */
/** Run-away groups: the process groups of eval runs in flight. A restart or exit ends them at once (the unit only signals the main process). */
const liveGroups = new Set<number>();
export function killLiveGroups(): void { for (const pid of liveGroups) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } } liveGroups.clear(); }
process.on('exit', killLiveGroups);
/**
 * Times for ending a group: the polite signal, then SIGKILL, then giving up on a pipe an escapee still holds; after the
 * program itself ended, how long the pipes get to close; and how long the group gets to be gone after its SIGKILL. Tests
 * shorten them.
 */
export const KILL_TIMING = { sigkillAfterMs: 5000, backstopAfterMs: 10_000, exitGraceMs: 2000, reapMs: 1000 };

/** Is anything of this process group still there? */
const groupAlive = (pid: number) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

export const defaultRunClaude: RunClaude = (args, o = {}) => new Promise((resolve) => {
  let stdout = ''; let stderr = '';
  const cap = 16 * 1024 * 1024;
  // `group`: the run is a process group of its own. Stop and the time limit end the whole tree (SIGTERM, then SIGKILL), and the
  // answer comes only once it has ended, so nothing keeps running after "stopped". A run whose tree could not be seen to end
  // (an escapee still holding the output pipes, or the group still there after its SIGKILL) says so (`leftover`).
  // `sandbox` (behaviour tests): the command runs inside bubblewrap (./evalSandbox.ts), or not at all.
  const group = o.group === true || !!o.sandbox;
  let cmd = 'claude'; let argv: string[] = args; let env = o.env ?? process.env; let cwd = o.cwd ?? os.homedir();
  if (o.sandbox) {
    const prog = claudeProgram();
    const w = prog ? evalSandboxCommand({ exe: prog.exe, mount: prog.mount, work: o.sandbox.work, cwd, credentials: o.sandbox.credentials, args }) : { problem: 'claude was not found' };
    if (!Array.isArray(w)) { resolve({ code: 127, stdout: '', stderr: w.problem }); return; }
    [cmd, argv] = w; env = { PATH: '/usr/local/bin:/usr/bin:/bin' }; cwd = '/';
  }
  const child = spawn(cmd, argv, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: group });
  let settled = false; let closed = false; let why: 'cancelled' | 'timed out' | null = null;
  let killTimer: NodeJS.Timeout | undefined; let backstop: NodeJS.Timeout | undefined; let exitTimer: NodeJS.Timeout | undefined;
  if (group && child.pid) liveGroups.add(child.pid);
  const sig = (s: NodeJS.Signals) => { try { if (group && child.pid) process.kill(-child.pid, s); else child.kill(s); } catch { /* gone */ } };
  const done = (code: number) => {
    if (settled) return; settled = true;
    clearTimeout(timer); clearTimeout(backstop); clearTimeout(exitTimer);
    o.signal?.removeEventListener('abort', onAbort);
    child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy();
    if (!group || !child.pid) { resolve({ code, stdout, stderr }); return; }
    const pid = child.pid;
    sig('SIGKILL'); // whatever the run left behind goes with it
    // The answer comes once the group is seen gone; an escapee that kept the pipes open, or a group still there, is a leftover.
    const t0 = Date.now();
    const look = () => {
      const alive = groupAlive(pid);
      if (alive && Date.now() - t0 < KILL_TIMING.reapMs) { setTimeout(look, 20).unref(); return; }
      liveGroups.delete(pid);
      const leftover = alive || !closed;
      if (leftover) stderr += '\n(some of its programs did not end)';
      resolve({ code, stdout, stderr, ...(leftover ? { leftover: true } : {}) });
    };
    look();
  };
  const kill = () => {
    sig('SIGTERM');
    killTimer ??= setTimeout(() => sig('SIGKILL'), KILL_TIMING.sigkillAfterMs); killTimer.unref();
    // A leftover that escaped the group (its own session) can still hold the output pipes, and then 'close' never comes: give up on
    // the pipes a little after the SIGKILL and answer.
    if (group) { backstop ??= setTimeout(() => done(why === 'timed out' ? 124 : 130), KILL_TIMING.sigkillAfterMs + KILL_TIMING.backstopAfterMs); backstop.unref(); }
  };
  const stop = (w: 'cancelled' | 'timed out') => { why ??= w; stderr += `\n(${w})`; kill(); if (!group) done(w === 'cancelled' ? 130 : 124); };
  const onAbort = () => stop('cancelled');
  const timer = setTimeout(() => stop('timed out'), o.timeoutMs ?? 120_000);
  timer.unref();
  if (o.signal?.aborted) { stop('cancelled'); if (!group) return; } else o.signal?.addEventListener('abort', onAbort);
  child.stdout.on('data', (d: Buffer) => { if (stdout.length < cap) stdout += d.toString('utf8'); });
  child.stderr.on('data', (d: Buffer) => { if (stderr.length < 64_000) stderr += d.toString('utf8'); });
  child.on('error', (e) => { stderr += String(e.message); closed = true; done(127); });
  const codeOf = (code: number | null) => (why === 'cancelled' ? 130 : why === 'timed out' ? 124 : code ?? 1);
  // The program itself ended: the rest of its group goes now (it would hold the pipes open), and the pipes get a moment to close.
  // A pipe still held after that (an escapee) settles it anyway, as a leftover.
  child.on('exit', (code) => {
    clearTimeout(killTimer); // the process is gone: no SIGKILL is needed (a run that is not a group answers at once on Stop, so its timer must outlive done())
    if (!group) return;
    sig('SIGKILL');
    exitTimer ??= setTimeout(() => done(codeOf(code)), KILL_TIMING.exitGraceMs); exitTimer.unref();
  });
  child.on('close', (code) => {
    closed = true;
    clearTimeout(killTimer);
    done(codeOf(code));
  });
  child.stdin.on('error', () => { /* it exited before reading */ });
  child.stdin.end(o.input ?? '');
});

export class Mods {
  readonly dir: string;
  readonly storeDir: string;
  private readonly reviewsDir: string;
  private readonly workDir: string;
  readonly reg: RegistryFile;
  readonly catalogue: Pick<Catalogue, 'rows' | 'page' | 'row'> & Partial<Pick<Catalogue, 'defaultBranchOf' | 'pinnedByAnthropic'>>;
  private readonly run: RunClaude;
  private readonly now: () => number;
  private readonly home: string;
  private readonly s: typeof store;
  private readonly r: typeof review;
  private readonly aborts = new Map<string, AbortController>();
  private running = 0;
  /** The last 'refused' history note per project and mod, so a refusal isn't noted again at every start. */
  private refusedNoted = new Map<string, number>();

  constructor(private readonly deps: ModsDeps) {
    this.dir = deps.dir;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.dir, 0o700); } catch { /* not ours: left as it is */ }
    this.storeDir = path.join(this.dir, 'store');
    this.reviewsDir = path.join(this.dir, 'reviews');
    this.workDir = path.join(this.dir, 'work');
    for (const d of [this.storeDir, this.reviewsDir, path.join(this.dir, 'cache')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    // Downloads and staging of jobs that were cut off by a restart: nothing in them is used again.
    this.clearWork();
    this.run = deps.runClaude ?? defaultRunClaude;
    this.now = deps.now ?? Date.now;
    this.home = deps.home ?? os.homedir();
    this.s = { ...store, ...deps.store };
    this.r = { ...review, ...deps.review };
    this.catalogue = deps.catalogue ?? new Catalogue({ dir: path.join(this.dir, 'cache'), fetch: deps.fetch, runClaude: this.run });
    this.reg = new RegistryFile(registryPath(this.dir));
    this.reg.save();
    this.collect();
  }

  private clearWork() {
    try { fs.rmSync(this.workDir, { recursive: true, force: true }); } catch { /* a read-only leftover: below */ }
    if (fs.existsSync(this.workDir)) {
      // A frozen-then-cancelled staging folder can be read-only: make it writable, then remove it.
      chmodTree(this.workDir);
      fs.rmSync(this.workDir, { recursive: true, force: true });
    }
    fs.mkdirSync(this.workDir, { recursive: true, mode: 0o700 });
  }

  private sessions(): LiveSession[] { return this.deps.sessions?.() ?? []; }

  /* ---------------- reading ---------------- */

  private summary(m: ModRecord): ModSummary {
    const headroomNote = m.cost?.inventory && m.cost.inventory.lsp > 0 ? languageServerNote() : null;
    return {
      key: m.key, rowId: m.rowId, name: m.name, description: m.description, pin: m.pin, status: m.status, frozenAt: m.frozenAt,
      ...(m.approvedAt ? { approvedAt: m.approvedAt } : {}), recommendation: m.verdict.recommendation, summary: m.verdict.summary,
      turnOn: m.turnOn, draws: m.draws, needsColumns: m.needsColumns, onIn: this.reg.onIn(m.key), ...(m.replacedBy ? { replacedBy: m.replacedBy } : {}),
      ...(m.cost ? { cost: m.cost } : {}),
      ...(headroomNote ? { headroomNote } : {}),
    };
  }

  /** Every frozen mod (approved, and pending ones waiting on a decision), and every job's card. */
  mine(): MineState {
    const mods = Object.values(this.reg.get().mods).filter((m) => !m.replacedBy).map((m) => this.summary(m)).sort((a, b) => a.name.localeCompare(b.name));
    return { mods, jobs: this.reg.get().jobs };
  }

  /** The rowIds in My mods and their keys, for the Find more list's "In My mods". */
  installedRows(): Map<string, string> {
    // By row id, and also by repo and folder: one plugin can't be installed twice under the Recommended id and a Find more id.
    const out = new Map<string, string>();
    for (const m of Object.values(this.reg.get().mods)) {
      if (m.replacedBy) continue;
      out.set(m.rowId, m.key);
      out.set(`gh:${m.pin.repo}:${m.pin.path}`, m.key);
      for (const e of this.shelfEntries()) if (e.pin.repo === m.pin.repo && e.pin.path === m.pin.path) out.set(shelfRowId(e), m.key);
    }
    return out;
  }

  /** A shelf entry's row, or the live list's row (shelf rows are never looked up in the live lists). */
  private async lookup(rowId: string): Promise<CatalogueRow | null> {
    if (rowId.startsWith(SHELF_PREFIX)) { const e = this.shelfEntries().find((x) => shelfRowId(x) === rowId); return e ? shelfRow(e) : null; }
    return await this.catalogue.row(rowId);
  }
  // An entry whose licence isn't on the allow-list (or has no date) is never offered or installed.
  private shelfEntries(): ShelfEntry[] { return (this.deps.shelf ?? SHELF).filter(licenseOk); }

  /** The Recommended tab: the shipped list, with what is already in My mods or being installed. */
  shelf(): { checkedOn: string; entries: Array<ShelfEntry & { rowId: string; installedKey: string | null; installing: boolean }> } {
    const installed = this.installedRows();
    const jobs = this.reg.get().jobs;
    return {
      checkedOn: SHELF_CHECKED_ON,
      entries: this.shelfEntries().map((e) => ({ ...e, rowId: shelfRowId(e), installedKey: installed.get(shelfRowId(e)) ?? null, installing: jobs.some((j) => j.rowId === shelfRowId(e) && isActive(j)) })),
    };
  }

  async page(q: CatalogueQuery): Promise<CataloguePage> { return await this.catalogue.page(q, this.installedRows()); }

  async refresh(): Promise<SourcesState> { return (await this.catalogue.rows(true)).sources; }

  project(project: string): ProjectState {
    const st = this.reg.project(project);
    const live = this.sessions().filter((s) => s.project === project);
    const sessions: SessionMods[] = live.map((s) => ({ tmux: s.tmux, sessionId: s.sessionId, name: s.name, loaded: s.mods }));
    const on = st.on.map((key) => {
      const m = this.reg.mod(key);
      const base: ModSummary = m ? this.summary(m) : missingSummary(key);
      const refused = this.refusal(key, m, false);
      return { ...base, loadedIn: sessions.filter((s) => s.loaded.includes(key)), notLoadedIn: sessions.filter((s) => !s.loaded.includes(key)), ...(refused ? { refused } : {}) };
    });
    const available = Object.values(this.reg.get().mods).filter((m) => m.status === 'approved' && !m.replacedBy && !st.on.includes(m.key)).map((m) => this.summary(m));
    // Mods running sessions still have loaded that are no longer on here (turned off, or an older version): shown so they
    // can be restarted or stopped with Emergency off even after the window was closed.
    const lingering = [...new Set(sessions.flatMap((x) => x.loaded))].filter((k) => !st.on.includes(k)).map((key) => {
      const m = this.reg.mod(key);
      return { ...(m ? this.summary(m) : missingSummary(key)), loadedIn: sessions.filter((x) => x.loaded.includes(key)) };
    });
    return { project, on, available, sessions, lingering, history: [...st.history].reverse(), jobs: this.reg.get().jobs.filter((j) => j.project === project) };
  }

  check(key: string): CheckDetail {
    if (!store.KEY_RE.test(key)) throw bad(400, 'That is not a mod in My mods');
    const record = this.reg.mod(key);
    if (!record) throw bad(404, 'That mod is not in My mods');
    const d = readJson(path.join(this.reviewsDir, `${key}.json`)) as { scan?: StaticScan; validate?: ValidateReport; raw?: string } | null;
    const validate = d?.validate ?? { ok: true, errors: [], warnings: [], notes: [] };
    // A mod frozen before its calls were saved has none: read them from its saved check (no command runs here).
    const shown: ModRecord = record.calls ? record : { ...record, calls: plainCalls(validate.notes) };
    return { record: shown, scan: d?.scan ?? emptyScan(), validate, raw: d?.raw ?? '' };
  }

  /* ---------------- launching ---------------- */

  /** Why a mod that is on can't load right now, or null when it can. */
  /** Fingerprints the window's polls reuse for a minute (hashing a big mod on every poll would hold the server up). */
  private fpCache = new Map<string, { at: number; hash: string | null }>();

  private refusal(key: string, m: ModRecord | undefined, fresh = true): string | null {
    if (!m) return 'It is no longer in My mods.';
    if (m.status !== 'approved') return 'It has not been approved.';
    if (!m.turnOn.allowed) return m.turnOn.why ?? 'Its check said not to turn it on.';
    const dir = path.join(this.storeDir, key);
    let st: fs.Stats;
    try { st = fs.lstatSync(dir); } catch { return 'Its frozen files are missing.'; }
    if (!st.isDirectory()) return 'Its frozen files are missing.';
    const cached = fresh ? undefined : this.fpCache.get(key);
    let hash: string | null;
    if (cached && cached.at > this.now() - 60_000) hash = cached.hash;
    else {
      try { hash = this.s.fingerprint(dir).hash; } catch { hash = null; }
      this.fpCache.set(key, { at: this.now(), hash });
    }
    if (hash === null) return 'Its files changed since it was checked (something that is not a plain file is there now), so it is not loaded.';
    if (hash !== m.fingerprint) return 'Its files changed since it was checked, so it is not loaded.';
    return null;
  }

  /**
   * What a session of this project loads: one folder per mod on for it that is approved, present and unchanged. A mod
   * that fails the check stays on (so the window shows why) and the session starts without it.
   */
  forLaunch(project: string): LaunchMods {
    const out: LaunchMods = { dirs: [], keys: [], refused: [] };
    const st = this.reg.get().projects[project];
    if (!st) return out;
    let noted = false;
    for (const key of st.on) {
      const m = this.reg.mod(key);
      const why = this.refusal(key, m);
      if (why) {
        out.refused.push({ key, name: m?.name ?? key, why });
        const k = `${project}\0${key}`;
        if ((this.refusedNoted.get(k) ?? 0) < this.now() - 60 * 60_000) {
          this.refusedNoted.set(k, this.now());
          this.reg.note(project, { at: this.now(), what: 'refused', key, name: m?.name ?? key, detail: why });
          noted = true;
        }
        continue;
      }
      out.dirs.push(path.join(this.storeDir, key, m!.rootRel));
      out.keys.push(key);
    }
    if (noted) this.reg.save();
    return out;
  }

  /* ---------------- jobs ---------------- */

  async install(rowId: string, project: string): Promise<Job> {
    if (typeof rowId !== 'string' || rowId.length > 600) throw bad(400, 'Pick a mod from the list');
    const row = await this.lookup(rowId);
    if (!row) throw bad(404, "That mod isn't in the list any more. Refresh the list and try again.");
    if (!row.installable || !row.pin) throw bad(400, row.whyNot ?? "That one can't be installed from here.");
    if (this.installedRows().has(rowId) || this.reg.mod(this.s.modKey(row.name, row.pin))) throw bad(409, 'That mod is already in My mods.');
    if (this.reg.get().jobs.some((j) => j.rowId === rowId && isActive(j))) throw bad(409, 'That mod is already being installed.');
    const job: Job = { id: crypto.randomUUID(), kind: 'install', rowId, name: row.name, project, pin: row.pin, draws: row.draws, ...this.pinSource(rowId), stage: 'queued', startedAt: this.now(), stageAt: this.now() };
    this.reg.get().jobs.push(job);
    this.reg.save();
    this.pump();
    return job;
  }

  /** Check for updates: the list's version of this mod, when it is newer than the frozen one, downloaded and its changes checked. */
  async updates(key: string, project: string): Promise<{ upToDate: true; shelf?: true } | Job> {
    const m = this.reg.mod(key);
    if (!m || m.replacedBy) throw bad(404, 'That mod is not in My mods');
    if (m.status !== 'approved') throw bad(409, 'Decide on this one first (Turn on for this project, or Don\'t add).');
    if (this.reg.get().jobs.some((j) => j.fromKey === key && (isActive(j) || j.stage === 'ready'))) throw bad(409, 'A newer version of it is already being checked or waiting for your decision: see its card.');
    // The list as cached (each source refreshes by itself when it is old): a forced read of both lists would hold this
    // request up to a minute and a half.
    if (!m.rowId.startsWith(SHELF_PREFIX)) await this.catalogue.rows(false).catch(() => undefined);
    const row = await this.lookup(m.rowId);
    if (!row || !row.pin) throw bad(404, "That mod isn't in the list any more, so there is nothing to compare with.");
    if (row.pin.commit === m.pin.commit && row.pin.repo === m.pin.repo && row.pin.path === m.pin.path) return m.rowId.startsWith(SHELF_PREFIX) ? { upToDate: true, shelf: true } : { upToDate: true };
    const job: Job = { id: crypto.randomUUID(), kind: 'update', rowId: m.rowId, name: m.name, project, pin: row.pin, draws: row.draws, fromKey: key, ...this.pinSource(m.rowId), stage: 'queued', startedAt: this.now(), stageAt: this.now() };
    this.reg.get().jobs.push(job);
    this.reg.save();
    this.pump();
    return job;
  }

  /** Where a job's pin came from, recorded when the job is made (a list refresh while it waits must not change the check). */
  private pinSource(rowId: string): { pinnedByAnthropic: boolean; branch: string | null } {
    if (rowId.startsWith(SHELF_PREFIX)) return { pinnedByAnthropic: false, branch: null }; // the shelf's commit is checked against the repo's own history like any community one
    return { pinnedByAnthropic: this.catalogue.pinnedByAnthropic?.(rowId) === true, branch: this.catalogue.defaultBranchOf?.(rowId) ?? null };
  }

  cancel(id: string): Job {
    const j = this.reg.job(id);
    if (!j) throw bad(404, 'That job is gone');
    if (!isActive(j)) throw bad(409, 'That job has already finished');
    this.setStage(j, 'cancelled');
    this.aborts.get(id)?.abort();
    this.reg.save();
    this.pump();
    return j;
  }

  /** Start waiting jobs while there is room. */
  private pump() {
    while (this.running < MAX_RUNNING && !this.evalNow) {
      const next = this.reg.get().jobs.find((j) => j.stage === 'queued');
      if (!next) return;
      this.running++;
      this.setStage(next, 'downloading');
      this.saveQuietly();
      void this.runJob(next).catch(() => undefined).finally(() => { this.running--; try { this.pump(); } catch { /* the next call tries again */ } });
    }
  }

  /** A save from a background job: a full disk must not take the server down (the next save tries again). */
  private saveQuietly() { try { this.reg.save(); } catch { /* kept in memory */ } }

  /** Settles when no job is queued or running (tests). */
  async idle(): Promise<void> {
    while (this.running > 0 || this.reg.get().jobs.some((j) => j.stage === 'queued')) await new Promise((r) => setTimeout(r, 10));
  }

  private setStage(j: Job, stage: Job['stage']) { j.stage = stage; j.stageAt = this.now(); }

  private async runJob(job: Job): Promise<void> {
    const ac = new AbortController();
    this.aborts.set(job.id, ac);
    const work = path.join(this.workDir, job.id);
    const live = () => { if (job.stage === 'cancelled' || ac.signal.aborted) throw new Cancelled(); };
    const run: RunClaude = (args, o = {}) => this.run(args, { ...o, signal: ac.signal });
    const fetchFn = this.deps.fetch ?? fetch;
    const abortableFetch = ((url: string, init?: RequestInit) => fetchFn(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal })) as typeof fetch;
    try {
      fs.mkdirSync(work, { recursive: true, mode: 0o700 });
      // A commit not pinned by Anthropic's own list must be on the repo's own history: GitHub serves a fork's commit under
      // the original repo's name too. (Another marketplace's sha is checked the same way.)
      const listed = await this.lookup(job.rowId);
      if (job.pinnedByAnthropic !== true) {
        const on = await this.s.commitOnRepo(job.pin, { fetch: abortableFetch, branch: job.branch ?? null });
        if (!on.ok) throw new Failed(on.why);
      }
      live();
      const dir = await this.s.downloadPinned(job.pin, work, { fetch: abortableFetch });
      live();
      // Before any check is paid for: a shelf entry is pinned to the hash of its files as well as its commit.
      const shelfEntry = job.rowId.startsWith(SHELF_PREFIX) ? this.shelfEntries().find((x) => shelfRowId(x) === job.rowId) : undefined;
      if (shelfEntry && this.s.fingerprint(dir).hash !== shelfEntry.fingerprint) throw new Failed("The files downloaded for this recommended mod are not the ones its shelf entry was checked against, so it was not added.");
      if (shelfEntry) {
        // A licence file inside the hashed folder must open with the licence the entry says (a repo-level LICENSE sits outside it).
        for (const n of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING']) {
          let text: string | null = null;
          try { const f = path.join(dir, n); if (fs.lstatSync(f).isFile()) text = fs.readFileSync(f, 'utf8').slice(0, 20_000); } catch { /* none by this name */ }
          const why = text === null ? null : licenseMismatch(shelfEntry.license, text);
          if (why) throw new Failed(`This recommended mod was not added: ${why}.`);
          if (text !== null) break;
        }
      }
      const root = this.s.findPluginRoot(dir);
      if ('error' in root) throw new Failed(root.error);
      const pluginDir = root.rootRel ? path.join(dir, root.rootRel) : dir;
      this.setStage(job, 'checking'); this.reg.save();
      // Claude Code's own check and the Opus check run in empty folders of their own with a minimal environment: never
      // inside the mod (its CLAUDE.md or settings would count as instructions) and never with CodeWorks' own variables.
      const empty = (name: string) => { const d = path.join(work, name); fs.mkdirSync(d, { mode: 0o700 }); return d; };
      const validate = await this.r.validatePlugin(pluginDir, run, { cwd: empty('validate'), env: minimalEnv(this.home) });
      live();
      if (!validate.ok) throw new Failed(`Claude Code's own check of the files failed, so it couldn't load it: ${validate.errors.slice(0, 3).join('; ') || 'no reason given'}`);
      const secretPaths = this.r.secretPathsFor(this.home);
      const offLimitsNames = this.r.offLimitsNames();
      const scan = this.r.staticScan(dir, { secretPaths, offLimitsNames, pluginRoot: root.rootRel });
      this.setStage(job, 'reviewing'); this.reg.save();
      const env = this.deps.reviewEnv ? await this.deps.reviewEnv() : process.env;
      live();
      let verdict: Verdict; let raw: string;
      let changed: Job['changed'];
      const old = job.fromKey ? this.reg.mod(job.fromKey) : undefined;
      if (job.kind === 'update') {
        if (!old) throw new Failed('The version it would replace is gone from My mods.');
        const oldDir = path.join(this.storeDir, old.key);
        const diff = this.r.diffText(oldDir, dir);
        changed = diff.files;
        ({ verdict, raw } = await this.r.reviewUpdate({ dir, cwd: empty('review'), name: job.name, pin: job.pin, scan, validate, env, secretPaths, offLimitsNames, oldDir, oldVerdict: old.verdict, diff: diff.text }, run));
      } else {
        ({ verdict, raw } = await this.r.reviewMod({ dir, cwd: empty('review'), name: job.name, pin: job.pin, scan, validate, env, secretPaths, offLimitsNames }, run));
      }
      live();
      verdict = this.r.reconcile(verdict, scan);
      const turnOn = this.r.turnOnAllowed(verdict, scan, validate);
      // What the mod adds to every session. Only for a mod that may be turned on (a refused one never has its folder
      // loaded), in a sandbox with no network, after the checks and before freezing.
      const calls = plainCalls(validate.notes);
      let cost: PluginCost | undefined;
      if (turnOn.allowed) {
        cost = await this.r.pluginCost(pluginDir, this.deps.runDetails ?? defaultRunDetails, { cwd: empty('details'), signal: ac.signal });
        live();
      }
      const row = listed;
      const key = this.s.modKey(job.name, job.pin);
      if (this.reg.mod(key)) throw new Failed('That exact version is already in My mods.');
      const fp = this.s.fingerprint(dir);
      // And again right before freezing, so what is frozen is what was pinned.
      if (shelfEntry && fp.hash !== shelfEntry.fingerprint) throw new Failed("The files for this recommended mod changed while it was being checked, so it was not added.");
      // A folder of the same name with no record (a crash between freezing and saving) is not trusted: replaced.
      if (fs.existsSync(path.join(this.storeDir, key))) this.s.removeFrozen(this.storeDir, key);
      this.s.freeze(dir, this.storeDir, key);
      const draws = row?.draws ?? old?.draws ?? [];
      const record: ModRecord = {
        key, rowId: job.rowId, name: job.name, description: row?.description ?? old?.description ?? '', pin: job.pin, rootRel: root.rootRel,
        source: job.rowId.startsWith(SHELF_PREFIX) ? 'shelf' : row ? (row.community && row.anthropic ? 'both' : row.anthropic ? 'anthropic' : 'community') : old?.source ?? 'community',
        ...(row?.anthropic ? { pluginId: row.anthropic.pluginId } : {}),
        status: 'pending', frozenAt: this.now(), fingerprint: fp.hash, files: fp.files, bytes: fp.bytes,
        draws, needsColumns: verdict.needsColumns ?? null, verdict, turnOn, calls, ...(cost ? { cost } : {}),
      };
      writePrivate(path.join(this.reviewsDir, `${key}.json`), JSON.stringify({ scan, validate, raw, verdict, calls, ...(cost ? { cost } : {}), at: this.now() }));
      // Cancelled at the last moment: nothing is kept.
      if (job.stage === 'cancelled') { this.s.removeFrozen(this.storeDir, key); fs.rmSync(path.join(this.reviewsDir, `${key}.json`), { force: true }); throw new Cancelled(); }
      this.reg.get().mods[key] = record;
      Object.assign(job, { key, verdict, turnOn, calls, ...(cost ? { cost } : {}), ...(changed ? { changed } : {}) });
      this.setStage(job, 'ready');
      this.reg.note(job.project, { at: this.now(), what: 'installed', key, name: job.name, detail: job.kind === 'update' ? `New version ${job.pin.commit.slice(0, 7)} checked; waiting for your decision` : `Frozen at ${job.pin.commit.slice(0, 7)} and checked; waiting for your decision` });
    } catch (e) {
      if (e instanceof Cancelled || job.stage === 'cancelled') this.setStage(job, 'cancelled');
      else {
        job.error = e instanceof Failed ? e.message : `It couldn't be installed: ${(e as Error).message}`.slice(0, 600);
        this.setStage(job, 'failed');
      }
      this.reg.trimJobs();
    } finally {
      this.aborts.delete(job.id);
      try { chmodTree(work); fs.rmSync(work, { recursive: true, force: true }); } catch { /* cleared at the next start */ }
      this.saveQuietly();
    }
  }

  /* ---------------- behaviour tests ---------------- */

  /** The one eval run in flight (only one at a time, and never beside an install job: both are heavy Claude runs). */
  private evalNow: { key: string; startedAt: number; plan: EvalPlan; ac: AbortController; done: Promise<void> } | null = null;
  private evalsDir() { return path.join(this.dir, 'evals'); }

  /** A mod may be tested only when the person already approved it and it may be turned on: running it loads its hooks, as turning it on does. */
  private evalGate(key: string): ModRecord {
    if (typeof key !== 'string' || !store.KEY_RE.test(key)) throw bad(400, 'That is not a mod in My mods');
    const m = this.reg.mod(key);
    if (!m || m.replacedBy) throw bad(404, 'That mod is not in My mods');
    if (m.status !== 'approved') throw bad(409, 'Turn it on for a project first: a test runs the mod, which is the same decision.');
    if (!m.turnOn.allowed || m.verdict.recommendation === 'dont') throw bad(409, "Its check said not to turn it on, so it isn't run for a test either.");
    const why = this.refusal(key, m);
    if (why) throw bad(409, why);
    return m;
  }
  private checkedCases(raw: unknown): EvalCase[] {
    const v = validateCases(raw, [...this.r.offLimitsNames(), ...this.r.secretPathsFor(this.home)]);
    if ('problem' in v) throw bad(400, v.problem);
    return v.cases;
  }

  /** The count shown before a test runs: never dollars. */
  evalPlan(key: string, rawCases: unknown, runs: unknown): { plan: EvalPlan; cases: EvalCase[] } {
    this.evalGate(key);
    const cases = this.checkedCases(rawCases);
    return { plan: planEval(cases, Number(runs)), cases };
  }

  /** Starts a test. `confirmRuns` must be the count the person was shown. Returns at once; poll evalStatus. */
  evalStart(key: string, rawCases: unknown, runs: unknown, confirmRuns: unknown): { running: true; plan: EvalPlan } {
    const m = this.evalGate(key); // once: the plan below is worked out from the same record
    const cases = this.checkedCases(rawCases);
    const plan = planEval(cases, Number(runs));
    if (confirmRuns !== plan.agentRuns) throw bad(409, `The count changed: this would be ${plan.agentRuns} runs. Look at it again and press Run.`);
    if (this.evalNow) throw bad(409, 'A test is already running. Stop it or wait.');
    if (this.running > 0) throw bad(409, 'A mod is being checked right now. Try again when it is done.');
    // One real eval at a time on this server, a course author's Score included (lib/evalHold.ts).
    const releaseLock = takeEvalLock('mods');
    if (!releaseLock) throw bad(409, 'Another test is running (a course skills score). Wait for it.');
    const ac = new AbortController();
    let finish!: () => void;
    const done = new Promise<void>((r) => { finish = r; });
    const now = { key, startedAt: this.now(), plan, ac, done };
    this.evalNow = now;
    void (async () => {
      let out: EvalOutcome;
      try {
        const env = minimalEnv(this.home);
        if (this.deps.reviewEnv) {
          const acc = await this.deps.reviewEnv();
          if (acc?.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = acc.CLAUDE_CONFIG_DIR; else delete env.CLAUDE_CONFIG_DIR;
        }
        out = await runEval({
          sourceDir: path.join(this.storeDir, key), rootRel: m.rootRel, cases, runs: plan.runs, maxCostUsd: 5, scratchRoot: path.join(this.workDir, 'eval'), env, signal: ac.signal,
          // 5 minutes a run, and ten for starting, never more than two hours.
          timeoutMs: Math.min(2 * 3600_000, 600_000 + plan.agentRuns * 300_000),
          // The copy is what runs, so the copy is what is compared with the fingerprint taken at install.
          verify: (copy) => (this.s.fingerprint(copy).hash === m.fingerprint ? null : 'Its files changed since it was checked, so it was not tested.'),
          // Inside bubblewrap with the network shared (./evalSandbox.ts): the mod's hooks run as programs, so they see only the
          // test's scratch folder and the account's login, read-only.
          run: (args, { sandbox, ...o }) => this.run(args, { ...o, ...(sandbox ? { sandbox: { work: sandbox.work, credentials: credentialsFile(env, this.home) } } : {}) }),
        });
      } catch (e) { out = { ok: false, why: `It couldn't be run: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
      try {
        fs.mkdirSync(this.evalsDir(), { recursive: true, mode: 0o700 });
        writePrivate(path.join(this.evalsDir(), `${key}.json`), JSON.stringify({ at: this.now(), cases, plan, outcome: out }));
      } catch { /* the answer is still in memory for this look */ }
      if (this.evalNow === now) this.evalNow = null;
      releaseLock();
      finish();
      try { this.pump(); } catch { /* the next call tries again */ }
    })();
    return { running: true, plan };
  }

  /** The last saved test of a mod and whether one is running now. */
  evalStatus(key: string): { running: { startedAt: number; plan: EvalPlan } | null; last: { at: number; cases: EvalCase[]; plan: EvalPlan; outcome: EvalOutcome } | null } {
    if (!store.KEY_RE.test(key)) throw bad(400, 'That is not a mod in My mods');
    const last = readJson(path.join(this.evalsDir(), `${key}.json`)) as { at: number; cases: EvalCase[]; plan: EvalPlan; outcome: EvalOutcome } | null;
    const r = this.evalNow && this.evalNow.key === key ? { startedAt: this.evalNow.startedAt, plan: this.evalNow.plan } : null;
    return { running: r, last: last && last.outcome ? last : null };
  }

  evalCancel(key: string): { running: null } {
    if (typeof key !== 'string' || !store.KEY_RE.test(key)) throw bad(400, 'That is not a mod in My mods');
    if (this.evalNow && this.evalNow.key === key) this.evalNow.ac.abort();
    return { running: null };
  }

  /** Stops a test of this mod (or of any, when no key) and waits until its whole process tree has ended. */
  async evalStopAndWait(key?: string): Promise<void> {
    const n = this.evalNow;
    if (!n || (key !== undefined && n.key !== key)) return;
    n.ac.abort();
    await Promise.race([n.done, new Promise<void>((r) => setTimeout(r, 15_000).unref())]);
  }

  /** Waits for a running test (tests). */
  async evalIdle(): Promise<void> { while (this.evalNow) await new Promise((r) => setTimeout(r, 10)); }

  /* ---------------- decisions ---------------- */

  /** Turn on for this project (a ready install), or Use the new version (a ready update). */
  approve(jobId: string, project: string): ProjectState {
    const j = this.reg.job(jobId);
    if (!j) throw bad(404, 'That card is gone');
    if (j.stage !== 'ready' || !j.key) throw bad(409, 'That one is not ready for a decision');
    // Its card shows in the project Install was pushed in; that is the project it is turned on for.
    if (j.project !== project) throw bad(409, 'That card belongs to another project: decide on it in that project\'s Mods window.');
    const m = this.reg.mod(j.key);
    if (!m) throw bad(404, 'That mod is gone from My mods');
    if (!m.turnOn.allowed) throw bad(409, m.turnOn.why ?? 'Its check said not to turn it on.');
    const old = j.kind === 'update' && j.fromKey ? this.reg.mod(j.fromKey) : undefined;
    if (j.kind === 'update' && (!old || old.replacedBy)) throw bad(409, "The version this would replace was already replaced or removed. Push and release Keep this version, then Check for updates again.");
    m.status = 'approved'; m.approvedAt = this.now();
    if (j.kind === 'update' && j.fromKey) {
      for (const [p, st] of Object.entries(this.reg.get().projects)) {
        const i = st.on.indexOf(j.fromKey);
        if (i < 0) continue;
        st.on[i] = m.key;
        this.reg.note(p, { at: this.now(), what: 'updated', key: m.key, name: m.name, detail: `${old?.pin.commit.slice(0, 7) ?? '?'} to ${m.pin.commit.slice(0, 7)}; restart its sessions to load the new version` });
      }
      // Only where it was on: an update never turns a mod on anywhere new (that is Turn on for this project, per project).
      if (old) old.replacedBy = m.key;
    } else {
      this.turnOnRaw(project, m);
    }
    this.reg.dropJob(jobId);
    this.collect();
    this.reg.save();
    return this.project(project);
  }

  private turnOnRaw(project: string, m: ModRecord) {
    const st = this.reg.project(project);
    if (!st.on.includes(m.key)) st.on.push(m.key);
    this.reg.note(project, { at: this.now(), what: 'on', key: m.key, name: m.name, detail: 'Loads in sessions started or restarted from now on' });
  }

  /** Don't add (a ready install), Keep this version (a ready update), or Dismiss (a failed or cancelled job). */
  decline(jobId: string): MineState {
    const j = this.reg.job(jobId);
    if (!j) throw bad(404, 'That card is gone');
    if (isActive(j)) throw bad(409, 'That one is still being checked: Cancel it first.');
    if (j.stage === 'ready' && j.key) {
      const m = this.reg.mod(j.key);
      if (m && m.status === 'pending') {
        delete this.reg.get().mods[j.key];
        this.s.removeFrozen(this.storeDir, j.key);
        fs.rmSync(path.join(this.reviewsDir, `${j.key}.json`), { force: true });
        this.reg.note(j.project, { at: this.now(), what: 'declined', key: j.key, name: j.name, detail: j.kind === 'update' ? 'Kept the version you had' : 'Not added; its files were removed' });
      }
    }
    this.reg.dropJob(jobId);
    this.reg.save();
    return this.mine();
  }

  /** An approved mod, turned on for another project. */
  turnOn(project: string, key: string): ProjectState {
    const m = this.reg.mod(key);
    if (!m || m.replacedBy) throw bad(404, 'That mod is not in My mods');
    if (m.status !== 'approved') throw bad(409, 'Decide on this one first, on its card.');
    if (!m.turnOn.allowed) throw bad(409, m.turnOn.why ?? 'Its check said not to turn it on.');
    this.turnOnRaw(project, m);
    this.reg.save();
    return this.project(project);
  }

  /** Turn off; with `emergency`, also restart (keeping the conversation) every running session of the project that loaded it. */
  /** A mod and every older version of it still in the registry (an update replaced them; sessions may still run them). */
  private lineage(key: string): Set<string> {
    const m = this.reg.mod(key);
    if (!m) return new Set([key]);
    return new Set(Object.values(this.reg.get().mods).filter((x) => x.rowId === m.rowId).map((x) => x.key));
  }

  /**
   * Turn off; with `emergency`, also restart (keeping the conversation, even while busy) every running session of the
   * project that loaded it or an older version of it, and stop our programs still running from its files. Emergency off
   * works on a mod that is already off here too, while a session still has it loaded.
   */
  async turnOff(project: string, key: string, emergency = false): Promise<ProjectState> {
    if (!store.KEY_RE.test(key)) throw bad(400, 'That is not a mod in My mods');
    const st = this.reg.project(project);
    const lineage = this.lineage(key);
    // Emergency off of a mod under test: the test is stopped and its whole process tree has ended before anything else.
    if (emergency && this.evalNow && lineage.has(this.evalNow.key)) await this.evalStopAndWait();
    const loaded = this.sessions().filter((x) => x.project === project && x.mods.some((k) => lineage.has(k)));
    const isOn = st.on.some((k) => lineage.has(k));
    if (!isOn && !(emergency && loaded.length)) throw bad(409, 'That mod is not on for this project');
    const name = this.reg.mod(key)?.name ?? [...lineage].map((k) => this.reg.mod(k)?.name).find(Boolean) ?? key;
    if (isOn) st.on = st.on.filter((k) => !lineage.has(k));
    this.reg.note(project, {
      at: this.now(), what: emergency ? 'emergency-off' : 'off', key, name,
      detail: !emergency ? 'Sessions started or restarted from now on leave it out'
        : isOn ? 'Turned off; the sessions that loaded it were restarted without it' : 'It was already off; the sessions that still had it loaded were restarted without it',
    });
    this.reg.save();
    const restarted: string[] = [];
    if (emergency) {
      // One after another, one session at a time. (Two restarts at once no longer pick the same pane name: a start holds
      // the name it picked until its pane is mapped, Sessions.startingNames; one at a time is still the gentler order.)
      const results: PromiseSettledResult<string>[] = [];
      for (const s of loaded) {
        try { await this.restartSession(s.tmux, project, true); results.push({ status: 'fulfilled', value: s.name }); } catch (e) { results.push({ status: 'rejected', reason: e }); }
      }
      const errors: string[] = [];
      results.forEach((r, i) => { if (r.status === 'fulfilled') restarted.push(r.value); else errors.push(`${loaded[i].name}: ${(r.reason as Error).message}`); });
      // A program the mod started on its own can outlive its session: anything still running from its frozen files stops.
      let killed = 0;
      for (const k of lineage) killed += (this.deps.killLeftovers ?? killFrom)(path.join(this.storeDir, k));
      if (killed) this.reg.note(project, { at: this.now(), what: 'emergency-off', key, name, detail: `Stopped ${killed} program${killed === 1 ? '' : 's'} still running from its files` });
      if (errors.length) this.reg.note(project, { at: this.now(), what: 'emergency-off', key, name, detail: `Couldn't restart ${errors.join('; ')}. Stop those sessions yourself (type /exit in their Terminal window).`.slice(0, 600) });
      this.reg.save();
    }
    this.collect();
    return { ...this.project(project), restarted };
  }

  async restartSession(tmux: string, project: string, force = false): Promise<{ tmux: string; sessionId: string }> {
    if (!this.deps.restart) throw bad(500, 'Restarting is not available here');
    const s = this.sessions().find((x) => x.tmux === tmux);
    if (!s) throw bad(404, 'That session is not running in CodeWorks');
    const r = await this.deps.restart(tmux, { force });
    this.reg.note(project, { at: this.now(), what: 'restarted', key: '', name: s.name, detail: 'Restarted with the same conversation, with the mods on for this project now' });
    this.reg.save();
    this.collect(); // an older version it ran may now be loaded nowhere
    return r;
  }

  remove(key: string): MineState {
    const m = this.reg.mod(key);
    if (!m) throw bad(404, 'That mod is not in My mods');
    if (this.reg.onIn(key).length) throw bad(409, 'It is still on for a project. Turn it off there first.');
    if (this.sessions().some((s) => s.mods.includes(key))) throw bad(409, 'A running session still has it loaded. Restart that session first.');
    if (this.reg.get().jobs.some((j) => j.key === key && j.stage === 'ready')) throw bad(409, "Decide on its card first (Turn on for this project, or Don't add).");
    if (this.evalNow?.key === key) throw bad(409, 'A test of it is running. Stop it first.');
    delete this.reg.get().mods[key];
    fs.rmSync(path.join(this.evalsDir(), `${key}.json`), { force: true });
    this.s.removeFrozen(this.storeDir, key);
    fs.rmSync(path.join(this.reviewsDir, `${key}.json`), { force: true });
    this.reg.save();
    return this.mine();
  }

  /** Old versions an update replaced: their files go once no running session has them loaded and no project has them on. */
  collect(): void {
    const loaded = new Set(this.sessions().flatMap((s) => s.mods));
    let changed = false;
    for (const m of Object.values(this.reg.get().mods)) {
      if (!m.replacedBy || loaded.has(m.key) || this.reg.onIn(m.key).length) continue;
      try { this.s.removeFrozen(this.storeDir, m.key); } catch { continue; }
      fs.rmSync(path.join(this.reviewsDir, `${m.key}.json`), { force: true });
      delete this.reg.get().mods[m.key];
      changed = true;
    }
    if (changed) this.reg.save();
  }
}

class Cancelled extends Error { constructor() { super('cancelled'); } }
class Failed extends Error {}

const isActive = (j: Job) => j.stage === 'queued' || j.stage === 'downloading' || j.stage === 'checking' || j.stage === 'reviewing';

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writePrivate(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
/** Make a folder tree writable again (frozen folders are read-only), never following links. */
function chmodTree(dir: string) {
  let st: fs.Stats;
  try { st = fs.lstatSync(dir); } catch { return; }
  if (!st.isDirectory()) return;
  try { fs.chmodSync(dir, 0o700); } catch { /* not ours */ }
  for (const n of fs.readdirSync(dir)) chmodTree(path.join(dir, n));
}
const KINDS = ['files', 'programs', 'network', 'environment', 'secrets', 'offLimits', 'obscure', 'downloads'] as const;
const emptyScan = (): StaticScan => ({
  files: [], textBytes: 0,
  hits: Object.fromEntries(KINDS.map((k) => [k, []])) as unknown as StaticScan['hits'],
  counts: Object.fromEntries(KINDS.map((k) => [k, 0])) as StaticScan['counts'],
  hitFiles: Object.fromEntries(KINDS.map((k) => [k, []])) as unknown as StaticScan['hitFiles'],
});
/**
 * Claude Code's program, as the sandbox needs it: the real file, and the one folder to show read-only (the package folder
 * with a package.json above the real file, else just the file). Never a whole install prefix such as ~/.local or
 * ~/.npm-global, which hold other things.
 */
function claudeProgram(): { exe: string; mount: string } | null {
  for (const d of (process.env.PATH ?? '').split(':')) {
    if (!d.startsWith('/')) continue;
    const link = path.join(d, 'claude');
    let exe: string;
    try { fs.accessSync(link, fs.constants.X_OK); exe = fs.realpathSync(link); } catch { continue; }
    let mount = exe;
    let up = path.dirname(exe);
    for (let i = 0; i < 4 && up.split('/').filter(Boolean).length >= 3; i++, up = path.dirname(up)) {
      if (fs.existsSync(path.join(up, 'package.json'))) { mount = up; break; }
    }
    return { exe, mount };
  }
  return null;
}
const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;

/**
 * `claude plugin details` through the command runner (lib/commandRunner.ts): bubblewrap required (no sandbox, no run), no
 * network, the mod's folder and Claude Code's program read-only, an empty working folder, a scrubbed environment and a
 * memory HOME, a time limit. Its output goes to the parser only, never to a session. The version line comes first.
 */
export const defaultRunDetails: RunDetails = async (pluginDir, name, o) => {
  const prog = claudeProgram();
  if (!prog) return { code: null, stdout: '', stderr: 'claude was not found' };
  const c = q(prog.exe);
  const r = await runCommand({
    command: `${c} --version; ${c} --plugin-dir ${q(pluginDir)} plugin details ${q(name)}`,
    cwd: o.cwd, timeoutMs: 30_000, maxOutputBytes: 32 * 1024, sandbox: 'require',
    readOnly: [pluginDir, prog.mount],
  }, { signal: o.signal });
  if (r.spawnError) return { code: null, stdout: '', stderr: r.spawnError };
  return { code: r.ok ? 0 : r.exitCode ?? 1, stdout: r.output, stderr: '' };
};

/** What Claude Code's own check runs with: enough to find itself and its login, none of CodeWorks' variables. */
function minimalEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.env.LANG ?? 'C.UTF-8' };
  if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
  return env;
}
/**
 * Stop this user's processes running from a mod's frozen folder (Emergency off): a working folder inside it, or a program
 * line naming a file inside it. Claude Code itself names the folder only as the value of --plugin-dir: such a process is
 * a session, never stopped here (the restart takes care of it), and nor is anything started under a Claude Code that
 * still loads this folder (another project's session that has the mod on). Returns how many were sent SIGKILL; another
 * user's process can't be signalled (EPERM) and is skipped.
 */
export function killFrom(dir: string, procDir = '/proc', kill: (pid: number) => void = (pid) => process.kill(pid, 'SIGKILL')): number {
  const inside = (p: string) => p === dir || p.startsWith(dir + '/');
  const args = (pid: string): string[] | null => { try { return fs.readFileSync(path.join(procDir, pid, 'cmdline'), 'utf8').split('\0').filter(Boolean); } catch { return null; } };
  const parent = (pid: string): string | null => {
    try { const st = fs.readFileSync(path.join(procDir, pid, 'stat'), 'utf8'); const m = /\)\s+\S+\s+(\d+)/.exec(st); return m ? m[1] : null; } catch { return null; }
  };
  /** A Claude Code launched with this folder as a --plugin-dir. */
  const loadsIt = (a: string[]) => a.some((x, i) => i > 0 && a[i - 1] === '--plugin-dir' && inside(x));
  let pids: string[];
  try { pids = fs.readdirSync(procDir).filter((x) => /^\d+$/.test(x)); } catch { return 0; }
  let n = 0;
  for (const pid of pids) {
    if (Number(pid) === process.pid) continue;
    const a = args(pid);
    if (!a) continue;
    if (loadsIt(a)) continue; // a session: restarted, not killed
    let hit = a.some((x, i) => inside(x) && !(i > 0 && a[i - 1] === '--plugin-dir'));
    if (!hit) { try { hit = inside(fs.readlinkSync(path.join(procDir, pid, 'cwd'))); } catch { /* not ours */ } }
    if (!hit) continue;
    // Started under a session that still loads the mod (another project's): that session's own business.
    let up = parent(pid); let guarded = false;
    for (let i = 0; up && up !== '0' && up !== '1' && i < 64; i++) {
      const pa = args(up);
      if (pa && loadsIt(pa)) { guarded = true; break; }
      up = parent(up);
    }
    if (guarded) continue;
    try { kill(Number(pid)); n++; } catch { /* gone, or not ours */ }
  }
  return n;
}
const missingVerdict = (): Verdict => ({
  summary: '', recommendation: 'dont', reaches: { files: no(), programs: no(), network: no(), environment: no() }, dataGoesTo: '',
  secrets: { touches: false, what: '' }, offLimits: { touches: false, what: '' }, changesClaude: '', concerns: [], filesRead: 0, needsColumns: null,
});
function no() { return { uses: false, what: '', why: '' }; }
function missingSummary(key: string): ModSummary {
  const v = missingVerdict();
  return { key, rowId: '', name: key, description: '', pin: { repo: '', commit: '', path: '.' } as Pin, status: 'approved', frozenAt: 0, recommendation: v.recommendation, summary: '', turnOn: { allowed: false, why: 'It is no longer in My mods.' }, draws: [], needsColumns: null, onIn: [] };
}

/** History words the window shows (kept here so the server's tests can check them). */
export const HISTORY_WORDS: Record<HistoryWhat, string> = {
  installed: 'Installed and checked', on: 'Turned on', off: 'Turned off', 'emergency-off': 'Emergency off', refused: 'Not loaded',
  updated: 'Updated', declined: 'Not added', restarted: 'Session restarted',
};

let shared: Mods | null = null;
/** The one Mods service if it has been made, else null (a reader that must not make it, or write anything). */
export function modsServiceIfMade(): Mods | null { return shared; }
/** The server's one Mods service (routes/mods.ts makes it on first use). */
export function modsService(make: () => Mods): Mods { return (shared ??= make()); }
/** The server is closing: a test in flight is stopped and its process tree ended (nothing is made if the service was never used). */
export async function shutdownModsService(): Promise<void> { await shared?.evalStopAndWait(); }
/** Tests: forget the shared one. */
export function resetModsService() { shared = null; }
