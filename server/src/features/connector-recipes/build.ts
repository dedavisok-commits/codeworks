import path from 'node:path';
import type { Recipe, RecipeSecret } from './recipes.js';

/**
 * Turns a recipe and the person's blanks into the Add connector form's fields. Nothing is written here and nothing is run:
 * the form's own Preview shows the exact command, and only Apply (the existing route) writes anything. The result holds no
 * secret: the secret rows come back as names with empty values, for the person to fill in.
 */
export interface BuiltRecipe {
  name: string;
  scope: 'user' | 'local' | 'project';
  type: 'stdio' | 'http';
  commandLine: string;
  url: string;
  project: string;
  secretRows: Array<RecipeSecret>;
}

export class RecipeError extends Error { constructor(message: string, readonly statusCode = 400) { super(message); } }

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Quote one argument the way the form's command box reads it (the form's splitArgs: single quotes, no escapes inside). */
function quoteArg(a: string): string {
  if (a !== '' && /^[A-Za-z0-9_@%+=:,./-]+$/.test(a)) return a;
  if (a.includes("'")) throw new RecipeError('A recipe argument holds a quote mark.', 500);
  return `'${a}'`;
}

export function buildRecipe(r: Recipe, input: unknown, projects: string[]): BuiltRecipe {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const scope = b.scope === undefined ? 'user' : b.scope;
  if (scope !== 'user' && scope !== 'local' && scope !== 'project') throw new RecipeError('scope must be user, local or project');
  let project = '';
  if (scope !== 'user') {
    project = typeof b.project === 'string' ? path.resolve(b.project) : '';
    if (!project || !projects.includes(project)) throw new RecipeError(`${scope} scope needs one of the project folders.`);
  }
  // A key never goes into a file inside a project (.mcp.json is shared with everyone who uses the repo).
  if (scope === 'project' && r.secrets.length) {
    throw new RecipeError(`${r.title} needs a key, and a key is never written into a project's file. Pick "all projects" or "one project, only for you": those keep it in Claude's own owner-only file.`);
  }
  const name = b.name === undefined || b.name === '' ? r.name : b.name;
  if (typeof name !== 'string' || !NAME.test(name)) throw new RecipeError('name: start with a letter or digit; then letters, digits, dot, dash or underscore (up to 64).');

  const given = (b.blanks && typeof b.blanks === 'object' ? b.blanks : {}) as Record<string, unknown>;
  const values: Record<string, string> = {};
  for (const bl of r.blanks) {
    const v = given[bl.id];
    if (typeof v !== 'string' || !new RegExp(`^(?:${bl.pattern})$`).test(v)) throw new RecipeError(`${bl.label}: letters and digits, with dash or underscore inside (for example ${bl.example}).`);
    values[bl.id] = v;
  }
  const fill = (s: string) => s.replace(/\{([a-z]+)\}/g, (_, id: string) => {
    if (!(id in values)) throw new RecipeError(`Recipe ${r.id} names a blank (${id}) it does not define.`, 500);
    return values[id];
  });
  return {
    name, scope, type: r.type, project,
    commandLine: r.type === 'stdio' ? [r.command ?? '', ...(r.args ?? []).map(fill)].map(quoteArg).join(' ') : '',
    url: r.type === 'http' ? fill(r.url ?? '') : '',
    secretRows: r.secrets,
  };
}
