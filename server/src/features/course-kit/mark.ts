import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { STATE_DIR } from '../../config.js';
import { hasPrlimit } from '../../lib/commandRunner.js';
import { EVAL_HELD_WHY, evalHeld, takeEvalLock } from '../../lib/evalHold.js';
import { planEval, runEval, validateCases, type EvalCase, type EvalOutcome, type EvalPlan } from '../../lib/evalRunner.js';
import { SAFE_GIT } from '../../services/projects.js';
import { offLimitsNames, secretPathsFor } from '../../services/mods/review.js';
import { ASSUMPTIONS, COURSE_LIMITS, MARK, SCORE } from './assumptions.js';
import { LAB_CASES, LAB_SKILLS, SHOWN_MAX, instructionsWhy } from './format.js';
import { labSkillFileProblem } from './labFiles.js';
import { featureOn } from '../loader.js';
import { OFF_WHILE_STARTING, pluginOf, scoreDeps, writePluginTo } from './scoring.js';
import { readBlobs } from './source.js';
import { unzip, ZIP_LIMITS } from './zipread.js';
import { makeScratch } from '../../lib/tmpSweep.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const sha = (t: string | Buffer) => crypto.createHash('sha256').update(t).digest('hex');

/**
 * The teacher's side of Skill lab. A student's hand-in zip is uploaded to an inbox in CodeWorks' own state folder; it is
 * read with a strict zip reader (zipread.ts), its git bundle is fetched into a scratch repository and the skill files are read straight
 * out of git (nothing is checked out), and only skills are accepted: anything else in skill-lab/ is a problem, and a packet with a
 * problem is never run. The teacher's held-back cases live here and nowhere else (a student's server holds only practice cases). A mark
 * run packs the packet's skills as a plugin and runs the held-back cases through lib/evalRunner.ts (held with every real run, one at a
 * time, sandboxed, on the TEACHER's login). The page shows bands and per-case figures, never a single mark: runs vary, and the teacher's
 * judgment stays above the number.
 */

const dir = (...p: string[]) => path.join(STATE_DIR, 'course-kit', 'lab', ...p);
const ID = /^[0-9a-f]{16}$/;
/**
 * One run of held-back cases. `course` and `assignment` are what the TEACHER picked to mark against (the set of held-back cases
 * used); `claimed` is what the packet said. They differ only when the teacher ticked "mark against my pick anyway".
 */
export interface MarkRun { at: number; course: string; assignment: string; claimed: { course: string | null; assignment: string | null }; differs: boolean; casesDigest: string; plan: EvalPlan; outcome: EvalOutcome }
export interface Packet {
  id: string; label: string; at: number; bytes: number;
  course: string | null; assignment: string | null; title: string | null;
  skills: string[]; skillsDigest: string; problems: string[];
  /** What the student's own hand-in said (their check, as run on their server): shown beside the teacher's run, never trusted. */
  studentReport: { mode: string; overallScore: number | null; meanDelta: number | null; note: string } | null;
  marks: MarkRun[];
}
const packetFile = (id: string) => dir('inbox', `${id}.json`);
const zipFile = (id: string) => dir('inbox', `${id}.zip`);

