import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setEvalHeldForTests } from '../src/lib/evalHold.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mods, killFrom, type LiveSession } from '../src/services/mods/index.js';
import { fingerprint } from '../src/services/mods/store.js';
import { LICENSE_ALLOWED, SHELF, licenseMismatch, shelfRowId, type ShelfEntry } from '../src/services/mods/shelf.js';
import type { CatalogueRow, Pin, RunClaude, StaticScan, ValidateReport, Verdict } from '../src/services/mods/types.js';

// The Mods service: Install freezes one exact version, checks it and waits for the owner's
// decision; Turn on puts it on for one project; launches load only approved, unchanged mods; updates review only the
// change and never apply themselves; Emergency off restarts the sessions that loaded it.

const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);
const pinOf = (commit = C1): Pin => ({ repo: 'someone/demo-mod', commit, path: '.' });
const rowOf = (commit = C1, over: Partial<CatalogueRow> = {}): CatalogueRow => ({
  id: 'gh:someone/demo-mod:.', name: 'demo-mod', description: 'A demo', author: 'Someone', homepage: null, pin: pinOf(commit), stars: 3, installs: null,
  updatedAt: null, reach: { level: 1, name: 'reads', labels: [] }, check: 'passed', draws: ['Pane'], calls: [], community: true, anthropic: null,
  license: 'MIT', archived: false, installable: true, ...over,
});
const verdictOf = (over: Partial<Verdict> = {}): Verdict => ({
  summary: 'It draws a pane.', recommendation: 'ok',
  reaches: { files: no(), programs: no(), network: no(), environment: no() }, dataGoesTo: 'Nowhere off this computer',
  secrets: { touches: false, what: '' }, offLimits: { touches: false, what: '' }, changesClaude: 'Nothing', concerns: [], filesRead: 2, needsColumns: 110, ...over,
});
function no() { return { uses: false, what: '', why: '' }; }
const scan: StaticScan = {
  files: [], textBytes: 0,
  hits: { files: [], programs: [], network: [], environment: [], secrets: [], offLimits: [], obscure: [], downloads: [] },
  counts: { files: 0, programs: 0, network: 0, environment: 0, secrets: 0, offLimits: 0, obscure: 0, downloads: 0 },
  hitFiles: { files: [], programs: [], network: [], environment: [], secrets: [], offLimits: [], obscure: [], downloads: [] },
};
const okValidate: ValidateReport = { ok: true, errors: [], warnings: [], notes: [] };

let root: string;
let dir: string;
let project: string;
let other: string;
let row: CatalogueRow;
let live: LiveSession[];
let restarted: string[];
let validate: ValidateReport;
let verdict: Verdict;
let downloads: Pin[];
let reviewed: string[];
let gate: Promise<void> | null;
let onRepo: boolean;
let detailsCalls: string[];
let detailsAnswer: () => { code: number | null; stdout: string; stderr: string };
const DETAILS = '2.1.321 (Claude Code)\ndemo-mod 1.0.0\n\nComponent inventory\n  Skills (1)  hello\n  Agents (0)\n  Hooks (1)  SessionStart  (harness-only — no model context cost)\n  MCP servers (0)\n  LSP servers (0)\n\nProjected token cost\n  Always-on:   ~30 tok   added to every session\n';

const make = () => new Mods({
  dir,
  catalogue: {
    rows: async () => ({ rows: [row], sources: { community: { ok: true, count: 1, fetchedAt: 1 }, anthropic: { ok: true, count: 0, fetchedAt: 1 } } }),
    page: async () => ({ total: 1, offset: 0, rows: [], sources: { community: { ok: true, count: 1, fetchedAt: 1 }, anthropic: { ok: true, count: 0, fetchedAt: 1 } } }),
    row: async (id: string) => (id === row.id ? row : null),
  },
  runClaude: (async () => ({ code: 0, stdout: '', stderr: '' })) as RunClaude,
  sessions: () => live,
  restart: async (tmux, o) => { restarted.push(o?.force ? `${tmux} (forced)` : tmux); return { tmux, sessionId: 'x' }; },
  home: path.join(root, 'home'),
  killLeftovers: () => 0,
  runDetails: async (...a) => { detailsCalls.push(a[0]); return detailsAnswer(); },
  store: {
    commitOnRepo: async () => (onRepo ? { ok: true as const } : { ok: false as const, why: 'Not part of its history' }),
    downloadPinned: async (pin: Pin, work: string) => {
      downloads.push(pin);
      if (gate) await gate;
      const x = path.join(work, 'x');
      fs.mkdirSync(path.join(x, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(x, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo-mod' }));
      fs.writeFileSync(path.join(x, 'register.ts'), `export default () => {} // ${pin.commit}\n`);
      return x;
    },
  },
  review: {
    validatePlugin: async () => validate,
    staticScan: () => scan,
    reviewMod: async (i) => { reviewed.push(`install:${i.pin.commit}`); return { verdict, raw: 'raw text' }; },
    reviewUpdate: async (i) => { reviewed.push(`update:${i.oldVerdict.summary}`); return { verdict: { ...verdict, summary: 'Updated.' }, raw: 'raw2' }; },
    secretPathsFor: () => [],
    offLimitsNames: () => [],
  },
});

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwmodssvc-')));
  dir = path.join(root, 'mods');
  project = path.join(root, 'projects', 'demo');
  other = path.join(root, 'projects', 'other');
  row = rowOf();
  live = []; restarted = []; downloads = []; reviewed = [];
  validate = okValidate; verdict = verdictOf(); gate = null; onRepo = true;
  detailsCalls = []; detailsAnswer = () => ({ code: 0, stdout: DETAILS, stderr: '' });
});
afterEach(() => {
  const unlock = (d: string) => { try { fs.chmodSync(d, 0o700); for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.lstatSync(p).isDirectory()) unlock(p); } } catch { /* gone */ } };
  unlock(root);
  fs.rmSync(root, { recursive: true, force: true });
});

