import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { KeyedRuns, hasSandbox, runCommand, type KeyedRun } from '../../lib/commandRunner.js';
import { csvText } from '../../lib/csv.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { readRegularFile } from '../../services/boardWatcher.js';
import { errorInbox } from '../../services/errorInbox.js';
import { gitStr } from '../../services/gitops.js';
import { depChanges, type Digest } from '../done-gate/deps.js';
import { featureOn } from '../loader.js';
import { GateError, gateFor } from '../done-gate/gate.js';
import { readAssignment } from '../course-kit/record.js';
import { GRADING_ASSUMPTIONS as A, GRADING_LIMITS as L } from './assumptions.js';
import { GRADING_FILE, matches, parseGrading, shellLine, type GradingFile, type GradingTest } from './file.js';
import { copiedSet, pinnedDigest } from './pinned.js';
import { startScratchSweep } from '../../lib/tmpSweep.js';
import { dropSnapshot, makeSnapshot } from './snapshot.js';
import { allGrades, loadGrade, putRun, updateGrade, type GradeRun, type ProjectGrade, type TestResult } from './store.js';

/**
 * Autograding's logic. The teacher's tests (grading.json, a list of commands with points) run on a person's say-so or
 * on a timer, in the project, through lib/commandRunner.ts (bubblewrap required: no sandbox, no run; no network; the project is
 * read-only; a scrubbed environment; time and output limits). Only the tests a person APPROVED run: the approved copy is held in
 * CodeWorks' state, and an edit of grading.json or of a file a command runs is not run until approved again.
 *
 * What makes a score: CodeWorks runs each command itself and reads its exit code (and, for an output test, its output). There is
 * no route, file or setting that takes a score from anyone. The record of the run is in CodeWorks' state; `.codeworks/grade/
 * result.json` and `feedback.md` in the project are COPIES for the student to read, and the CSV is built from the record, never
 * from those copies. See Help (autograding.md) for what that does and does not prove.
 */

export const GRADE_DIR = '.codeworks/grade';

const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');
const digestHash = (d: Digest): string => sha(JSON.stringify(Object.entries(d).sort(([a], [b]) => (a < b ? -1 : 1))));
const oneLine = (s: string, n: number): string => redactThenCut(s.replace(/\s+/g, ' ').trim(), n, { lineCut: 'ellipsis' }).text;

export interface FileView {
  path: string;
  exists: boolean;
  tooBig: boolean;
  text: string | null;
  hash: string | null;
  /** The file's tests, or why it can't be used. */
  problem: string | null;
  tests: Array<{ title: string; kind: string; command: string; timeout: number; points: number; expect?: string; match?: string }>;
  outOf: number;
  warnings: string[];
}
export interface StatusView {
  project: string;
  sandbox: boolean;
  file: FileView;
  approved: { at: number; hash: string; outOf: number; tests: number } | null;
  /** grading.json differs from the approved copy (the approved copy keeps running). */
  differs: boolean;
  deps: { files: string[]; changed: string[]; hash: string; /** Each covered file's hash, for the student to see. */ hashes: Record<string, string>; /** grading.json lists the teacher's files; without a list the files the commands name are covered. */ explicit: boolean; problems: string[] };
  /** The timer could not run because files the tests depend on changed. */
  timerBlocked: { at: number; changes: string[] } | null;
  running: { id: string; startedAt: number } | null;
  runs: GradeRun[];
  timer: { on: boolean; minutes: number; min: number; max: number };
  name: string;
  words: string;
  assignment: { course: string; id: string; title: string; points: number | null } | null;
  warnings: string[];
}

export class GradeError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

const fail = (e: unknown): never => { if (e instanceof GateError) throw new GradeError(e.statusCode, e.message); throw e; };

/** The text of a command's failure, in words, for a person. */
function exitWords(code: number | null, signal: string | null): string {
  if (code === 127) return 'the program was not found (exit 127). Is the language installed on this server?';
  if (code === 126) return 'the program could not be run (exit 126)';
  if (code !== null) return `it ended with exit code ${code}, and 0 is a pass`;
  return signal ? `it was stopped by ${signal}` : 'it did not end normally';
}

