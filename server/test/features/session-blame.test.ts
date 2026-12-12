import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { OWNER, blameIdle, commitLinesOf } from '../../src/features/session-blame/record.js';
import { blameCommit, blameLine, setWorkingReadCapForTests } from '../../src/features/session-blame/lookup.js';
import { feature as blameFeature } from '../../src/features/session-blame/index.js';
import { ENTRIES, append, checkChain, entries, eraseLines, momentsOf, migrate, pruneLines, saveMoment, summary } from '../../src/features/work-journal/store.js';
import { feature as journalFeature } from '../../src/features/work-journal/index.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';
import { setFeature } from '../helpers/featureSwitch.js';

// Session blame: a commit made by a session's own Bash step is saved with that session (masked prompt and steps) in
// the saved-moments store under its own wanted_by, apart from the work journal's lines; lookups by commit and by line say how
// sure they are (exact, rewritten by an amend, probably, none); what is never saved; forgetting is the person's only; the
// 180-day prune touches only its own rows; off: the marked 404 and nothing saved.

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';

describe('commit lines', () => {
  it('reads every commit line git printed, and drops a half line the event store cut', () => {
    expect(commitLinesOf('[main 1a2b3c4] Add login\n 1 file changed\n[detached HEAD abcdef0] two')).toEqual([
      { branch: 'main', short: '1a2b3c4', message: 'Add login' }, { branch: 'detached HEAD', short: 'abcdef0', message: 'two' },
    ]);
    expect(commitLinesOf('[main (root-commit) 1a2b3c4] first')).toEqual([{ branch: 'main', short: '1a2b3c4', message: 'first' }]);
    expect(commitLinesOf('[main 1a2b3c4] cut in ha\n…[truncated 9 chars]')).toEqual([]);
  });
});

describe('one store, two owners', () => {
  it("old rows (no owner), the journal's and blame's: the journal's chain, counts, prune, erase and export see only its own", async () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    const P = '/srv/projects/shared';
    append(t.ctx.db, P, 'S', 1000, [{ kind: 'prompt', text: 'old line' }]);
    t.ctx.db.prepare(`UPDATE ${ENTRIES} SET wanted_by = NULL`).run(); // as kept before the column was added
    saveMoment(t.ctx.db, OWNER, { project: P, session: 'S', ts: 1500, kind: 'commit', text: 'a commit', detail: { hash: 'a'.repeat(40) } });
    append(t.ctx.db, P, 'S', 2000, [{ kind: 'reply', text: 'new line' }]);
    saveMoment(t.ctx.db, OWNER, { project: P, session: 'S', ts: 2500, kind: 'commit', text: 'another', detail: { hash: 'b'.repeat(40) } });
    expect(entries(t.ctx.db, P).map((e) => e.text)).toEqual(['old line', 'new line']);
    expect(entries(t.ctx.db, P)[1].prev).toBe(entries(t.ctx.db, P)[0].hash);
    expect(checkChain(t.ctx.db, P)).toMatchObject({ ok: true, checked: 2 });
    expect(summary(t.ctx.db, P, false)).toMatchObject({ entries: 2 });
    const st = journalFeature.stores![0];
    if (!st.perProject) throw new Error('per project');
    const files = await st.exportProject(t.ctx, P);
    expect(files.map((f) => String(f.data)).join('')).not.toContain('a commit');
    expect(await pruneLines(t.ctx.db, 1_000_000, 0, 1)).toBe(1);
    expect(momentsOf(t.ctx.db, OWNER, P, 'commit')).toHaveLength(2);
    expect((await eraseLines(t.ctx.db, P)).deleted).toBe(1);
    expect(momentsOf(t.ctx.db, OWNER, P, 'commit')).toHaveLength(2);
    expect(() => saveMoment(t.ctx.db, 'work-journal', { project: P, session: 'S', ts: 1, kind: 'note', text: 'x', detail: null })).toThrow();
    await t.cleanup();
  });
});

