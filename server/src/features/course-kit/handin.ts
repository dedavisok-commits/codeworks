import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Ctx } from '../../ctx.js';
import { hasSandbox } from '../../lib/commandRunner.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { looksSecret } from '../../lib/secretish.js';
import { planFileBytes } from '../../services/plan.js';
import { SAFE_GIT } from '../../services/projects.js';
import { GateError, gateFor } from '../done-gate/gate.js';
import { loadState } from '../done-gate/store.js';
import { featureOn } from '../loader.js';
import { PRIVATE_NAME } from '../recipes/fileRules.js';
import { codeworksVersion } from '../recipes/version.js';
import { ASSUMPTIONS, COURSE_LIMITS } from './assumptions.js';
import { readLab, reportForHandIn } from './lab.js';
import type { LabReport } from './labStore.js';
import { HAND_IN_NAME, handInDir, handInsGoing, readRecord, type AssignmentRecord } from './record.js';
import { readBlobs } from './source.js';
import { zipOf, type ZipEntry } from './zip.js';
import { makeScratch } from '../../lib/tmpSweep.js';

const run = promisify(execFile);
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Hand in. The student's work is checked, tested and packed into one zip the student gives to the teacher:
 *   work.bundle       the project's git history (`git bundle`; the teacher runs `git clone work.bundle work`)
 *   results.json      the test results, as run on THIS server (assumptions.ts resultWords says so beside every result)
 *   requirements.md   the Plan's requirements, when the project has them
 *   manifest.json     the fingerprint of each file in the zip, and the list of the project's files
 *   README.txt        how to open it
 * Nothing is sent anywhere: CodeWorks offers the file as a download. The command that runs is the Done gate's APPROVED copy
 * (the student approved it in the Done tab, held in CodeWorks' own state, never the project's file), run by the gate's own runner
 * (bubblewrap, no network). The assignment is read from CodeWorks' record (record.ts), not from a project file.
 */