export class Grader {
  readonly runs = new KeyedRuns<GradeRun>();
  private timer: NodeJS.Timeout | null = null;
  /** A timer pass is going: the next one waits (a slow pass never overlaps the following minute's). */
  private ticking = false;
  /** The service was stopped: a timer pass still going starts no run. */
  private stopped = false;

  constructor(private ctx: Ctx) {}

  /* ------------------------------------------------------------ projects ------------------------------------------------------------ */

  /** The project folder (real path): the same gate as the Done gate's. */
  projectDir(p: unknown): string {
    try { return gateFor(this.ctx).projectDir(p); } catch (e) { return fail(e); }
  }

  /* ------------------------------------------------------------- the file ------------------------------------------------------------ */

  readFile(project: string): FileView {
    const file = path.join(project, GRADING_FILE);
    const base: FileView = { path: GRADING_FILE, exists: false, tooBig: false, text: null, hash: null, problem: null, tests: [], outOf: 0, warnings: [] };
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(file); } catch { /* none */ }
    if (!st) return { ...base, problem: 'There is no grading.json in this project.' };
    const buf = st.isFile() ? readRegularFile(file, L.fileBytes) : null;
    if (!buf) return { ...base, exists: true, tooBig: true, problem: `grading.json is over ${L.fileBytes / 1024} KB or isn't a plain file, so it isn't read.` };
    const text = buf.toString('utf8');
    return { ...describe(text), path: GRADING_FILE, exists: true, tooBig: false, text, hash: sha(buf) };
  }

  /* ------------------------------------------------------------- status -------------------------------------------------------------- */

  async status(project: string): Promise<StatusView> {
    const live = await copiedSet(project);
    const s = loadGrade(project);
    const file = this.readFile(project);
    const warnings = [...file.warnings];
    const parsed = file.text !== null ? parseGrading(file.text) : null;
    const pin = parsed && 'file' in parsed ? pinnedDigest(project, parsed.file, live) : null;
    const deps = pin?.digest ?? {};
    const approvedFile = s.approved ? parseGrading(s.approved.text) : null;
    const ofApproved = s.approved && approvedFile && 'file' in approvedFile ? pinnedDigest(project, approvedFile.file, live).digest : {};
    const changed = s.approved ? depChanges(s.approved.deps, ofApproved) : [];
    const differs = !!s.approved && s.approved.hash !== file.hash;
    if (differs) warnings.push(file.exists ? 'grading.json was changed after you approved it. The approved copy keeps running until you approve this version.' : 'grading.json is gone. The approved copy keeps running.');
    if (changed.length) warnings.push(`${changed.join('; ')}. The tests do not run until you approve again, because what they do depends on these files.`);
    if (pin && !pin.explicit) warnings.push('grading.json has no "files" list, so the files its commands name are covered by the approval. If one of them is your own work (such as main.py), changing it stops grading until you approve again. Ask your teacher to list the teacher\'s files, such as ["tests/"].');
    for (const p of pin?.problems ?? []) warnings.push(`The covered files can't be approved: ${p}.`);
    if (!hasSandbox()) warnings.push('This server has no sandbox (bubblewrap), so no test is approved or run here. Ask whoever runs the server to install it (apt install bubblewrap).');
    const run = this.runs.current(project);
    const a = readAssignment(this.ctx, project);
    return {
      project, sandbox: hasSandbox(), file, differs,
      approved: s.approved && approvedFile && 'file' in approvedFile ? { at: s.approved.at, hash: s.approved.hash, outOf: approvedFile.file.tests.reduce((n, t) => n + t.points, 0), tests: approvedFile.file.tests.length } : null,
      deps: { files: Object.keys(deps), changed, hash: digestHash(deps), hashes: deps, explicit: pin?.explicit ?? false, problems: pin?.problems ?? [] }, timerBlocked: s.timerBlocked,
      running: run ? { id: run.id, startedAt: run.startedAt } : null,
      runs: s.runs, timer: { on: s.timer.on, minutes: s.timer.minutes, min: A.timerMinMinutes, max: A.timerMaxMinutes }, name: s.name, words: A.words,
      assignment: a ? { course: a.course, id: a.id, title: a.title, points: a.points } : null, warnings,
    };
  }

  /** The text of one covered file, for the student's View button. Only a file in the covered list, a plain file inside the project, small. */
  async viewFile(project: string, rel: unknown): Promise<{ path: string; text: string | null; bytes: number; note: string }> {
    if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw new GradeError(400, 'Name one of the covered files.');
    const parsed = this.readFile(project).text;
    const p = parsed === null ? null : parseGrading(parsed);
    if (!p || !('file' in p)) throw new GradeError(400, 'There is no usable grading.json.');
    const pin = pinnedDigest(project, p.file, await copiedSet(project));
    if (!Object.hasOwn(pin.digest, rel) || rel.endsWith('/') || rel.includes(' (')) throw new GradeError(404, 'That is not one of the covered files.');
    const full = path.join(project, rel);
    try {
      if (fs.realpathSync(full) !== path.join(fs.realpathSync(project), rel)) throw new Error('link');
    } catch { throw new GradeError(404, 'That file is gone, or is not a plain file inside the project.'); }
    const buf = readRegularFile(full, L.viewBytes);
    if (!buf) return { path: rel, text: null, bytes: 0, note: `Not shown: it is over ${L.viewBytes / 1024} KB, or not a plain file.` };
    if (buf.includes(0)) return { path: rel, text: null, bytes: buf.length, note: 'Not shown: it is not text.' };
    return { path: rel, text: redactThenCut(buf.toString('utf8'), L.viewBytes).text, bytes: buf.length, note: '' };
  }

  /* --------------------------------------------------------- person's actions --------------------------------------------------------- */

  /** Approves grading.json as it was shown (`hash`), with the files its commands run as they were shown (`depsHash`). */
  async approve(project: string, hash: unknown, depsHash: unknown): Promise<StatusView> {
    if (!hasSandbox()) throw new GradeError(400, 'This server has no sandbox (bubblewrap), so no test is approved or run here. Install it first (apt install bubblewrap).');
    const file = this.readFile(project);
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw new GradeError(400, 'Approve the file as it was shown: the request must name its hash.');
    if (!file.exists || file.text === null) throw new GradeError(400, 'There is no grading.json in this project.');
    if (file.hash !== hash) throw new GradeError(409, 'grading.json changed after it was shown to you, so nothing was approved. It is shown again as it is now: read it, then approve.');
    const parsed = parseGrading(file.text);
    if ('problem' in parsed) throw new GradeError(400, `grading.json can't be used: ${parsed.problem}`);
    const pin = pinnedDigest(project, parsed.file, await copiedSet(project));
    if (pin.problems.length) throw new GradeError(400, `The files the approval covers can't be approved: ${pin.problems.join('; ')}.`);
    const deps = pin.digest;
    if (typeof depsHash !== 'string' || !/^[0-9a-f]{64}$/.test(depsHash)) throw new GradeError(400, 'Approve the files as they were shown: the request must name the hash of the list of files the tests depend on.');
    if (digestHash(deps) !== depsHash) throw new GradeError(409, 'A file the tests depend on changed after it was shown to you, so nothing was approved. The tab shows it again: read it, then approve.');
    updateGrade(project, (s) => { s.approved = { text: file.text as string, hash: file.hash as string, at: Date.now(), deps }; s.fingerprint = null; s.timerBlocked = null; });
    this.changed(project);
    return this.status(project);
  }

  setTimer(project: string, on: unknown, minutes: unknown): Promise<StatusView> {
    if (typeof on !== 'boolean') throw new GradeError(400, '"on" is true or false');
    const m = minutes === undefined ? undefined : minutes;
    if (m !== undefined && (!Number.isInteger(m) || (m as number) < A.timerMinMinutes || (m as number) > A.timerMaxMinutes)) throw new GradeError(400, `"minutes" is a whole number from ${A.timerMinMinutes} to ${A.timerMaxMinutes}`);
    if (on && !loadGrade(project).approved) throw new GradeError(400, 'Approve grading.json first: only approved tests run, on a timer or not.');
    updateGrade(project, (s) => { s.timer = { on, minutes: (m as number | undefined) ?? s.timer.minutes }; });
    this.changed(project);
    return this.status(project);
  }

  setName(project: string, name: unknown): Promise<StatusView> {
    if (typeof name !== 'string' || name.length > L.nameChars || /[\u0000-\u001f\u007f]/.test(name)) throw new GradeError(400, `The name is a line of text, up to ${L.nameChars} characters`);
    updateGrade(project, (s) => { s.name = name.trim(); });
    this.changed(project);
    return this.status(project);
  }

  cancel(project: string): boolean { return this.runs.cancel(project); }

  /* ------------------------------------------------------------ running tests ------------------------------------------------------------ */

  /** Starts the tests for a project (or joins the run going). */
  startRun(project: string, source: GradeRun['source']): { run: KeyedRun<GradeRun>; joined: boolean } {
    const s = loadGrade(project);
    if (!s.approved) throw new GradeError(400, 'Approve grading.json first: only approved tests run.');
    if (!hasSandbox()) throw new GradeError(400, 'This server has no sandbox (bubblewrap), so no test is run here.');
    const approved = s.approved;
    const started = this.runs.start(project, (signal, id) => this.execute(project, approved, source, signal, id));
    if (!started.joined) this.changed(project);
    return started;
  }

  private async execute(project: string, approved: NonNullable<ProjectGrade['approved']>, source: GradeRun['source'], signal: AbortSignal, id: string): Promise<GradeRun> {
    const parsed = parseGrading(approved.text);
    const file: GradingFile = 'file' in parsed ? parsed.file : { schema: 1, title: '', tests: [] };
    const run: GradeRun = {
      id, at: Date.now(), endedAt: null, source, state: 'running', score: 0, outOf: file.tests.reduce((n, t) => n + t.points, 0), tests: [], commit: null, dirty: false,
      gradingHash: approved.hash, testsHash: '', snapshotHash: '', snapshotFiles: 0, sandboxed: false, warnings: [], resultHash: '',
    };
    const save = () => { updateGrade(project, (s) => putRun(s, run)); this.changed(project); };
    let snapDir = '';
    let blockedTimer = false;
    try {
      if ('problem' in parsed) throw new Error(`the approved grading.json can't be used: ${parsed.problem}`);
      const fp = await fingerprintOf(project);
      updateGrade(project, (s) => { s.fingerprint = fp; s.lastRunAt = run.at; });
      // The tests run on a COPY of the project, and everything below (the check of the files, the hashes, the results) describes that copy.
      const snap = await makeSnapshot(project);
      snapDir = snap.dir;
      run.snapshotHash = snap.hash;
      run.snapshotFiles = snap.files;
      if (snap.skipped) run.warnings.push(`${snap.skipped} file(s) that are links or not plain files were left out of the copy.`);
      const head = await headOf(project);
      run.commit = head.commit;
      run.dirty = head.dirty;
      const pin = snap.problem ? null : pinnedDigest(snap.dir, file);
      if (pin) run.testsHash = digestHash(pin.digest);
      const changedFiles = pin ? depChanges(approved.deps, pin.digest) : [];
      if (snap.problem || pin?.problems.length) {
        run.tests = file.tests.map((t) => notRun(t, snap.problem ? 'not run: the project is too big to copy' : 'not run: the covered files can\'t be hashed'));
        run.warnings.push(snap.problem ?? `The covered files can't be hashed: ${pin?.problems.join('; ')}.`);
      } else if (changedFiles.length) {
        if (source === 'timer') {
          // A timer pass that is blocked is not a run (it would push the last score out of the five kept): the tab shows it instead.
          blockedTimer = true;
          updateGrade(project, (s) => { s.timerBlocked = { at: Date.now(), changes: changedFiles.slice(0, 10) }; });
        } else {
          // What the approved commands do depends on files that changed: not run until a person approves again (fails open, no score).
          run.tests = file.tests.map((t) => ({ title: t.title, points: t.points, earned: 0, state: 'not-run', reason: 'not run: a file the tests depend on changed since you approved', detail: '', durationMs: 0 }));
          run.warnings.push(`Not run: ${changedFiles.join('; ')}. Approve again in the Grade tab.`);
        }
      }
      if (blockedTimer) {
        run.state = 'incomplete'; run.endedAt = Date.now(); run.warnings.push(`The timer did not run: ${changedFiles.join('; ')}.`);
        this.changed(project);
        return run;
      }
      updateGrade(project, (s) => { s.timerBlocked = null; });
      save();
      const now = this.readFile(project);
      if (now.hash !== approved.hash) run.warnings.push('grading.json differs from the approved copy; the approved copy ran.');
      if (!run.tests.length) {
        for (const t of file.tests) {
          if (signal.aborted) { run.tests.push(notRun(t, 'stopped before it started')); continue; }
          if (os.freemem() < A.minFreeMemoryMb * 1024 * 1024) { run.tests.push(notRun(t, 'the server is short of memory, so the test did not start')); continue; }
          run.tests.push(await this.one(snap.dir, t, signal, run));
          save();
        }
      }
    } catch (e) {
      run.warnings.push(`The grader hit an error: ${(e as Error).message}`);
      if (!run.tests.length && 'file' in parsed) run.tests = parsed.file.tests.map((t) => notRun(t, 'did not run'));
    } finally { if (snapDir) dropSnapshot(snapDir); }
    run.score = run.tests.reduce((n, t) => n + t.earned, 0);
    run.state = run.tests.length && run.tests.every((t) => t.state !== 'not-run') && !signal.aborted ? 'complete' : 'incomplete';
    run.endedAt = Date.now();
    run.resultHash = resultHash(run);
    save();
    updateGrade(project, (s) => putRun(s, run));
    const wrote = writeCopies(project, run, file.title);
    if (wrote) run.warnings.push(wrote);
    save();
    this.toInbox(project, run);
    this.changed(project);
    return run;
  }

  /** One test: run its command in the sandbox, read the exit code (and the output of an output test). Never throws. */
  private async one(dir: string, t: GradingTest, signal: AbortSignal, run: GradeRun): Promise<TestResult> {
    const r = await runCommand({ command: shellLine(t.command), cwd: dir, timeoutMs: t.timeout * 1000, maxOutputBytes: L.keptOutput, sandbox: 'require', writable: false }, { signal });
    run.sandboxed = r.sandboxed;
    const base = { title: t.title, points: t.points, durationMs: r.durationMs };
    const tail = (): string => redactThenCut(r.output.trim().split('\n').slice(-20).join('\n'), L.detailChars, { lineCut: 'ellipsis' }).text;
    if (r.spawnError) return { ...base, earned: 0, state: 'not-run', reason: `the test could not be started (${oneLine(r.spawnError, 120)})`, detail: '' };
    if (r.cancelled) return { ...base, earned: 0, state: 'not-run', reason: 'it was stopped', detail: '' };
    if (r.timedOut) return { ...base, earned: 0, state: 'failed', reason: `it ran longer than ${t.timeout} seconds and was stopped`, detail: tail() };
    if (r.exitCode !== 0) return { ...base, earned: 0, state: 'failed', reason: exitWords(r.exitCode, r.signal), detail: tail() };
    if (t.kind === 'output') {
      const m = await matches(t, r.output, r.truncated);
      if (!m.ok) {
        const more = t.match === 'regex' ? '' : `; expected "${oneLine(t.expect ?? '', 100)}", got "${oneLine(r.output, 100)}"`;
        return { ...base, earned: 0, state: 'failed', reason: `${m.why}${more}`, detail: tail() };
      }
    }
    return { ...base, earned: t.points, state: 'passed', reason: '', detail: '' };
  }

  /** A runner that could not start a command, or a program that is not installed, goes to the Error inbox; a failing test never does. */
  private toInbox(project: string, run: GradeRun): void {
    try {
      const inbox = errorInbox(this.ctx);
      for (const t of run.tests) {
        if (t.state === 'not-run' && /could not be started/.test(t.reason)) inbox.record({ source: 'test', project: path.basename(project), level: 'warn', message: `Autograding: a test could not be started (${t.title})`, sample: t.reason });
        else if (t.state === 'failed' && /exit 127/.test(t.reason)) inbox.record({ source: 'test', project: path.basename(project), level: 'warn', message: `Autograding: a program a test needs was not found (${t.title})`, sample: t.reason });
      }
    } catch { /* the inbox never disturbs a run */ }
  }

  private changed(project: string): void { try { this.ctx.bus.broadcast({ t: 'autograding:update', project }); } catch { /* no one listening */ } }

  /* --------------------------------------------------------- the CSV and the copy check --------------------------------------------------------- */

  /** The newest run, if it ended with every test run (an older finished run is not offered once a newer one did not finish), or null. */
  latestComplete(project: string): GradeRun | null { const r = loadGrade(project).runs[0]; return r && r.state === 'complete' ? r : null; }

  /**
   * One row for the teacher, built from CodeWorks' record (never from the files in the project): name, assignment, score, out of, commit,
   * tests hash, date, as run on. Only from a run that finished: a run with a test that did not run has no score to give.
   */
  csv(project: string): { text: string; run: GradeRun } | null {
    const run = this.latestComplete(project);
    if (!run) return null;
    const s = loadGrade(project);
    const a = readAssignment(this.ctx, project);
    const row = [s.name, a?.id ?? '', run.score, run.outOf, run.commit ?? '', run.testsHash, new Date(run.at).toISOString(), A.asRunOn];
    return { text: csvText([['name', 'assignment', 'score', 'out of', 'commit', 'tests hash', 'date', 'as run on'], row]), run };
  }

  /** Is the copy in the project the one CodeWorks wrote? ('changed' means it was edited, or is from another run than the newest). */
  verifyCopy(project: string): { copy: 'matches' | 'changed' | 'missing' | 'older'; note: string } {
    const run = loadGrade(project).runs[0];
    if (!run || run.state === 'running') return { copy: 'missing', note: 'There is no finished run yet.' };
    const buf = readRegularFile(path.join(project, GRADE_DIR, 'result.json'), 1024 * 1024);
    if (!buf) return { copy: 'missing', note: 'The copy in the project is gone. It is only a copy; the record is kept by CodeWorks.' };
    try {
      const j = JSON.parse(buf.toString('utf8')) as { run?: GradeRun; resultHash?: string };
      if (!j.run || typeof j.run !== 'object') return { copy: 'changed', note: 'The copy was changed: it is not what CodeWorks wrote.' };
      if (j.run.id !== run.id) return { copy: 'older', note: 'The copy is from another run than the newest one.' };
      if (resultHash(j.run) !== run.resultHash || j.resultHash !== run.resultHash) return { copy: 'changed', note: 'The copy was changed: its score or tests differ from what CodeWorks recorded. The recorded score is the one that counts here.' };
      return { copy: 'matches', note: 'The copy is what CodeWorks wrote.' };
    } catch { return { copy: 'changed', note: 'The copy was changed: it can\'t be read.' }; }
  }

  /* ------------------------------------------------------------- the timer ------------------------------------------------------------- */

  /**
   * One look at every project with the timer on. A run starts only when: the tests are approved, no run is going anywhere (one test
   * at a time on a small server), the project's files changed since the last run began, the project's own gap has passed (never
   * less than timerMinMinutes), and the box has memory to spare. Exported for tests; the service calls it once a minute.
   */
  async tick(now = Date.now()): Promise<string[]> {
    const started: string[] = [];
    if (!featureOn('autograding') || this.ticking) return started;
    this.ticking = true;
    try {
    for (const s of allGrades()) {
      if (!s.timer.on || !s.approved) continue;
      if (this.runs.size > 0) break;
      if (s.lastRunAt && now - s.lastRunAt < Math.max(s.timer.minutes, A.timerMinMinutes) * 60_000) continue;
      if (os.freemem() < A.minFreeMemoryMb * 1024 * 1024) break;
      try {
        this.projectDir(s.project);
        const fp = await fingerprintOf(s.project);
        if (fp === null || fp === s.fingerprint) continue;
        if (this.stopped) break; // stopped while the fingerprint was read
        this.startRun(s.project, 'timer');
        started.push(s.project);
      } catch { /* a project that is gone or locked is skipped */ }
    }
    } finally { this.ticking = false; }
    return started;
  }

  start(everyMs = 60_000): () => Promise<void> {
    this.stopped = false;
    this.settleOrphans();
    const stopSweep = startScratchSweep(['cw-grade-']); // a copy left behind when CodeWorks stopped in the middle of a run
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, everyMs);
    this.timer.unref();
    return async () => {
      this.stopped = true;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      stopSweep();
      // Waits for the cancelled runs (the loader holds a stop to a few seconds), so each one's finally removes its copy of the project.
      const going = this.runs.all();
      this.runs.cancelAll();
      await Promise.allSettled(going.map((r) => r.done));
    };
  }

  /** At start-up: a run that was going when CodeWorks stopped did not finish. */
  settleOrphans(): void {
    for (const s of allGrades()) {
      if (!s.runs.some((r) => r.state === 'running')) continue;
      updateGrade(s.project, (st) => { for (const r of st.runs) if (r.state === 'running') { r.state = 'incomplete'; r.endedAt = Date.now(); r.warnings.push('CodeWorks restarted while this ran.'); r.resultHash = resultHash(r); } });
    }
  }
}

