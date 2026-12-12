import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DoneSpec } from './doneFile.js';

/**
 * What an approval covers. Approving "npm test" approves a command line, but what it does is decided by files
 * in the project that a session can change: the package.json scripts, a Makefile, the script the command names, the test
 * runner's config. So an approval also pins a digest of those files, and the gate stops running (and asks again) when
 * one changes. The list, in the order the Done tab shows it:
 *
 *  - package.json: only the sections that decide what runs: scripts, config, jest, eslintConfig, mocha, babel, ava, nyc, c8
 *    and vitest; composer.json: its "scripts" section. Adding a dependency doesn't ask again.
 *  - In the project's top folder, whole: Makefile, makefile, GNUmakefile (and the files they `include`), justfile, Justfile,
 *    Taskfile.yml/.yaml, Rakefile, noxfile.py, tox.ini, pytest.ini, pyproject.toml, setup.cfg, conftest.py, .npmrc,
 *    .yarnrc, .yarnrc.yml, .pnpmfile.cjs, pnpm-workspace.yaml, bunfig.toml, phpunit.xml(.dist), pom.xml, build.gradle(.kts),
 *    Cargo.toml, .babelrc*, and the test runners' config files (vitest, vite, jest, mocha, playwright, babel, eslint:
 *    `<name>.config.js|mjs|cjs|ts|mts|cts|json`, `vitest.workspace.*`, `.mocharc.*`, `.eslintrc*`).
 *  - Every file the commands name: a word of the test or lint command that is a plain file inside the project (so
 *    `./run-tests.sh` and `node test/run.js` count). One level: a script that runs another script is covered by the
 *    first only.
 *
 * A file is pinned by its whole content, read through one opened descriptor, whether it is hard-linked or large. One over
 * MAX_PIN_BYTES is not read: it counts as changed every time (depChanges), so the gate never runs on a file it could not pin.
 *
 * Not covered, on purpose: the code being tested and the tests themselves (they are the work), and what the tools install
 * or download. The sandbox (lib/commandRunner.ts) is what limits what a run can reach.
 */

export const MAX_DEP_FILES = 60;
/** The digest's extra entry when the cap cut files out: its presence is shown to the person, and appearing or going counts as a change. */
export const CAP_KEY = '(more files than the cap, so some are not covered)';
export const MAX_DEP_BYTES = 256 * 1024;
/** The largest file pinned by its content; a bigger one keeps the gate from running (TOO_BIG). */
export const MAX_PIN_BYTES = 64 * 1024 * 1024;
const TOO_BIG = 'too-big:';

const TOP_FILES = new Set([
  'Makefile', 'makefile', 'GNUmakefile', 'justfile', 'Justfile', 'Taskfile.yml', 'Taskfile.yaml', 'Rakefile', 'noxfile.py', 'tox.ini', 'pytest.ini',
  'pyproject.toml', 'setup.cfg', 'conftest.py', '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', 'pnpm-workspace.yaml', 'bunfig.toml', 'phpunit.xml',
  'phpunit.xml.dist', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Cargo.toml',
]);
const CONFIG = /^((vitest|vite|jest|mocha|playwright|babel|eslint)\.config\.(js|mjs|cjs|ts|mts|cts|json)|vitest\.(workspace|projects)\.(js|mjs|cjs|ts|mts|cts|json)|\.mocharc(\..+)?|\.eslintrc(\..+)?|\.babelrc(\..+)?)$/;
const PACKAGE_KEYS = ['scripts', 'config', 'jest', 'eslintConfig', 'mocha', 'babel', 'ava', 'nyc', 'c8', 'vitest'] as const;
const MAKEFILES = new Set(['Makefile', 'makefile', 'GNUmakefile']);
const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');

/** Path in the digest → hash. A path in the form "package.json (scripts)" names a part of a file. */
export type Digest = Record<string, string>;

/**
 * A file's content, followed to its real path and opened once without following links further: a hard link counts like any file.
 * Gives the bytes when they are at most `max`, else the sha256 of the whole file read in pieces (up to MAX_PIN_BYTES), or TOO_BIG
 * with the size, or 'unreadable'.
 */
function contentOf(file: string, max: number): { buf: Buffer } | { pin: string } {
  let fd = -1;
  try {
    fd = fs.openSync(fs.realpathSync(file), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { pin: 'unreadable' };
    if (st.size > MAX_PIN_BYTES) return { pin: `${TOO_BIG}${st.size}` };
    const h = crypto.createHash('sha256');
    const parts: Buffer[] = [];
    const chunk = Buffer.alloc(1024 * 1024);
    let total = 0;
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (!n) break;
      total += n;
      if (total > MAX_PIN_BYTES) return { pin: `${TOO_BIG}${total}` };
      h.update(chunk.subarray(0, n));
      if (total <= max) parts.push(Buffer.from(chunk.subarray(0, n)));
    }
    return total <= max ? { buf: Buffer.concat(parts) } : { pin: h.digest('hex') };
  } catch { return { pin: 'unreadable' }; } finally { if (fd >= 0) { try { fs.closeSync(fd); } catch { /* closed */ } } }
}