/** The most blob text scanned for keys in one hand-in; more than this blocks it (fail closed). */
export const HISTORY_SCAN_BYTES = 12 * 1024 * 1024;
const kbText = (n: number) => (n < 1024 * 1024 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Why a path in the history keeps a hand-in from being made, or null (settings, notes, private instructions and private names). */
export function pathBlock(p: string): string | null {
  if (/(^|\/)\.codeworks(\/|$)/.test(p) || (/(^|\/)\.claude(\/|$)/.test(p) && !/^\.claude\/skills\/.+\.md$/.test(p))) return 'it is in a .codeworks or .claude folder (settings and notes), which a hand-in never holds; it is in the project\'s history';
  const base = path.basename(p);
  if (base.toLowerCase() === 'claude.local.md') return 'CLAUDE.local.md holds private instructions, which a hand-in never holds; it is in the project\'s history';
  if (PRIVATE_NAME.test(base)) return 'the name says it holds a key, a password or a database (it is in the project\'s history)';
  return null;
}

/** Spawn git with text on its input (no shell), output capped. */
function gitIn(project: string, args: string[], input: string, maxBytes = 64 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...SAFE_GIT, '-C', project, ...args], { env: env(), stdio: ['pipe', 'pipe', 'ignore'] });
    const out: Buffer[] = []; let n = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(bad(504, 'Reading the project\'s history took too long')); }, 60_000);
    child.stdout.on('data', (b: Buffer) => { n += b.length; if (n > maxBytes) { child.kill('SIGKILL'); reject(bad(413, 'The project\'s history is too large to check')); } else out.push(b); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', () => { clearTimeout(timer); resolve(Buffer.concat(out).toString('utf8')); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/** Every distinct blob reachable from `tips` (the objects the bundle's refs point at, read once), with its path and size. */
async function reachableBlobs(project: string, tips: string[]): Promise<{ blobs: Array<{ oid: string; path: string; size: number }>; problem?: string }> {
  try {
    const objs = await gitIn(project, ['rev-list', '--objects', '--stdin'], tips.join('\n') + '\n');
    const lines = objs.split('\n').filter(Boolean);
    if (lines.length > 300_000) return { blobs: [], problem: 'the history has more than 300000 files and folders to check' };
    const path0 = new Map<string, string>();
    for (const l of lines) { const sp = l.indexOf(' '); const oid = sp < 0 ? l : l.slice(0, sp); if (!path0.has(oid)) path0.set(oid, sp < 0 ? '' : l.slice(sp + 1)); }
    const checked = await gitIn(project, ['cat-file', '--batch-check=%(objecttype) %(objectname) %(objectsize)'], [...path0.keys()].join('\n') + '\n');
    const blobs: Array<{ oid: string; path: string; size: number }> = [];
    for (const l of checked.split('\n')) {
      const [type, oid, size] = l.split(' ');
      if (type === 'blob') blobs.push({ oid, path: path0.get(oid) ?? '', size: Number(size) || 0 });
    }
    return { blobs };
  } catch (e) { return { blobs: [], problem: `the history could not be read to check it (${(e as Error).message.slice(0, 100)})` }; }
}

const handDir = handInDir;

export interface FileLine { path: string; bytes: number }
export interface HandInPreview {
  assignment: { id: string; title: string; course: string; due: string | null; points: number | null };
  /** The project's files that go into the bundle (tracked at HEAD). */
  files: FileLine[];
  moreFiles: number;
  /** Changes not saved in git: the bundle does not hold them. */
  uncommitted: string[];
  /** Why Hand in is refused: a key, password or private file name found. */
  blocked: Array<{ path: string; why: string }>;
  head: string | null;
  /** The command Hand in will run (the approved test command), or why none can run. */
  test: { command: string | null; why: string | null };
  words: string;
}

const env = () => ({ PATH: '/usr/local/bin:/usr/bin:/bin', HOME: os.tmpdir(), LANG: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
const git = async (project: string, args: string[], timeout = 20_000): Promise<string> =>
  (await run('git', [...SAFE_GIT, '-C', project, ...args], { timeout, maxBuffer: 32 * 1024 * 1024, env: env() })).stdout;

export function testCommandOf(project: string): { command: string | null; why: string | null } {
  if (!featureOn('done-gate')) return { command: null, why: 'The Done gate is turned off in Settings › Features, and Hand in runs its tests through it' };
  if (!hasSandbox()) return { command: null, why: 'This server has no sandbox (bubblewrap), so no test is run here' };
  const a = loadState(project).approved;
  if (!a) return { command: null, why: 'Approve the commands in the Done tab first: only commands you approved are run' };
  if (!a.spec.test) return { command: null, why: 'The approved Done commands have no test command' };
  return { command: a.spec.test, why: null };
}

/**
 * `packs`: the refs the bundle must hold, as `git bundle list-heads` prints them ("<oid> <ref>", sorted). They are read once, the
 * keys check reads exactly what they reach, and handIn refuses a bundle whose heads differ (the history moved after the check).
 */
export async function previewHandIn(ctx: Ctx, project: string): Promise<{ rec: AssignmentRecord; preview: HandInPreview; packs: string[] }> {
  const rec = readRecord(ctx, project);
  if (!rec) throw bad(404, 'This project was not made from a course assignment');
  let head: string | null;
  try { head = (await git(project, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim(); } catch { head = null; }
  if (!head) throw bad(409, 'This project has no saved work in git yet (no commit), so there is nothing to hand in');
  // What the bundle packs: the branches and tags as they are now (HEAD alone when there are none).
  const refs = (await git(project, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/tags'])).split('\n').filter(Boolean);
  const packs = (refs.length ? refs : [`${head} HEAD`]).sort();
  const tips = packs.map((l) => l.slice(0, l.indexOf(' ')));
  const listing = (await git(project, ['ls-tree', '-r', '-z', '-l', head], 30_000)).split('\0').filter(Boolean);
  const tracked: Array<{ path: string; oid: string; size: number; blob: boolean }> = [];
  for (const e of listing) {
    const tab = e.indexOf('\t');
    const [mode, type, oid, size] = e.slice(0, tab).split(/\s+/);
    tracked.push({ path: e.slice(tab + 1), oid, size: Number(size) || 0, blob: type === 'blob' && (mode === '100644' || mode === '100755') });
  }
  const blocked: HandInPreview['blocked'] = [];
  const block = (p: string, why: string) => { if (!blocked.some((x) => x.path === p && x.why === why) && blocked.length < 200) blocked.push({ path: p, why }); };
  // Everything the bundle will hold: every object reachable from the refs it packs (the whole history, not only the latest files).
  const all = await reachableBlobs(project, tips);
  if (all.problem) block('(the project\'s history)', all.problem);
  // The work checked out (and tested) must be in the bundle: a commit on no branch or tag (a detached HEAD) would be left out.
  try {
    if ((await gitIn(project, ['rev-list', '-n', '1', '--stdin'], [head, ...tips.map((o) => `^${o}`)].join('\n') + '\n')).trim()) block('(the project\'s history)', 'the work you have checked out (HEAD) is not on a branch, so the hand-in would leave it out; ask Claude to put your commits on a branch (for example: git switch -c my-work), then try again');
  } catch (e) { block('(the project\'s history)', `the history could not be read to check it (${(e as Error).message.slice(0, 100)})`); }
  // rev-list gives a blob only its first path; the log names every path each commit touched, so a blob that was also kept somewhere private is seen.
  try {
    const names = new Set<string>();
    for (const n of (await gitIn(project, ['log', '--stdin', '--format=', '--name-only', '-z'], tips.join('\n') + '\n', 32 * 1024 * 1024)).split('\0')) if (n) names.add(n);
    for (const n of [...names].slice(0, 100_000)) { const why = pathBlock(n); if (why) block(n, why); }
  } catch (e) { block('(the project\'s history)', `the names of the files in the history could not be read to check them (${(e as Error).message.slice(0, 100)})`); }
  let budget = HISTORY_SCAN_BYTES;
  const scan: typeof all.blobs = [];
  for (const b of all.blobs) {
    const why = pathBlock(b.path);
    if (why) block(b.path, why);
    if (b.size > COURSE_LIMITS.fileBytes) { block(b.path, `it is ${kbText(b.size)}, more than the ${COURSE_LIMITS.fileBytes / 1024} KB that can be checked for keys; take it out of the project and its history`); continue; }
    if (b.size === 0) continue;
    if (budget - b.size < 0) { block('(the project\'s history)', 'there is more text in the history than can be checked for keys; shrink the project or its history'); break; }
    budget -= b.size;
    scan.push(b);
  }
  for (let i = 0; i < scan.length; i += 200) {
    const part = scan.slice(i, i + 200);
    const blobs = await readBlobs(project, part.map((t) => t.oid), part.map((t) => t.size));
    part.forEach((t, k) => { if (!blobs[k].includes(0) && looksSecret(blobs[k].toString('utf8'))) block(t.path, 'its text looks like it holds a key or a password (it is in the project\'s history)'); });
  }
  const fields = (await git(project, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], 30_000)).split('\0');
  // With -z a rename or copy (R or C, in either column: staged, or in the working tree after `git add -N`) is followed
  // by its old path as a field of its own, with no "XY " in front: skip it.
  const status: string[] = [];
  const moved = (c: string | undefined) => c === 'R' || c === 'C';
  for (let i = 0; i < fields.length; i++) { const f = fields[i]; if (!f) continue; status.push(f); if (moved(f[0]) || moved(f[1])) i++; }
  // .codeworks is CodeWorks' own folder (notes, the Plan): never in the bundle, never "unsaved work".
  const uncommitted = status.map((s) => s.slice(3)).filter((p) => p && p !== '.codeworks/' && !p.startsWith('.codeworks/')).slice(0, 50);
  const lines = tracked.filter((t) => t.blob).slice(0, COURSE_LIMITS.listFiles).map((t) => ({ path: t.path, bytes: t.size }));
  return {
    rec, packs,
    preview: {
      assignment: { id: rec.id, title: rec.assignment.title, course: rec.courseName, due: rec.assignment.due, points: rec.assignment.points },
      files: lines, moreFiles: Math.max(0, tracked.filter((t) => t.blob).length - lines.length), uncommitted, blocked, head, test: testCommandOf(project), words: ASSUMPTIONS.resultWords,
    },
  };
}

export interface HandInFile { name: string; bytes: number; sha256: string; at: number }
const NAME = HAND_IN_NAME;

export function listHandIns(project: string): HandInFile[] {
  const dir = handDir(project);
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out: HandInFile[] = [];
  for (const n of names) {
    if (!NAME.test(n)) continue;
    try {
      const st = fs.lstatSync(path.join(dir, n));
      if (st.isFile()) out.push({ name: n, bytes: st.size, sha256: '', at: st.mtimeMs });
    } catch { /* gone */ }
  }
  return out.sort((a, b) => b.at - a.at);
}

export function handInPath(project: string, name: unknown): string | null {
  if (typeof name !== 'string' || !NAME.test(name)) return null;
  const f = path.join(handDir(project), name);
  try { const st = fs.lstatSync(f); return st.isFile() ? f : null; } catch { return null; }
}

/** Why a hand-in keeps nothing when Delete project removed the project's hand-ins while it was being made. */
const DROPPED = 'Nothing was kept: the project\'s hand-in files were removed (Delete project) while this hand-in was being made.';

export interface HandInResult {
  file: HandInFile;
  state: 'passed' | 'failed' | 'incomplete' | 'not run';
  words: string;
  checks: Array<{ id: string; label: string; state: string; command?: string; exitCode?: number | null; durationMs?: number; detail: string }>;
}

/** Run the tests through the Done gate and pack the work. `leaveUncommitted`: pack anyway, without the changes git does not hold. */
export async function handIn(ctx: Ctx, project: string, opts: { leaveUncommitted?: boolean } = {}): Promise<HandInResult> {
  if (handInsGoing.has(project)) throw bad(409, 'A hand-in is being made for this project already');
  const going = { dropped: false };
  handInsGoing.set(project, going);
  let scratch = '';
  try {
    // Made inside the try: a full temp space must not leave the project marked busy until a restart.
    scratch = makeScratch('cw-handin-');
    const { rec, preview, packs } = await previewHandIn(ctx, project);
    if (going.dropped) throw bad(409, DROPPED);
    if (preview.blocked.length) throw bad(409, `Nothing was packed. These look private: ${preview.blocked.slice(0, 5).map((b) => b.path).join(', ')}${preview.blocked.length > 5 ? ` and ${preview.blocked.length - 5} more` : ''}. Take them out of the project (and its git history), then try again.`);
    if (preview.uncommitted.length && !opts.leaveUncommitted) throw bad(409, `These changes are not saved in git yet, so the hand-in would not hold them: ${preview.uncommitted.slice(0, 5).join(', ')}${preview.uncommitted.length > 5 ? ` and ${preview.uncommitted.length - 5} more` : ''}. Ask Claude to commit your work, or hand in without them.`);
    // Skill lab: the work is a skill, accepted only as skills; a test command is optional.
    const lab = rec.assignment.kind === 'skill-lab';
    let labPart: { report: LabReport | null; matchesNow: boolean | null; note: string } | null = null;
    if (lab) {
      const read = readLab(project);
      if (read.problems.length) throw bad(409, `Nothing was packed. Only a skill is handed in for this assignment: ${read.problems[0]}`);
      labPart = reportForHandIn(project);
    }
    if (!preview.test.command && !lab) throw bad(409, `${preview.test.why ?? 'There is no test to run'}.`);
    // The Done gate's own run: the approved command, in its sandbox, over the project as it is now.
    let report;
    if (preview.test.command) {
      try {
        // A run already going began before this hand-in (maybe before the student's latest commit): its answer is not for
        // the work packed here. Wait it out, then start a fresh run (as the Done gate does for a turn, gate.ts wait).
        let started = gateFor(ctx).startRun(project, { source: 'manual', sessionId: null });
        for (let i = 0; started.joined && i < 3; i++) {
          await started.run.done.catch(() => undefined);
          started = gateFor(ctx).startRun(project, { source: 'manual', sessionId: null });
        }
        if (started.joined) throw bad(409, 'The Done checks keep being started for this project. Wait for them to finish, then hand in again.');
        report = await started.run.done;
      } catch (e) { if (e instanceof GateError) throw bad(e.statusCode, e.message); throw e; }
    }
    if (going.dropped) throw bad(409, DROPPED); // erased while the tests ran
    const checks = (report?.checks ?? []).map((c) => ({ id: c.id, label: c.label, state: c.state, ...(c.command ? { command: c.command } : {}), ...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}), ...(c.durationMs !== undefined ? { durationMs: c.durationMs } : {}), detail: redactThenCut(c.detail, 4000).text }));
    const state: HandInResult['state'] = !report ? 'not run' : report.state === 'passed' ? 'passed' : report.state === 'failed' ? 'failed' : 'incomplete';
    // The bundle.
    const bundle = path.join(scratch, 'work.bundle');
    const packHead = packs.length === 1 && packs[0].endsWith(' HEAD');
    try { await git(project, ['bundle', 'create', '-q', bundle, ...(packHead ? ['HEAD'] : ['--branches', '--tags'])], 90_000); } catch (e) {
      throw bad(500, `The project's history could not be packed (${(((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split('\n').pop() ?? '').slice(0, 150)})`);
    }
    // The bundle must hold exactly what the keys check read: a commit made, or a branch or tag moved, since then (while the tests ran) was never checked.
    let heads: string[];
    try { heads = (await git(project, ['bundle', 'list-heads', bundle])).split('\n').filter(Boolean).sort(); } catch { heads = []; }
    if (heads.join('\n') !== packs.join('\n')) throw bad(409, 'Nothing was packed: the project\'s git history changed while the tests ran (a new commit, or a branch or tag moved), so it is not what was checked for keys. Press Hand in again.');
    const bundleData = fs.readFileSync(bundle);
    if (bundleData.length > COURSE_LIMITS.bundleBytes) throw bad(413, `The project's history is ${Math.ceil(bundleData.length / 1024 / 1024)} MB, more than the ${COURSE_LIMITS.bundleBytes / 1024 / 1024} MB a hand-in holds`);
    const at = Date.now();
    const results = {
      kind: 'codeworks-course-kit-hand-in', schema: 1, madeWith: codeworksVersion(), at: new Date(at).toISOString(),
      course: { name: rec.courseName, version: rec.courseVersion, assignment: rec.id, title: rec.assignment.title, commit: rec.commit },
      work: { head: preview.head, uncommittedLeftOut: preview.uncommitted },
      result: state, words: ASSUMPTIONS.resultWords, checks,
    };
    const entries: ZipEntry[] = [
      { name: 'work.bundle', data: bundleData },
      { name: 'results.json', data: Buffer.from(JSON.stringify(results, null, 2)) },
    ];
    if (labPart) {
      const r = labPart.report;
      const rep = r ? { kind: 'codeworks-skill-lab-report', schema: 1, mode: r.mode, at: new Date(r.at).toISOString(), runs: r.runs, plan: r.plan, ofTheSkillAsHandedIn: labPart.matchesNow, note: labPart.note, words: ASSUMPTIONS.resultWords, outcome: r.outcome }
        : { kind: 'codeworks-skill-lab-report', schema: 1, none: true, note: labPart.note };
      entries.push({ name: 'lab-report.json', data: Buffer.from(JSON.stringify(rep, null, 2)) });
    }
    const req = planFileBytes(project, 'requirements');
    if (req) entries.push({ name: 'requirements.md', data: req });
    // Autograding, when it is on and the student has a finished run: its score and CSV, from CodeWorks' own record.
    {
      try { const sc = (await import('../autograding/handin.js')).scoreEntries(ctx, project, preview.head); if (sc) entries.push(...sc); } catch { /* a hand-in never fails for the score */ }
    }
    const manifest = {
      files: [...entries].map((e) => ({ name: e.name, bytes: e.data.length, sha256: crypto.createHash('sha256').update(e.data).digest('hex') })),
      projectFiles: preview.files.map((f) => f.path), projectFilesNotListed: preview.moreFiles,
    };
    entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });
    entries.push({ name: 'README.txt', data: Buffer.from([
      `Hand-in for "${rec.assignment.title}" (${rec.courseName}).`, '',
      'work.bundle     the student\'s git history. To read it: git clone work.bundle work',
      'results.json    the tests, as run on the student\'s own server.',
      ...(labPart ? ['lab-report.json the student\'s own check of their skill, as run on their server (a skill-lab assignment).'] : []),
      ...(entries.some((e) => e.name === 'score.json') ? ['score.json, score.csv    the practice score from Autograding, as run on the student\'s own server.'] : []), '',
      ASSUMPTIONS.resultWords, 'The teacher re-runs the work (the clone above) to mark it.', '',
    ].join('\n')) });
    const zip = zipOf(entries, new Date(at));
    // Delete project removed this project's hand-ins while this one was made: keep nothing. No await from here to the write below.
    if (going.dropped) throw bad(409, DROPPED);
    const dir = handDir(project);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = new Date(at).toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    const nameOf = () => `${rec.id.replace(/[^A-Za-z0-9_-]/g, '_')}-${stamp}-${crypto.randomBytes(2).toString('hex')}.zip`; // two in one second are two files
    let name = nameOf();
    let file = path.join(dir, name);
    // Written under a name NAME never lists, then linked to its final name (which never overwrites one already there) and the part
    // name removed: a write cut short (a full disk) leaves no half zip to list or send.
    const part = path.join(dir, `.${name}.part`);
    try {
      fs.writeFileSync(part, zip, { mode: 0o600, flag: 'wx' });
      try { fs.linkSync(part, file); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        name = nameOf(); file = path.join(dir, name); // the same second and the same suffix: once more with a new suffix
        fs.linkSync(part, file);
      }
    } catch (e) { try { fs.rmSync(part, { force: true }); } catch { /* gone */ } throw e; }
    try { fs.unlinkSync(part); } catch { /* the zip is kept either way; the tidy-up below takes an old part file */ }
    const old = listHandIns(project).slice(COURSE_LIMITS.keepHandIns);
    for (const o of old) { try { fs.rmSync(path.join(dir, o.name), { force: true }); } catch { /* kept */ } }
    // Part files a CodeWorks stop left behind mid-write, an hour old or more.
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* removed meanwhile */ }
    for (const n of names) {
      if (!/^\..+\.part$/.test(n)) continue;
      try { const f = path.join(dir, n); const st = fs.lstatSync(f); if (st.isFile() && at - st.mtimeMs > 3600_000) fs.rmSync(f, { force: true }); } catch { /* gone */ }
    }
    return { file: { name, bytes: zip.length, sha256: crypto.createHash('sha256').update(zip).digest('hex'), at }, state, words: ASSUMPTIONS.resultWords, checks };
  } finally {
    if (handInsGoing.get(project) === going) handInsGoing.delete(project);
    if (scratch) try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* temp */ }
  }
}
