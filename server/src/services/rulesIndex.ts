import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PORT } from '../config.js';
import { profile } from '../profile/index.js';
import { DEFAULT_PORT } from './hookInstaller.js';

/**
 * A rules index (profile().rulesIndex: a separate tool that keeps standing rules; the clean edition has none):
 * a new project's CLAUDE.md gets the index's short pointer block near its top, in place of copies of the main CLAUDE.md's
 * rules, and the index is refreshed in the background so the project is in it right away.
 *
 *  - The block is read from the index's own file each time a project is made, so it is always the current one, and copied
 *    exactly, line for line: the lines from `<!-- <marker>:start ... -->` to `<!-- <marker>:end -->`, both included. A file
 *    or marker that is missing never stops the project: it is made without the block, and the reason is said (pointerOf's
 *    `note`). A recipe or assignment that carries a copy of the block loses it first (withoutPointer), so there is one.
 *  - The refresh runs after the project is made, never awaited, at most REFRESH_MS, and its outcome only goes to the log:
 *    it can't hold up or fail a project.
 *  - Nothing made to be thrown away reaches the real index: under the test runner the index is the one a test gave
 *    (setRulesIndexForTests), else none; a test copy (a data folder or port of its own) has none; and a project the e2e
 *    run makes (lib/testRuns.ts isTestRun) gets the block but never starts the refresh.
 */

export interface RulesIndex { pointerFile: string; marker: string; refresh: string[] }

/** The longest a refresh may run before it is stopped. */
export const REFRESH_MS = 120_000;
/** The biggest index file the block is read from. */
const MAX_FILE = 256 * 1024;

let forTests: RulesIndex | null = null;
/** Tests only: the index new projects point to, with a made-up file and a stand-in refresh (null: none). */
export function setRulesIndexForTests(r: RulesIndex | null): void {
  if (!process.env.VITEST) throw new Error('setRulesIndexForTests is for tests only');
  forTests = r;
}

/**
 * The index a server uses: its edition's, but none on a test copy (a data folder of its own, or another port than the
 * real one), whose projects are thrown away, as a copy never writes Claude Code's settings either (index.ts).
 */
export function indexForServer(o: { ownDataDir: boolean; port: number; edition: RulesIndex | null }): RulesIndex | null {
  return o.ownDataDir || o.port !== DEFAULT_PORT ? null : o.edition;
}

/**
 * The index this server points new projects to, or null (none in this edition, a test copy, or a test that gave none).
 * `env` and `port` are this server's own; a test passes its own to check how a test copy is told apart.
 */
export function rulesIndex(env: NodeJS.ProcessEnv = process.env, port: number = PORT): RulesIndex | null {
  if (env.VITEST) return forTests;
  return indexForServer({ ownDataDir: !!env.CODEWORKS_DATA_DIR, port, edition: profile().rulesIndex });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const startRe = (marker: string) => new RegExp(`^<!-- ${escapeRe(marker)}:start\\b.*-->\\s*$`);
const endRe = (marker: string) => new RegExp(`^<!-- ${escapeRe(marker)}:end\\b.*-->\\s*$`);

/**
 * The block in a file's text: the start marker's line to the end marker's line, exactly as written (trailing spaces
 * kept), with plain line breaks like the rest of the new CLAUDE.md; null when either marker is missing.
 */
export function pointerBlockOf(text: string, marker: string): string | null {
  const lines = text.split(/\r?\n/);
  const s = lines.findIndex((l) => startRe(marker).test(l));
  if (s < 0) return null;
  const e = lines.findIndex((l, i) => i > s && endRe(marker).test(l));
  if (e < 0) return null;
  return lines.slice(s, e + 1).join('\n');
}

/**
 * `md` without the index's pointer blocks (each from a start marker's line to its end line, and the blank lines after it).
 * A recipe or an assignment saved from a project that has the block carries a copy, and its comments are taken out before
 * it is used, which would leave the block's text without its markers under the fresh block createProject adds. Only the
 * index's own marker counts, and only on a server with an index; without one (the clean edition, a test copy) nothing is
 * taken out. With an index the copy goes even when the index's file can't be read just then: the project then gets no
 * block, and New project says why (pointerOf's note), rather than a copy without markers the index can't keep current. A
 * start line with no end line before the next start line is left as it is, with what follows it.
 */
export function withoutPointer(md: string, marker: string | undefined = rulesIndex()?.marker): string {
  if (!marker) return md;
  const start = startRe(marker);
  const end = endRe(marker);
  const lines = md.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let e = -1;
    if (start.test(lines[i])) {
      for (let j = i + 1; j < lines.length && e < 0; j++) {
        if (end.test(lines[j])) e = j;
        else if (start.test(lines[j])) break;
      }
    }
    if (e < 0) { out.push(lines[i]); continue; }
    i = e;
    while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
  }
  return out.join('\n');
}

