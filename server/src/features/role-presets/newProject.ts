import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import { writeFeatureSettings } from '../loader.js';
import type { FeatureHandle, NewProjectInput, NewProjectPiece } from '../types.js';
import type { RolePresetSettings } from './state.js';
import { STARTER_FILES, STARTER_NOTE, STARTER_PROMPT } from './starter.js';

/** What the starter needs from the server: Python 3, which Ubuntu has by default (the optional LAMP pieces are not needed). */
const PYTHONS = ['/usr/bin/python3', '/usr/local/bin/python3', '/bin/python3'];
let pythonPaths = PYTHONS;
/** Tests: look for python3 only at these places (null puts the real ones back). */
export function setPythonPathsForTests(p: string[] | null): void { pythonPaths = p ?? PYTHONS; }
export const pythonThere = (): boolean => pythonPaths.some((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });

/**
 * The New project dialog's "Guided first project" row sends `{ first: true }`: the starter page with its bug, a note in the
 * CLAUDE.md, and a first message that asks one multiple-choice question. Plain files only (nothing under .claude, .codeworks,
 * .mcp.json or CLAUDE.local.md: the tree refuses those). Refuses, before anything is made, on a server with no Python 3.
 */
export function newProjectFirst(input: NewProjectInput, _ctx: Ctx, f: FeatureHandle<RolePresetSettings>): NewProjectPiece | null {
  const v = input.value;
  if (!v || typeof v !== 'object' || Array.isArray(v) || (v as { first?: unknown }).first !== true) throw new Error('pick the guided first project, or nothing');
  if (!pythonThere()) throw new Error("this server has no Python 3, which the starter page's preview needs (python3 -m http.server)");
  return {
    tree: { ...STARTER_FILES },
    notes: STARTER_NOTE,
    prompt: STARTER_PROMPT,
    commitMessage: 'New project: the guided first page',
    after: () => { try { writeFeatureSettings('role-presets', { ...f.settings(), firstProject: true }); } catch { /* the project is made either way */ } },
  };
}
