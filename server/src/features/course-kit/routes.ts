import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { FolderProbe, lockedSentence } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { ASSUMPTIONS } from './assumptions.js';
import { ASSIGNMENT_FILE, ASSIGNMENT_ID, checkCourse, parseAssignment, parseCourse, type AssignmentPlan, type Course } from './format.js';
import { handIn, handInPath, listHandIns, previewHandIn } from './handin.js';
import { hold } from './prepared.js';
import { readRecord } from './record.js';
import { fetchCourse } from './source.js';
import { checkUpdate } from './update.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const TEXT_SHOWN = 20_000;
const shown = (t: string | null) => (t === null ? null : t.length > TEXT_SHOWN ? `${t.slice(0, TEXT_SHOWN)}\n... (cut: ${t.length - TEXT_SHOWN} more characters)` : t);

/** What the New project row shows of one assignment: everything the student should read before it is applied. */
export function summaryOf(plan: AssignmentPlan) {
  const a = plan.assignment;
  return {
    id: plan.id, title: a.title, due: a.due, points: a.points, level: a.level, permissionMode: a.permissionMode, digest: plan.digest,
    starterFiles: Object.keys(plan.tree).filter((p) => !p.startsWith('tests/')).length, testFiles: Object.keys(plan.tree).filter((p) => p.startsWith('tests/')).length,
    hasBoard: plan.board !== null, hasRequirements: plan.requirements !== null,
    claudeMd: shown(plan.claudeMd), done: shown(plan.done), doneTest: plan.doneTest,
    skills: Object.entries(plan.skills).map(([p, t]) => ({ path: p, text: shown(t) })),
    left: plan.left, unused: plan.unused,
  };
}

