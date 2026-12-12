import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, putFeatureSettings, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { holdsFor, sha256 } from '../../src/features/risk-approvals/holds.js';
import { setDeadlineForTests, setFetcherForTests } from '../../src/features/package-check/routes.js';
import { acceptedOf, checkAll, findingOf, isPublicNpmRegistry, npmrcScopes, parseSettings, privateScopes, setNpmrcHomeForTests, DEFAULT_SETTINGS } from '../../src/features/package-check/check.js';
import { clearCache, lookup, type FetchReply, type Fetcher } from '../../src/features/package-check/lookup.js';
import { addedInCommit, namesIn, readList } from '../../src/features/package-check/manifests.js';
import { cleanRef } from '../../src/features/package-check/names.js';
import { waiting } from '../../src/services/waiting.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The New-package check: the registry readers (canned replies only: nothing here reaches the network), the verdicts,
// the dependency-list reader, the hold on Risk-tiered approvals' card, who may answer, Needs you, the off state.
let t: TestCtx;
let app: FastifyInstance;
let root: string;
let project: string;
let restoreEdition: (() => void) | null = null;
const DAY = 86_400_000;
const NOW = Date.now();

/** A canned registry: path -> reply. Every request is recorded; anything not listed answers 404. */
const asked: string[] = [];
let replies: Record<string, FetchReply | (() => FetchReply | Promise<FetchReply>)> = {};
const fake: Fetcher = async (url, init) => {
  asked.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
  const r = replies[url];
  if (r === undefined) return { status: 404, text: '{}' };
  if (typeof r !== 'function') return r;
  // Like the real fetcher, a late reply loses to the abort signal (an AbortError), so a deadline is really felt.
  const signal = init?.signal;
  const late = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
  if (signal?.aborted) throw late();
  return await new Promise<FetchReply>((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(late()), { once: true });
    Promise.resolve(r()).then(resolve, reject);
  });
};
const npmDoc = (created: number, latest = '1.0.0') => ({ status: 200, text: JSON.stringify({ name: 'x', 'dist-tags': { latest }, time: { created: new Date(created).toISOString() } }) });
const osv = (ids: string[]) => ({ status: 200, text: JSON.stringify(ids.length ? { vulns: ids.map((id) => ({ id })) } : {}) });

const login = () => ({ cookie: t.cookie, csrf: t.csrf });
const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(login()) });
const post = (url: string, payload: unknown, headers = browserHeaders(login())) => app.inject({ method: 'POST', url, payload: payload as object, headers });
const mod = (url: string, body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
function session(cwd = project): string {
  const id = crypto.randomUUID();
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  t.ctx.sessions.get(id)!.tmux = `cw-demo-${id.slice(0, 4)}`;
  return id;
}
const check = async (sid: string, command: string, packages: unknown[], extra: Record<string, unknown> = {}) =>
  (await mod('/api/mod/package-check/check', { sessionId: sid, command, packages, commit: false, all: false, unreadable: false, ...extra })).json();
const card = async (sid: string) => (await get(`/api/package-check?session=${sid}`)).json().holds as Array<{ id: string; word: string; reasons: string[]; hash: string; shown: string; state: string }>;
const answer = (id: string, ans: string, typed: string, hash: string, headers = browserHeaders(login())) => post('/api/package-check/answer', { id, answer: ans, typed, hash }, headers);

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwpkg-')));
  setNpmrcHomeForTests(null); // the box's own ~/.npmrc must not change what these tests see
  project = path.join(root, 'demo');
  fs.mkdirSync(project, { recursive: true });
  t = makeCtx([root]);
  restoreEdition = setEditionForTests('home');
  setViaApacheForTests(viaTestHeader);
  setFetcherForTests(fake);
  const f = await loadFeatures(t.ctx);
  expect(f.problems.filter((p) => /package-check/.test(p))).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  await startFeatureServices(t.ctx);
  expect((await setFeature(app, login(), 'package-check', true)).statusCode).toBe(200);
});
afterAll(async () => { setFetcherForTests(null); setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { asked.length = 0; replies = {}; clearCache(t.ctx); });

describe('names and settings', () => {
  it('cleans each ecosystem\'s names, and refuses what no registry could have', () => {
    expect(cleanRef({ ecosystem: 'npm', name: '@Types/Node', version: '20.1.0' })).toEqual({ ecosystem: 'npm', name: '@types/node', version: '20.1.0' });
    expect(cleanRef({ ecosystem: 'pypi', name: 'Flask_SQLAlchemy' })).toEqual({ ecosystem: 'pypi', name: 'flask-sqlalchemy' });
    expect(cleanRef({ ecosystem: 'packagist', name: 'Monolog/Monolog' })).toEqual({ ecosystem: 'packagist', name: 'monolog/monolog' });
    // npm's old mixed-case names (from before names had to be lower case) are keyed by their own spelling: kept as written.
    expect(cleanRef({ ecosystem: 'npm', name: 'CSSselect' })).toEqual({ ecosystem: 'npm', name: 'CSSselect' });
    expect(cleanRef({ ecosystem: 'npm', name: 'a$b' })).toBeNull();
    expect(cleanRef({ ecosystem: 'packagist', name: 'nopackage' })).toBeNull();
    expect(cleanRef({ ecosystem: 'cargo', name: 'x' })).toBeNull();
    expect(cleanRef({ ecosystem: 'npm', name: 'x'.repeat(300) })).toBeNull();
  });
  it('settings: defaults, bounds and plain refusals', () => {
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ minAgeDays: 30, whenUnchecked: 'ask', offline: true })).toMatchObject({ minAgeDays: 30, whenUnchecked: 'ask', offline: true });
    expect(() => parseSettings({ minAgeDays: 400 })).toThrow(/0 to 365/);
    expect(() => parseSettings({ whenUnchecked: 'maybe' })).toThrow(/lets go or asks/);
    expect(() => parseSettings({ other: 1 })).toThrow(/no setting called/);
  });
});

