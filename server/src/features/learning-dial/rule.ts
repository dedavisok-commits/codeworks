import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { changesFiles } from '../../guard/kit/changesFiles.mjs';
import { launchFolder } from '../../services/bridgeCaller.js';
import { journalProject } from '../work-journal/service.js';
import { resolveLevel } from './assignment.js';
import { LEVEL_LABELS, commandNames, isProtected, type Level } from './levels.js';

/**
 * The refusals of Coach and Off. The bridge mod's part (mods/codeworks-bridge/hooks/parts/learningDial.ts) asks
 * before every tool call that changes files (or may: the shared reader kit/changesFiles.mjs) and CodeWorks answers here.
 * Coach refuses the edit tools on the files it protects and a shell command that names one; Off refuses every edit tool and
 * every shell command that may change files. Every other level allows.
 *
 * Honest limits, said in Help too: this is a learning aid and a clear rule, not a lock. A shell command can write a file in ways
 * no pattern sees, Coach with no named files can only watch the edit tools, and the student owns the server. A style is advice:
 * Claude can still paste an answer into the chat.
 */
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export interface Decision { enforce: boolean; level: Level; action: 'allow' | 'deny'; why?: string }

/**
 * The project folder a session works in, as the dial keys it, or null (a folder session, a session CodeWorks doesn't know), and the
 * folder it was launched in. The level follows the launch folder (launchFolder, as Waiting On You does), never where Claude
 * has cd'd to since: every hook event moves the session's cwd, so a `cd /tmp` would otherwise leave the project's level behind.
 */
export function projectOfSession(ctx: Ctx, sessionId: string): { project: string; cwd: string } | null {
  const v = ctx.sessions.get(sessionId);
  if (!v || v.host) return null;
  const dir = launchFolder(v) ?? v.cwd;
  if (!dir) return null;
  const project = journalProject(ctx, dir);
  return project ? { project, cwd: dir } : null;
}

/** The real path a file name leads to, also for a file that is not there yet: links on the way and a link in the place of the file itself (up to 8 hops, lstat and readlink) are followed. */
export function realTarget(abs: string): string | null {
  let cur = abs;
  for (let hop = 0; hop < 8; hop++) {
    let link: boolean;
    try { link = fs.lstatSync(cur).isSymbolicLink(); } catch { link = false; }
    if (link) {
      let to: string;
      try { to = fs.readlinkSync(cur); } catch { return cur; }
      cur = path.resolve(path.dirname(cur), to);
      continue;
    }
    try { return fs.realpathSync(cur); } catch {
      try { return path.join(fs.realpathSync(path.dirname(cur)), path.basename(cur)); } catch { return cur; }
    }
  }
  return null; // 9 links or more in a row: not followed to the end, and the callers treat the name as protected (fail closed)
}

/** The path relative to the project (with `/`), or null when it is outside. */
const LOOP = '\u0000too-many-links';
function relOf(project: string, cwd: string, p: string): string | null {
  const real = realTarget(path.resolve(cwd, p));
  if (real === null) return LOOP;
  const rel = path.relative(project, real);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

const pathOf = (tool: string, input: Record<string, unknown>): string => {
  const v = tool === 'NotebookEdit' ? input.notebook_path : input.file_path;
  return typeof v === 'string' ? v.slice(0, 2000) : '';
};

/** Where the session keeps its own step checklist: always allowed, so Off and Coach never stop it being kept. */
const isOwnFolder = (rel: string): boolean => rel === '.codeworks' || rel.startsWith('.codeworks/');

/**
 * The answer for one tool call. The shell command is judged here, by the shared reader (kit/changesFiles.mjs), not by what the
 * bridge part says about it: Off asks for every Bash call, and a command the reader cannot call read-only counts as changing.
 */
export function decide(ctx: Ctx, sessionId: string, tool: string, input: unknown): Decision {
  const at = projectOfSession(ctx, sessionId);
  if (!at) return { enforce: false, level: 'just-do-it', action: 'allow' };
  const r = resolveLevel(ctx, at.project);
  const enforce = r.level === 'coach' || r.level === 'off';
  const allow: Decision = { enforce, level: r.level, action: 'allow' };
  if (!enforce) return allow;
  const label = LEVEL_LABELS[r.level];
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const command = typeof i.command === 'string' ? i.command.slice(0, 8000) : undefined;
  const bashChanges = tool === 'Bash' && changesFiles('Bash', { command });
  if (r.level === 'off') {
    if (EDIT_TOOLS.has(tool)) {
      const p = pathOf(tool, i);
      const rel = p ? relOf(at.project, at.cwd, p) : null;
      if (rel !== null && isOwnFolder(rel)) return allow;
    }
    if (EDIT_TOOLS.has(tool) || bashChanges) {
      return { ...allow, action: 'deny', why: `The Learning level for this project is ${label}: this session may read and plan but edits nothing. Tell the student what you would change instead, or ask them to change the level in CodeWorks.` };
    }
    return allow;
  }
  // Coach
  if (EDIT_TOOLS.has(tool)) {
    const p = pathOf(tool, i);
    const rel = p ? relOf(at.project, at.cwd, p) : null;
    if (rel !== null && (rel === LOOP || isProtected(rel, r.files))) {
      return { ...allow, action: 'deny', why: `The Learning level for this project is ${label}: the student writes ${r.files.length ? 'these files' : 'the files in this project'} themselves. Do not edit ${rel === LOOP ? 'a file reached through a long chain of links' : rel}; ask a question or give a hint instead.` };
    }
  } else if (bashChanges && command !== undefined && commandNames(command, r.files)) {
    return { ...allow, action: 'deny', why: `The Learning level for this project is ${label}: this command changes a file the student is writing. Ask a question or give a hint instead.` };
  }
  return allow;
}
