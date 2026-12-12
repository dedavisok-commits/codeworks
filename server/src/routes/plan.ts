import type { FastifyInstance, FastifyReply } from 'fastify';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { BadChange, StaleIdea } from '../lib/ideasFile.js';
import { BOARD_COLUMNS, type BoardColumn, type ItemAt, type PlanLink } from '../lib/planFile.js';
import {
  HalfMoved, MAX_PLAN_BYTES, VERSION, changePlan, httpError, loadPlan, planFileBytes, planHash, planState, undoPlan,
  type CardAt, type CardFields, type Column, type MilestoneFields, type PlanChange, type PlanFile, type RequirementFields,
} from '../services/plan.js';

/**
 * The Plan window: a project's roadmap board and
 * requirements in <project>/.codeworks/plan/, with the Future ideas list as its Idea column (services/plan.ts does the
 * files). Project resolution and errors as routes/ideas.ts: a folder under the project roots, by its absolute path; a
 * change aimed at something that changed or moved meanwhile is refused with 409 and the plan as it is now, one that
 * can't be made as asked with 400 { error }; neither writes anything.
 */

/** No change needs more than a few times a file's own size. */
const bodyLimit = 4 * MAX_PLAN_BYTES;
const bad = httpError;
const KEY = /^[0-9a-f]{16}$/;
const COLUMNS: readonly Column[] = ['idea', ...BOARD_COLUMNS];
/** Far past every limit (the limits themselves are checked on what a change sets: lib/planFile.ts LIMITS). */
const MAX_LIST = 1000;

const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000;
const obj = (v: unknown, name: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(400, `${name} must be an object`);
  return v as Record<string, unknown>;
};
/** Text: a string, or '' when it isn't given. */
const text = (v: unknown, name: string): string => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw bad(400, `${name} must be text`);
  return v;
};
const optText = (v: unknown, name: string): string | undefined => (v === undefined || v === null ? undefined : text(v, name));
const list = (v: unknown, name: string): unknown[] => {
  if (!Array.isArray(v)) throw bad(400, `${name} must be a list`);
  if (v.length > MAX_LIST) throw bad(400, `${name} is far too long`);
  return v;
};

export function cardAtOf(v: unknown): CardAt {
  const a = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const msg = 'at must name the card: { column, index, key }, and group ("mine" or "suggested") for an idea';
  if (!isIndex(a.index) || typeof a.key !== 'string' || !KEY.test(a.key)) throw bad(400, msg);
  if (a.column === 'idea') {
    if (a.group !== 'mine' && a.group !== 'suggested') throw bad(400, msg);
    return { column: 'idea', group: a.group, index: a.index, key: a.key };
  }
  if (!BOARD_COLUMNS.includes(a.column as BoardColumn)) throw bad(400, msg);
  return { column: a.column as BoardColumn, index: a.index, key: a.key };
}

export function itemAtOf(v: unknown): ItemAt {
  const a = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (!isIndex(a.index) || typeof a.key !== 'string' || !KEY.test(a.key)) throw bad(400, 'at must name the item: { index, key }');
  return { index: a.index, key: a.key };
}

const columnOf = (v: unknown, name: string): Column => {
  if (!COLUMNS.includes(v as Column)) throw bad(400, `${name} must be idea, planned, building or done`);
  return v as Column;
};

function linkOf(v: unknown): PlanLink {
  const l = obj(v, 'a link');
  if (l.kind !== 'diagram' && l.kind !== 'file' && l.kind !== 'session') throw bad(400, 'a link is { kind: "diagram", "file" or "session", target }');
  if (typeof l.target !== 'string' || !l.target.trim() || /[\r\n]/.test(l.target)) throw bad(400, "a link's target must be one line of text");
  return { kind: l.kind, target: l.target };
}

function cardFieldsOf(v: unknown): CardFields {
  const f = obj(v, 'fields');
  if (typeof f.title !== 'string') throw bad(400, 'fields.title must be text');
  const out: CardFields = { title: f.title, details: text(f.details, 'fields.details'), size: text(f.size, 'fields.size') };
  const m = optText(f.milestone, 'fields.milestone');
  if (m !== undefined) out.milestone = m;
  if (f.links !== undefined && f.links !== null) out.links = list(f.links, 'fields.links').map(linkOf);
  return out;
}

function milestoneFieldsOf(v: unknown): MilestoneFields {
  const f = obj(v, 'fields');
  if (typeof f.title !== 'string') throw bad(400, 'fields.title must be text');
  return { title: f.title, due: text(f.due, 'fields.due'), details: text(f.details, 'fields.details') };
}

function requirementFieldsOf(v: unknown): RequirementFields {
  const f = obj(v, 'fields');
  if (typeof f.title !== 'string') throw bad(400, 'fields.title must be text');
  const features = f.features === undefined || f.features === null ? [] : list(f.features, 'fields.features').map((x) => {
    if (typeof x !== 'string') throw bad(400, 'each feature must be text');
    return x;
  });
  return { title: f.title, details: text(f.details, 'fields.details'), features };
}