/** The block a new project gets now, or why it gets none (`note`, plain words); null when there is no index at all. */
export function pointerOf(index: RulesIndex | null = rulesIndex()): { block: string } | { note: string } | null {
  if (!index) return null;
  let text: string;
  try {
    const st = fs.statSync(index.pointerFile);
    if (!st.isFile()) return { note: 'The rules pointer block was not added: its file is not a plain file.' };
    if (st.size > MAX_FILE) return { note: 'The rules pointer block was not added: its file is too big to read.' };
    text = fs.readFileSync(index.pointerFile, 'utf8');
  } catch (e) {
    return { note: `The rules pointer block was not added: its file can't be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).` };
  }
  const block = pointerBlockOf(text, index.marker);
  return block ? { block } : { note: 'The rules pointer block was not added: its file has no start and end markers.' };
}

/** A CLAUDE.md with the block after its "# " title line (at the top when it has none). */
export function withPointer(md: string, block: string): string {
  const nl = md.indexOf('\n');
  const first = nl < 0 ? md : md.slice(0, nl);
  if (!first.startsWith('# ')) return `${block}\n\n${md}`;
  const rest = (nl < 0 ? '' : md.slice(nl + 1)).replace(/^\n+/, '');
  return `${first}\n\n${block}\n${rest ? `\n${rest}` : ''}`;
}

export type RefreshRunner = (file: string, args: string[], o: { timeout: number; cwd: string }, done: (err: Error | null, stdout: string, stderr: string) => void) => void;
const realRunner: RefreshRunner = (file, args, o, done) => {
  const child = execFile(file, args, { ...o, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => done(err, String(stdout), String(stderr)));
  child.unref();
};
let runner: RefreshRunner = realRunner;
/** Tests only: what runs the refresh (null: back to the real one, which the test runner never reaches anyway). */
export function setRefreshRunnerForTests(r: RefreshRunner | null): void {
  if (!process.env.VITEST) throw new Error('setRefreshRunnerForTests is for tests only');
  runner = r ?? realRunner;
}

/**
 * Starts the index's refresh in the background (this server's node, at most REFRESH_MS) and returns at once; true when one
 * was started. Never throws; what came of it goes to the log only. `why` names the project, for that log line.
 */
export function refreshIndexSoon(why: string, index: RulesIndex | null = rulesIndex(), log: (line: string) => void = (l) => console.warn(l)): boolean {
  if (!index || !index.refresh.length) return false;
  try {
    runner(process.execPath, index.refresh, { timeout: REFRESH_MS, cwd: path.dirname(index.refresh[0]) }, (err, stdout, stderr) => {
      const said = (err ? stderr || err.message : stdout).replace(/\s+/g, ' ').trim().slice(0, 300);
      log(`Rules index refresh after ${why}: ${err ? `failed (${said || 'no reason given'})` : `done${said ? ` (${said})` : ''}`}`);
    });
    return true;
  } catch (e) {
    log(`Rules index refresh after ${why}: could not start (${(e as Error).message})`);
    return false;
  }
}