/* ------------------------------------------------------------------ helpers ------------------------------------------------------------------ */

function describe(text: string): Omit<FileView, 'path' | 'exists' | 'tooBig' | 'text' | 'hash'> {
  const p = parseGrading(text);
  if ('problem' in p) return { problem: p.problem, tests: [], outOf: 0, warnings: [] };
  return {
    problem: null, warnings: p.warnings, outOf: p.file.tests.reduce((n, t) => n + t.points, 0),
    tests: p.file.tests.map((t) => ({ title: t.title, kind: t.kind, command: t.command.join(' '), timeout: t.timeout, points: t.points, ...(t.expect !== undefined ? { expect: t.expect, match: t.match } : {}) })),
  };
}

const notRun = (t: GradingTest, reason: string): TestResult => ({ title: t.title, points: t.points, earned: 0, state: 'not-run', reason, detail: '', durationMs: 0 });

/** The hash over what makes the score: it names the run, the tests and their results, the commit and the files hashed. */
export function resultHash(run: Pick<GradeRun, 'id' | 'at' | 'state' | 'score' | 'outOf' | 'tests' | 'commit' | 'dirty' | 'gradingHash' | 'testsHash' | 'snapshotHash'>): string {
  return sha(JSON.stringify({ id: run.id, at: run.at, state: run.state, score: run.score, outOf: run.outOf, tests: run.tests.map((t) => [t.title, t.points, t.earned, t.state]), commit: run.commit, dirty: run.dirty, gradingHash: run.gradingHash, testsHash: run.testsHash, snapshotHash: run.snapshotHash ?? '' }));
}