const installReady = async (m: Mods) => {
  const job = await m.install(row.id, project);
  await m.idle();
  return m.reg.job(job.id)!;
};

describe('Install', () => {
  it('downloads the pinned version, checks it, freezes it read-only and waits for a decision', async () => {
    const m = make();
    const j = await installReady(m);
    expect(j.stage).toBe('ready');
    expect(downloads).toEqual([pinOf()]);
    expect(reviewed).toEqual([`install:${C1}`]);
    expect(j.verdict?.summary).toBe('It draws a pane.');
    expect(j.turnOn).toEqual({ allowed: true });
    const rec = m.reg.mod(j.key!)!;
    expect(rec.status).toBe('pending');
    expect(rec.needsColumns).toBe(110);
    const frozen = path.join(dir, 'store', j.key!);
    expect(fs.statSync(path.join(frozen, 'register.ts')).mode & 0o777).toBe(0o444);
    expect(fs.statSync(frozen).mode & 0o777).toBe(0o555);
    expect(rec.fingerprint).toBe(fingerprint(frozen).hash);
    // Pending: not loaded anywhere yet, and nothing of it is left in the work folder.
    expect(m.forLaunch(project).dirs).toEqual([]);
    expect(fs.readdirSync(path.join(dir, 'work'))).toEqual([]);
    expect(m.check(j.key!).raw).toBe('raw text');
  });

  it('refuses a row already in My mods, one already being installed, and one that is not installable', async () => {
    const m = make();
    gate = new Promise(() => undefined); // the download never finishes
    await m.install(row.id, project);
    await expect(m.install(row.id, project)).rejects.toMatchObject({ statusCode: 409 });
    row = rowOf(C1, { id: 'gh:x/y:.', pin: null, installable: false, whyNot: 'No exact version' });
    await expect(m.install(row.id, project)).rejects.toThrow('No exact version');
    await expect(m.install('gh:nobody/none:.', project)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("fails in plain words when Claude Code's own check fails, and keeps nothing", async () => {
    validate = { ok: false, errors: ['No manifest found'], warnings: [], notes: [] };
    const m = make();
    const j = await installReady(m);
    expect(j.stage).toBe('failed');
    expect(j.error).toContain("Claude Code's own check of the files failed");
    expect(j.error).toContain('No manifest found');
    expect(Object.keys(m.reg.get().mods)).toEqual([]);
    expect(fs.readdirSync(path.join(dir, 'store'))).toEqual([]);
  });

  it("refuses a community commit that isn't on the repo's own history, before downloading", async () => {
    onRepo = false;
    const m = make();
    const j = await installReady(m);
    expect(j.stage).toBe('failed');
    expect(j.error).toBe('Not part of its history');
    expect(downloads).toEqual([]);
  });

  it('Cancel stops a job and keeps nothing', async () => {
    const m = make();
    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    const job = await m.install(row.id, project);
    expect(m.cancel(job.id).stage).toBe('cancelled');
    release();
    await m.idle();
    await new Promise((r) => setTimeout(r, 20));
    expect(m.reg.job(job.id)!.stage).toBe('cancelled');
    expect(Object.keys(m.reg.get().mods)).toEqual([]);
  });

  it('runs at most two jobs at once; the rest wait in order', async () => {
    const m = make();
    gate = new Promise(() => undefined);
    const rows = ['a', 'b', 'c'].map((n) => rowOf(C1, { id: `gh:someone/${n}:.`, name: n, pin: { repo: `someone/${n}`, commit: C1, path: '.' } }));
    const all = rows;
    (m.catalogue as { row: (id: string) => Promise<CatalogueRow | null> }).row = async (id) => all.find((r) => r.id === id) ?? null;
    for (const r of rows) await m.install(r.id, project);
    expect(m.reg.get().jobs.map((j) => j.stage)).toEqual(['downloading', 'downloading', 'queued']);
  });
});

describe('behaviour tests', () => {
  // The service itself is tested with the hold lifted; the hold is tested in modsRoutes and evalRunner.
  beforeEach(() => { setEvalHeldForTests(false); });
  afterEach(() => { setEvalHeldForTests(null); });
  const CASES = [{ id: 'greets', prompt: 'Say hello.', graders: [{ type: 'regex', pattern: 'hello' }] }];
  const RESULT = JSON.stringify({ schemaVersion: 1, partial: false, claudeVersion: '2.1.321', costUsd: 0.2, aggregates: { overallScore: 1, meanDelta: 0.5 }, cases: [{ name: 'greets', aggregates: { score: 1, delta: 0.5 } }] });
  const approved = async (m: Mods) => { const j = await installReady(m); m.approve(j.id, project); return j.key!; };
  const standIn = (m: Mods, o: { hold?: Promise<void> } = {}) => {
    const seen: { args: string[]; env?: NodeJS.ProcessEnv; cwd?: string }[] = [];
    (m as unknown as { run: RunClaude }).run = async (args, opts) => {
      seen.push({ args, ...(opts?.env ? { env: opts.env } : {}), ...(opts?.cwd ? { cwd: opts.cwd } : {}) });
      if (o.hold) await o.hold;
      if (opts?.signal?.aborted) return { code: 130, stdout: '', stderr: '' };
      fs.writeFileSync(args[args.indexOf('--json') + 1]!, RESULT);
      return { code: 0, stdout: '', stderr: '' };
    };
    return seen;
  };

  it('is refused for a mod that is not approved, or whose check said not to', async () => {
    const m = make();
    const j = await installReady(m);
    expect(() => m.evalPlan(j.key!, CASES, 1)).toThrow(/Turn it on for a project first/);
    m.decline(j.id);
    verdict = verdictOf({ recommendation: 'dont' });
    row = rowOf(C2);
    const k = await installReady(m);
    expect(() => m.evalPlan(k.key!, CASES, 1)).toThrow(/Turn it on|not to turn it on/);
    expect(() => m.evalPlan('nope', CASES, 1)).toThrow();
  });

  it('shows the count, runs only when that exact count is confirmed, and keeps the result with the mod', async () => {
    const m = make(); const key = await approved(m);
    const seen = standIn(m);
    const { plan } = m.evalPlan(key, CASES, 2);
    expect(plan).toMatchObject({ agentRuns: 4, judgeCalls: 0 });
    expect(() => m.evalStart(key, CASES, 2, 3)).toThrow(/count changed/);
    expect(seen).toEqual([]);
    expect(m.evalStart(key, CASES, 2, 4)).toMatchObject({ running: true });
    expect(m.evalStatus(key).running).toMatchObject({ plan: { agentRuns: 4 } });
    await m.evalIdle();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.args).toContain('--no-publish');
    expect(seen[0]!.env).toBeDefined();
    expect(Object.keys(seen[0]!.env!).filter((k) => /CODEWORKS|TOKEN|KEY/i.test(k))).toEqual([]);
    const st = m.evalStatus(key);
    expect(st.running).toBeNull();
    expect(st.last).toMatchObject({ outcome: { ok: true, summary: { meanDelta: 0.5 } }, plan: { agentRuns: 4 } });
    // The frozen copy is untouched and still loads.
    expect(fs.existsSync(path.join(dir, 'store', key, 'evals'))).toBe(false);
    expect(m.project(project).on[0]?.refused).toBeUndefined();
  });

  it('one test at a time, Stop works, and a mod being tested cannot be removed', async () => {
    const m = make(); const key = await approved(m);
    let release!: () => void; const hold = new Promise<void>((r) => { release = r; });
    standIn(m, { hold });
    m.evalStart(key, CASES, 1, 2);
    expect(() => m.evalStart(key, CASES, 1, 2)).toThrow(/already running/);
    m.turnOff(project, key, false);
    expect(() => m.remove(key)).toThrow(/test of it is running|loaded/);
    m.evalCancel(key); release();
    await m.evalIdle();
    expect(m.evalStatus(key).last?.outcome).toMatchObject({ ok: false, why: 'Stopped.' });
  });

  it('runs as a process group with a time limit that grows with the runs, and no CLAUDE_CONFIG_DIR unless the account has one', async () => {
    const m = make(); const key = await approved(m);
    const opts: Array<{ group?: boolean; timeoutMs?: number; env?: NodeJS.ProcessEnv }> = [];
    (m as unknown as { run: RunClaude }).run = async (args, o) => { opts.push({ ...(o?.group ? { group: true } : {}), ...(o?.timeoutMs ? { timeoutMs: o.timeoutMs } : {}), ...(o?.env ? { env: o.env } : {}) }); fs.writeFileSync(args[args.indexOf('--json') + 1]!, RESULT); return { code: 0, stdout: '', stderr: '' }; };
    const was = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = '/somewhere/else';
    try {
      (m as unknown as { deps: { reviewEnv: () => Promise<NodeJS.ProcessEnv> } }).deps.reviewEnv = async () => ({});
      m.evalStart(key, CASES, 1, 2); await m.evalIdle();
      (m as unknown as { deps: { reviewEnv: () => Promise<NodeJS.ProcessEnv> } }).deps.reviewEnv = async () => ({ CLAUDE_CONFIG_DIR: '/acct' });
      m.evalStart(key, CASES, 3, 6); await m.evalIdle();
    } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; }
    expect(opts.map((o) => o.group)).toEqual([true, true]);
    expect(opts[0]!.env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(opts[1]!.env!.CLAUDE_CONFIG_DIR).toBe('/acct');
    expect(opts[0]!.timeoutMs).toBe(600_000 + 2 * 300_000);
    expect(opts[1]!.timeoutMs).toBe(600_000 + 6 * 300_000);
  });

  it('no install starts while a test runs, and the queue goes on when it ends', async () => {
    const m = make(); const key = await approved(m);
    let release!: () => void; const hold = new Promise<void>((r) => { release = r; });
    standIn(m, { hold });
    m.evalStart(key, CASES, 1, 2);
    row = rowOf(C2, { id: 'gh:someone/other:.', name: 'other-mod' });
    const job = await m.install(row.id, project);
    await new Promise((r) => setTimeout(r, 60));
    expect(m.reg.job(job.id)!.stage).toBe('queued');
    expect(downloads).toHaveLength(1);
    release(); await m.evalIdle(); await m.idle();
    expect(m.reg.job(job.id)!.stage).toBe('ready');
  });

  it('Emergency off of a mod under test stops the test and answers only after its process tree has ended', async () => {
    const m = make(); const key = await approved(m);
    let release!: () => void; const hold = new Promise<void>((r) => { release = r; });
    standIn(m, { hold });
    m.evalStart(key, CASES, 1, 2);
    let answered = false;
    const off = m.turnOff(project, key, true).then(() => { answered = true; });
    await new Promise((r) => setTimeout(r, 80));
    expect(answered).toBe(false);
    expect(m.evalStatus(key).running).not.toBeNull();
    release();
    await off;
    expect(answered).toBe(true);
    expect(m.evalStatus(key).running).toBeNull();
    expect(m.evalStatus(key).last?.outcome).toMatchObject({ ok: false, why: 'Stopped.' });
  });

  it('shutting down stops a test and waits; Stop checks the key', async () => {
    const m = make(); const key = await approved(m);
    let release!: () => void; const hold = new Promise<void>((r) => { release = r; });
    standIn(m, { hold });
    m.evalStart(key, CASES, 1, 2);
    expect(() => m.evalCancel('not a key')).toThrow(/not a mod/);
    const stopped = m.evalStopAndWait();
    release(); await stopped;
    expect(m.evalStatus(key).running).toBeNull();
  });

  it('refuses a case that names a place that is off limits', async () => {
    const m = make(); const key = await approved(m);
    standIn(m);
    (m as unknown as { r: { offLimitsNames: () => string[] } }).r.offLimitsNames = () => ['forbiddenplace'];
    expect(() => m.evalPlan(key, [{ ...CASES[0]!, prompt: 'Look in ForbiddenPlace' }], 1)).toThrow(/off limits/);
  });
});

describe('the Starter shelf', () => {
  const stagedHash = (commit: string, licence?: string) => {
    const x = fs.mkdtempSync(path.join(os.tmpdir(), 'cwshelffp-'));
    fs.mkdirSync(path.join(x, '.claude-plugin'));
    fs.writeFileSync(path.join(x, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo-mod' }));
    fs.writeFileSync(path.join(x, 'register.ts'), `export default () => {} // ${commit}\n`);
    if (licence !== undefined) fs.writeFileSync(path.join(x, 'LICENSE'), licence);
    const h = fingerprint(x).hash;
    fs.rmSync(x, { recursive: true, force: true });
    return h;
  };
  const entry = (over: Partial<ShelfEntry> = {}): ShelfEntry => ({ id: 'demo-mod', stack: 'Any code', name: 'demo-mod', why: 'A demo.', pin: pinOf(), fingerprint: stagedHash(C1), pluginId: 'demo-mod@x', checkedOn: '2026-11-09', kind: 'general', license: 'MIT', licenseChecked: '2026-11-09', note: '', ...over });
  const makeWith = (shelf: ShelfEntry[]) => {
    const m = make();
    (m as unknown as { deps: { shelf: ShelfEntry[] } }).deps.shelf = shelf;
    return m;
  };

  it('installs a pinned shelf row that is not in the live lists, through the same check, and waits for a decision', async () => {
    row = rowOf('c'.repeat(40), { id: 'gh:other/other:.' }); // the live lists don't have it
    const m = makeWith([entry()]);
    expect(m.shelf().entries[0]).toMatchObject({ rowId: 'shelf:demo-mod', installedKey: null, installing: false });
    const job = await m.install('shelf:demo-mod', project);
    expect(job).toMatchObject({ rowId: 'shelf:demo-mod', pin: pinOf(), pinnedByAnthropic: false });
    await m.idle();
    const j = m.reg.job(job.id)!;
    expect(j.stage).toBe('ready');
    expect(reviewed).toEqual([`install:${C1}`]);
    expect(m.reg.mod(j.key!)!.status).toBe('pending');
    expect(m.shelf().entries[0]!.installedKey).toBe(j.key);
    await expect(m.install('shelf:demo-mod', project)).rejects.toThrow(/already/);
  });

  it('refuses files that do not hash to the shelf entry, and keeps nothing', async () => {
    const m = makeWith([entry({ fingerprint: 'f'.repeat(64) })]);
    const job = await m.install('shelf:demo-mod', project);
    await m.idle();
    const j = m.reg.job(job.id)!;
    expect(j.stage).toBe('failed');
    expect(j.error).toMatch(/not the ones its shelf entry was checked against/);
    expect(reviewed).toEqual([]);
    expect(Object.keys(m.reg.get().mods)).toEqual([]);
  });

  it('a commit that is not on the repo history is refused for a shelf row too', async () => {
    onRepo = false;
    const m = makeWith([entry()]);
    const job = await m.install('shelf:demo-mod', project);
    await m.idle();
    expect(m.reg.job(job.id)!.stage).toBe('failed');
    expect(downloads).toEqual([]);
  });

  it('an unknown shelf id is not found, and a shelf mod has no newer version: Check for updates says it is the shelf version', async () => {
    const m = makeWith([entry()]);
    await expect(m.install('shelf:nope', project)).rejects.toThrow(/isn't in the list/);
    const job = await m.install('shelf:demo-mod', project);
    await m.idle();
    const j = m.reg.job(job.id)!;
    m.approve(j.id, project);
    expect(await m.updates(j.key!, project)).toEqual({ upToDate: true, shelf: true });
  });

  it('an update job for a shelf row is hashed too: a moved pin with the wrong fingerprint fails and keeps nothing', async () => {
    const shelf = [entry()];
    const m = makeWith(shelf);
    const job = await m.install('shelf:demo-mod', project);
    await m.idle();
    m.approve(job.id, project);
    // A later release moves the pin but not the fingerprint: the new files hash differently.
    shelf[0] = entry({ pin: pinOf(C2), fingerprint: stagedHash(C1) });
    const up = await m.updates(m.mine().mods[0]!.key, project);
    expect('upToDate' in up).toBe(false);
    await m.idle();
    const j = m.reg.job((up as { id: string }).id)!;
    expect(j.stage).toBe('failed');
    expect(j.error).toMatch(/not the ones its shelf entry was checked against/);
    expect(Object.keys(m.reg.get().mods)).toHaveLength(1);
  });

  it('one plugin cannot be installed twice under two ids: a Find more row for the same repo and folder is "already in My mods"', async () => {
    const m = makeWith([entry()]);
    const job = await m.install('shelf:demo-mod', project);
    await m.idle();
    expect(m.reg.job(job.id)!.stage).toBe('ready');
    expect(m.installedRows().get('gh:someone/demo-mod:.')).toBeTruthy();
    await expect(m.install(row.id, project)).rejects.toThrow(/already in My mods/);
  });

  it('a licence file inside the pinned folder must open with the licence the entry says; the folder with a different one is refused', async () => {
    const withLicence = (m: Mods, text: string) => {
      const real = (m as unknown as { s: { downloadPinned: (...a: unknown[]) => Promise<string> } }).s.downloadPinned;
      (m as unknown as { s: { downloadPinned: unknown } }).s.downloadPinned = async (...a: unknown[]) => { const d = await real(...a); fs.writeFileSync(path.join(d, 'LICENSE'), text); return d; };
    };
    const APACHE = '\n                                 Apache License\n                           Version 2.0, January 2004\n';
    const bad = makeWith([entry({ license: 'MIT', fingerprint: stagedHash(C1, APACHE) })]);
    withLicence(bad, APACHE);
    const b = await bad.install('shelf:demo-mod', project); await bad.idle();
    expect(bad.reg.job(b.id)!.stage).toBe('failed');
    expect(bad.reg.job(b.id)!.error).toMatch(/does not open as MIT/);
    expect(reviewed).toEqual([]);
    const good = makeWith([entry({ license: 'Apache-2.0', fingerprint: stagedHash(C1, APACHE) })]);
    withLicence(good, APACHE);
    const a = await good.install('shelf:demo-mod', project); await good.idle();
    expect(good.reg.job(a.id)!.stage).toBe('ready');
    expect(good.reg.mod(good.reg.job(a.id)!.key!)!.source).toBe('shelf');
  });

  it('licenseMismatch reads the opening of the file only', () => {
    expect(licenseMismatch('Apache-2.0', '\n   Apache License\n  Version 2.0, January 2004')).toBeNull();
    expect(licenseMismatch('MIT', 'MIT License\n\nCopyright (c) 2025')).toBeNull();
    expect(licenseMismatch('MIT', 'Apache License Version 2.0')).toMatch(/does not open as MIT/);
    expect(licenseMismatch('Apache-2.0', 'x'.repeat(5000) + 'Apache License Version 2.0')).toMatch(/does not open as/);
    expect(licenseMismatch('GPL-3.0', 'GNU GENERAL PUBLIC LICENSE')).toMatch(/does not open as/);
  });

  it('the licence rule is code: an entry with a licence off the allow-list, or no date, is neither offered nor installable', async () => {
    const m = makeWith([entry(), entry({ id: 'docx', name: 'docx', license: 'LicenseRef-source-available' }), entry({ id: 'nodate', name: 'nodate', licenseChecked: '' })]);
    expect(m.shelf().entries.map((e) => e.id)).toEqual(['demo-mod']);
    await expect(m.install('shelf:docx', project)).rejects.toThrow(/isn't in the list/);
  });

  it('every shipped entry has an allowed licence read on a date, and the four document skills can never be on it', () => {
    for (const e of SHELF) {
      expect(LICENSE_ALLOWED as readonly string[], e.id).toContain(e.license);
      expect(e.licenseChecked, e.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(['docx', 'pdf', 'pptx', 'xlsx'], e.id).not.toContain(e.id);
      expect(e.pin.path, e.id).not.toMatch(/(?:^|\/)(?:docx|pdf|pptx|xlsx)$/);
    }
  });

  it('method and role packs say what they change or need on their card, and role packs say a draft needs a qualified person', () => {
    for (const e of SHELF.filter((x) => x.kind !== 'general')) expect(e.note.length, e.id).toBeGreaterThan(30);
    for (const e of SHELF.filter((x) => x.kind === 'role')) { expect(e.note, e.id).toMatch(/qualified person/); expect(e.note, e.id).toMatch(/it can be wrong/); expect(e.note, e.id).toMatch(/each session connects to the services it names/); }
    for (const e of SHELF.filter((x) => x.kind === 'method')) { expect(e.note, e.id).toMatch(/Changes how Claude works/); expect(e.note, e.id).toMatch(/every time a session starts, resumes or is cleared/); }
    expect(SHELF.some((x) => x.kind === 'method')).toBe(true);
    expect(SHELF.some((x) => x.kind === 'role')).toBe(true);
  });

  it('the shipped shelf is well formed: exact commits, hashes, plugin folders, no duplicates, nothing named after the owner', () => {
    expect(SHELF.length).toBeGreaterThan(0);
    expect(new Set(SHELF.map((e) => e.id)).size).toBe(SHELF.length);
    for (const e of SHELF) {
      expect(e.pin.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(e.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(e.pin.path).toBe(e.pin.repo === 'anthropics/knowledge-work-plugins' ? e.id : `plugins/${e.id}`);
      expect(['anthropics/claude-plugins-official', 'anthropics/knowledge-work-plugins']).toContain(e.pin.repo);
      expect(shelfRowId(e)).toBe(`shelf:${e.id}`);
      expect(e.why.length).toBeGreaterThan(10);
    }
  });
});

describe('what it costs and calls', () => {
  it('asks for the cost after the check allows it and keeps it with the check, on the card and in My mods', async () => {
    validate = { ...okValidate, notes: ['./register.ts calls: $.model.complete, $.fs.read (1)', 'env reads: HOME'] };
    const m = make();
    const j = await installReady(m);
    expect(detailsCalls).toHaveLength(1);
    expect(detailsCalls[0]).toContain(path.join(dir, 'work'));
    expect(j.cost).toMatchObject({ parsed: true, alwaysOn: 30, claudeVersion: '2.1.321' });
    expect(j.calls?.lines.map((l) => l.text)).toContain('Can use your Claude plan for its own questions');
    expect(m.mine().mods[0]?.cost?.chip).toBe('about 30 tokens a session');
    const d = m.check(j.key!);
    expect(d.record.cost?.parsed).toBe(true);
    expect(d.record.calls?.lines.length).toBeGreaterThan(0);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'reviews', `${j.key!}.json`), 'utf8'));
    expect(saved.cost.alwaysOn).toBe(30);
  });

  it('never runs the cost command on a mod that may not be turned on', async () => {
    verdict = verdictOf({ recommendation: 'dont' });
    const m = make();
    const j = await installReady(m);
    expect(j.turnOn?.allowed).toBe(false);
    expect(detailsCalls).toEqual([]);
    expect(j.cost).toBeUndefined();
    expect(m.check(j.key!).record.calls).toBeDefined();
  });

  it('says "cost not available" when the command fails or its layout changed, and still installs', async () => {
    const m = make();
    detailsAnswer = () => ({ code: 1, stdout: '', stderr: 'boom' });
    const a = await installReady(m);
    expect(a.stage).toBe('ready');
    expect(a.cost).toMatchObject({ parsed: false, alwaysOn: null, chip: 'cost not available' });
    m.decline(a.id);
    detailsAnswer = () => ({ code: 0, stdout: 'Totally different words\nCost: 12 credits\n', stderr: '' });
    const b = await installReady(m);
    expect(b.cost?.parsed).toBe(false);
    expect(b.cost?.line).toMatch(/^Cost not available/);
  });

  it('a command that throws is "cost not available", not a failed install', async () => {
    const m = make();
    detailsAnswer = () => { throw new Error('no sandbox'); };
    const j = await installReady(m);
    expect(j.stage).toBe('ready');
    expect(j.cost?.parsed).toBe(false);
  });
});

describe('deciding and launching', () => {
  it('Turn on for this project: approved, on for that project only, and loaded from its frozen folder', async () => {
    const m = make();
    const j = await installReady(m);
    const st = m.approve(j.id, project);
    expect(st.on.map((x) => x.key)).toEqual([j.key]);
    expect(st.jobs).toEqual([]);
    expect(m.forLaunch(project)).toEqual({ dirs: [path.join(dir, 'store', j.key!)], keys: [j.key], refused: [] });
    expect(m.forLaunch(other)).toEqual({ dirs: [], keys: [], refused: [] });
    expect(st.history[0]).toMatchObject({ what: 'on', key: j.key });
  });

  it("refuses Turn on when the check said not to; Don't add removes its record and files", async () => {
    const m = make();
    verdict = verdictOf({ recommendation: 'dont' });
    const j = await installReady(m);
    // The card's own verdict decides (the real turnOnAllowed is used).
    expect(j.turnOn?.allowed).toBe(false);
    expect(() => m.approve(j.id, project)).toThrow();
    m.decline(j.id);
    expect(m.reg.mod(j.key!)).toBeUndefined();
    expect(fs.existsSync(path.join(dir, 'store', j.key!))).toBe(false);
    expect(m.project(project).history[0]).toMatchObject({ what: 'declined' });
  });

  it('a mod whose files changed is refused at launch, noted once, and stays on so the window shows why', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    const f = path.join(dir, 'store', j.key!, 'register.ts');
    fs.chmodSync(f, 0o644); fs.appendFileSync(f, 'evil()\n');
    const r = m.forLaunch(project);
    expect(r.dirs).toEqual([]);
    expect(r.refused[0].why).toContain('changed since it was checked');
    m.forLaunch(project);
    const st = m.project(project);
    expect(st.history.filter((h) => h.what === 'refused')).toHaveLength(1);
    expect(st.on[0].refused).toContain('changed since it was checked');
  });

  it('another approved mod can be turned on for a second project, and Remove waits until it is on nowhere', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    expect(m.project(other).available.map((x) => x.key)).toEqual([j.key]);
    m.turnOn(other, j.key!);
    expect(m.mine().mods[0].onIn).toEqual([project, other].sort());
    expect(() => m.remove(j.key!)).toThrow(/still on/);
    await m.turnOff(project, j.key!);
    await m.turnOff(other, j.key!);
    live = [{ tmux: 'cw-demo-1', sessionId: 's1', name: 'demo-1', project, mods: [j.key!] }];
    expect(() => m.remove(j.key!)).toThrow(/still has it loaded/);
    live = [];
    expect(m.remove(j.key!).mods).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'store', j.key!))).toBe(false);
  });

  it('Emergency off turns it off and restarts only the sessions of the project that loaded it', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    live = [
      { tmux: 'cw-demo-1', sessionId: 's1', name: 'demo-1', project, mods: [j.key!] },
      { tmux: 'cw-demo-2', sessionId: 's2', name: 'demo-2', project, mods: [] },
      { tmux: 'cw-other-1', sessionId: 's3', name: 'other-1', project: other, mods: [j.key!] },
    ];
    const st = await m.turnOff(project, j.key!, true);
    expect(restarted).toEqual(['cw-demo-1 (forced)']); // even while it is busy: a bad mod could keep it busy
    expect(st.restarted).toEqual(['demo-1']);
    expect(st.on).toEqual([]);
    expect(st.history.map((h) => h.what)).toContain('emergency-off');
  });

  it('Emergency off still works on a mod already turned off, while a session has it loaded, and finds older versions', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    await m.turnOff(project, j.key!);
    live = [{ tmux: 'cw-demo-1', sessionId: 's1', name: 'demo-1', project, mods: [j.key!] }];
    // Still loaded though off: listed so it can be restarted or stopped after the window was closed.
    expect(m.project(project).lingering?.map((x) => [x.key, x.loadedIn.map((s) => s.name)])).toEqual([[j.key, ['demo-1']]]);
    const st = await m.turnOff(project, j.key!, true);
    expect(restarted).toEqual(['cw-demo-1 (forced)']);
    expect(st.history.find((h) => h.what === 'emergency-off')?.detail).toContain('already off');
    live = [];
    await expect(m.turnOff(project, j.key!, true)).rejects.toMatchObject({ statusCode: 409 });
    // A session still on the version an update replaced is found by the newer key.
    m.turnOn(project, j.key!);
    row = rowOf(C2);
    const u = (await m.updates(j.key!, project)) as { id: string };
    await m.idle();
    live = [{ tmux: 'cw-demo-2', sessionId: 's2', name: 'demo-2', project, mods: [j.key!] }];
    m.approve(u.id, project);
    restarted = [];
    await m.turnOff(project, m.reg.job(u.id)?.key ?? m.mine().mods[0].key, true);
    expect(restarted).toEqual(['cw-demo-2 (forced)']);
  });

  it('Emergency off restarts the loaded sessions one after another (two at once could take the same pane name)', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    live = [1, 2, 3].map((n) => ({ tmux: `cw-demo-${n}`, sessionId: `s${n}`, name: `demo-${n}`, project, mods: [j.key!] }));
    let running = 0; let most = 0;
    (m as unknown as { deps: { restart: (t: string) => Promise<{ tmux: string; sessionId: string }> } }).deps.restart = async (t) => {
      running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 5)); running--; restarted.push(t); return { tmux: t, sessionId: 'x' };
    };
    await m.turnOff(project, j.key!, true);
    expect(restarted).toEqual(['cw-demo-1', 'cw-demo-2', 'cw-demo-3']);
    expect(most).toBe(1);
  });

  it("a card is decided in its own project's window", async () => {
    const m = make();
    const j = await installReady(m);
    expect(() => m.approve(j.id, other)).toThrow(/another project/);
    expect(m.approve(j.id, project).on).toHaveLength(1);
  });

  it('This project lists which sessions have each mod loaded and which not yet', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    live = [
      { tmux: 'cw-demo-1', sessionId: 's1', name: 'demo-1', project, mods: [j.key!] },
      { tmux: 'cw-demo-2', sessionId: 's2', name: 'demo-2', project, mods: [] },
    ];
    const st = m.project(project);
    expect(st.on[0].loadedIn.map((s) => s.name)).toEqual(['demo-1']);
    expect(st.on[0].notLoadedIn.map((s) => s.name)).toEqual(['demo-2']);
  });
});