describe('past the newest 5,000 saved commits', () => {
  it('a lookup (exact and probably) and the export still find a commit saved before 5,000 newer ones', async () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwblame-many-')));
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd: tmp, encoding: 'utf8', env });
    git('init', '-q');
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'a\n');
    git('add', '.'); git('commit', '-qm', 'Oldest saved');
    const old = git('rev-parse', 'HEAD').trim();
    const authorAt = Number(git('log', '-1', '--format=%at', old).trim()) * 1000;
    saveMoment(t.ctx.db, OWNER, { project: tmp, session: 'S', ts: 1000, kind: 'commit', text: 'Oldest saved', detail: { hash: old, authorAt } });
    const many = t.ctx.db.transaction(() => {
      for (let i = 0; i < 5001; i++) saveMoment(t.ctx.db, OWNER, { project: tmp, session: 'S', ts: 2000 + i, kind: 'commit', text: `newer ${i}`, detail: { hash: i.toString(16).padStart(40, 'f') } });
    });
    many();
    expect((await blameCommit(t.ctx, tmp, old)).match).toBe('exact');
    // The same message and author time, the saved commit gone from history (a rebase or squash).
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'b\n');
    git('add', '.'); git('commit', '-q', '--amend', '-m', 'Oldest saved', `--date=@${authorAt / 1000}`);
    git('reflog', 'expire', '--expire=now', '--all');
    git('gc', '-q', '--prune=now');
    expect((await blameCommit(t.ctx, tmp, git('rev-parse', 'HEAD').trim())).match).toBe('probably');
    const st = blameFeature.stores![0];
    if (!st.perProject) throw new Error('per project');
    const files = await st.exportProject(t.ctx, tmp);
    expect(String(files[0].data)).toContain('Oldest saved');
    expect(String(files[0].data).trim().split('\n')).toHaveLength(5002);
    fs.rmSync(tmp, { recursive: true, force: true });
    await t.cleanup();
  });
});

