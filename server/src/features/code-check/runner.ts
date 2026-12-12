import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { KeyedRuns, runCommand, type RunResult, type RunSpec } from '../../lib/commandRunner.js';
import { errorInbox } from '../../services/errorInbox.js';
import { fileInScope, recordCapped, SOURCE } from '../security-lane/routes.js';
import { RULES_YAML, RULE_IDS, RULE_INFO } from './rules.js';
import { MAX_DEPTH, MAX_FILE_BYTES, MAX_FILES, shellQuote, walkProject } from './files.js';
import { codeCheckStore, type CheckSummary } from './store.js';

/**
 * Free-licence code check: runs Opengrep (LGPL-2.1, a Semgrep fork) with CodeWorks' own rules on one project and
 * files what matches in the Error inbox under Security (the Security lane's source; no second source or filter).
 *
 * How it is run: through lib/commandRunner.ts, with bubblewrap required (no sandbox, no run), no network, the project folder
 * read-only, a scrubbed environment, a time limit and a cap on output. The program is the one the install step puts in
 * /usr/local/bin (the step is pinned; none is downloaded here, ever). Nothing it prints reaches a session: this module turns
 * its JSON into rows of our own words (RULE_INFO), the file and the line, and drops the rest.
 *
 * "Not checked" is never "clean": a missing program, a sandbox that could not start, a time-out, output that could not be
 * read, or a scan that skipped files says so, in words that don't read as a pass.
 */

export const OPENGREP_PATH = '/usr/local/bin/opengrep';
export const TIMEOUT_MS = 180_000;
export const MAX_ROWS_PER_RUN = 50;
/** Opengrep's JSON for the biggest project the walk allows, with room (anything cut short is not trusted). */
export const OUTPUT_BYTES = 8 * 1024 * 1024;
export const SAMPLE_MARK = '(code check, rule ';

export const opengrepInstalled = (p: string = OPENGREP_PATH): boolean => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * The command line. The files are named one by one (each `./`-prefixed so none reads as an option), quoted for bash.
 * Opengrep's size limit is the walk's own (MAX_FILE_BYTES): a smaller one would skip a file the walk handed on without
 * listing it as an error, and the scan would count it as read and mark its old findings fixed.
 */
export function buildCommand(rulesFile: string, files: string[], bin: string = OPENGREP_PATH): string {
  const args = ['scan', '--config', rulesFile, '--json', '--quiet', '--metrics=off', '--disable-version-check', '--no-git-ignore', '--timeout', '10', '--max-target-bytes', String(MAX_FILE_BYTES), ...files.map((f) => `./${f}`)];
  // stderr is dropped inside the run so nothing but the JSON reaches the parser (a warning line would make it unreadable).
  return `${[bin, ...args].map(shellQuote).join(' ')} 2>/dev/null`;
}

interface Raw { results?: unknown; errors?: unknown }
export interface Match { id: string; file: string; line: number }

/** Reads Opengrep's JSON: the matches of our own rules, and how many entries it listed as errors. Null when it isn't the JSON we expect. */
export function parseOutput(text: string): { matches: Match[]; errors: number } | null {
  let j: Raw;
  try { j = JSON.parse(text) as Raw; } catch { return null; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.results)) return null;
  const matches: Match[] = [];
  for (const r of j.results as unknown[]) {
    const o = (r && typeof r === 'object' ? r : {}) as { check_id?: unknown; path?: unknown; start?: { line?: unknown } };
    // The id may come with a path prefix (the rules file's folder); our ids are the last dotted part.
    const id = typeof o.check_id === 'string' ? o.check_id.split('.').pop() ?? '' : '';
    const line = o.start?.line;
    if (!RULE_IDS.includes(id) || typeof o.path !== 'string' || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) continue;
    matches.push({ id, file: o.path, line });
  }
  return { matches, errors: Array.isArray(j.errors) ? j.errors.length : 0 };
}

export interface CheckDeps {
  run?: (spec: RunSpec, opts?: { signal?: AbortSignal }) => Promise<RunResult>;
  installed?: () => boolean;
  bin?: string;
}

const notChecked = (reason: string, now: number): CheckSummary => ({ state: 'not-checked', at: now, rules: RULE_IDS.length, files: 0, findings: 0, more: 0, reason });

