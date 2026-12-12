import type { Ctx } from '../../ctx.js';
import { httpFetcher, lookup, type Fetcher } from '../package-check/lookup.js';
import { privateScopes } from '../package-check/check.js';
import { readFileInside } from '../../lib/safeFs.js';
import { scanProject, MAX_ROWS } from './scan.js';
import { clean, stepOf } from './semver.js';
import { erasedMark, rowKey, updateProject, type Row, type Unchecked } from './store.js';

/**
 * The check: for one project, which declared packages have a newer plain release. Reads package.json / composer.json
 * and their lock files, then asks the public registry for each NAME (features/package-check/lookup.ts: names only, a time limit,
 * a size limit, never a package tool run in the project, so no project script or plugin can run and no .npmrc is read for its
 * contents). A package that could not be looked up is listed as "could not check" with the reason, never as up to date.
 * One check per project at a time; the whole check has a deadline.
 */
export const CHECK_DEADLINE_MS = 90_000;
const running = new Map<string, Promise<void>>();

const stable = (v: string | null): string | null => (v ? clean(v) : null);

/** npm scopes (and '*') the project's .yarnrc.yml sends to another registry, read like privateScopes reads .npmrc. */
export function yarnScopes(project: string): Set<string> {
  const out = new Set<string>();
  const buf = readFileInside(project, '.yarnrc.yml', 64 * 1024);
  if (!buf) return out;
  const publicHost = (v: string) => /registry\.(npmjs|yarnpkg)\.(org|com)/.test(v);
  let inScopes = false;
  let scope = '';
  for (const raw of buf.toString('utf8').split('\n').slice(0, 2000)) {
    if (/^\s*(#|$)/.test(raw)) continue;
    const indent = /^ */.exec(raw)![0].length;
    const m = /^\s*['"]?([A-Za-z0-9@._~-]{1,100})['"]?\s*:\s*(.*)$/.exec(raw);
    if (!m) continue;
    const [, key, val] = m;
    if (indent === 0) { inScopes = key === 'npmScopes'; scope = ''; if (key === 'npmRegistryServer' && !publicHost(val)) out.add('*'); continue; }
    if (inScopes && indent === 2) scope = key.startsWith('@') ? key : `@${key}`;
    else if (inScopes && scope && key === 'npmRegistryServer' && !publicHost(val)) out.add(scope.toLowerCase());
  }
  return out;
}

export async function checkProject(ctx: Ctx, project: string, o: { get?: Fetcher; now?: number; watch?: boolean } = {}): Promise<void> {
  // Watched at once, also when this joins a check that is already running.
  if (o.watch) updateProject(ctx, project, (st) => { st.watched = true; });
  const busy = running.get(project);
  if (busy) return busy;
  const p = run(ctx, project, o).finally(() => running.delete(project));
  running.set(project, p);
  return p;
}

async function run(ctx: Ctx, project: string, o: { get?: Fetcher; now?: number; watch?: boolean }): Promise<void> {
  const get = o.get ?? httpFetcher;
  const now = o.now ?? Date.now();
  const erased = erasedMark(project);
  const scan = scanProject(project);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), CHECK_DEADLINE_MS);
  const rows: Row[] = [];
  const unchecked: Unchecked[] = [];
  const notes = [...scan.problems];
  if (!scan.files.length) notes.push('No package.json or composer.json was found in this project folder.');
  if (scan.skipped) notes.push(`${scan.skipped} ${scan.skipped === 1 ? 'entry' : 'entries'} from outside the public registries (git, web address, file, workspace) or with no plain version ${scan.skipped === 1 ? 'was' : 'were'} left out.`);
  if (scan.wants.some((w) => w.from === 'range')) notes.push('Where there is no lock file, "now" is the lowest version the range allows.');
  const scopes = scan.wants.some((w) => w.ecosystem === 'npm') ? new Set([...privateScopes(project), ...yarnScopes(project)]) : new Set<string>();
  try {
    let n = 0;
    for (const w of scan.wants) {
      if (n++ >= MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} packages were looked at.`); break; }
      if (w.unchecked) { unchecked.push({ ecosystem: w.ecosystem, name: w.name, why: w.unchecked }); continue; }
      const scope = w.name.startsWith('@') ? w.name.slice(0, w.name.indexOf('/')) : '';
      if (w.ecosystem === 'npm' && (scopes.has('*') || (scope && scopes.has(scope)))) { unchecked.push({ ecosystem: w.ecosystem, name: w.name, why: "this project's .npmrc sends it to another registry, so the public one would not answer for it" }); continue; }
      if (ac.signal.aborted) { unchecked.push({ ecosystem: w.ecosystem, name: w.name, why: 'not looked at in time' }); continue; }
      // Fresh: a check says what is newest now, so a day-old kept answer is not reused.
      const l = await lookup(ctx, { ecosystem: w.ecosystem, name: w.name }, get, now, ac.signal, { newestWhenTooBig: true, fresh: true });
      if (l.state === 'error') { unchecked.push({ ecosystem: w.ecosystem, name: w.name, why: `could not check: ${l.why}` }); continue; }
      if (l.state === 'missing') { unchecked.push({ ecosystem: w.ecosystem, name: w.name, why: `the registry has no such package (${l.why})` }); continue; }
      // Packagist's first entry can be a pre-release: its newest plain release is used (an answer cached before it was kept falls back).
      const latest = stable(l.newestRelease !== undefined ? l.newestRelease : l.version);
      if (!latest) { unchecked.push({ ecosystem: w.ecosystem, name: w.name, why: 'could not tell its newest release (not a plain version number)' }); continue; }
      const step = stepOf(w.current, latest);
      if (!step) continue; // up to date, or the newest is not ahead
      rows.push({ ecosystem: w.ecosystem, name: w.name, current: w.current, latest, step, dev: w.dev, from: w.from, advisories: l.advisories.slice(0, 5), state: 'new' });
    }
  } finally { clearTimeout(timer); }
  const order = { major: 0, minor: 1, patch: 2 } as const;
  rows.sort((a, b) => order[a.step] - order[b.step] || a.name.localeCompare(b.name));
  // The project was deleted (Data and retention) while the lookups ran: nothing is written back.
  if (erasedMark(project) !== erased) return;
  updateProject(ctx, project, (st) => {
    // A press made while the lookups ran is kept: state, time and session come from the rows as they are NOW, and only while the
    // package's versions are unchanged.
    for (const r of rows) {
      const old = st.rows.find((x) => rowKey(x) === rowKey(r) && x.current === r.current && x.latest === r.latest);
      if (old) { r.state = old.state; if (old.at !== undefined) r.at = old.at; if (old.sessionId) r.sessionId = old.sessionId; }
    }
    st.rows = rows; st.unchecked = unchecked.slice(0, 60); st.notes = notes.slice(0, 10); st.checkedAt = now;
    if (o.watch) st.watched = true;
  });
}
