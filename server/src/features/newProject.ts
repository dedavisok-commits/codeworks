import type { Ctx } from '../ctx.js';
import type { MemoryEntry, Section } from '../services/newProject.js';
import { allFeatures, featureHandle, featureOn, loaderTimeouts } from './loader.js';
import { projectTreeProblem } from '../lib/safeTree.js';
import { LAUNCH_OPTIONS_MAX, LAUNCH_OPTIONS_TOTAL_MAX } from './rules.js';
import { within } from './timeout.js';

/**
 * The features' parts of a new plain project: POST /api/projects/new takes
 * `parts` (the New project dialog's `newProject.row` values by feature id), and every on feature that has a `newProject` part
 * and got a value is asked for its piece. The pieces are merged A to Z by feature id.
 *
 * Unlike a launch part, a part that refuses or fails stops the creation, with its message, before anything is made: a person
 * picked that option, and a project without it would be the wrong thing to hand back. A value for a feature that is off, or
 * has no part, stops it too, for the same reason.
 */

export interface MergedNewProject {
  tree: Record<string, string>;
  claudeMd?: (name: string, chosen: Section[], notes: string) => string;
  notes: string;
  memories: MemoryEntry[];
  prompt?: string;
  commitMessage?: string;
  after: Array<(dir: string) => void | Promise<void>>;
  /** Paths two features both gave (the first feature A to Z keeps it). */
  conflicts: string[];
  /** The ids of the features whose parts were used. */
  used: string[];
}

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export const emptyNewProject = (): MergedNewProject => ({ tree: Object.create(null) as Record<string, string>, notes: '', memories: [], after: [], conflicts: [], used: [] });

/** The `parts` of a request body as a plain object within the size limits, or a 400. */
export function newProjectPartsOf(x: unknown): Record<string, unknown> {
  if (x === undefined || x === null) return {};
  if (typeof x !== 'object' || Array.isArray(x)) throw bad(400, 'parts must be an object');
  const out: Record<string, unknown> = {};
  let total = 0;
  for (const [id, v] of Object.entries(x as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    const size = JSON.stringify(v).length;
    if (size > LAUNCH_OPTIONS_MAX) throw bad(400, `The option for ${id} is too large`);
    total += size;
    out[id] = v;
  }
  if (total > LAUNCH_OPTIONS_TOTAL_MAX) throw bad(400, 'The options are too large');
  return out;
}

export async function buildNewProject(ctx: Ctx, input: { root: string; name: string; parts: Record<string, unknown> }): Promise<MergedNewProject> {
  const out = emptyNewProject();
  const ids = Object.keys(input.parts).sort();
  if (!ids.length) return out;
  const by = new Map(allFeatures().map((f) => [f.id, f]));
  for (const id of ids) {
    const f = by.get(id);
    if (!f?.newProject) throw bad(400, `There is no "${id}" option for a new project`);
    if (!featureOn(id)) throw bad(409, `${f.title} is turned off, so its option can't be used. Nothing was made.`);
  }
  for (const id of ids) {
    const f = by.get(id)!;
    let piece;
    try {
      piece = await within(f.newProject!({ root: input.root, name: input.name, value: input.parts[id] }, ctx, featureHandle(id)), loaderTimeouts.step, `${f.title}'s part of a new project`);
    } catch (e) {
      const sc = (e as { statusCode?: number }).statusCode;
      throw bad(sc && sc >= 400 && sc < 500 ? sc : 400, `${f.title}: ${(e as Error).message}. Nothing was made.`);
    }
    if (!piece) continue;
    out.used.push(id);
    for (const [p, text] of Object.entries(piece.tree ?? {})) {
      // Settings, hooks, MCP and private instructions can't come in through a tree (lib/safeTree.ts projectTreeProblem).
      const forbidden = projectTreeProblem(p);
      if (forbidden) throw bad(400, `${f.title}: ${forbidden}. Nothing was made.`);
      if (Object.hasOwn(out.tree, p)) out.conflicts.push(p); else out.tree[p] = text;
    }
    if (piece.claudeMd && !out.claudeMd) out.claudeMd = piece.claudeMd;
    if (piece.notes?.trim()) out.notes = out.notes ? `${out.notes}\n\n${piece.notes.trim()}` : piece.notes.trim();
    out.memories.push(...(piece.memories ?? []));
    if (piece.prompt?.trim() && out.prompt === undefined) out.prompt = piece.prompt;
    if (piece.commitMessage && out.commitMessage === undefined) out.commitMessage = piece.commitMessage;
    if (piece.after) out.after.push(piece.after);
  }
  return out;
}