export async function courseRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (p: unknown) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) throw bad(400, lockedSentence(locked));
    return real;
  };
  /** The owner's own call, from their browser (lib/personCheck.ts): fetching a course and making a hand-in are theirs, not a Claude session's. */
  const person = async (req: FastifyRequest, what: string) => {
    const no = await personRefusal(ctx, req);
    if (no) throw bad(403, `Only you can ${what}, from your browser. ${no}`);
  };

  /**
   * Read a course. With no `assignment`: the course and its list of assignments. With one: that assignment checked in full, and held
   * for a few minutes so Get assignment uses exactly what is shown here (`prepared` is the token the New project row sends).
   */
  app.post('/api/course-kit/preview', async (req) => {
    await person(req, 'read a course');
    const b = (req.body ?? {}) as { source?: unknown; assignment?: unknown; commit?: unknown };
    if (b.assignment === undefined) {
      const f = await fetchCourse(b.source, { listOnly: true, ...(typeof b.commit === 'string' && b.commit ? { commit: b.commit } : {}) });
      const raw = f.files['course.json'];
      const pc = raw === undefined ? { problem: 'There is no course.json at the top of the repository' } : parseCourse(raw);
      if ('problem' in pc) return { commit: f.commit, course: null, assignments: [], problems: [pc.problem, ...f.problems], warnings: [] };
      const assignments = pc.course.assignments.map((id) => {
        const t = f.files[`${id}/${ASSIGNMENT_FILE}`];
        const pa = t === undefined ? { problem: `there is no ${id}/${ASSIGNMENT_FILE}` } : parseAssignment(t, id);
        return 'problem' in pa ? { id, problem: pa.problem } : { id, title: pa.assignment.title, due: pa.assignment.due, points: pa.assignment.points };
      });
      return { commit: f.commit, course: pc.course, assignments, problems: f.problems, warnings: pc.warnings };
    }
    if (typeof b.assignment !== 'string' || !ASSIGNMENT_ID.test(b.assignment)) throw bad(400, 'Pick one of the course\'s assignments');
    const f = await fetchCourse(b.source, { assignment: b.assignment, ...(typeof b.commit === 'string' ? { commit: b.commit } : {}) });
    const c = checkCourse(f.files, b.assignment);
    const problems = [...f.problems, ...c.problems];
    const plan = c.plans[0];
    if (plan) plan.left.push(...f.binary.filter((p) => p.startsWith(`${b.assignment}/`)).map((p) => p));
    if (!c.ok || !plan || !c.course || problems.length) return { commit: f.commit, course: c.course, problems, warnings: c.warnings };
    const held = hold({ source: String(b.source).trim(), commit: f.commit, course: c.course as Course, plan, files: f.files });
    return { commit: f.commit, course: c.course, assignment: summaryOf(plan), prepared: held.token, problems: [], warnings: c.warnings };
  });

  /** What CodeWorks knows about a project made from a course, its Done approval, and the hand-ins made so far. */
  app.get('/api/course-kit/project', async (req) => {
    const dir = projectDir((req.query as { project?: unknown }).project);
    const rec = readRecord(ctx, dir);
    if (!rec) return { course: null };
    return { course: rec, words: ASSUMPTIONS.resultWords, handIns: listHandIns(dir) };
  });

  app.get('/api/course-kit/hand-in/preview', async (req) => {
    const dir = projectDir((req.query as { project?: unknown }).project);
    return (await previewHandIn(ctx, dir)).preview;
  });

  app.post('/api/course-kit/hand-in', async (req) => {
    await person(req, 'hand in work');
    const b = (req.body ?? {}) as { project?: unknown; leaveUncommitted?: unknown };
    const dir = projectDir(b.project);
    const r = await handIn(ctx, dir, { leaveUncommitted: b.leaveUncommitted === true });
    return { ...r, handIns: listHandIns(dir) };
  });

  app.get('/api/course-kit/hand-in/download', async (req, reply) => {
    await person(req, 'download a hand-in');
    const q = req.query as { project?: unknown; name?: unknown };
    const dir = projectDir(q.project);
    const file = handInPath(dir, q.name);
    if (!file) throw bad(404, 'No such hand-in');
    const buf = fs.readFileSync(file);
    return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${path.basename(file)}"`).send(buf);
  });

  /**
   * Course skills with evals (scoring.ts). The author's own calls, from their browser: an estimate first (runs, the skills'
   * always-on cost), then Score (real model calls on the author's login, only with the count they were shown), then Freeze (a pin to one
   * commit, needing a score that did not drop, or the author's say-so).
   */
  const skills = async () => await import('./scoring.js');
  // CodeWorks stopping (or the feature's scope closing) ends a running Score.
  app.addHook('onClose', async () => { (await skills()).scoreCancel(); (await import('./lab.js')).labCancel(); (await import('./mark.js')).markCancel(); });
  app.post('/api/course-kit/skills/estimate', async (req) => {
    await person(req, 'ask what a score would cost');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return await (await skills()).estimate(ctx, b.source, b.assignment, b.commit, b.runs);
  });
  app.post('/api/course-kit/skills/score', async (req) => {
    await person(req, 'score skills');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return await (await skills()).scoreStart(ctx, { source: b.source, assignment: b.assignment, commit: b.commit, runs: b.runs, confirmRuns: b.confirmRuns, iWroteThese: b.iWroteThese });
  });
  app.get('/api/course-kit/skills/status', async (req) => {
    await person(req, 'see a score');
    const q = req.query as { source?: unknown; assignment?: unknown };
    if (typeof q.source !== 'string' || typeof q.assignment !== 'string') throw bad(400, 'Give the course address and the assignment');
    return (await skills()).scoreStatus(q.source.trim(), q.assignment);
  });
  app.post('/api/course-kit/skills/stop', async (req) => {
    await person(req, 'stop a score');
    (await skills()).scoreCancel();
    return { ok: true };
  });
  app.post('/api/course-kit/skills/freeze', async (req) => {
    await person(req, 'freeze a course version');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return await (await skills()).freeze(ctx, { source: b.source, assignment: b.assignment, commit: b.commit, override: b.override });
  });

  /**
   * Skill lab (lab.ts and mark.ts). The student's Check my skill (the press of the button is their say-so for their own skill;
   * it runs on their login), and the teacher's inbox, held-back cases and mark runs (the teacher's login). All person-only; every real
   * run answers 409 while the hold is there (lib/evalHold.ts).
   */
  const lab = async () => await import('./lab.js');
  const mark = async () => await import('./mark.js');
  app.get('/api/course-kit/lab/status', async (req) => { await person(req, 'see your skill checks'); return (await lab()).labStatus(ctx, projectDir((req.query as { project?: unknown }).project)); });
  app.post('/api/course-kit/lab/estimate', async (req) => {
    await person(req, 'ask what a check would cost');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return await (await lab()).labEstimate(ctx, projectDir(b.project), b.mode);
  });
  app.post('/api/course-kit/lab/check', async (req) => {
    await person(req, 'check your skill');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return await (await lab()).labCheck(ctx, projectDir(b.project), { mode: b.mode, confirmRuns: b.confirmRuns });
  });
  app.post('/api/course-kit/lab/stop', async (req) => {
    await person(req, 'stop a check');
    (await lab()).labCancel();
    return { ok: true };
  });
  app.post('/api/course-kit/lab/mark/upload', async (req) => {
    await person(req, 'take in a hand-in');
    let name = 'hand-in.zip'; let data: Buffer | null = null;
    for await (const part of req.parts({ limits: { fileSize: 56 * 1024 * 1024, files: 1, fields: 2, fieldSize: 200 } })) {
      if (part.type !== 'file') continue;
      name = part.filename || name;
      data = await part.toBuffer();
      if (part.file.truncated) throw bad(413, 'That file is larger than a hand-in can be');
    }
    if (!data) throw bad(400, 'Choose the hand-in zip');
    return await (await mark()).takeIn(name, data);
  });
  app.get('/api/course-kit/lab/mark/packets', async (req) => { await person(req, 'see the inbox'); const m = await mark(); return { packets: m.listPackets(), running: m.markRunning(), held: (await import('../../lib/evalHold.js')).evalHeld() }; });
  app.get('/api/course-kit/lab/mark/cases', async (req) => {
    await person(req, 'see the held-back cases');
    const q = req.query as { course?: unknown; assignment?: unknown };
    const h = (await mark()).heldBack(q.course, q.assignment);
    return { cases: h?.cases ?? null };
  });
  app.get('/api/course-kit/lab/mark/sets', async (req) => { await person(req, 'see the held-back cases'); return { sets: (await mark()).heldBackSets() }; });
  app.post('/api/course-kit/lab/mark/cases', async (req) => {
    await person(req, 'save held-back cases');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return (await mark()).saveHeldBack(b.course, b.assignment, b.cases);
  });
  app.post('/api/course-kit/lab/mark/estimate', async (req) => {
    await person(req, 'ask what a mark run would cost');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return (await mark()).markEstimate({ packet: b.packet, course: b.course, assignment: b.assignment });
  });
  app.post('/api/course-kit/lab/mark/run', async (req) => {
    await person(req, 'run held-back cases');
    const b = (req.body ?? {}) as Record<string, unknown>;
    return await (await mark()).markStart(ctx, { packet: b.packet, course: b.course, assignment: b.assignment, anyway: b.anyway, confirmRuns: b.confirmRuns });
  });
  app.post('/api/course-kit/lab/mark/stop', async (req) => { await person(req, 'stop a mark run'); (await mark()).markCancel(); return { ok: true }; });
  app.post('/api/course-kit/lab/mark/delete', async (req) => { await person(req, 'delete a packet'); (await mark()).deletePacket(((req.body ?? {}) as Record<string, unknown>).packet); return { ok: true }; });
  app.get('/api/course-kit/lab/mark/csv', async (req, reply) => {
    await person(req, 'download the marks');
    const q = req.query as { course?: unknown; assignment?: unknown };
    const csv = (await mark()).marksCsv(typeof q.course === 'string' ? q.course : undefined, typeof q.assignment === 'string' ? q.assignment : undefined);
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="skill-lab-marks.csv"').send(csv);
  });

  app.get('/api/course-kit/update', async (req) => {
    await person(req, 'check for a new version');
    return await checkUpdate(ctx, projectDir((req.query as { project?: unknown }).project));
  });
}