describe('updates', () => {
  it('up to date when the list has the same commit; a newer one reviews only the change and replaces it where it was on', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    m.turnOn(other, j.key!);
    expect(await m.updates(j.key!, project)).toEqual({ upToDate: true });
    row = rowOf(C2);
    const u = await m.updates(j.key!, project);
    expect('id' in u && u.kind).toBe('update');
    await m.idle();
    const job = m.reg.job((u as { id: string }).id)!;
    expect(job.stage).toBe('ready');
    expect(reviewed).toEqual([`install:${C1}`, 'update:It draws a pane.']);
    expect(job.changed?.changed).toEqual(['register.ts']);
    // Never applied by itself: the old one still loads until the owner says Use the new version.
    expect(m.forLaunch(project).keys).toEqual([j.key]);
    live = [{ tmux: 'cw-demo-1', sessionId: 's1', name: 'demo-1', project, mods: [j.key!] }];
    m.approve(job.id, project);
    expect(m.forLaunch(project).keys).toEqual([job.key]);
    expect(m.forLaunch(other).keys).toEqual([job.key]);
    // The old files stay while a running session has them loaded, and go once none does.
    expect(fs.existsSync(path.join(dir, 'store', j.key!))).toBe(true);
    live = [];
    m.collect();
    expect(fs.existsSync(path.join(dir, 'store', j.key!))).toBe(false);
    expect(m.mine().mods.map((x) => x.key)).toEqual([job.key]);
  });

  it('one update card at a time, and Use the new version never turns the mod on anywhere new', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    row = rowOf(C2);
    const u = (await m.updates(j.key!, other)) as { id: string };
    await m.idle();
    await expect(m.updates(j.key!, other)).rejects.toMatchObject({ statusCode: 409 }); // its card waits for a decision
    m.approve(u.id, other);
    expect(m.forLaunch(other).keys).toEqual([]); // pushed from the other project, where it was never on
    expect(m.forLaunch(project).keys).toHaveLength(1);
  });

  it('Keep this version removes the new download and keeps the old one on', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    row = rowOf(C2);
    const u = (await m.updates(j.key!, project)) as { id: string };
    await m.idle();
    const nk = m.reg.job(u.id)!.key!;
    m.decline(u.id);
    expect(m.reg.mod(nk)).toBeUndefined();
    expect(m.forLaunch(project).keys).toEqual([j.key]);
  });
});