async function headOf(project: string): Promise<{ commit: string | null; dirty: boolean }> {
  let commit: string | null = null;
  try { commit = (await gitStr(project, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim() || null; } catch { /* no commit */ }
  let dirty = false;
  try { dirty = (await gitStr(project, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'])).split('\0').some((l) => l && !/^.. \.codeworks(\/|$)/.test(l)); } catch { /* not a repository */ }
  return { commit, dirty };
}

/**
 * What the project's files look like now, for the timer: the commit, git's list of changed files and each one's size and time.
 * null when the project is not a git repository (the timer then never starts a run: say so in Help).
 */
export async function fingerprintOf(project: string): Promise<string | null> {
  try {
    const head = await headOf(project);
    const names = (await gitStr(project, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0').filter(Boolean).map((l) => l.slice(3)).filter((n) => n && !n.startsWith('.codeworks/'));
    const parts: string[] = [head.commit ?? '-'];
    for (const n of names.slice(0, L.fingerprintFiles)) {
      try { const st = fs.lstatSync(path.join(project, n)); parts.push(`${n}:${st.size}:${Math.floor(st.mtimeMs)}`); } catch { parts.push(`${n}:gone`); }
    }
    if (names.length > L.fingerprintFiles) parts.push(`more:${names.length}`);
    return sha(parts.join('\n'));
  } catch { return null; }
}

/* ---------------------------------------------------------------- the copies in the project ---------------------------------------------------------------- */

/** The feedback in words, as the student reads it. */
export function feedbackText(run: GradeRun, title: string): string {
  const passed = run.tests.filter((t) => t.state === 'passed');
  const lines = [`# Feedback: ${title}`, ''];
  if (run.state !== 'complete') lines.push('This run did not finish, so there is no score. Tests that did not run are listed below.', '');
  else lines.push(`${passed.length} of ${run.tests.length} tests pass (${run.score} of ${run.outOf} points).`, '');
  lines.push(A.words, '');
  for (const t of run.tests) {
    if (t.state === 'passed') lines.push(`- Passed: ${t.title} (${t.points} point${t.points === 1 ? '' : 's'})`);
    else lines.push(`- ${t.state === 'failed' ? 'Failed' : 'Did not run'}: ${t.title}: ${t.reason}`);
  }
  if (run.dirty) lines.push('', 'Some of your changes were not saved in git when this ran, so the commit below does not describe all the files that were tested.');
  if (run.warnings.length) lines.push('', ...run.warnings.map((w) => `Note: ${w}`));
  lines.push('', `Run ${run.id} on ${new Date(run.at).toISOString()}${run.commit ? `, work at commit ${run.commit.slice(0, 10)}` : ''}.`,
    'This file is a copy for you to read. Changing it changes nothing: the score CodeWorks reports comes from its own record.', '');
  return lines.join('\n');
}

/**
 * Writes `result.json` and `feedback.md` into <project>/.codeworks/grade/. Plain folders only, never through a link, parent inside
 * the project, written to a new file and renamed over the old one. Returns a sentence when it could not (the run still stands).
 */
function writeCopies(project: string, run: GradeRun, title: string): string | null {
  try {
    const root = fs.realpathSync(project);
    let at = project;
    for (const part of ['.codeworks', 'grade']) {
      at = path.join(at, part);
      let st: fs.Stats | null = null;
      try { st = fs.lstatSync(at); } catch { /* none */ }
      if (!st) fs.mkdirSync(at);
      else if (!st.isDirectory()) return `The copy was not written: ${path.relative(project, at)} is a link or a file, not a folder.`;
    }
    const real = fs.realpathSync(at);
    if (real !== path.join(root, GRADE_DIR)) return 'The copy was not written: the folder leads outside the project.';
    const put = (name: string, text: string) => {
      // Looked at again right before writing: the folders may have been swapped for links since they were checked.
      for (const d of [path.join(root, '.codeworks'), path.join(root, GRADE_DIR)]) { const st = fs.lstatSync(d); if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${path.relative(root, d)} became a link or a file`); }
      if (fs.realpathSync(path.join(root, GRADE_DIR)) !== real) throw new Error('the folder leads outside the project now');
      const tmp = path.join(real, `.${name}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o644 });
      fs.renameSync(tmp, path.join(real, name));
    };
    put('result.json', JSON.stringify({ kind: 'codeworks-autograding-result', schema: 1, words: A.words, notAGrade: true, title, run, resultHash: run.resultHash }, null, 2));
    put('feedback.md', feedbackText(run, title));
    return null;
  } catch (e) { return `The copy was not written (${(e as Error).message.slice(0, 80)}).`; }
}

const graders = new WeakMap<Ctx, Grader>();
/** The one grader of this CodeWorks (made when first asked, never at import). */
export function graderFor(ctx: Ctx): Grader {
  let g = graders.get(ctx);
  if (!g) { g = new Grader(ctx); graders.set(ctx, g); }
  return g;
}