export function listPackets(): Packet[] {
  let names: string[];
  try { names = fs.readdirSync(dir('inbox')); } catch { return []; }
  const out: Packet[] = [];
  for (const n of names) {
    const m = /^([0-9a-f]{16})\.json$/.exec(n);
    if (!m) continue;
    const p = readPacket(m[1]!);
    if (p) out.push(p);
  }
  return out.sort((a, b) => b.at - a.at);
}
export function readPacket(id: unknown): Packet | null {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  try { const j = JSON.parse(fs.readFileSync(packetFile(id), 'utf8')) as Packet; return j.id === id ? j : null; } catch { return null; }
}
function writePacket(p: Packet): void {
  fs.mkdirSync(dir('inbox'), { recursive: true, mode: 0o700 });
  const f = packetFile(p.id);
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(p), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
export function deletePacket(id: unknown): void {
  const p = readPacket(id);
  if (!p) throw bad(404, 'No such packet');
  for (const f of [packetFile(p.id), zipFile(p.id)]) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
}

/* ------------------------------------------------ held-back cases ------------------------------------------------ */

const keyOf = (course: string, assignment: string) => sha(`${course}\0${assignment}`).slice(0, 24);
const heldFile = (course: string, assignment: string) => dir('heldback', `${keyOf(course, assignment)}.json`);
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f]/.test(v) ? v.trim() : null);
/** A held-back file: the course and assignment it is for (so the teacher can pick it) and the cases. The digest is of the cases. */
interface HeldFile { schema: 1; course: string; assignment: string; cases: unknown }
function readHeld(file: string): { course: string; assignment: string; cases: EvalCase[]; digest: string } | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as HeldFile;
    if (!j || j.schema !== 1 || typeof j.course !== 'string' || typeof j.assignment !== 'string') return null;
    const v = validateCases(j.cases, []);
    return 'cases' in v ? { course: j.course, assignment: j.assignment, cases: v.cases, digest: sha(JSON.stringify(v.cases)) } : null;
  } catch { return null; }
}
export function heldBack(course: unknown, assignment: unknown): { cases: EvalCase[]; digest: string } | null {
  const c = text(course, 80); const a = text(assignment, 40);
  if (!c || !a) return null;
  const h = readHeld(heldFile(c, a));
  return h && h.course === c && h.assignment === a ? { cases: h.cases, digest: h.digest } : null;
}
/** Every set of held-back cases the teacher saved, by course and assignment: what the card offers to mark against. */
export function heldBackSets(): Array<{ course: string; assignment: string; cases: number }> {
  let names: string[];
  try { names = fs.readdirSync(dir('heldback')); } catch { return []; }
  const out: Array<{ course: string; assignment: string; cases: number }> = [];
  for (const n of names) {
    if (!/^[0-9a-f]{24}\.json$/.test(n)) continue;
    const h = readHeld(dir('heldback', n));
    if (h) out.push({ course: h.course, assignment: h.assignment, cases: h.cases.length });
  }
  return out.sort((x, y) => x.course.localeCompare(y.course) || x.assignment.localeCompare(y.assignment));
}
/** The teacher saves the held-back cases for a course and assignment. They are checked like any cases and never leave this server. */
export function saveHeldBack(course: unknown, assignment: unknown, rawCases: unknown): { cases: number; digest: string } {
  const c = text(course, 80); const a = text(assignment, 40);
  if (!c || !a) throw bad(400, 'Give the course name and the assignment the cases are for');
  const v = validateCases(rawCases, [...offLimitsNames(), ...secretPathsFor(os.homedir())]);
  if ('problem' in v) throw bad(400, v.problem);
  fs.mkdirSync(dir('heldback'), { recursive: true, mode: 0o700 });
  const f = heldFile(c, a);
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ schema: 1, course: c, assignment: a, cases: v.cases } satisfies HeldFile), { mode: 0o600 });
  fs.renameSync(tmp, f);
  return { cases: v.cases.length, digest: sha(JSON.stringify(v.cases)) };
}

/* ------------------------------------------------ taking a packet in ------------------------------------------------ */

/**
 * git on a student's bundle. Every object is checked as it comes in (`transfer.fsckObjects`: a malformed tree or commit stops the
 * fetch), large objects are not delta-searched in memory (`core.bigFileThreshold`), and the program runs under `prlimit --as=2 GiB`
 * (when prlimit is installed, as the other confined runs here) as its own process group, so the time limit ends git and everything
 * it started. Output is capped at 16 MB.
 */
