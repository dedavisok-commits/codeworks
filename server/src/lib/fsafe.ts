import fs from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

function inside(root: string, p: string): boolean {
  return p === root || p.startsWith(root + path.sep);
}

/**
 * Resolve `rel` (relative to `root`, or absolute) to a real path that must stay inside `root`.
 * Symlinks are followed (realpath of the nearest existing ancestor), so a link pointing outside is rejected.
 * Nonexistent leaf paths are allowed (new files, deleted files); their existing ancestor is still checked.
 */
export function resolveInside(root: string, rel: string): string {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new HttpError(400, 'Bad path');
  const lexical = path.resolve(root, rel);
  if (!inside(root, lexical)) throw new HttpError(403, 'Path is outside the project');
  let existing = lexical;
  const tail: string[] = [];
  for (;;) {
    try { existing = fs.realpathSync(existing); break; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw new HttpError(400, 'Cannot resolve path');
      const parent = path.dirname(existing);
      if (parent === existing) throw new HttpError(404, 'Not found');
      tail.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const real = path.join(existing, ...tail);
  if (!inside(root, real)) throw new HttpError(403, 'Path is outside the project');
  return real;
}

/** True when any segment of the project-relative path is `.git`. */
export function touchesGitDir(root: string, real: string): boolean {
  return path.relative(root, real).split(path.sep).includes('.git');
}

const LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', md: 'markdown', markdown: 'markdown', php: 'php', py: 'python', css: 'css', scss: 'scss', less: 'less',
  html: 'html', htm: 'html', xml: 'xml', svg: 'xml', sql: 'sql', sh: 'shell', bash: 'shell', zsh: 'shell', yml: 'yaml', yaml: 'yaml',
  toml: 'ini', ini: 'ini', conf: 'ini', go: 'go', rs: 'rust', java: 'java', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp',
  rb: 'ruby', lua: 'lua', vue: 'html', svelte: 'html', txt: 'plaintext', log: 'plaintext', excalidraw: 'json',
};

export function languageFor(file: string): string {
  const base = path.basename(file).toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  return LANG[base.split('.').pop() ?? ''] ?? 'plaintext';
}

export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}