const dirOf = (v: unknown): 'up' | 'down' => {
  if (v !== 'up' && v !== 'down') throw bad(400, 'dir must be up or down');
  return v;
};

/** The change a request asks for, every field checked for its type (the lengths are checked by what a change sets). */
export function changeOf(v: unknown): PlanChange {
  const c = obj(v, 'change');
  switch (c.op) {
    case 'card.add': return { op: 'card.add', column: columnOf(c.column, 'column'), fields: cardFieldsOf(c.fields) };
    case 'card.edit': return { op: 'card.edit', at: cardAtOf(c.at), fields: cardFieldsOf(c.fields) };
    case 'card.remove': return { op: 'card.remove', at: cardAtOf(c.at) };
    case 'card.move': {
      if (!isIndex(c.index)) throw bad(400, 'index must be a place in the column (0 is first)');
      return { op: 'card.move', at: cardAtOf(c.at), to: columnOf(c.to, 'to'), index: c.index };
    }
    case 'idea.keep':
    case 'idea.drop': return { op: c.op, at: cardAtOf(c.at) };
    case 'milestone.add': return { op: 'milestone.add', fields: milestoneFieldsOf(c.fields) };
    case 'milestone.edit': return { op: 'milestone.edit', at: itemAtOf(c.at), fields: milestoneFieldsOf(c.fields) };
    case 'milestone.remove': return { op: 'milestone.remove', at: itemAtOf(c.at) };
    case 'milestone.move': return { op: 'milestone.move', at: itemAtOf(c.at), dir: dirOf(c.dir) };
    case 'req.add': return { op: 'req.add', fields: requirementFieldsOf(c.fields) };
    case 'req.edit': return { op: 'req.edit', at: itemAtOf(c.at), fields: requirementFieldsOf(c.fields) };
    case 'req.remove': return { op: 'req.remove', at: itemAtOf(c.at) };
    case 'req.move': return { op: 'req.move', at: itemAtOf(c.at), dir: dirOf(c.dir) };
  }
  throw bad(400, 'change.op is not a change the Plan window makes');
}

const planFileOf = (v: unknown): 'board' | 'requirements' => {
  if (v !== 'board' && v !== 'requirements') throw bad(400, 'file must be board or requirements');
  return v;
};

export default async function planRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  /** Run a change; stale: 409 with the plan as it is now; can't be made as asked: 400. */
  const run = (reply: FastifyReply, project: string, fn: () => unknown) => {
    try { return fn(); } catch (e) {
      if (e instanceof StaleIdea) return reply.code(409).send({ error: e.message, ...planState(project), ...(e instanceof HalfMoved ? { note: e.message } : {}) });
      if (e instanceof BadChange) throw bad(400, e.message);
      throw e;
    }
  };

  /** GET ?project -> PlanState (the first read makes the ideas backup); with hashOnly=1 just { hash }. */
  app.get('/api/plan', async (req) => {
    const q = req.query as { project?: string; hashOnly?: string };
    const project = projectDir(q.project);
    if (q.hashOnly === '1') return { hash: planHash(project) };
    return planState(project, { backup: true });
  });

  /** POST { project, change } -> PlanState (+ undo, + note). */
  app.post('/api/plan/change', { bodyLimit }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const project = projectDir(b.project);
    const c = changeOf(b.change);
    return run(reply, project, () => changePlan(project, c));
  });

  /** POST { project, file, version, hash } -> PlanState: the version a change replaced, put back while the file is as that change left it. */
  app.post('/api/plan/undo', { bodyLimit }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const project = projectDir(b.project);
    if (b.file !== 'board' && b.file !== 'requirements' && b.file !== 'ideas') throw bad(400, 'file must be board, requirements or ideas');
    if (typeof b.version !== 'string' || !VERSION.test(b.version) || typeof b.hash !== 'string' || !/^[0-9a-f]{40}$/.test(b.hash)) throw bad(400, 'version and hash must name the change to undo');
    const file = b.file as PlanFile;
    const version = b.version;
    const hash = b.hash;
    return run(reply, project, () => undoPlan(project, file, version, hash));
  });

  /** POST { project, file, text } -> PlanState + undo: a plan file the user chose, in place of board.md or requirements.md. */
  app.post('/api/plan/load', { bodyLimit }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const project = projectDir(b.project);
    const file = planFileOf(b.file);
    if (typeof b.text !== 'string') throw bad(400, 'text must be the file\'s text');
    const t = b.text;
    return run(reply, project, () => loadPlan(project, file, t));
  });

  /** GET ?project&file=board|requirements -> the file, as a download named for the project. */
  app.get('/api/plan/download', async (req, reply) => {
    const q = req.query as { project?: string; file?: string };
    const project = projectDir(q.project);
    const file = planFileOf(q.file);
    const buf = planFileBytes(project, file);
    if (!buf) throw bad(404, `This project has no ${file}.md yet`);
    const name = `${path.basename(project).replace(/[^A-Za-z0-9._-]+/g, '_') || 'project'}-${file}.md`;
    return reply.header('content-type', 'text/markdown; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`).send(buf);
  });
}