export const GIT_INTAKE = ['-c', 'transfer.fsckObjects=true', '-c', 'fetch.fsckObjects=true', '-c', 'core.bigFileThreshold=1m'] as const;
export const GIT_ADDRESS_SPACE = 2 * 1024 * 1024 * 1024;
export function gitCommand(cwd: string, args: readonly string[], prlimit = hasPrlimit()): [string, string[]] {
  const g = ['git', ...SAFE_GIT, ...GIT_INTAKE, '-C', cwd, ...args];
  return prlimit ? ['prlimit', [`--as=${GIT_ADDRESS_SPACE}`, '--', ...g]] : [g[0]!, g.slice(1)];
}
const git = (cwd: string, args: string[], timeout = 60_000): Promise<string> => new Promise((resolve, reject) => {
  const [cmd, argv] = gitCommand(cwd, args);
  const child = spawn(cmd, argv, { cwd, detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: cwd, LANG: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file', GIT_OPTIONAL_LOCKS: '0' } });
  const chunks: Buffer[] = []; let size = 0; let why = '';
  const killGroup = (w: string) => { why ||= w; try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } };
  const timer = setTimeout(() => killGroup('timed out'), timeout);
  child.stdout!.on('data', (b: Buffer) => { size += b.length; if (size > 16 * 1024 * 1024) killGroup('too much output'); else chunks.push(b); });
  child.on('error', (e) => { clearTimeout(timer); reject(e); });
  child.on('close', (code) => {
    clearTimeout(timer);
    if (why || code !== 0) reject(new Error(why || `git exited ${code}`)); else resolve(Buffer.concat(chunks).toString('utf8'));
  });
});

const json = (b: Buffer | undefined): Record<string, unknown> | null => {
  if (!b || b.length > 2_000_000) return null;
  try { const j = JSON.parse(b.toString('utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null; } catch { return null; }
};
const short = (v: unknown, n: number): string | null => (typeof v === 'string' && !/[\u0000-\u001f]/.test(v) ? v.slice(0, n) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** A path from the student's tree as it is shown in a problem: printable, at most 120 characters. */
const relShown = (rel: string): string => { const r = rel.replace(/[^\x20-\x7e]/g, '?'); return r.length > 120 ? `${r.slice(0, 117)}...` : r; };

/** Reads the skill files out of a student's bundle. Returns the checked skills and every problem in plain words. */
async function skillsFromBundle(bundle: Buffer): Promise<{ skills: Record<string, string>; problems: string[] }> {
  const scratch = makeScratch('cw-packet-');
  const out = { skills: {} as Record<string, string>, problems: [] as string[] };
  try {
    const bfile = path.join(scratch, 'in.bundle');
    fs.writeFileSync(bfile, bundle, { mode: 0o600 });
    const repo = path.join(scratch, 'repo'); fs.mkdirSync(repo);
    await git(repo, ['init', '-q']);
    let heads: string[];
    try { heads = (await git(repo, ['bundle', 'list-heads', bfile])).split('\n').map((l) => l.split(' ')[1] ?? '').filter((r) => r.startsWith('refs/heads/')); }
    catch { return { skills: {}, problems: ['The git history in the packet could not be read'] }; }
    if (!heads.length) return { skills: {}, problems: ['The git history in the packet holds no branch'] };
    const ref = heads.find((h) => h === 'refs/heads/main') ?? heads.find((h) => h === 'refs/heads/master') ?? heads[0]!;
    try { await git(repo, ['fetch', '-q', '--no-tags', '--no-recurse-submodules', '--', bfile, ref]); } catch { return { skills: {}, problems: ['The git history in the packet could not be unpacked'] }; }
    const commit = (await git(repo, ['rev-parse', 'FETCH_HEAD^{commit}'])).trim();
    const entries = (await git(repo, ['ls-tree', '-r', '-z', '-l', commit], 60_000)).split('\0').filter(Boolean);
    if (entries.length > 50_000) return { skills: {}, problems: ['The packet holds too many files to read'] };
    const pick: Array<{ rel: string; oid: string; size: number }> = [];
    for (const e of entries) {
      const tab = e.indexOf('\t');
      const [mode, type, oid, size] = e.slice(0, tab).split(/\s+/);
      const rel = e.slice(tab + 1);
      if (!rel.startsWith(`${LAB_SKILLS}/`)) continue; // the rest of the student's project is not read
      const shown = relShown(rel);
      if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) { out.problems.push(`${shown}: a link or sub-repository, not a plain file`); continue; }
      const why = labSkillFileProblem(rel.slice(LAB_SKILLS.length + 1));
      if (why) { out.problems.push(`${shown}: ${why}`); continue; }
      const n = Number(size);
      if (!Number.isSafeInteger(n) || n > SHOWN_MAX * 2) { out.problems.push(`${shown}: too large for a skill file`); continue; }
      if (pick.length >= 30) { out.problems.push(`more than 30 files under ${LAB_SKILLS}`); break; }
      pick.push({ rel, oid: oid!, size: n });
    }
    if (pick.length) {
      const blobs = await readBlobs(repo, pick.map((x) => x.oid), pick.map((x) => x.size));
      const dec = new TextDecoder('utf-8', { fatal: true });
      pick.forEach((x, i) => {
        let t: string;
        try { t = dec.decode(blobs[i]); } catch { out.problems.push(`${relShown(x.rel)}: not text`); return; }
        const r = x.rel.slice(LAB_SKILLS.length + 1);
        const why = instructionsWhy(`.claude/skills/${r}`, t);
        if (why) out.problems.push(`${relShown(x.rel)}: ${why}`); else out.skills[r] = t;
      });
    }
    if (!Object.keys(out.skills).some((p) => /(^|\/)SKILL\.md$/.test(p)) && !out.problems.length) out.problems.push(`There is no skill: no ${LAB_SKILLS}/<name>/SKILL.md in the packet`);
    return out;
  } catch (e) {
    return { skills: {}, problems: [`The packet could not be read (${String((e as Error).message).slice(0, 100)})`] };
  } finally { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* temp */ } }
}

/** Takes an uploaded hand-in zip into the inbox: strict read, skills-only check, and a record. The zip is kept for the mark run. */
export async function takeIn(label: string, data: Buffer): Promise<Packet> {
  if (data.length > MARK.packetBytes) throw bad(413, 'That file is larger than a hand-in can be');
  if (listPackets().length >= MARK.inbox) throw bad(409, `The inbox holds ${MARK.inbox} packets already. Delete some first.`);
  const z = unzip(data);
  if ('problem' in z) throw bad(400, z.problem);
  const results = json(z.files.get('results.json'));
  if (!results || results.kind !== 'codeworks-course-kit-hand-in') throw bad(400, 'That is not a hand-in made by this tool (no results.json of the right kind)');
  const bundle = z.files.get('work.bundle');
  if (!bundle) throw bad(400, 'That hand-in has no work.bundle');
  const course = results.course && typeof results.course === 'object' ? results.course as Record<string, unknown> : {};
  const read = await skillsFromBundle(bundle);
  const lab = json(z.files.get('lab-report.json'));
  const summary = lab && lab.outcome && typeof lab.outcome === 'object' ? (lab.outcome as { summary?: Record<string, unknown> }).summary : undefined;
  const id = crypto.randomBytes(8).toString('hex');
  const packet: Packet = {
    id, label: (label.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 80) || 'hand-in'), at: Date.now(), bytes: data.length,
    course: short(course.name, 80), assignment: short(course.assignment, 40), title: short(course.title, 120),
    skills: Object.keys(read.skills).sort(), skillsDigest: sha(JSON.stringify(Object.entries(read.skills).sort())), problems: read.problems.slice(0, 20),
    studentReport: lab && lab.none !== true ? { mode: short(lab.mode, 10) ?? '?', overallScore: num(summary?.overallScore), meanDelta: num(summary?.meanDelta), note: `${short(lab.note, 200) ?? ''} Run on the student's own server: ${ASSUMPTIONS.resultWords}`.trim() } : null,
    marks: [],
  };
  fs.mkdirSync(dir('inbox'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(zipFile(id), data, { mode: 0o600, flag: 'wx' });
  writePacket(packet);
  return packet;
}

/* ------------------------------------------------ the mark run ------------------------------------------------ */

/**
 * What the teacher picked to mark against, beside what the packet claims. The packet's claim comes from the student's server, so it
 * never chooses the held-back set: the teacher does, on the card. `differs` is shown, and a run then needs the teacher's tick.
 */
function pickOf(p: Packet, i: { course: unknown; assignment: unknown }): { course: string | null; assignment: string | null; differs: boolean } {
  const course = text(i.course, 80); const assignment = text(i.assignment, 40);
  return { course, assignment, differs: !!course && !!assignment && (course !== p.course || assignment !== p.assignment) };
}

export function markEstimate(i: { packet: unknown; course: unknown; assignment: unknown }): { packet: Packet; claimed: { course: string | null; assignment: string | null }; picked: { course: string | null; assignment: string | null }; differs: boolean; cases: number; plan: EvalPlan | null; held: string | null; why: string | null } {
  const p = readPacket(i.packet);
  if (!p) throw bad(404, 'No such packet');
  const pick = pickOf(p, i);
  const hb = pick.course && pick.assignment ? heldBack(pick.course, pick.assignment) : null;
  const why = p.problems.length ? `The packet is not run: ${p.problems[0]}` : !pick.course || !pick.assignment ? 'Pick the course and assignment to mark against' : !hb ? 'Save the held-back cases for the course and assignment you picked first' : null;
  return { packet: p, claimed: { course: p.course, assignment: p.assignment }, picked: { course: pick.course, assignment: pick.assignment }, differs: pick.differs, cases: hb?.cases.length ?? 0, plan: hb ? planEval(hb.cases, SCORE.runs) : null, held: evalHeld() ? EVAL_HELD_WHY : null, why };
}

interface Running { id: string; ac: AbortController; startedAt: number; plan: EvalPlan }
let running: Running | null = null;
export const markRunning = (): { id: string; startedAt: number; plan: EvalPlan } | null => (running ? { id: running.id, startedAt: running.startedAt, plan: running.plan } : null);
export const markCancel = (): void => running?.ac.abort();
export async function markIdle(): Promise<void> { while (running) await new Promise((r) => setTimeout(r, 10)); }

/** Runs the teacher's held-back cases on a packet's skills (full: three runs, with and without). */
export async function markStart(ctx: Ctx, i: { packet: unknown; course: unknown; assignment: unknown; anyway?: unknown; confirmRuns: unknown }): Promise<{ running: true; plan: EvalPlan }> {
  if (evalHeld()) throw bad(409, EVAL_HELD_WHY);
  const p = readPacket(i.packet);
  if (!p) throw bad(404, 'No such packet');
  if (p.problems.length) throw bad(409, `The packet is not run: ${p.problems[0]}`);
  const pick = pickOf(p, i);
  if (!pick.course || !pick.assignment) throw bad(400, 'Pick the course and assignment to mark against');
  if (pick.differs && i.anyway !== true) throw bad(409, `The packet says it is for ${JSON.stringify(p.course ?? '')} / ${JSON.stringify(p.assignment ?? '')}, not your pick. Tick "mark against my pick anyway" to run it against your pick.`);
  const hb = heldBack(pick.course, pick.assignment);
  if (!hb) throw bad(409, 'Save the held-back cases for the course and assignment you picked first');
  const plan = planEval(hb.cases, SCORE.runs);
  if (i.confirmRuns !== plan.agentRuns) throw bad(409, `The count changed: this would be ${plan.agentRuns} runs. Look at it again and press Run.`);
  // The skills are read out of the kept zip again: what is run is what the packet holds, not what the record says.
  let kept: Buffer;
  try { kept = fs.readFileSync(zipFile(p.id)); } catch { throw bad(404, 'No such packet'); }
  const z = unzip(kept);
  if ('problem' in z) throw bad(409, 'The kept packet can no longer be read');
  const read = await skillsFromBundle(z.files.get('work.bundle')!);
  if (read.problems.length || sha(JSON.stringify(Object.entries(read.skills).sort())) !== p.skillsDigest) throw bad(409, 'The packet changed since it was taken in, so it was not run');
  // Turning the feature off cancels only a run already started: one switched off while its packet was read never starts.
  if (!featureOn('course-kit')) throw bad(409, OFF_WHILE_STARTING);
  const release = takeEvalLock('mark');
  if (!release) throw bad(409, 'A test is already running (a score, a mod test or a check). Wait for it.');
  const d = scoreDeps(ctx);
  const ac = new AbortController();
  const now: Running = { id: p.id, ac, startedAt: d.now(), plan };
  running = now;
  void (async () => {
    let out: EvalOutcome;
    let scratch = '';
    try {
      // Made inside the try: a full temp space is a failed run, never an unhandled rejection that ends CodeWorks with the lock held.
      scratch = makeScratch('cw-mark-');
      const env = await d.env();
      const pluginDir = path.join(scratch, 'plugin');
      fs.mkdirSync(pluginDir, { mode: 0o700 }); writePluginTo(pluginDir, pluginOf(`${p.title ?? 'A student skill'}`, read.skills));
      out = await runEval({
        sourceDir: pluginDir, cases: hb.cases, runs: plan.runs, maxCostUsd: SCORE.maxCostUsd, scratchRoot: path.join(scratch, 'work'), env, signal: ac.signal,
        timeoutMs: Math.min(2 * 3600_000, 600_000 + plan.agentRuns * 300_000), run: d.run,
      });
    } catch (e) { out = { ok: false, why: `It couldn't be run: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
    finally { if (scratch) try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* temp */ } }
    try {
      const fresh = readPacket(p.id);
      if (fresh) { fresh.marks = [{ at: d.now(), course: pick.course!, assignment: pick.assignment!, claimed: { course: p.course, assignment: p.assignment }, differs: pick.differs, casesDigest: hb.digest, plan, outcome: out }, ...fresh.marks].slice(0, 5); writePacket(fresh); }
    } catch { /* the page shows nothing new; run again */ }
    if (running === now) running = null;
    release();
  })();
  return { running: true, plan };
}

/* ------------------------------------------------ the figures and the CSV ------------------------------------------------ */

export interface Band { beat: number; of: number; inBand: boolean | null }
export function bandOf(m: MarkRun | undefined): Band {
  if (!m || !m.outcome.ok) return { beat: 0, of: 0, inBand: null };
  const cs = m.outcome.summary.cases;
  const beat = cs.filter((c) => (c.delta ?? 0) > 0).length;
  // A stopped run keeps the cases it did run, but never a band: the rest were not run.
  return { beat, of: cs.length, inBand: cs.length && !m.outcome.summary.partial ? beat >= Math.ceil(MARK.passBand * cs.length) : null };
}

const cell = (v: unknown): string => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v); // a number stays a number (a negative difference too)
  let s = v === null || v === undefined || typeof v === 'number' ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // a spreadsheet must not run a student's text as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** The CSV: what each packet claimed and what it was marked against (the teacher's pick), side by side. `course`/`assignment` filter on either. */
export function marksCsv(course?: string, assignment?: string): string {
  const rows: unknown[][] = [['packet', 'received', 'claimed course', 'claimed assignment', 'marked against course', 'marked against assignment', 'skills ok', 'student check (their server)', 'student overall', 'teacher run at', 'teacher overall', 'mean difference vs no skill', 'cases beat the no-skill run', 'cases', 'in the pass band', 'problem']];
  const matches = (p: Packet, m: MarkRun | undefined) => (!course || p.course === course || m?.course === course) && (!assignment || p.assignment === assignment || m?.assignment === assignment);
  for (const p of listPackets()) {
    const m = p.marks[0];
    if (!matches(p, m)) continue;
    const b = bandOf(m);
    const s = m && m.outcome.ok ? m.outcome.summary : null;
    rows.push([p.label, new Date(p.at).toISOString(), p.course, p.assignment, m?.course ?? '', m?.assignment ?? '', p.problems.length ? 'no' : 'yes', p.studentReport?.mode ?? '', p.studentReport?.overallScore ?? '', m ? new Date(m.at).toISOString() : '', s?.overallScore ?? '', s?.meanDelta ?? '', s ? b.beat : '', s ? b.of : '', b.inBand === null ? '' : b.inBand ? 'yes' : 'no', p.problems[0] ?? (m && !m.outcome.ok ? m.outcome.why : s?.partial ? 'unfinished: not every case ran' : '')].map((v) => v ?? ''));
  }
  return `${rows.map((r) => r.map(cell).join(',')).join('\n')}\n`;
}
export { ZIP_LIMITS, COURSE_LIMITS, LAB_CASES };