/** A file's entry in the digest: the sha256 of its content, TOO_BIG, or 'unreadable'. */
const pinOf = (file: string): string => { const c = contentOf(file, 0); return 'buf' in c ? sha(c.buf) : c.pin; };

/** The digest entry for the sections of package.json or composer.json that decide what runs; null when there is no such file. */
function scriptsOf(project: string, name: 'package.json' | 'composer.json'): string | null {
  const file = path.join(project, name);
  try { fs.lstatSync(file); } catch { return null; }
  const c = contentOf(file, MAX_DEP_BYTES);
  if (!('buf' in c)) return c.pin; // too big to read as JSON, or unreadable: the whole file stands for it
  try {
    const j = JSON.parse(c.buf.toString('utf8')) as Record<string, unknown>;
    return sha(JSON.stringify(Object.fromEntries((name === 'package.json' ? PACKAGE_KEYS : (['scripts'] as const)).map((k) => [k, j[k] ?? null]))));
  } catch { return sha(sha(c.buf)); /* unreadable JSON: the whole file stands for it */ }
}

/** The files the commands name: a word that is a plain file inside the project (a link must resolve inside it too). */
export function namedFiles(project: string, spec: Pick<DoneSpec, 'test' | 'lint'>): string[] {
  const root = fs.realpathSync(project);
  const out = new Set<string>();
  for (const cmd of [spec.test, spec.lint]) {
    for (const raw of (cmd ?? '').split(/[\s;&|()<>"'`=]+/)) {
      const w = raw.replace(/^\.\//, '');
      if (!w || w.startsWith('-') || w.startsWith('/') || w.includes('..') || w.split('/').includes('node_modules') || w.split('/').includes('.git')) continue;
      try {
        const full = path.join(root, w);
        const st = fs.lstatSync(full);
        if (!st.isFile() && !st.isSymbolicLink()) continue;
        const real = fs.realpathSync(full);
        if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) continue;
        out.add(w);
      } catch { /* not a file here */ }
    }
  }
  return [...out].sort();
}

/** Files a Makefile includes (`include a b`, `-include c`, `sinclude d`): plain files inside the project, relative to it. */
export function makefileIncludes(project: string, makefile: string): string[] {
  const c = contentOf(path.join(project, makefile), MAX_DEP_BYTES);
  if (!('buf' in c)) return [];
  const buf = c.buf;
  const root = fs.realpathSync(project);
  const out: string[] = [];
  for (const line of buf.toString('utf8').split('\n')) {
    const m = /^\s*(?:-include|sinclude|include)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    for (const w of m[1].split(/\s+/)) {
      if (!w || w.startsWith('/') || w.includes('..') || w.includes('$') || w.includes('*')) continue;
      try { const real = fs.realpathSync(path.join(root, w)); if (real.startsWith(root + path.sep) && fs.statSync(real).isFile()) out.push(w); } catch { /* not here */ }
    }
  }
  return out;
}

/** The digest of everything an approval of these commands covers. */
export function dependencyDigest(project: string, spec: Pick<DoneSpec, 'test' | 'lint'>): Digest {
  const d: Digest = {};
  for (const name of ['package.json', 'composer.json'] as const) {
    const s = scriptsOf(project, name);
    if (s !== null) d[`${name} (scripts)`] = s;
  }
  let top: string[] = [];
  try { top = fs.readdirSync(project).filter((n) => TOP_FILES.has(n) || CONFIG.test(n)).sort(); } catch { /* unreadable folder */ }
  const wanted = [...new Set([...top, ...top.filter((n) => MAKEFILES.has(n)).flatMap((n) => makefileIncludes(project, n)), ...namedFiles(project, spec)])];
  for (const n of wanted) {
    if (Object.keys(d).length >= MAX_DEP_FILES) { d[CAP_KEY] = 'cut'; break; }
    if (n in d) continue;
    d[n] = pinOf(path.join(project, n));
  }
  return d;
}

/** Plain-words differences between the approved digest and the current one; empty when nothing changed. */
export function depChanges(approved: Digest | undefined, now: Digest): string[] {
  const was = approved ?? {};
  const out: string[] = [];
  for (const k of Object.keys(now).sort()) {
    if (now[k].startsWith(TOO_BIG)) out.push(`${k} is too big to pin (over ${MAX_PIN_BYTES / 1024 / 1024} MB), so the gate does not run while it is`);
    else if (!(k in was)) out.push(`${k} is new since you approved`);
    else if (was[k] !== now[k]) out.push(`${k} changed since you approved`);
  }
  for (const k of Object.keys(was).sort()) if (!(k in now)) out.push(`${k} is gone since you approved`);
  return out;
}

/** The covered files too big to pin (their entry is TOO_BIG): the gate can never run commands that depend on them. */
export function tooBigFiles(d: Digest): string[] {
  return Object.keys(d).filter((k) => d[k].startsWith(TOO_BIG)).sort();
}
