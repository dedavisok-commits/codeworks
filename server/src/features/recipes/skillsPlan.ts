import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeTree } from '../../lib/safeTree.js';
import { SAFE_GIT } from '../../services/projects.js';
import { fileWhy, isAfterKind, kindOf } from './fileRules.js';

const run = promisify(execFile);

/**
 * The skills, commands, agents and Plan files a recipe brings, written into the new project after it exists, and committed
 * (a second commit). A new project's tree never writes under `.claude/` or `.codeworks/` (lib/safeTree.ts projectTreeProblem:
 * settings, hooks, MCP servers and private instructions live there), so only this narrow set comes, and only after the one
 * check (fileRules.ts fileWhy) passes for every file again here. Returns the commit id, or throws.
 */
export async function writeSkillsPlan(dir: string, files: Record<string, string>): Promise<string | null> {
  const names = Object.keys(files);
  if (!names.length) return null;
  for (const n of names) {
    if (!isAfterKind(kindOf(n))) throw new Error(`${n} is not a file a recipe writes after the project is made`);
    const why = fileWhy(n, files[n]);
    if (why) throw new Error(`${n}: ${why}`);
  }
  writeTree(dir, files);
  // No program of the project's own git config runs (SAFE_GIT: fsmonitor, hooks, pager, attributes), no signing, no prompts, a time limit.
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  const o = { cwd: dir, env, timeout: 15_000 };
  await run('git', [...SAFE_GIT, 'add', '-f', '--', ...names], o);
  await run('git', [...SAFE_GIT, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'Recipe: skills, commands, agents and Plan files'], o);
  return (await run('git', [...SAFE_GIT, 'rev-parse', '--short', 'HEAD'], o)).stdout.trim();
}