/** One scan of one project (its real path) and what it files. Never throws. */
export async function checkProject(ctx: Ctx, root: string, name: string, deps: CheckDeps = {}, signal?: AbortSignal): Promise<CheckSummary> {
  const now = Date.now();
  const store = codeCheckStore(ctx);
  // Stamped when the scan ends, not when it began: a press that joined this scan midway sees its result as newer than the press.
  const save = (s: CheckSummary) => { const done = { ...s, at: Date.now() }; store.put(root, done); return done; };
  if (!(deps.installed ?? opengrepInstalled)()) return save(notChecked('Opengrep is not installed on this server, so nothing was checked.', now));
  const walk = await walkProject(root, signal);
  if (signal?.aborted) return save(notChecked('The scan was stopped, so nothing was checked.', now));
  if (!walk.files.length) return save(notChecked('No files of a kind these rules cover (PHP, JavaScript, TypeScript, Python) were found, so nothing was checked.', now));
  let dir = '';
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwcc-'));
    const rulesFile = path.join(dir, 'rules.yaml');
    fs.writeFileSync(rulesFile, RULES_YAML, { mode: 0o644 });
    const spec: RunSpec = { command: buildCommand(rulesFile, walk.files, deps.bin), cwd: root, timeoutMs: TIMEOUT_MS, maxOutputBytes: OUTPUT_BYTES, sandbox: 'require', writable: false, readOnly: [dir] };
    const r = await (deps.run ?? runCommand)(spec, { signal });
    // Stopped (the feature turned off, CodeWorks stopping): nothing is filed, whatever the run printed.
    if (signal?.aborted) return save(notChecked('The scan was stopped, so nothing was checked.', now));
    if (r.spawnError) return save(notChecked(`The scan could not start (${r.spawnError.replace(/\s+/g, ' ').slice(0, 200)}), so nothing was checked.`, now));
    if (r.timedOut) return save(notChecked(`The scan took longer than ${TIMEOUT_MS / 1000} seconds and was stopped, so nothing was checked.`, now));
    if (r.cancelled) return save(notChecked('The scan was stopped, so nothing was checked.', now));
    if (!r.ok) return save(notChecked(`Opengrep ended with an error (exit code ${r.exitCode ?? 'none'}), so nothing was checked.`, now));
    if (r.truncated) return save(notChecked("Opengrep's answer was too long to read in full, so nothing was checked.", now));
    const parsed = parseOutput(r.output);
    if (!parsed) return save(notChecked("Opengrep's answer could not be read, so nothing was checked.", now));
    return save(file(ctx, root, name, walk.files, parsed, walk.cut, walk.deep, now));
  } catch (e) {
    return save(notChecked(`The scan could not be run (${(e as Error).message.replace(/\s+/g, ' ').slice(0, 160)}), so nothing was checked.`, now));
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left in the temp folder */ } }
  }
}

/** Turns the matches into Error inbox rows (capped), and marks rows the scan no longer finds as fixed. */
function file(ctx: Ctx, root: string, name: string, scanned: string[], p: { matches: Match[]; errors: number }, cut: boolean, deep: boolean, now: number): CheckSummary {
  const info = new Map(RULE_INFO.map((i) => [i.id, i]));
  const seen = new Set<string>();
  const rows: Array<{ source: typeof SOURCE; project: string; level: string; message: string; file: string; line: number; sample: string }> = [];
  let outside = 0;
  for (const m of p.matches) {
    const where = fileInScope({ path: root }, m.file.replace(/^\.\//, ''));
    if (!where.ok) { outside++; continue; }
    const key = `${m.id}|${where.file}|${m.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const i = info.get(m.id)!;
    rows.push({ source: SOURCE, project: name, level: 'warning', message: `${i.title}. ${i.why}`, file: where.file, line: m.line, sample: `Free-licence code check ${SAMPLE_MARK}${m.id})` });
  }
  const keep = rows.slice(0, MAX_ROWS_PER_RUN);
  const rec = recordCapped(ctx, name, keep);
  const complete = p.errors === 0 && !cut && !deep && outside === 0;
  let fixed = 0;
  if (complete) {
    // A finding in a file this scan read, that it no longer makes, is fixed. Rows beyond this run's cap are not judged.
    const still = new Set(rows.map((r) => `${r.file}|${r.line}|${r.message}`));
    const inScan = new Set(scanned.map((f) => path.join(root, f)));
    const inbox = errorInbox(ctx);
    const old = ctx.db.prepare("SELECT id, file, line, message FROM errors WHERE source = ? AND status = 'open' AND project = ? AND samples LIKE ?").all(SOURCE, name, `%${SAMPLE_MARK}%`) as Array<{ id: number; file: string | null; line: number | null; message: string }>;
    for (const o of old) if (o.file && inScan.has(o.file) && !still.has(`${o.file}|${o.line}|${o.message}`) && inbox.setStatus(o.id, 'fixed')) fixed++;
  }
  const more = rows.length - keep.length + rec.notRecorded;
  const why = complete ? '' : [
    p.errors ? `Opengrep listed ${p.errors} error${p.errors === 1 ? '' : 's'} (a rule or a file it could not read), so some code may not have been checked.` : '',
    cut ? `The project has more files than one scan reads (${scanned.length} were, up to ${MAX_FILES} files or a command line of about 100 KB), so the rest were not checked.` : '',
    deep ? `Some folders are more than ${MAX_DEPTH} folders deep, and the files in them were not checked.` : '',
    outside ? `${outside} match${outside === 1 ? ' was' : 'es were'} in files outside the project and were dropped.` : '',
  ].filter(Boolean).join(' ');
  return { state: complete ? 'complete' : 'partial', at: now, rules: RULE_IDS.length, files: scanned.length, findings: rec.recorded, more, fixed, reason: why };
}

/** One scan at a time on the whole server (it is a program reading a project): a second press for the same project joins it, one for another waits. */
export const runs = new KeyedRuns<CheckSummary>();
export const SCAN_KEY = 'scan';
/** Which project the scan going now is for (its real path and name). */
export let scanning: { path: string; name: string } | null = null;
export function startScan(ctx: Ctx, root: string, name: string): { joined: boolean } | { busy: string } {
  if (scanning && scanning.path !== root && runs.current(SCAN_KEY)) return { busy: scanning.name };
  if (!runs.current(SCAN_KEY)) scanning = { path: root, name }; // before the run's first tick, so a second press already sees it
  const { joined } = runs.start(SCAN_KEY, async (signal) => {
    try { return await checkProject(ctx, root, name, {}, signal); } finally { scanning = null; }
  });
  return { joined };
}