describe('the registry readers (canned replies)', () => {
  it('npm: an old mixed-case name is looked up and its advisories read under its own spelling', async () => {
    replies['https://registry.npmjs.org/CSSselect'] = npmDoc(NOW - 3000 * DAY, '0.7.0');
    replies['https://api.osv.dev/v1/query'] = osv([]);
    const r = await check(session(), 'npm install CSSselect', [{ ecosystem: 'npm', name: 'CSSselect' }]);
    expect(r).toMatchObject({ action: 'go' });
    expect(asked).toEqual(['GET https://registry.npmjs.org/CSSselect', 'POST https://api.osv.dev/v1/query {"version":"0.7.0","package":{"name":"CSSselect","ecosystem":"npm"}}']);
  });
  it('npm: exists and old, missing, new, advised, unpublished, too big to read, down; names only leave', async () => {
    replies['https://registry.npmjs.org/left-pad'] = npmDoc(NOW - 3000 * DAY, '1.3.0');
    replies['https://api.osv.dev/v1/query'] = osv([]);
    const old = await lookup(t.ctx, { ecosystem: 'npm', name: 'left-pad' }, fake);
    expect(old).toMatchObject({ state: 'found', version: '1.3.0', advisories: [] });
    expect(asked).toEqual(['GET https://registry.npmjs.org/left-pad', 'POST https://api.osv.dev/v1/query {"version":"1.3.0","package":{"name":"left-pad","ecosystem":"npm"}}']);
    expect(findingOf({ ecosystem: 'npm', name: 'left-pad' }, old, DEFAULT_SETTINGS, new Set(), NOW)).toMatchObject({ asks: false, line: expect.stringMatching(/exists, first published 3000 days ago; no known advisories for 1.3.0/) });

    const missing = await lookup(t.ctx, { ecosystem: 'npm', name: 'reqeusts-pdf' }, fake);
    expect(missing.state).toBe('missing');
    expect(findingOf({ ecosystem: 'npm', name: 'reqeusts-pdf' }, missing, DEFAULT_SETTINGS, new Set()).asks).toBe(true);

    replies['https://registry.npmjs.org/@scope%2Fbrand-new'] = npmDoc(NOW - 2 * DAY);
    const fresh = await lookup(t.ctx, { ecosystem: 'npm', name: '@scope/brand-new' }, fake);
    expect(findingOf({ ecosystem: 'npm', name: '@scope/brand-new' }, fresh, DEFAULT_SETTINGS, new Set(), NOW)).toMatchObject({ asks: true, line: expect.stringMatching(/NEW: first published 2 days ago \(under 7\)/) });

    replies['https://registry.npmjs.org/bad'] = npmDoc(NOW - 900 * DAY, '2.0.0');
    replies['https://api.osv.dev/v1/query'] = osv(['GHSA-xxxx-yyyy-zzzz']);
    const bad = await lookup(t.ctx, { ecosystem: 'npm', name: 'bad' }, fake);
    expect(findingOf({ ecosystem: 'npm', name: 'bad' }, bad, DEFAULT_SETTINGS, new Set(), NOW)).toMatchObject({ asks: true, line: expect.stringMatching(/1 known advisory for 2.0.0 \(GHSA-xxxx-yyyy-zzzz\)/) });

    replies['https://registry.npmjs.org/gone'] = { status: 200, text: JSON.stringify({ time: { unpublished: { time: 'x' } } }) };
    expect((await lookup(t.ctx, { ecosystem: 'npm', name: 'gone' }, fake)).state).toBe('missing');

    // A record too big to read, with no exact version: for the New-package check it can't be checked, even when npm's small
    // /latest record could be read (a made-up package pushed over the size limit must not pass with its age unread), so the
    // owner's could-not-check setting decides. Only a caller that asks (Dependency updates, which wants just the newest
    // version) reads /latest instead, and its answer is cached apart. With an exact version, that version's advisories are read.
    replies['https://registry.npmjs.org/huge'] = { status: 200, text: null, tooBig: true };
    replies['https://registry.npmjs.org/huge/latest'] = { status: 200, text: JSON.stringify({ name: 'huge', version: '5.4.3' }) };
    replies['https://api.osv.dev/v1/query'] = osv([]);
    const huge = await lookup(t.ctx, { ecosystem: 'npm', name: 'huge' }, fake);
    expect(huge).toMatchObject({ state: 'error', why: expect.stringMatching(/too large to read/) });
    expect(asked).not.toContain('GET https://registry.npmjs.org/huge/latest');
    expect(findingOf({ ecosystem: 'npm', name: 'huge' }, huge, { ...DEFAULT_SETTINGS, whenUnchecked: 'ask' }, new Set(), NOW).asks).toBe(true);
    const newest = { newestWhenTooBig: true };
    expect(await lookup(t.ctx, { ecosystem: 'npm', name: 'huge' }, fake, NOW, undefined, newest)).toMatchObject({ state: 'found', createdAt: null, version: '5.4.3', notes: [expect.stringMatching(/age was not read/)] });
    expect(asked).toContain('GET https://registry.npmjs.org/huge/latest');
    expect((await lookup(t.ctx, { ecosystem: 'npm', name: 'huge' }, fake)).state).toBe('error'); // the cached 'found' is not shared
    replies['https://registry.npmjs.org/@big%2Fhuge'] = { status: 200, text: null, tooBig: true };
    replies['https://registry.npmjs.org/@big%2Fhuge/latest'] = { status: 200, text: JSON.stringify({ name: '@big/huge', version: '7.0.0' }) };
    expect(await lookup(t.ctx, { ecosystem: 'npm', name: '@big/huge' }, fake, NOW, undefined, newest)).toMatchObject({ state: 'found', version: '7.0.0' });
    replies['https://registry.npmjs.org/huger'] = { status: 200, text: null, tooBig: true };
    expect(await lookup(t.ctx, { ecosystem: 'npm', name: 'huger' }, fake, NOW, undefined, newest)).toMatchObject({ state: 'error', why: expect.stringMatching(/too large to read/) });
    replies['https://api.osv.dev/v1/query'] = osv([]);
    expect(await lookup(t.ctx, { ecosystem: 'npm', name: 'huge', version: '1.2.3' }, fake)).toMatchObject({ state: 'found', createdAt: null, version: '1.2.3' });

    const down = await lookup(t.ctx, { ecosystem: 'npm', name: 'down' }, async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); });
    expect(down).toEqual({ state: 'error', why: 'the registry did not answer in time' });
    expect(findingOf({ ecosystem: 'npm', name: 'down' }, down, DEFAULT_SETTINGS, new Set())).toMatchObject({ asks: false, line: expect.stringMatching(/could not check/) });
    expect(findingOf({ ecosystem: 'npm', name: 'down' }, down, { ...DEFAULT_SETTINGS, whenUnchecked: 'ask' }, new Set()).asks).toBe(true);
    expect(asked.join(' ')).not.toMatch(/demo|cwpkg|sess/); // no project, folder or session goes out
  });

  it('PyPI and Packagist', async () => {
    replies['https://pypi.org/pypi/requests/json'] = { status: 200, text: JSON.stringify({ info: { version: '2.31.0' }, releases: { '0.1': [{ upload_time_iso_8601: '2011-02-14T00:00:00Z' }], '2.31.0': [{ upload_time_iso_8601: '2023-05-22T00:00:00Z' }] }, vulnerabilities: [] }) };
    const r = await lookup(t.ctx, { ecosystem: 'pypi', name: 'requests' }, fake);
    expect(r).toMatchObject({ state: 'found', createdAt: Date.parse('2011-02-14T00:00:00Z'), version: '2.31.0', advisories: [] });
    replies['https://pypi.org/pypi/oldpkg/json'] = { status: 200, text: JSON.stringify({ info: { version: '2.0' }, releases: { '1.0': [{ upload_time_iso_8601: '2015-01-01T00:00:00Z' }] }, vulnerabilities: [] }) };
    replies['https://pypi.org/pypi/oldpkg/1.0/json'] = { status: 200, text: JSON.stringify({ vulnerabilities: [{ id: 'PYSEC-2020-1' }] }) };
    expect(await lookup(t.ctx, { ecosystem: 'pypi', name: 'oldpkg', version: '1.0' }, fake)).toMatchObject({ advisories: ['PYSEC-2020-1'], version: '1.0' });
    expect((await lookup(t.ctx, { ecosystem: 'pypi', name: 'nope' }, fake)).state).toBe('missing');
    replies['https://repo.packagist.org/p2/monolog/monolog.json'] = { status: 200, text: JSON.stringify({ packages: { 'monolog/monolog': [{ version: '3.5.0', time: '2023-10-27T00:00:00+00:00' }, { version: '1.0.0', time: '2011-02-26T00:00:00+00:00' }] } }) };
    replies['https://packagist.org/api/security-advisories/?packages[]=monolog%2Fmonolog'] = { status: 200, text: JSON.stringify({ advisories: { 'monolog/monolog': [{}, {}] } }) };
    const m = await lookup(t.ctx, { ecosystem: 'packagist', name: 'monolog/monolog' }, fake);
    expect(m).toMatchObject({ state: 'found', createdAt: Date.parse('2011-02-26T00:00:00Z'), advisories: [] });
    expect(m.state === 'found' && m.notes.join(' ')).toMatch(/lists 2 security advisories for some of its versions/);
    // Packagist's advisories are never matched to a version, so its line never also says "no known advisories for 3.5.0".
    const mLine = findingOf({ ecosystem: 'packagist', name: 'monolog/monolog' }, m, DEFAULT_SETTINGS, new Set(), NOW).line;
    expect(mLine).toMatch(/lists 2 security advisories/);
    expect(mLine).not.toMatch(/no known advisories/);
    replies['https://repo.packagist.org/p2/quiet/pkg.json'] = { status: 200, text: JSON.stringify({ packages: { 'quiet/pkg': [{ version: '1.0.0', time: '2011-02-26T00:00:00+00:00' }] } }) };
    replies['https://packagist.org/api/security-advisories/?packages[]=quiet%2Fpkg'] = { status: 500, text: '' };
    const q = await lookup(t.ctx, { ecosystem: 'packagist', name: 'quiet/pkg' }, fake);
    const qLine = findingOf({ ecosystem: 'packagist', name: 'quiet/pkg' }, q, DEFAULT_SETTINGS, new Set(), NOW).line;
    expect(qLine).toMatch(/could not be checked/);
    expect(qLine).not.toMatch(/no known advisories/);
    replies['https://packagist.org/api/security-advisories/?packages[]=quiet%2Fpkg'] = { status: 200, text: JSON.stringify({ advisories: {} }) };
    clearCache(t.ctx);
    const c = await lookup(t.ctx, { ecosystem: 'packagist', name: 'quiet/pkg' }, fake);
    expect(findingOf({ ecosystem: 'packagist', name: 'quiet/pkg' }, c, DEFAULT_SETTINGS, new Set(), NOW).line).toMatch(/Packagist lists no security advisories for it/);
  });

  it('caches an answer a day (a missing one an hour) in CodeWorks\' own store; a failure is never kept', async () => {
    replies['https://registry.npmjs.org/kept'] = npmDoc(NOW - 100 * DAY);
    replies['https://api.osv.dev/v1/query'] = osv([]);
    await lookup(t.ctx, { ecosystem: 'npm', name: 'kept' }, fake, NOW);
    asked.length = 0;
    await lookup(t.ctx, { ecosystem: 'npm', name: 'kept' }, fake, NOW + 3600_000);
    expect(asked).toEqual([]);
    await lookup(t.ctx, { ecosystem: 'npm', name: 'kept' }, fake, NOW + 25 * 3600_000);
    expect(asked.length).toBeGreaterThan(0);
    asked.length = 0;
    const fail: Fetcher = async () => { throw new Error('down'); };
    await lookup(t.ctx, { ecosystem: 'npm', name: 'flaky' }, fail, NOW);
    replies['https://registry.npmjs.org/flaky'] = npmDoc(NOW - 100 * DAY);
    expect((await lookup(t.ctx, { ecosystem: 'npm', name: 'flaky' }, fake, NOW)).state).toBe('found');
  });
});

const POETRY_BACKEND = '[build-system]\nbuild-backend = "poetry.core.masonry.api"\n';