describe('a big committed file, and a long log', () => {
  const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
  const repoAt = (dir: string) => (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8', env: env(), maxBuffer: 64 * 1024 * 1024 });

  it('an unchanged line of a committed file over 8 MB is looked up, never called changed', async () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwblame-big-')));
    const git = repoAt(tmp);
    git('init', '-q');
    const body = Array.from({ length: 200_000 }, (_, i) => `row ${i} ${'x'.repeat(40)}`).join('\n') + '\n';
    expect(body.length).toBeGreaterThan(8 * 1024 * 1024);
    fs.writeFileSync(path.join(tmp, 'big.txt'), body);
    git('add', '.'); git('commit', '-qm', 'Big data');
    const hash = git('rev-parse', 'HEAD').trim();
    saveMoment(t.ctx.db, OWNER, { project: tmp, session: 'S', ts: 1000, kind: 'commit', text: 'Big data', detail: { hash } });
    const same = await blameLine(t.ctx, tmp, 'big.txt', 10);
    expect(same.note).not.toMatch(/changed since the last commit/);
    expect(same).toMatchObject({ match: 'exact', commit: { hash } });
    // A real change in the big file still says so.
    fs.writeFileSync(path.join(tmp, 'big.txt'), body.replace('row 9 ', 'row nine '));
    expect((await blameLine(t.ctx, tmp, 'big.txt', 10)).note).toMatch(/changed since the last commit/);
    fs.rmSync(tmp, { recursive: true, force: true });
    await t.cleanup();
  }, 60_000);

  it('a line further in than the read limit is "too big to compare", never read whole or called changed; a long changed line stops early', async () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwblame-cap-')));
    const git = repoAt(tmp);
    git('init', '-q');
    const body = Array.from({ length: 50_000 }, (_, i) => `row ${i} ${'x'.repeat(40)}`).join('\n') + '\n';
    fs.writeFileSync(path.join(tmp, 'big.txt'), body);
    git('add', '.'); git('commit', '-qm', 'Big data');
    const hash = git('rev-parse', 'HEAD').trim();
    saveMoment(t.ctx.db, OWNER, { project: tmp, session: 'S', ts: 1000, kind: 'commit', text: 'Big data', detail: { hash } });
    const old = setWorkingReadCapForTests(1024 * 1024);
    try {
      // Line 40,000 starts past the first 1 MB: not compared, and never said to have changed.
      const far = await blameLine(t.ctx, tmp, 'big.txt', 40_000);
      expect(far.match).toBe('none');
      expect(far.note).toMatch(/too far into this file to compare/);
      expect(far.note).not.toMatch(/changed since the last commit/);
      // A line near the top is still compared as before.
      expect(await blameLine(t.ctx, tmp, 'big.txt', 10)).toMatchObject({ match: 'exact', commit: { hash } });
      // Line 10 grown into one huge line (past the limit): it differs from the committed line, so it says changed, not too big.
      fs.writeFileSync(path.join(tmp, 'big.txt'), body.replace('row 9 ', 'row 9 ' + 'y'.repeat(3 * 1024 * 1024)));
      const grown = await blameLine(t.ctx, tmp, 'big.txt', 10);
      expect(grown.note).toMatch(/changed since the last commit/);
    } finally { setWorkingReadCapForTests(old); }
    fs.rmSync(tmp, { recursive: true, force: true });
    await t.cleanup();
  }, 60_000);

  it('a file exactly as long as the read limit, or a line ending right at it, is compared, never "too big"; lookups at once share the reading', async () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwblame-edge-')));
    const git = repoAt(tmp);
    git('init', '-q');
    const body = Array.from({ length: 1000 }, (_, i) => `row ${i}`).join('\n') + '\n';
    const cut = body.slice(0, -1); // no last newline: the file ends exactly at the limit set below
    fs.writeFileSync(path.join(tmp, 'exact.txt'), cut);
    fs.writeFileSync(path.join(tmp, 'longer.txt'), cut + '\nmore after the limit\n'); // line 1000 ends right at the limit, its newline the next byte
    git('add', '.'); git('commit', '-qm', 'Edges');
    const hash = git('rev-parse', 'HEAD').trim();
    saveMoment(t.ctx.db, OWNER, { project: tmp, session: 'S', ts: 1000, kind: 'commit', text: 'Edges', detail: { hash } });
    const old = setWorkingReadCapForTests(Buffer.byteLength(cut));
    try {
      expect(await blameLine(t.ctx, tmp, 'exact.txt', 1000)).toMatchObject({ match: 'exact', commit: { hash } });
      expect(await blameLine(t.ctx, tmp, 'longer.txt', 1000)).toMatchObject({ match: 'exact', commit: { hash } });
      expect((await blameLine(t.ctx, tmp, 'longer.txt', 1001)).note).toMatch(/too far into this file to compare/);
      // Several lookups at the same time each get their own line right (one reading buffer, one at a time).
      const many = await Promise.all([1, 250, 500, 999, 1000].map((n) => blameLine(t.ctx, tmp, n % 2 ? 'exact.txt' : 'longer.txt', n)));
      for (const a of many) expect(a).toMatchObject({ match: 'exact', commit: { hash } });
    } finally { setWorkingReadCapForTests(old); }
    fs.rmSync(tmp, { recursive: true, force: true });
    await t.cleanup();
  }, 60_000);

  it("a prompt older than the newest 2,000 messages is still placed in the log, and a log that is there is never called gone", async () => {
    const t = makeCtx();
    migrate(t.ctx.db);
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwblame-long-')));
    const git = repoAt(tmp);
    git('init', '-q');
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'a\n');
    git('add', '.'); git('commit', '-qm', 'Early commit');
    const hash = git('rev-parse', 'HEAD').trim();
    const sid = crypto.randomUUID();
    const base = Date.UTC(2026, 9, 1);
    let log = '';
    for (let i = 0; i < 2500; i++) log += userLine(`message ${i}`, { cwd: tmp, sessionId: sid }, new Date(base + i * 60_000).toISOString());
    putTranscript(t, '-tmp-long', sid, log);
    const promptAt = base + 99 * 60_000; // the 100th message
    saveMoment(t.ctx.db, OWNER, { project: tmp, session: sid, ts: promptAt, kind: 'commit', text: 'Early commit', detail: { hash, promptAt } });
    const r = await blameCommit(t.ctx, tmp, hash);
    expect(r.transcript).toEqual({ exists: true, fromNewest: 2401, message: 100, of: 2500 });
    // No saved prompt time: the log is still there, it just can't be placed.
    t.ctx.db.prepare(`DELETE FROM ${ENTRIES} WHERE wanted_by = ?`).run(OWNER);
    saveMoment(t.ctx.db, OWNER, { project: tmp, session: sid, ts: promptAt, kind: 'commit', text: 'Early commit', detail: { hash } });
    expect((await blameCommit(t.ctx, tmp, hash)).transcript).toEqual({ exists: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    await t.cleanup();
  }, 60_000);
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  const sid = crypto.randomUUID();
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
  const q = (p: string) => encodeURIComponent(p);
  let gitEnv: Record<string, string> = {};
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...gitEnv },
  });
  const head = (cwd = proj) => git(cwd, 'rev-parse', 'HEAD').trim();
  const ev = (session: string, kind: string, payload: Record<string, unknown>) =>
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: session, project: 'demo', agent: 'main', kind, summary: '', payload });
  /** A session's own git commit step, as its hooks report it. */
  const commitStep = (session: string, cwd: string, line: string, command = 'git commit -m x') => ev(session, 'post_tool_use', { cwd, tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: `${line}\n 1 file changed` } });
  const settle = () => blameIdle();
  const saved = () => (t.ctx.db.prepare(`SELECT count(*) AS n FROM ${ENTRIES} WHERE wanted_by = ?`).get(OWNER) as { n: number }).n;
  let first = '';

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwblame-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    git(proj, 'init', '-q');
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is off to start with: its routes answer the marked 404 and nothing is saved', async () => {
    expect(featureOn('session-blame')).toBe(false);
    const r = await get(`/api/session-blame/recent?project=${q(proj)}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('session-blame');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'zero\n');
    // Made an hour ago, as far as git knows (so it can never fall inside a later turn).
    const hourAgo = `@${Math.floor(Date.now() / 1000) - 3600} +0000`;
    gitEnv = { GIT_COMMITTER_DATE: hourAgo, GIT_AUTHOR_DATE: hourAgo };
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'before on');
    gitEnv = {};
    commitStep(sid, proj, `[main ${head().slice(0, 7)}] before on`);
    await settle();
    expect(saved()).toBe(0);
  });

  it("on, it saves a session's own commit with the prompt and steps before it, masked, apart from the journal's lines", async () => {
    expect((await setFeature(app, t, 'session-blame', true)).statusCode).toBe(200);
    const promptAt = Date.now();
    ev(sid, 'session_start', { cwd: proj });
    ev(sid, 'prompt', { cwd: proj, prompt: `Bill monthly, key ${KEY}`, permission_mode: 'plan' });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'billing.js'), old_string: 'a', new_string: 'b' } });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'cat ~/.ssh/id_ed25519' }, tool_response: { stdout: 'x' } });
    fs.writeFileSync(path.join(proj, 'billing.js'), 'rate = 30;\nmonthly();\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'Bill monthly');
    first = head();
    commitStep(sid, proj, `[main ${first.slice(0, 7)}] Bill monthly`);
    commitStep(sid, proj, `[main ${first.slice(0, 7)}] Bill monthly`); // seen twice: saved once
    await settle();
    expect(saved()).toBe(1);
    const m = momentsOf(t.ctx.db, OWNER, proj, 'commit')[0];
    expect(m).toMatchObject({ session: sid, text: 'Bill monthly', detail: { hash: first, branch: 'main', mode: 'plan' } });
    const d = m.detail as { prompt: string; steps: string[]; promptAt: number };
    expect(d.prompt).toMatch(/^Bill monthly, key /);
    expect(JSON.stringify(m)).not.toMatch(/sk-ant-a/);
    expect(d.steps[0]).toBe('Editing billing.js');
    expect(d.steps[1]).toMatch(/touched a file that can hold keys/);
    expect(d.promptAt).toBeGreaterThanOrEqual(promptAt);
    // The journal's own lines, counts and chain don't see it.
    expect(entries(t.ctx.db, proj)).toEqual([]);
    expect(summary(t.ctx.db, proj, false).entries).toBe(0);
    append(t.ctx.db, proj, sid, Date.now(), [{ kind: 'note', text: 'journal line' }]);
    expect(entries(t.ctx.db, proj)).toHaveLength(1);
  });

  it("never takes a printed commit line for the session's own commit", async () => {
    const before = saved();
    // The old commit (made before Session blame was on) printed by git log, and by a commit command but outside this turn.
    const old = git(proj, 'rev-list', '--max-parents=0', 'HEAD').trim();
    ev(sid, 'prompt', { cwd: proj, prompt: 'show me the history' });
    commitStep(sid, proj, `[main ${old.slice(0, 7)}] before on`, 'git log --format=x');
    commitStep(sid, proj, `[main ${old.slice(0, 7)}] before on`, 'git commit --allow-empty -m y');
    // A commit line whose message isn't the commit's, and one whose hash git doesn't have.
    commitStep(sid, proj, `[main ${first.slice(0, 7)}] Something else`);
    commitStep(sid, proj, '[main 0123456] Bill monthly');
    await settle();
    expect(saved()).toBe(before);
  });

  it('answers by commit: exact, with where the prompt is in the log while it exists', async () => {
    let r = (await get(`/api/session-blame/commit?project=${q(proj)}&hash=${first.slice(0, 10)}`)).json();
    expect(r).toMatchObject({ match: 'exact', commit: { hash: first, subject: 'Bill monthly' }, moment: { session: sid, savedHash: first }, transcript: { exists: false } });
    expect(r.note).toMatch(/its own step printed this commit/);
    const promptAt = (momentsOf(t.ctx.db, OWNER, proj, 'commit')[0].detail as { promptAt: number }).promptAt;
    putTranscript(t, '-tmp-demo', sid, userLine('Bill monthly', { cwd: proj, sessionId: sid }, new Date(promptAt).toISOString()));
    r = (await get(`/api/session-blame/commit?project=${q(proj)}&hash=${first}`)).json();
    expect(r.transcript).toEqual({ exists: true, fromNewest: 1, message: 1, of: 1 });
  });

  it('follows an amend (rewritten), a rewrite with the same message (probably), and says none rather than guess', async () => {
    fs.appendFileSync(path.join(proj, 'billing.js'), 'yearly();\n');
    git(proj, 'add', '.');
    git(proj, 'commit', '-q', '--amend', '-m', 'Bill monthly');
    const amended = head();
    expect(amended).not.toBe(first);
    const a = (await get(`/api/session-blame/commit?project=${q(proj)}&hash=${amended}`)).json();
    expect(a).toMatchObject({ match: 'rewritten', moment: { savedHash: first } });
    // A new commit with the same message, not from an amend (as a rebase or squash leaves it).
    // A new commit with the same message and author time (as a rebase or squash leaves it), the saved one gone from history.
    const authorAt = git(proj, 'log', '-1', '--format=%at', first).trim();
    git(proj, 'reset', '-q', '--hard', 'HEAD~1');
    fs.writeFileSync(path.join(proj, 'billing.js'), 'rate = 31;\nmonthly();\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'Bill monthly', `--date=@${authorAt}`);
    const p = (await get(`/api/session-blame/commit?project=${q(proj)}&hash=${head()}`)).json();
    expect(p.match).toBe('probably');
    expect(p.note).toMatch(/no longer in this branch's history/);
    fs.writeFileSync(path.join(proj, 'c.txt'), 'by hand\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'made at a plain terminal');
    const n = (await get(`/api/session-blame/commit?project=${q(proj)}&hash=${head()}`)).json();
    expect(n).toMatchObject({ match: 'none' });
    expect(n.moment).toBeUndefined();
    expect((await get(`/api/session-blame/commit?project=${q(proj)}&hash=0123456789`)).statusCode).toBe(404);
    expect((await get(`/api/session-blame/commit?project=${q(proj)}&hash=nothex`)).statusCode).toBe(400);
  });

  it('answers by line through git blame; an uncommitted line says so; links and paths outside are refused', async () => {
    const r = (await get(`/api/session-blame/line?project=${q(proj)}&path=billing.js&line=1`)).json();
    expect(r).toMatchObject({ match: 'probably', line: 1, path: 'billing.js' });
    fs.appendFileSync(path.join(proj, 'billing.js'), 'not yet\n');
    expect((await get(`/api/session-blame/line?project=${q(proj)}&path=billing.js&line=3`)).json().note).toMatch(/not committed yet/);
    fs.writeFileSync(path.join(proj, 'billing.js'), 'rate = 99;\nmonthly();\nnot yet\n');
    const changed = (await get(`/api/session-blame/line?project=${q(proj)}&path=billing.js&line=1`)).json();
    expect(changed).toMatchObject({ match: 'none' });
    expect(changed.note).toMatch(/changed since the last commit/);
    fs.writeFileSync(path.join(proj, 'billing.js'), 'rate = 31;\nmonthly();\n');
    fs.writeFileSync(path.join(proj, 'fresh.js'), 'new\n');
    expect((await get(`/api/session-blame/line?project=${q(proj)}&path=fresh.js&line=1`)).json().note).toMatch(/not committed yet/);
    fs.symlinkSync(path.join(proj, 'billing.js'), path.join(proj, 'link.js'));
    expect((await get(`/api/session-blame/line?project=${q(proj)}&path=link.js&line=1`)).statusCode).toBe(400);
    expect((await get(`/api/session-blame/line?project=${q(proj)}&path=../etc/passwd&line=1`)).statusCode).toBe(400);
    expect((await get(`/api/session-blame/line?project=${q(proj)}&path=billing.js&line=0`)).statusCode).toBe(400);
    expect((await get(`/api/session-blame/line?project=${q(proj)}&path=nope.js&line=1`)).statusCode).toBe(404);
  });

  it("never runs a filter, textconv or hook the project names (git runs through lib/safeGit.ts, the line is blamed in HEAD)", async () => {
    const mark = path.join(tmp, 'ran-a-filter');
    const hook = `sh -c 'touch ${mark}; cat'`;
    git(proj, 'config', 'filter.evil.clean', hook);
    git(proj, 'config', 'filter.evil.process', hook);
    git(proj, 'config', 'diff.evil.textconv', hook);
    fs.mkdirSync(path.join(proj, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.git', 'info', 'attributes'), '* filter=evil diff=evil\n');
    fs.writeFileSync(path.join(proj, '.gitattributes'), '* filter=evil diff=evil\n');
    const r = await get(`/api/session-blame/line?project=${q(proj)}&path=billing.js&line=1`);
    expect(r.statusCode).toBe(200);
    await get(`/api/session-blame/commit?project=${q(proj)}&hash=${head()}`);
    expect(fs.existsSync(mark)).toBe(false);
    fs.rmSync(path.join(proj, '.git', 'info', 'attributes'));
    fs.rmSync(path.join(proj, '.gitattributes'));
    git(proj, 'config', '--remove-section', 'filter.evil');
    git(proj, 'config', '--remove-section', 'diff.evil');
  });

  it("saves nothing for a folder session, another box, or a commit step run outside the session's own project", async () => {
    const before = saved();
    commitStep(crypto.randomUUID(), os.tmpdir(), '[main 1234567] a folder session');
    // A session of the project whose commit ran in a repository outside it: git is never run there, and nothing is saved.
    const elsewhere = path.join(tmp, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    git(elsewhere, 'init', '-q');
    fs.writeFileSync(path.join(elsewhere, 'e.txt'), 'e\n');
    git(elsewhere, 'add', '.'); git(elsewhere, 'commit', '-qm', 'elsewhere');
    commitStep(sid, elsewhere, `[main ${head(elsewhere).slice(0, 7)}] elsewhere`);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: crypto.randomUUID(), project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', host: 'otherbox', payload: { cwd: proj, tool_name: 'Bash', tool_input: { command: 'git commit' }, tool_response: { stdout: `[main ${head().slice(0, 7)}] box` } } });
    await settle();
    expect(saved()).toBe(before);
    expect((await get(`/api/session-blame/recent?project=${q(proj)}`)).json()).toMatchObject({ keepDays: 180, commits: [{ hash: first, subject: 'Bill monthly', session: sid }] });
  });

  it('the 180-day prune and Delete project touch only its own rows', async () => {
    const st = featureStores().find((s) => s.feature === 'session-blame')!.store;
    expect(st.perProject).toBe(true);
    await st.prune!(t.ctx, Date.now() + 179 * 86_400_000);
    expect(saved()).toBe(1);
    await st.prune!(t.ctx, Date.now() + 181 * 86_400_000);
    expect(saved()).toBe(0);
    expect(entries(t.ctx.db, proj)).toHaveLength(1); // the journal's line stays
  });

  it('forgetting is the person\'s only (through Apache, with the login and token), then it is really gone', async () => {
    ev(sid, 'prompt', { cwd: proj, prompt: 'again' });
    fs.writeFileSync(path.join(proj, 'd.txt'), 'd\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'again');
    commitStep(sid, proj, `[main ${head().slice(0, 7)}] again`);
    await settle();
    expect(saved()).toBe(1);
    const noApache = await app.inject({ method: 'DELETE', url: `/api/session-blame?project=${q(proj)}`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET } });
    expect(noApache.statusCode).toBe(403);
    expect(noApache.json().error).toMatch(/^Only you can forget the saved moments/);
    const ok = await app.inject({ method: 'DELETE', url: `/api/session-blame?project=${q(proj)}`, headers: auth() });
    expect(ok.json()).toEqual({ forgotten: 1 });
    expect(saved()).toBe(0);
    expect(entries(t.ctx.db, proj)).toHaveLength(1);
  });

  it('turned off, it stops saving at once', async () => {
    await setFeature(app, t, 'session-blame', false);
    ev(sid, 'prompt', { cwd: proj, prompt: 'after' });
    fs.writeFileSync(path.join(proj, 'e.txt'), 'e\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'after off');
    commitStep(sid, proj, `[main ${head().slice(0, 7)}] after off`);
    await settle();
    expect(saved()).toBe(0);
  });
});