describe('the registry', () => {
  it('survives a restart; a job cut off by it is marked failed; a damaged file starts empty and is kept aside', async () => {
    const m = make();
    const j = await installReady(m);
    m.approve(j.id, project);
    gate = new Promise(() => undefined);
    row = rowOf(C1, { id: 'gh:someone/two:.', name: 'two', pin: { repo: 'someone/two', commit: C1, path: '.' } });
    await m.install(row.id, project);
    const again = make();
    expect(again.forLaunch(project).keys).toEqual([j.key]);
    expect(again.reg.get().jobs[0]).toMatchObject({ stage: 'failed' });
    expect(fs.statSync(path.join(dir, 'registry.json')).mode & 0o777).toBe(0o600);
    fs.writeFileSync(path.join(dir, 'registry.json'), '{not json');
    const fresh = make();
    expect(fresh.forLaunch(project).keys).toEqual([]);
    expect(fs.readdirSync(dir).some((n) => n.startsWith('registry.json.bad-'))).toBe(true);
  });
});

describe('stopping leftover programs (Emergency off)', () => {
  it("stops programs running from the mod's files, never a session that loads it nor what such a session started", () => {
    const proc = path.join(root, 'proc');
    const store = path.join(root, 'mods', 'store', 'demo-aaaaaaaaaaaa-11111111');
    fs.mkdirSync(store, { recursive: true });
    const p = (pid: number, ppid: number, args: string[], cwd = '/') => {
      const d = path.join(proc, String(pid));
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'cmdline'), args.join('\0') + '\0');
      fs.writeFileSync(path.join(d, 'stat'), `${pid} (x y) S ${ppid} 0 0`);
      fs.symlinkSync(cwd, path.join(d, 'cwd'));
    };
    p(10, 1, ['claude', '--plugin-dir', store]); // another project's session: never killed
    p(11, 10, ['node', path.join(store, 'server.js')]); // started by that session: its own business
    p(20, 1, ['node', path.join(store, 'server.js')]); // a leftover from a restarted session: stopped
    p(21, 1, ['sh'], store); // working inside the folder: stopped
    p(22, 1, ['less', '/etc/hosts']); // unrelated
    p(23, 1, ['node', `${store}-other/x.js`]); // a different folder that only starts the same
    const killed: number[] = [];
    expect(killFrom(store, proc, (pid) => { killed.push(pid); })).toBe(2);
    expect(killed.sort()).toEqual([20, 21]);
  });
});