describe('dependency lists (a commit)', () => {
  it('reads the names each list gives, with outside sources marked', () => {
    expect(namesIn('package.json', JSON.stringify({ dependencies: { react: '^18.0.0', alias: 'npm:real@1.0.0', fromgit: 'github:u/r', local: 'file:../x' }, devDependencies: { vitest: '1.2.3' } }))
      .map((r) => `${r.name}${r.version ? `@${r.version}` : ''}${r.outside ? '!' : ''}`)).toEqual(['react', 'real', 'fromgit from github:u/r!', 'vitest@1.2.3']);
    expect(namesIn('composer.json', JSON.stringify({ require: { php: '>=8.1', 'ext-json': '*', 'guzzlehttp/guzzle': '^7' } })).map((r) => r.name)).toEqual(['guzzlehttp/guzzle']);
    expect(namesIn('requirements-dev.txt', 'Flask==3.0.0  # web\n-e git+https://example.invalid/x.git#egg=x\nnumpy>=1.26\n\n# note\nrequests[socks]\n').map((r) => `${r.name}${r.version ? `@${r.version}` : ''}${r.outside ? '!' : ''}`))
      .toEqual(['flask@3.0.0', 'git+https://example.invalid/x.git#egg=x!', 'numpy', 'requests']);
    expect(namesIn('pyproject.toml', '[build-system]\nbuild-backend = "poetry.core.masonry.api"\n[project]\nname = "app"\ndependencies = [\n  "httpx>=0.27",\n  "rich",\n]\n[tool.poetry.dependencies]\npython = "^3.11"\npydantic = "^2"\nmylib = { git = "https://example.invalid/x.git" }\n').map((r) => `${r.name}${r.outside ? '!' : ''}`))
      .toEqual(['httpx', 'rich', 'pydantic', 'mylib from [{"git":"https://example.invalid/x.git"}]!']);
    expect(namesIn('package.json', '{ not json')).toEqual([]);
  });

  it('a pyproject.toml array entry with extras does not end the array (names after it are still read)', () => {
    const names = (text: string) => namesIn('pyproject.toml', text).map((r) => r.name);
    expect(names('[project]\ndependencies = [\n  "requests[socks]>=2",\n  "evil-made-up-name",\n]\n')).toEqual(['requests', 'evil-made-up-name']);
    expect(names('[project]\ndependencies = ["requests[socks]>=2",\n  "second-name",\n]\n')).toEqual(['requests', 'second-name']);
    expect(names('[project.optional-dependencies]\ndev = [\n  "uvicorn[standard]",\n  "third-name"]\n[tool.other]\nx = "not-a-dep"\n')).toEqual(['uvicorn', 'third-name']);
    expect(names('[dependency-groups]\ntest = ["a[x]", "b"]\nlint = [\n  "c",\n]\n')).toEqual(['a', 'b', 'c']);
  });

  it('pyproject.toml is read as real TOML, and a string outside the strict requirement form is "could not read", never skipped', () => {
    const names = (text: string) => { const r = readList('pyproject.toml', text); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => x.name) : []; };
    const fails = (text: string) => expect(readList('pyproject.toml', text).ok, text).toBe(false);
    // strings a hand-written reader got wrong: now each is refused whole rather than read in part
    fails('[project]\ndependencies = [\n  "first-name ; python_version > \'3\' # not a comment",\n  "second-name",\n]\n');
    fails("[project]\ndependencies = [\n  'odd ]',\n  \"hidden-after\",\n]\n");
    fails('[project]\ndependencies = [\n  "esc-name ; extra == \\"]\\"",\n  "after-escape",\n]\n');
    fails('[project]\ndependencies = [\n  """ml-basic\n]\n# no""",\n  "last-name",\n]\n');
    // a real comment after an entry, dotted keys, an include-group entry, Poetry groups with Poetry's backend
    expect(names('project.dependencies = ["dotted"] # comment ]\n[project.optional-dependencies]\ndev = ["opt"]\n[dependency-groups]\nci = ["grp", { include-group = "dev" }]\n')).toEqual(['dotted', 'opt', 'grp']);
    expect(names(`${POETRY_BACKEND}[tool.poetry.group.lint.dependencies]\nruff = "^0.4"\n`)).toEqual(['ruff']);
    // a normal file is still read in full, markers and extras included
    expect(names('[build-system]\nrequires = ["hatchling"]\n[project]\nname = "app"\ndependencies = [\n  "httpx>=0.27",  # http\n  "requests[socks]>=2,<3",\n  "rich ; python_version >= \'3.8\'",\n]\n[project.optional-dependencies]\ntest = ["pytest", "pytest-cov==4.1.0"]\n')).toEqual(['hatchling', 'httpx', 'requests', 'rich', 'pytest', 'pytest-cov']);
  });

  it('a pyproject.toml that is not valid TOML, or holds an unexpected shape, is "could not read", never a partial list', () => {
    for (const bad of [
      '[project]\ndependencies = [\n  "a",\n  "b",\n', // unterminated array
      '[project]\ndependencies = [\n  "a,\n  "b",\n]\n', // unterminated string
      '[project]\ndependencies = [\n  """never closed\n]\n', // unterminated multi-line string
      '[project]\ndependencies = "just-one"\n', // not a list
      '[project]\ndependencies = ["a", 3]\n', // not a name
      '[dependency-groups]\nx = [{ something = "else" }]\n',
    ]) {
      const r = readList('pyproject.toml', bad);
      expect(r.ok, bad).toBe(false);
      expect(namesIn('pyproject.toml', bad), bad).toEqual([]);
    }
  });

  it('a commit whose staged pyproject.toml is not valid TOML is "could not check", not a pass', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const blobs: Record<string, string> = {
      'HEAD:pyproject.toml': '[project]\ndependencies = ["httpx"]\n',
      ':pyproject.toml': '[project]\ndependencies = [\n  "httpx",\n  "made-up-name",\n',
    };
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const text = /diff' '--cached/.test(spec.command) ? ':100644 100644 0 0 M\0pyproject.toml\0' : key !== undefined && key in blobs ? blobs[key] : '';
      return { command: spec.command, cwd: project, exitCode: text || /diff/.test(spec.command) ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/pyproject\.toml could not be read: it is not valid TOML/) });
    blobs[':pyproject.toml'] = '[project]\ndependencies = [\n  "httpx",\n  "made-up-name",\n]\n';
    const r = await addedInCommit(project, false, run as never);
    expect(r.ok && r.refs.map((x) => x.name)).toEqual(['made-up-name']);
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('a list is read as its tool reads it: a byte-order mark is skipped, a backslash line goes on, JSON that will not parse is "could not read"', () => {
    expect(namesIn('package.json', `\uFEFF${JSON.stringify({ dependencies: { 'bom-name': '^1' } })}`).map((r) => r.name)).toEqual(['bom-name']);
    expect(namesIn('composer.json', `\uFEFF${JSON.stringify({ require: { 'v/bom': '^1' } })}`).map((r) => r.name)).toEqual(['v/bom']);
    expect(readList('package.json', '{ "dependencies": { "a": "^1", }')).toMatchObject({ ok: false, why: expect.stringMatching(/not valid JSON/) });
    expect(readList('composer.json', '{ not json')).toMatchObject({ ok: false });
    // a line ending in a backslash (pip would join it with the next) is not read at all
    expect(readList('requirements.txt', 'reque\\\nsts-evil==1.0\n')).toMatchObject({ ok: false, why: expect.stringMatching(/backslash/) });
  });

  it('pyproject.toml: build requirements, uv and PDM dev lists are read; uv sources are from outside; dynamic dependencies cannot be read', () => {
    const show = (text: string) => { const r = readList('pyproject.toml', text); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}`) : []; };
    expect(show('[build-system]\nrequires = ["hatchling", "made-up-builder"]\n')).toEqual(['hatchling', 'made-up-builder']);
    expect(show('[tool.uv]\ndev-dependencies = ["uv-dev-name"]\n')).toEqual(['uv-dev-name']);
    expect(show('[tool.pdm.dev-dependencies]\ntest = ["pdm-dev-name"]\nlint = ["ruff"]\n')).toEqual(['pdm-dev-name', 'ruff']);
    expect(show('[project]\ndependencies = ["requests", "Local_Lib", "plain", "from-index"]\n[tool.uv.sources]\nrequests = { git = "https://example.invalid/r.git" }\nlocal-lib = { path = "../lib" }\nfrom-index = { index = "internal" }\n'))
      .toEqual(['requests from git https://example.invalid/r.git!', 'local-lib from path ../lib!', 'plain', 'from-index from index internal!']);
    for (const bad of ['[project]\nname = "x"\ndynamic = ["dependencies"]\n', '[project]\ndynamic = ["version", "optional-dependencies"]\n', '[build-system]\nrequires = "hatchling"\n', '[tool.uv]\ndev-dependencies = [1]\n', '[tool.uv.sources]\nx = "git"\n']) {
      expect(readList('pyproject.toml', bad).ok, bad).toBe(false);
    }
    expect(readList('pyproject.toml', '[project]\ndynamic = ["version"]\ndependencies = ["a"]\n')).toMatchObject({ ok: true });
  });

  it('a list git did not give whole, a working copy that cannot be read, or a cut file list is "could not check", never a pass', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    type Answer = { text: string; exitCode?: number; truncated?: boolean; timedOut?: boolean };
    let answers: Record<string, Answer> = {};
    let listCut = false;
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const isList = /diff' '--cached/.test(spec.command) || /'diff' '--raw'/.test(spec.command);
      const a: Answer = isList ? { text: ':100644 100644 0 0 M\0package.json\0', truncated: listCut } : key !== undefined && answers[key] ? answers[key] : { text: '', exitCode: 128 };
      return { command: spec.command, cwd: project, exitCode: a.exitCode ?? 0, signal: null, timedOut: !!a.timedOut, cancelled: false, output: a.text, truncated: !!a.truncated, totalBytes: a.text.length, startedAt: 0, endedAt: 0 };
    };
    const good = JSON.stringify({ dependencies: { react: '^18', 'made-up-thing': '^1' } });
    answers = { 'HEAD:package.json': { text: JSON.stringify({ dependencies: { react: '^18' } }) }, ':package.json': { text: good.slice(0, 20), truncated: true } };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/package\.json could not be read from git in full/) });
    answers[':package.json'] = { text: '', exitCode: 128 };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false });
    answers[':package.json'] = { text: good, timedOut: true };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false });
    answers[':package.json'] = { text: '{ "dependencies": { "made-up-thing": "^1", ' };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/not valid JSON/) });
    answers[':package.json'] = { text: good };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: true, refs: [expect.objectContaining({ name: 'made-up-thing' })] });
    // the list of staged files itself cut short
    listCut = true;
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/could not list/) });
    listCut = false;
    // git commit -a: the working copy over the size limit, or a link, is "could not check"; a deleted one names nothing
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ dependencies: { pad: 'x'.repeat(600 * 1024) } }));
    expect(await addedInCommit(project, true, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/over 512 KB/) });
    fs.rmSync(path.join(project, 'package.json'));
    fs.writeFileSync(path.join(root, 'elsewhere.json'), good);
    fs.symlinkSync(path.join(root, 'elsewhere.json'), path.join(project, 'package.json'));
    expect(await addedInCommit(project, true, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/a link/) });
    fs.rmSync(path.join(project, 'package.json'));
    expect(await addedInCommit(project, true, run as never)).toMatchObject({ ok: true, refs: [expect.objectContaining({ name: 'made-up-thing' })] });
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('package.json: a "~" range is looked up; overrides, resolutions and pnpm overrides are read; composer repositories mark names', () => {
    const show = (file: string, doc: unknown) => { const r = readList(file, JSON.stringify(doc)); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}${x.custom ? '#' : ''}`) : []; };
    expect(show('package.json', { dependencies: { 'made-up-evil': '~1.2.3', local: '~/code/x', up: '../x', here: '.' } })).toEqual(['made-up-evil']);
    expect(show('package.json', { dependencies: { lodash: '^4' }, overrides: { lodash: 'npm:evil-lodash@1.0.0', foo: { '.': '1.0.0', bar: 'github:u/r' }, baz: '$lodash' } }))
      .toEqual(['lodash', 'evil-lodash', 'foo', 'bar from github:u/r!']);
    expect(show('package.json', { resolutions: { '**/left-pad': '1.3.0', 'parent/@scope/child': '^2' }, pnpm: { overrides: { 'a@1>made-up-dep': '1.0.0' } } }))
      .toEqual(['left-pad', '@scope/child', 'made-up-dep']);
    expect(readList('package.json', JSON.stringify({ overrides: { x: 3 } }))).toMatchObject({ ok: false, why: expect.stringMatching(/overrides/) });
    expect(readList('package.json', JSON.stringify({ resolutions: ['x'] }))).toMatchObject({ ok: false });
    expect(show('composer.json', { require: { 'monolog/monolog': '^3' }, repositories: [{ type: 'vcs', url: 'https://example.invalid/m' }] })).toEqual(['monolog/monolog#']);
    expect(show('composer.json', { require: { 'monolog/monolog': '^3' }, repositories: [] })).toEqual(['monolog/monolog']);
  });

  it('requirements files: only blank lines, comments, strict requirements and single index or -e options are read; anything else is "could not read"', () => {
    const show = (text: string) => { const r = readList('requirements.txt', text); expect(r.ok, `${JSON.stringify(text)} ${JSON.stringify(r)}`).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}${x.custom ? '#' : ''}`) : []; };
    const fails = (text: string, why?: RegExp) => expect(readList('requirements.txt', text), JSON.stringify(text)).toMatchObject({ ok: false, ...(why ? { why: expect.stringMatching(why) } : {}) });
    expect(show('# pinned\n\nflask==3.0.0  # web\nrequests[socks]>=2,<3 ; python_version >= "3.8"\n  numpy~=1.26\r\nx @ https://example.invalid/x-1.0.whl\n./local/pkg\n-e .\n')).toEqual(['flask', 'requests', 'numpy', 'x @ https://example.invalid/x-1.0.whl!']);
    expect(show('--editable=git+https://example.invalid/x.git#egg=x\n-e git+https://example.invalid/y.git#egg=y\n')).toEqual(['git+https://example.invalid/x.git#egg=x!', 'git+https://example.invalid/y.git#egg=y!']);
    expect(show('--extra-index-url https://example.invalid/simple\nrequests\n')).toEqual(['requests#']);
    expect(show('-i https://example.invalid/simple\n--no-index\nrequests\n')).toEqual(['requests#']);
    // every line break or control character other than \n, \r\n and tab is refused
    for (const br of ['\r', '\f', '\v', '\x1c', '\x1f', '\x7f', '\x85', '\u2028', '\u2029', '\0']) fails(`flask\nnumpy\nrequests${br}made-up-evil\n`, /characters/);
    // the review's proving inputs
    fails('--pre --index-url https://example.invalid/simple\nrequests\n', /option/);
    fails('--pre -r other.txt\nrequests\n', /option/);
    fails('--no-binary=:all: -e git+https://example.invalid/x.git#egg=x\n', /option/);
    fails('-i https://pypi.org/simple -r extra.txt\n', /option/);
    fails("-e 'git+https:''//example.invalid/x.git#egg=x'\n", /option/);
    fails('requests \\\n\x1f# \\\nmade-up-evil\n');
    fails('requests\n\x1f--extra-index-url https://example.invalid/simple\n');
    fails('requests \\\n# \\\nmade-up-evil\n', /backslash/);
    fails('requests\\\\\n-evil\n', /backslash/);
    fails('-r base.txt\nrequests\n', /option/);
    fails('--constraint c.txt\n', /option/);
    fails('-ihttps://example.invalid/simple\nrequests\n', /option/);
    fails('--index https://example.invalid/simple\nrequests\n', /option/);
    fails('requests==2.0 --hash=sha256:abc\n', /plain requirement/);
    fails('${PKG}\n', /environment variable/);
    fails('(made-up-evil)\n', /plain requirement/);
    fails('requests' + ' '.repeat(1000) + '@ https://example.invalid/r.whl x\n');
    fails(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('made-up-evil\n', 'utf16le')]).toString('utf8'), /characters/);
    fails('# -*- coding: utf-7 -*-\nrequests+AAo-made-up-evil\n', /utf-7/);
    expect(show('# -*- coding: utf-8 -*-\nrequests\n')).toEqual(['requests']);
    // a long address is kept whole: two that differ only past the first 200 characters are two items
    const a = show(`x @ https://example.invalid/${'a'.repeat(300)}.whl\n`)[0];
    const b = show(`x @ https://example.invalid/${'a'.repeat(300)}b.whl\n`)[0];
    expect(a).not.toEqual(b);
    expect(a.length).toBeLessThan(220);
    expect(show(`-e git+https://example.invalid/${'a'.repeat(300)}.git#egg=x\n`)[0]).toMatch(/… \[[0-9a-f]{12}\]!$/);
  });

  it('pyproject.toml: another index marks names; uv, PDM and Hatch settings outside the read ones, and Poetry without its backend, are "could not read"', () => {
    const show = (text: string) => { const r = readList('pyproject.toml', text); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}${x.custom ? '#' : ''}`) : []; };
    const fails = (text: string) => expect(readList('pyproject.toml', text).ok, text).toBe(false);
    expect(show('[project]\ndependencies = ["requests"]\n[[tool.uv.index]]\nname = "x"\nurl = "https://example.invalid/simple"\n')).toEqual(['requests#']);
    expect(show('[project]\ndependencies = ["requests"]\n[tool.uv]\nextra-index-url = ["https://example.invalid/simple"]\n')).toEqual(['requests#']);
    expect(show(`${POETRY_BACKEND}[tool.poetry.dependencies]\nrequests = "^2"\nrich = { version = "^13", source = "mine" }\n`)).toEqual(['requests', 'rich#']);
    expect(show(`${POETRY_BACKEND}[tool.poetry.dependencies]\nrequests = "^2"\n[[tool.poetry.source]]\nname = "mine"\nurl = "https://example.invalid/simple"\n`)).toEqual(['requests#']);
    expect(show('[tool.uv]\ndev-dependencies = ["pytest"]\n[tool.pdm.dev-dependencies]\nlint = ["ruff"]\n')).toEqual(['pytest', 'ruff']);
    expect(show(`[project]\nname = "x"\ndynamic = ["dependencies"]\n${POETRY_BACKEND}[tool.poetry.dependencies]\nrequests = "^2"\n`)).toEqual(['requests']);
    // the review's proving inputs, each refused whole
    fails('[tool.uv]\noverride-dependencies = ["requests @ git+https://example.invalid/r"]\n');
    fails('[tool.uv.pip]\nindex-url = "https://example.invalid/simple"\n[project]\nname = "x"\ndependencies = ["requests"]\n');
    fails('[tool.uv.extra-build-dependencies]\nrequests = ["made-up-evil"]\n');
    fails('[tool.hatch.envs.default]\ndependencies = ["{env:PKG}", "requests{env:SUF}"]\n');
    fails('[tool.hatch.envs.test.overrides]\nmatrix.v.dependencies = ["made-up-evil"]\n');
    fails('[tool.hatch.build.hooks.custom]\ndependencies = ["made-up-evil"]\n');
    fails(`${POETRY_BACKEND}[tool.poetry.requires-plugins]\nmade-up-plugin = ">1"\n`);
    fails('[tool.pdm.resolution.overrides]\nurllib3 = "https://example.invalid/u.whl"\n');
    fails('[tool.poetry.dependencies]\nrequests = "^2"\n'); // Poetry tables, another backend
    fails('[project]\nname = "x"\ndynamic = ["dependencies"]\n');
    fails('[project]\nname = "x"\ndependencies = ["requests' + ' '.repeat(1000) + '@ https://example.invalid/r.whl x"]\n');
    // long addresses are kept whole
    const long = show(`[project]\nname = "x"\ndependencies = ["requests"]\n[tool.uv.sources]\nrequests = { git = "https://example.invalid/${'a'.repeat(300)}" }\n`);
    expect(long[0]).toMatch(/^requests from git https:\/\/example\.invalid\/a+… \[[0-9a-f]{12}\]!$/);
    expect(show(`${POETRY_BACKEND}[tool.poetry.dependencies]\nx = { git = "https://example.invalid/${'a'.repeat(300)}" }\n`)[0]).toMatch(/^x from \[\{"git":"https:\/\/example\.invalid\/a+… \[[0-9a-f]{12}\]!$/);
  });

  it('git commit -a with a list changed only in the working copy reads the working copy (not "could not check")', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ dependencies: { react: '^18', 'made-up-thing': '^1' } }));
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const text = /'--cached'/.test(spec.command) ? '' : /'diff' '--raw'/.test(spec.command) ? ':100644 100644 0 0 M\0package.json\0' : key === 'HEAD:package.json' ? JSON.stringify({ dependencies: { react: '^18' } }) : '';
      return { command: spec.command, cwd: project, exitCode: text || /'diff'/.test(spec.command) ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    expect(await addedInCommit(project, true, run as never)).toMatchObject({ ok: true, refs: [expect.objectContaining({ name: 'made-up-thing' })] });
    fs.rmSync(path.join(project, 'package.json'));
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('the coding line is found the way pip finds it, and a stray line break in the first two lines is refused', () => {
    const ok = (text: string) => expect(readList('requirements.txt', text).ok, JSON.stringify(text)).toBe(true);
    const fails = (text: string) => expect(readList('requirements.txt', text).ok, JSON.stringify(text)).toBe(false);
    fails('# -*- coding: utf-7 -*-\r\nrequests\r\n'); // a Windows line end still finds the coding line
    fails('requests\n#  vim: set fileencoding=latin-1 :\n'); // the second line, anywhere in it
    fails('# note\rcoding: utf-7\nrequests\n'); // a lone \r pip would not split at there
    fails('requests\u2028# coding: utf-7\n');
    ok('requests\r\nflask\r\n'); // Windows line ends are fine
    ok('a\nb\n# coding: utf-7\n'); // only the first two lines count
    ok(' # coding: utf-7\nrequests\n'); // pip looks only at lines starting with '#'
  });

  it('Poetry 2 dynamic dependencies are read only with Poetry as the build backend', () => {
    const poetry = '[build-system]\nrequires = ["poetry-core"]\nbuild-backend = "poetry.core.masonry.api"\n[project]\nname = "x"\ndynamic = ["dependencies"]\n[tool.poetry.dependencies]\nrequests = "^2"\n';
    const r = readList('pyproject.toml', poetry);
    expect(r.ok && r.refs.map((x) => x.name)).toEqual(['poetry-core', 'requests']);
    expect(readList('pyproject.toml', poetry.replace('poetry.core.masonry.api', 'hatchling.build')).ok).toBe(false);
    expect(readList('pyproject.toml', poetry.replace(/build-backend = .*\n/, '')).ok).toBe(false);
  });

  it('a name that now comes from another index or address, and a new or changed package source, count as added and ask', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const blobs: Record<string, string> = {};
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const file = key?.replace(/^(HEAD)?:/, '');
      const text = /'--cached'/.test(spec.command) ? Object.keys(blobs).filter((k) => k.startsWith(':')).map((k) => `:100644 100644 0 0 M\0${k.slice(1)}\0`).join('') : key !== undefined && key in blobs ? blobs[key] : '';
      return { command: spec.command, cwd: project, exitCode: text || /'diff'/.test(spec.command) || !file ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    const added = async () => { const r = await addedInCommit(project, false, run as never); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}${x.custom ? '#' : ''}`) : []; };
    blobs['HEAD:requirements.txt'] = 'requests\n';
    blobs[':requirements.txt'] = '--extra-index-url https://example.invalid/simple\nrequests\n';
    expect(await added()).toEqual(['requests#', 'package source in requirements.txt: --extra-index-url https://example.invalid/simple!']);
    // the same source already in the last commit: nothing new
    blobs['HEAD:requirements.txt'] = blobs[':requirements.txt'];
    expect(await added()).toEqual([]);
    // the source changed
    blobs[':requirements.txt'] = '--extra-index-url https://other.example.invalid/simple\nrequests\n';
    expect(await added()).toEqual(['package source in requirements.txt: --extra-index-url https://other.example.invalid/simple!']);
    delete blobs['HEAD:requirements.txt']; delete blobs[':requirements.txt'];
    blobs['HEAD:composer.json'] = JSON.stringify({ require: { 'monolog/monolog': '^3' } });
    blobs[':composer.json'] = JSON.stringify({ require: { 'monolog/monolog': '^3' }, repositories: [{ type: 'vcs', url: 'https://example.invalid/m' }] });
    expect(await added()).toEqual(['monolog/monolog#', 'package source in composer.json: repositories [{"type":"vcs","url":"https://example.invalid/m"}]!']);
    delete blobs['HEAD:composer.json']; delete blobs[':composer.json'];
    blobs['HEAD:pyproject.toml'] = '[build-system]\nbuild-backend = "poetry.core.masonry.api"\n[tool.poetry.dependencies]\nrich = "^13"\n';
    blobs[':pyproject.toml'] = '[build-system]\nbuild-backend = "poetry.core.masonry.api"\n[tool.poetry.dependencies]\nrich = { version = "^13", source = "mine" }\n';
    expect(await added()).toEqual(['rich#', 'package source in pyproject.toml: tool.poetry.dependencies rich source ["mine"]!']);
    blobs['HEAD:package.json'] = JSON.stringify({ dependencies: { lodash: '^4' } });
    blobs[':package.json'] = JSON.stringify({ dependencies: { lodash: '^4' }, overrides: { lodash: 'github:u/lodash' } });
    delete blobs['HEAD:pyproject.toml']; delete blobs[':pyproject.toml'];
    expect(await added()).toEqual(['lodash from github:u/lodash!']);
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('package.json and composer.json: a plain range or tag is a registry name, local paths are the project\'s, anything else is from outside; unread fields and bad keys are "could not read"', () => {
    const show = (file: string, doc: unknown) => { const r = readList(file, JSON.stringify(doc)); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}${x.custom ? '#' : ''}`) : []; };
    const fails = (file: string, doc: unknown) => expect(readList(file, JSON.stringify(doc)).ok, JSON.stringify(doc)).toBe(false);
    expect(show('package.json', { dependencies: { a: '^1.2.3 || >=2 <3', b: 'latest', c: '*', d: '', e: 'NPM:real-e@1', f: 'workspace:*', g: '~/x', h: './x' } })).toEqual(['a', 'b', 'c', 'd', 'real-e']);
    expect(show('package.json', { dependencies: { a: 'gist:11081aaa', b: 'jsr:@luca/cases@1', c: 'patch:evil@npm%3A1.0.0#./p.patch', d: 'catalog:', e: 'user/repo', f: 'FILE:../x' } }))
      .toEqual(['a from gist:11081aaa!', 'b from jsr:@luca/cases@1!', 'c from patch:evil@npm%3A1.0.0#./p.patch!', 'd from catalog:!', 'e from user/repo!', 'f from FILE:../x!']);
    const long = show('package.json', { dependencies: { x: `git+https://example.invalid/${'a'.repeat(300)}` } })[0];
    expect(long).toMatch(/… \[[0-9a-f]{12}\]!$/);
    expect(show('package.json', { dependencies: { a: '1' }, bundleDependencies: ['a'], bundledDependencies: true })).toEqual(['a']);
    fails('package.json', { dependencies: { 'left-pad!': '1.0.0' } });
    fails('package.json', { dependencies: ['made-up-evil@1'] });
    fails('package.json', { dependencies: 'made-up-evil' });
    fails('package.json', { dependencies: { a: 1 } });
    fails('package.json', { pnpm: { packageExtensions: { react: { dependencies: { 'made-up-evil': '1' } } } } });
    fails('package.json', { bundleDependencies: ['made-up-evil'] });
    fails('composer.json', { require: { 'evil/pkg+x': '1' } });
    fails('composer.json', { require: { notaplatformname: '1' } });
    fails('composer.json', { require: ['a/b'] });
    expect(show('composer.json', { require: { php: '>=8.1', 'ext-json': '*', 'monolog/monolog': '^3' } })).toEqual(['monolog/monolog']);
  });

  it('a commit: lists in node_modules are skipped, in vendor or virtual-environment folders refused; requirements/ files and any case are read; a changed settings file asks', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const idx: Record<string, string> = {};
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const text = /'--cached'/.test(spec.command) ? Object.keys(idx).map((k) => `:100644 100644 0 0 M\0${k}\0`).join('') : key?.startsWith(':') && key.slice(1) in idx ? idx[key.slice(1)] : '';
      return { command: spec.command, cwd: project, exitCode: text || /'diff'/.test(spec.command) ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    const added = async () => { const r = await addedInCommit(project, false, run as never); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}`) : r.why; };
    idx['node_modules/x/package.json'] = JSON.stringify({ dependencies: { 'made-up-evil': '1' } });
    idx['requirements/base.txt'] = 'made-up-one\n';
    idx['Requirements-Dev.TXT'] = 'made-up-two\n';
    expect(await added()).toEqual(['made-up-one', 'made-up-two']);
    idx['vendor/w/package.json'] = JSON.stringify({ dependencies: { 'made-up-evil': '1' } });
    expect(await added()).toMatch(/vendor\/w\/package\.json is a dependency list in a vendor or virtual-environment folder/);
    delete idx['vendor/w/package.json'];
    idx['.venv/lib/pyproject.toml'] = '';
    expect(await added()).toMatch(/virtual-environment/);
    delete idx['.venv/lib/pyproject.toml'];
    for (const f of ['.npmrc', 'sub/.yarnrc.yml', 'pnpm-workspace.yaml', 'uv.toml', 'poetry.toml']) idx[f] = 'x';
    expect(await added()).toEqual(['made-up-one', 'made-up-two', 'package settings file changed: .npmrc!', 'package settings file changed: sub/.yarnrc.yml!', 'package settings file changed: pnpm-workspace.yaml!', 'package settings file changed: uv.toml!', 'package settings file changed: poetry.toml!']);
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('two outside addresses that differ only past the first 200 characters are two items, and a long changed source is one', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const pad = 'b'.repeat(170);
    const blobs: Record<string, string> = {
      'HEAD:package.json': JSON.stringify({ dependencies: { x: `git+https://example.invalid/acme/${pad}.git#aaaaaaaaaa` } }),
      ':package.json': JSON.stringify({ dependencies: { x: `git+https://example.invalid/acme/${pad}.git#bbbbbbbbbb` } }),
    };
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const text = /'--cached'/.test(spec.command) ? ':100644 100644 0 0 M\0package.json\0' : key !== undefined && key in blobs ? blobs[key] : '';
      return { command: spec.command, cwd: project, exitCode: text || /'diff'/.test(spec.command) ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    const r = await addedInCommit(project, false, run as never);
    expect(r.ok && r.refs.length).toBe(1);
    expect(r.ok && r.refs[0].outside).toBe(true);
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('.npmrc lines end at a lone \\r too, as npm reads them', () => {
    expect([...npmrcScopes('foo=bar\rregistry=https://example.invalid/\n')]).toEqual(['*']);
  });

  it('the readers stay fast on long runs of spaces, many sources and deep tables', () => {
    const N = 512 * 1024 - 10;
    const time = (f: string, s: string) => { const t0 = performance.now(); readList(f, s); return performance.now() - t0; };
    expect(time('requirements.txt', `x${' '.repeat(N)}y\n`)).toBeLessThan(1500);
    expect(time('requirements.txt', `x${' \t'.repeat(N / 2)}y\n`)).toBeLessThan(1500);
    expect(time('requirements.txt', `${' '.repeat(N)}x\n`)).toBeLessThan(1500);
    expect(time('requirements.txt', `x ${'#'.repeat(N)}\n`)).toBeLessThan(1500);
    let s = '[project]\nname="x"\ndependencies=[]\n[tool.uv.sources]\n'; let d = ''; let i = 0;
    while (s.length + d.length < N / 2) { s += `a${i}={git="g"}\n`; d += `"a${i}",`; i++; }
    expect(time('pyproject.toml', s.replace('dependencies=[]', `dependencies=[${d}]`))).toBeLessThan(3000);
    const o: Record<string, unknown> = {}; for (let k = 0; k < 20000; k++) o[`p${k}`] = { q: { '.': '1', r: '2' } };
    expect(time('package.json', JSON.stringify({ overrides: o }))).toBeLessThan(3000);
  });

  it('last round: Hatch is an allowlist, a Poetry git entry is compared whole, a marker stays with its url, archives and node_modules paths', () => {
    const show = (file: string, text: string) => { const r = readList(file, text); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}`) : []; };
    const fails = (file: string, text: string) => expect(readList(file, text).ok, text).toBe(false);
    // Hatch: only build, metadata and version, and nothing in them that adds packages
    fails('pyproject.toml', '[tool.hatch.env]\nrequires = ["made-up-plugin"]\n');
    fails('pyproject.toml', '[tool.hatch.metadata.hooks.custom]\ndependencies = ["made-up-evil"]\n');
    expect(show('pyproject.toml', '[project]\ndependencies = ["requests"]\n[tool.hatch.version]\npath = "src/x/__init__.py"\n[tool.hatch.build.targets.wheel]\npackages = ["src/x"]\n[tool.hatch.metadata]\nallow-direct-references = true\n')).toEqual(['requests']);
    // Poetry: a change to rev, branch, tag or subdirectory is a different entry
    const git = (extra: string) => show('pyproject.toml', `${POETRY_BACKEND}[tool.poetry.dependencies]\nx = { git = "https://example.invalid/x.git"${extra} }\n`)[0];
    expect(new Set([git(''), git(', rev = "abc"'), git(', branch = "dev"'), git(', subdirectory = "sub"')]).size).toBe(4);
    expect(git(', tag = "v1"')).toBe('x from [{"git":"https://example.invalid/x.git","tag":"v1"}]!');
    // a ';' straight after the url stays with it
    expect(show('pyproject.toml', '[project]\ndependencies = ["x @ https://example.invalid/x.whl;python_version>\'3\'"]\n')).toEqual(["x @ https://example.invalid/x.whl;python_version>'3'!"]);
    // archives are the project's own files; a path into node_modules can't be checked
    expect(show('requirements.txt', 'foo-1.0-py3-none-any.whl\nbar-2.0.tar.gz\nbaz.zip\nrequests\n')).toEqual(['requests']);
    expect(show('package.json', JSON.stringify({ dependencies: { a: 'a-1.0.0.tgz', b: 'vendor/b.tar.gz', c: 'https://example.invalid/c.tgz' } }))).toEqual(['c from https://example.invalid/c.tgz!']);
    fails('package.json', JSON.stringify({ dependencies: { a: 'file:node_modules/evil' } }));
    fails('package.json', JSON.stringify({ dependencies: { a: 'link:./node_modules/evil' } }));
    fails('package.json', JSON.stringify({ dependencies: { a: 'node_modules/evil/evil-1.0.0.tgz' } }));
  });

  it('last round: a removed settings file, setup.py, any requirements or constraints name, and a file a requirements file includes', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    let list: Array<[string, string]> = [];
    let tracked: string[] = [];
    let greps = '';
    let revParse = 0;
    const blobReads: string[] = [];
    const blobs: Record<string, string> = {};
    const run = async (spec: { command: string }) => {
      const key = /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const raw = /cat-file' 'blob' '([^']*)'/.exec(spec.command)?.[1];
      if (raw) blobReads.push(raw);
      let text = '';
      if (/'--cached'/.test(spec.command)) text = list.map(([st, f]) => `:100644 ${st === 'L' ? '120000' : '100644'} 0 0 ${st === 'L' ? 'A' : st}\0${f}\0`).join('');
      else if (/'ls-files'/.test(spec.command)) text = tracked.map((f) => `${f}\0`).join('');
      else if (/'rev-parse'/.test(spec.command)) return { command: spec.command, cwd: project, exitCode: revParse, signal: null, timedOut: false, cancelled: false, output: revParse ? '' : 'abc123\n', truncated: false, totalBytes: 7, startedAt: 0, endedAt: 0 };
      else if (/'grep'/.test(spec.command)) return { command: spec.command, cwd: project, exitCode: greps ? 0 : 1, signal: null, timedOut: false, cancelled: false, output: greps, truncated: false, totalBytes: greps.length, startedAt: 0, endedAt: 0 };
      else if (key !== undefined && key in blobs) text = blobs[key];
      return { command: spec.command, cwd: project, exitCode: text || /'diff'|'ls-files'/.test(spec.command) ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    const added = async () => { const r = await addedInCommit(project, false, run as never); return r.ok ? r.refs.map((x) => `${x.name}${x.outside ? '!' : ''}`) : r.why; };
    // the review's case: deleting a settings file asks; deleting a list does not
    list = [['D', '.npmrc'], ['D', 'uv.toml'], ['D', 'package.json']];
    expect(await added()).toEqual(['package settings file removed: .npmrc!', 'package settings file removed: uv.toml!']);
    list = [['M', 'sub/.pnpmfile.cjs']];
    expect(await added()).toEqual(['package settings file changed: sub/.pnpmfile.cjs!']);
    list = [['M', 'setup.py']];
    expect(await added()).toMatch(/setup\.py names dependencies in a form this check does not read/);
    list = [['A', 'dev-Constraints.IN'], ['A', 'requirements-test.in']];
    blobs[':dev-Constraints.IN'] = 'made-up-one\n';
    blobs[':requirements-test.in'] = 'made-up-two\n';
    expect(await added()).toEqual(['made-up-one', 'made-up-two']);
    // includes are not followed: when a requirements file in the last commit could include another file, a commit changing a
    // file that could be one (.txt, .in, .pip, .lst, .cfg, no extension) can't be checked
    list = [['M', 'deps/base.lst'], ['M', 'README.md']];
    tracked = ['requirements.txt', 'deps/base.lst', 'README.md'];
    greps = 'HEAD:requirements.txt\0';
    expect(await added()).toMatch(/a requirements file includes other files; this check doesn't follow includes/);
    list = [['M', 'Makefile']];
    expect(await added()).toMatch(/includes other files/);
    list = [['M', 'README.md'], ['M', 'src/app.py']];
    expect(await added()).toEqual([]); // not a file an include could name
    list = [['M', 'deps/base.lst']];
    greps = '';
    expect(await added()).toEqual([]); // no include-like token anywhere
    revParse = 1;
    greps = 'HEAD:requirements.txt\0';
    expect(await added()).toEqual([]); // a first commit: no last-commit copies
    revParse = 2;
    expect(await added()).toMatch(/could not say whether the project has a last commit/);
    revParse = 0;
    greps = '';
    // a list, settings file or setup file staged as a link, and a name that is not UTF-8
    list = [['L', 'requirements.txt']];
    expect(await added()).toMatch(/requirements\.txt is staged as a link/);
    list = [['L', '.npmrc']];
    expect(await added()).toMatch(/staged as a link/);
    list = [['M', 'requirements\uFFFD.txt']];
    expect(await added()).toMatch(/not plain UTF-8/);
    // the staged copy is read as stage 0 of the literal path
    list = [['A', '0:requirements.txt']];
    blobs[':0:requirements.txt'] = 'made-up-four\n';
    blobReads.length = 0;
    expect(await added()).toEqual(['made-up-four']);
    expect(blobReads).toContain(':0:0:requirements.txt');
    // git commit -a: a name in both the staged and the working copy is one item
    list = [['M', 'requirements.txt']];
    blobs[':0:requirements.txt'] = 'made-up-five\n';
    blobs[':requirements.txt'] = 'made-up-five\n';
    fs.writeFileSync(path.join(project, 'requirements.txt'), 'made-up-five\n');
    const both = await addedInCommit(project, true, run as never);
    expect(both.ok && both.refs.map((x) => x.name)).toEqual(['made-up-five']);
    fs.rmSync(path.join(project, 'requirements.txt'));
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('a 1 MB list is read in bounded time', () => {
    const t0 = performance.now();
    namesIn('requirements.txt', 'a'.repeat(1024 * 1024));
    namesIn('requirements.txt', `${'x==1\n'.repeat(200_000)}`);
    namesIn('pyproject.toml', `[project]\ndependencies = [${'"'.repeat(1024 * 1024)}`);
    namesIn('pyproject.toml', `[tool.poetry.dependencies]\n${'a'.repeat(1024 * 1024)} = 1`);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('the packages a commit adds: staged lists against the last commit (git through the sandboxed runner, faked here)', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const blobs: Record<string, string> = {
      'HEAD:package.json': JSON.stringify({ dependencies: { react: '^18' } }),
      ':package.json': JSON.stringify({ dependencies: { react: '^18', 'made-up-thing': '^1' } }),
    };
    const runs: string[] = [];
    const run = async (spec: { command: string; sandbox?: string }) => {
      runs.push(spec.command);
      expect(spec.sandbox).toBe('require');
      const out = /diff' '--cached/.test(spec.command) ? ':100644 100644 0 0 M\0package.json\0:100644 100644 0 0 M\0node_modules/x/package.json\0:100644 100644 0 0 M\0README.md\0' : /cat-file' 'blob' '(?::0)?([^']*)'/.exec(spec.command)?.[1];
      const text = out === undefined ? '' : out in blobs ? blobs[out] : out.includes('\0') ? out : '';
      return { command: spec.command, cwd: project, exitCode: text || /diff|'ls-files'/.test(spec.command) ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    const r = await addedInCommit(project, false, run as never);
    expect(r).toMatchObject({ ok: true, files: ['package.json'] });
    expect(r.ok && r.refs.map((x) => x.name)).toEqual(['made-up-thing']);
    expect(runs.every((c) => c.startsWith("'git' '-c' 'core.fsmonitor=false'"))).toBe(true);
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });

  it('a commit that changes more dependency lists than one check reads is not let through as checked', async () => {
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const lists = Array.from({ length: 21 }, (_, i) => `pkg${String(i).padStart(2, '0')}/package.json`);
    const run = async (spec: { command: string }) => {
      // every staged list must be read whole now (a blob git can't give is "could not check"): each is an empty package.json
      const text = /diff' '--cached/.test(spec.command) ? lists.map((l) => `:100644 100644 0 0 M\0${l}\0`).join('') : /'cat-file' 'blob' ':0:/.test(spec.command) ? '{}' : '';
      return { command: spec.command, cwd: project, exitCode: /diff/.test(spec.command) || text ? 0 : 128, signal: null, timedOut: false, cancelled: false, output: text, truncated: false, totalBytes: text.length, startedAt: 0, endedAt: 0 };
    };
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: false, why: expect.stringMatching(/21 dependency lists.*20/) });
    lists.pop();
    expect(await addedInCommit(project, false, run as never)).toMatchObject({ ok: true });
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });
  });
});

describe('the hold', () => {
  it('a clean package goes with an Activity line; nothing is held', async () => {
    replies['https://registry.npmjs.org/left-pad'] = npmDoc(NOW - 3000 * DAY);
    replies['https://api.osv.dev/v1/query'] = osv([]);
    const r = await check(session(), 'npm install left-pad', [{ ecosystem: 'npm', name: 'left-pad' }]);
    expect(r).toMatchObject({ action: 'go', lines: [expect.stringMatching(/left-pad \(npm\): exists/)] });
  });

  it('a made-up name is held on the typed-approval card; approving it remembers it as missing, and it asks again once the name exists', async () => {
    const sid = session();
    const cmd = 'npm install reqeusts-pdf';
    const r = await check(sid, cmd, [{ ecosystem: 'npm', name: 'reqeusts-pdf' }]);
    expect(r.action).toBe('wait');
    const [h] = await card(sid);
    expect(h).toMatchObject({ word: 'new-package', shown: cmd, hash: sha256(cmd), reasons: [expect.stringMatching(/reqeusts-pdf \(npm\): NOT FOUND/)] });
    // Risk-tiered approvals' routes don't see it (each feature answers only its own).
    expect(holdsFor(t.ctx).list(sid)).toEqual([]);
    expect((await answer(h.id, 'approve', 'new-package', 'f'.repeat(64))).statusCode).toBe(409);
    expect((await answer(h.id, 'approve', 'yes', h.hash)).statusCode).toBe(400);
    expect((await answer(h.id, 'approve', 'new-package', h.hash)).statusCode).toBe(200);
    expect((await mod('/api/mod/package-check/wait', { sessionId: sid, holdId: h.id, command: cmd })).json()).toMatchObject({ action: 'allow' });
    expect([...acceptedOf(t.ctx, project)]).toEqual(['missing:npm:reqeusts-pdf']);
    // Still missing: it is looked up again, and passes with a line saying so.
    clearCache(t.ctx);
    asked.length = 0;
    expect(await check(session(), cmd, [{ ecosystem: 'npm', name: 'reqeusts-pdf' }])).toMatchObject({ action: 'go', lines: [expect.stringMatching(/still not in the registry; you approved it/)] });
    expect(asked[0]).toBe('GET https://registry.npmjs.org/reqeusts-pdf');
    // Someone registers the name: it asks again, and says why.
    clearCache(t.ctx);
    replies['https://registry.npmjs.org/reqeusts-pdf'] = npmDoc(NOW - 400 * DAY);
    replies['https://api.osv.dev/v1/query'] = osv([]);
    const sid2 = session();
    expect((await check(sid2, cmd, [{ ecosystem: 'npm', name: 'reqeusts-pdf' }])).action).toBe('wait');
    const [h2] = await card(sid2);
    expect(h2.reasons[0]).toMatch(/was NOT FOUND when you approved it, and now it exists/);
    await answer(h2.id, 'approve', 'new-package', h2.hash);
    expect(acceptedOf(t.ctx, project).has('found:npm:reqeusts-pdf')).toBe(true);
    expect(await check(session(), cmd, [{ ecosystem: 'npm', name: 'reqeusts-pdf' }])).toMatchObject({ action: 'go' });
    expect((await post('/api/package-check/forget', {})).json().forgotten).toBeGreaterThan(0);
    expect(acceptedOf(t.ctx, project).size).toBe(0);
  });

  it('an approved advisory counts for that version only; a package that could not be checked is never remembered', async () => {
    replies['https://registry.npmjs.org/advised'] = npmDoc(NOW - 900 * DAY, '2.0.0');
    replies['https://api.osv.dev/v1/query'] = osv(['GHSA-aaaa-bbbb-cccc']);
    const cmd = 'npm install advised';
    const sid = session();
    await check(sid, cmd, [{ ecosystem: 'npm', name: 'advised' }]);
    const [h] = await card(sid);
    await answer(h.id, 'approve', 'new-package', h.hash);
    expect(acceptedOf(t.ctx, project).has('adv:npm:advised@2.0.0')).toBe(true);
    expect(await check(session(), cmd, [{ ecosystem: 'npm', name: 'advised' }])).toMatchObject({ action: 'go', lines: [expect.stringMatching(/which you approved for this project/)] });
    // A newer version with an advisory asks again.
    clearCache(t.ctx);
    replies['https://registry.npmjs.org/advised'] = npmDoc(NOW - 900 * DAY, '2.1.0');
    const sid2 = session();
    expect((await check(sid2, 'npm install advised', [{ ecosystem: 'npm', name: 'advised' }])).action).toBe('wait');
    for (const x of await card(sid2)) await answer(x.id, 'refuse', '', x.hash);
    // Could not check, set to ask: approving it remembers nothing.
    await putFeatureSettings(app, login(), 'package-check', { whenUnchecked: 'ask' });
    try {
      const before = acceptedOf(t.ctx, project).size;
      const sid3 = session();
      const down = 'npm install flaky-thing';
      replies['https://registry.npmjs.org/flaky-thing'] = { status: 503, text: '' };
      expect((await check(sid3, down, [{ ecosystem: 'npm', name: 'flaky-thing' }])).action).toBe('wait');
      const [h3] = await card(sid3);
      await answer(h3.id, 'approve', 'new-package', h3.hash);
      expect(acceptedOf(t.ctx, project).size).toBe(before);
    } finally { await putFeatureSettings(app, login(), 'package-check', {}); }
    await post('/api/package-check/forget', {});
  });

  it('a package from the command\'s own index, or a scope the project\'s .npmrc sends elsewhere, is not looked up publicly and asks', async () => {
    fs.writeFileSync(path.join(project, '.npmrc'), '@acme:registry=https://npm.example.invalid/\n');
    try {
      const r = await check(session(), 'npm install @acme/lib', [{ ecosystem: 'npm', name: '@acme/lib' }]);
      expect(r.action).toBe('wait');
      const r2 = await check(session(), 'pip install -i https://pypi.example.invalid my-lib', [{ ecosystem: 'pypi', name: 'my-lib', custom: true }]);
      expect(r2.action).toBe('wait');
      expect(asked).toEqual([]);
    } finally { fs.rmSync(path.join(project, '.npmrc'), { force: true }); }
  });

  it('the .npmrc registry line is parsed by host: only the public registry, written exactly, keeps the check on', () => {
    const dir = fs.mkdtempSync(path.join(root, 'npmrc-'));
    const scopes = (text: string) => { fs.writeFileSync(path.join(dir, '.npmrc'), text); return [...privateScopes(dir)]; };
    expect(scopes('registry=https://registry.npmjs.org/\n')).toEqual([]);
    expect(scopes('registry=https://evil.example.invalid/registry.npmjs.org/\n')).toEqual(['*']);
    expect(scopes('registry=https://registry.npmjs.org.example.invalid/\n')).toEqual(['*']);
    expect(scopes('registry=${MY_REGISTRY}\n')).toEqual(['*']);
    expect(scopes('@acme:registry=https://registry.npmjs.org/\n@other:registry=https://npm.example.invalid/\n')).toEqual(['@other']);
    expect(isPublicNpmRegistry('http://registry.npmjs.org/')).toBe(false);
    // Quoted, spaced or upper-case keys, ${...} keys and config-file keys can't turn the check off.
    expect([...npmrcScopes('"registry"=https://npm.example.invalid/\n')]).toEqual(['*']);
    expect([...npmrcScopes("'registry' = https://npm.example.invalid/\n")]).toEqual(['*']);
    expect([...npmrcScopes('REGISTRY=https://npm.example.invalid/\n')]).toEqual(['*']);
    expect([...npmrcScopes('"@acme:registry"=https://npm.example.invalid/\n')]).toEqual(['@acme']);
    expect([...npmrcScopes('${KEY}=https://npm.example.invalid/\n')]).toEqual(['*']);
    expect([...npmrcScopes('userconfig=/elsewhere/.npmrc\n')]).toEqual(['*']);
    expect([...npmrcScopes('; registry=https://npm.example.invalid/\n//registry.npmjs.org/:_authToken=x\n')]).toEqual([]);
    // The user's ~/.npmrc counts too.
    const home = fs.mkdtempSync(path.join(root, 'home-'));
    fs.writeFileSync(path.join(home, '.npmrc'), 'registry=https://npm.example.invalid/\n');
    fs.writeFileSync(path.join(dir, '.npmrc'), '');
    setNpmrcHomeForTests(home);
    try { expect([...privateScopes(dir)]).toEqual(['*']); } finally { setNpmrcHomeForTests(null); }
    // A .npmrc that is there but can't be read (here a link) fails closed.
    fs.rmSync(path.join(dir, '.npmrc'));
    fs.symlinkSync('/dev/null', path.join(dir, '.npmrc'));
    expect([...privateScopes(dir)]).toEqual(['*']);
  });

  it('a custom-index package asks even when packages that could not be checked are set to let go', async () => {
    const [f] = await checkAll(t.ctx, [{ ecosystem: 'npm', name: 'left-pad', custom: true }], { ...DEFAULT_SETTINGS, whenUnchecked: 'let-go' }, project, async () => { throw new Error('no lookup expected'); });
    expect(f).toMatchObject({ asks: true, approves: [] });
  });

  it('one deadline for the whole check: past it, the command is refused rather than held late', async () => {
    setDeadlineForTests(200);
    try {
      // A name the registry has (it would pass in time), and a missing one: both answer after the deadline, and the abort
      // cuts them off as the real fetcher does ("could not check"). The default setting lets could-not-check go, yet past
      // the deadline the command is refused all the same.
      replies['https://registry.npmjs.org/slow'] = () => new Promise((r) => setTimeout(() => r(npmDoc(NOW - 3000 * DAY)), 400));
      replies['https://registry.npmjs.org/slow-missing'] = () => new Promise((r) => setTimeout(() => r({ status: 404, text: '{}' }), 400));
      replies['https://api.osv.dev/v1/query'] = osv([]);
      for (const name of ['slow', 'slow-missing']) {
        clearCache(t.ctx);
        const r = await check(session(), `npm install ${name}`, [{ ecosystem: 'npm', name }]);
        expect(r).toMatchObject({ action: 'deny', why: expect.stringMatching(/ran out of time/) });
      }
      // A package not reached before the deadline ("not checked in time", let go by default) is refused too.
      const r = await check(session(), 'npm install slow other', [{ ecosystem: 'npm', name: 'slow' }, { ecosystem: 'npm', name: 'other-pkg' }]);
      expect(r).toMatchObject({ action: 'deny', why: expect.stringMatching(/ran out of time/) });
    } finally { setDeadlineForTests(null); }
  });

  it('each feature\'s routes see only its own holds', async () => {
    const sid = session();
    const cmd = 'npm install zz-cross';
    await check(sid, cmd, [{ ecosystem: 'npm', name: 'zz-cross' }]);
    const [h] = await card(sid);
    // Risk-tiered approvals' routes on a package hold: unknown and 404.
    await setFeature(app, login(), 'risk-approvals', true);
    try {
      expect((await mod('/api/mod/risk-approvals/wait', { sessionId: sid, holdId: h.id, command: cmd })).json()).toMatchObject({ action: 'unknown' });
      expect((await post('/api/risk-approvals/answer', { id: h.id, answer: 'approve', typed: 'new-package', hash: h.hash })).statusCode).toBe(404);
      // And the reverse: a risky-command hold is unknown to the package routes.
      const rh = (await mod('/api/mod/risk-approvals/hold', { sessionId: sid, command: 'git push -f', classes: ['force-push'] })).json();
      expect(rh.action).toBe('wait');
      expect((await mod('/api/mod/package-check/wait', { sessionId: sid, holdId: rh.holdId, command: 'git push -f' })).json()).toMatchObject({ action: 'unknown' });
      expect((await answer(rh.holdId, 'approve', 'force-push', sha256('git push -f'))).statusCode).toBe(404);
      await post('/api/risk-approvals/answer', { id: rh.holdId, answer: 'refuse', typed: '', hash: sha256('git push -f') });
    } finally { await setFeature(app, login(), 'risk-approvals', false); }
    await answer(h.id, 'refuse', '', h.hash);
  });

  it('only the person may read or answer; refused, the bridge is told why', async () => {
    const sid = session();
    const cmd = 'pip install not-a-real-pkg-zz';
    await check(sid, cmd, [{ ecosystem: 'pypi', name: 'not-a-real-pkg-zz' }]);
    const [h] = await card(sid);
    expect((await app.inject({ method: 'GET', url: `/api/package-check?session=${sid}`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: sid }));
    try { expect((await answer(h.id, 'approve', 'new-package', h.hash)).statusCode).toBe(403); } finally { setCallingPane(null); }
    expect((await answer(h.id, 'refuse', '', h.hash)).statusCode).toBe(200);
    expect((await mod('/api/mod/package-check/wait', { sessionId: sid, holdId: h.id, command: cmd })).json()).toMatchObject({ action: 'deny' });
    // A wait for another command, or through Risk-tiered approvals' route, gets nothing from it.
    expect((await mod('/api/mod/package-check/wait', { sessionId: sid, holdId: h.id, command: 'pip install x' })).json()).toMatchObject({ action: 'unknown' });
  });

  it('outside sources, unreadable commands, too many packages and bad names ask; offline lets go with a line unless set to ask', async () => {
    const sid = session();
    const outside = await check(sid, 'npm install github:u/r', [{ ecosystem: 'npm', name: 'github:u/r', outside: true }]);
    expect(outside.action).toBe('wait');
    const unreadable = await check(sid, 'cat x | xargs npm install', [], { unreadable: true });
    expect(unreadable.action).toBe('wait');
    const bad = await check(sid, 'npm install a$b', [{ ecosystem: 'npm', name: 'a$b' }]);
    expect(bad.action).toBe('wait');
    const reasons = (await card(sid)).map((h) => h.reasons[0]).join(' | ');
    expect(reasons).toMatch(/outside the npm registry/);
    expect(reasons).toMatch(/couldn't read the whole command/);
    expect(reasons).toMatch(/not a name its package registry could have/);
    for (const h of await card(sid)) await answer(h.id, 'refuse', '', h.hash);
    const many = Array.from({ length: 31 }, (_, i) => ({ ecosystem: 'npm', name: `p${i}` }));
    for (let i = 0; i < 31; i++) { replies[`https://registry.npmjs.org/p${i}`] = npmDoc(NOW - 900 * DAY); }
    replies['https://api.osv.dev/v1/query'] = osv([]);
    const sid2 = session();
    expect((await check(sid2, 'npm install p0 ...', many)).action).toBe('wait');
    expect((await card(sid2))[0].reasons[0]).toMatch(/more than 30 packages/);
    for (const h of await card(sid2)) await answer(h.id, 'refuse', '', h.hash);
    expect((await putFeatureSettings(app, login(), 'package-check', { offline: true })).statusCode).toBe(200);
    try {
      asked.length = 0;
      expect(await check(session(), 'npm install anything', [{ ecosystem: 'npm', name: 'anything' }])).toMatchObject({ action: 'go', lines: [expect.stringMatching(/not checked/)] });
      expect(asked).toEqual([]);
      expect((await putFeatureSettings(app, login(), 'package-check', { offline: true, whenUnchecked: 'ask' })).statusCode).toBe(200);
      const sid3 = session();
      expect((await check(sid3, 'npm install anything', [{ ecosystem: 'npm', name: 'anything' }])).action).toBe('wait');
      for (const h of await card(sid3)) await answer(h.id, 'refuse', '', h.hash);
    } finally { await putFeatureSettings(app, login(), 'package-check', {}); }
  });

  it('shows in Needs you while it waits', async () => {
    const sid = session();
    await check(sid, 'npm install zz-made-up', [{ ecosystem: 'npm', name: 'zz-made-up' }]);
    const [h] = await card(sid);
    const row = waiting(t.ctx).list(Date.now()).items.find((i) => i.key === `pkg:${h.id}`);
    expect(row).toMatchObject({ kind: 'risk', sessionId: sid, text: expect.stringMatching(/^Type new-package to let it add packages: zz-made-up \(npm\): NOT FOUND/) });
    await answer(h.id, 'refuse', '', h.hash);
  });
});

describe('turned off', () => {
  it('every route answers the marked 404, so the bridge lets installs go as before', async () => {
    expect((await setFeature(app, login(), 'package-check', false)).statusCode).toBe(200);
    try {
      const r = await mod('/api/mod/package-check/check', { sessionId: session(), command: 'npm install x', packages: [] });
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('package-check');
      expect((await get('/api/package-check')).statusCode).toBe(404);
    } finally { await setFeature(app, login(), 'package-check', true); }
  });
});
