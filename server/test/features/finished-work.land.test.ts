import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { ownCopies } from '../../src/features/own-copies/copies.js';
import { foldStop } from '../../src/features/finished-work/service.js';
import { allCards, CARDS } from '../../src/features/finished-work/store.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Finished-work queue with own copies: Land on a job that ran in an own copy is the real merge. Checked: uncommitted work in the copy is
// offered a commit first, a clean copy is merged and the card is reviewed, a clash is undone and the card stays open, and
// with Own-copy sessions off the card is not merged.

const ENV = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const saved: Record<string, string | undefined> = {};
const gitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...ENV });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: gitEnv() });
const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };

let t: TestCtx;
let app: FastifyInstance;
let restore: () => void;
let tmp: string;
let proj: string;
let clock = 5_000_000;
const lastOf = (id: number) => allCards(t.ctx.db).find((c) => c.id === id)!.lastEvent;
const owner = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: browserHeaders(t), payload: payload as object });

beforeAll(async () => {
  for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k as keyof typeof ENV]; }
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfinland-')));
  const root = path.join(tmp, 'www');
  proj = path.join(root, 'demo');
  fs.mkdirSync(proj, { recursive: true });
  git(proj, 'init', '-q');
  write(path.join(proj, 'app.js'), 'one\ntwo\nthree\n');
  git(proj, 'add', '.');
  git(proj, 'commit', '-qm', 'first');
  t = makeCtx([root]);
  ownCopies(t.ctx, { root: path.join(tmp, 'copies') });
  restore = setEditionForTests('home');
  setViaApacheForTests(viaTestHeader);
  const f = await loadFeatures(t.ctx);
  expect(f.problems).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  await startFeatureServices(t.ctx);
});
afterAll(async () => {
  setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

/** A session working in a new copy that edited `file`: its stop event makes the card. */
async function jobInCopy(file: string): Promise<{ id: number; copy: string }> {
  const c = await ownCopies(t.ctx).make(proj);
  const sid = crypto.randomUUID();
  t.ctx.sessions.ingest({ ts: clock++, session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: c.path } });
  Object.assign(t.ctx.sessions.get(sid)!, { status: 'idle' });
  t.ctx.events.add({ ts: clock++, session_id: sid, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(c.path, file) } } });
  const stop = t.ctx.events.add({ ts: clock++, session_id: sid, project: 'demo', agent: 'main', kind: 'stop', summary: '', payload: {} });
  const id = foldStop(t.ctx, stop);
  expect(id).not.toBeNull();
  return { id: id!, copy: c.path };
}

describe('Land on a job from an own copy', () => {
  it('the card remembers the copy and the project it belongs to', async () => {
    const { id, copy } = await jobInCopy('app.js');
    const card = allCards(t.ctx.db).find((c) => c.id === id)!;
    expect(card.copy).toBe(copy);
    expect(card.projectPath).toBe(proj);
  });

  it('uncommitted work in the copy is offered a commit first; once committed, Land merges it and the card is reviewed', async () => {
    const { id, copy } = await jobInCopy('app.js');
    write(path.join(copy, 'app.js'), 'one\ntwo\nthree\nfour\n');
    const first = (await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) })).json();
    expect(first).toMatchObject({ landed: false, copy: true });
    expect(first.uncommitted).toBeGreaterThan(0);
    git(copy, 'add', '.');
    git(copy, 'commit', '-qm', 'four');
    const r = (await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) })).json();
    expect(r).toMatchObject({ landed: true, merged: true, into: 'main' });
    expect(fs.readFileSync(path.join(proj, 'app.js'), 'utf8')).toBe('one\ntwo\nthree\nfour\n');
    expect(allCards(t.ctx.db).find((c) => c.id === id)).toMatchObject({ status: 'reviewed', note: 'Merged into main.' });
  });

  it('a clash is undone and listed, and the card stays open', async () => {
    const { id, copy } = await jobInCopy('app.js');
    write(path.join(copy, 'app.js'), 'ONE\ntwo\nthree\nfour\n');
    git(copy, 'commit', '-qam', 'copy edit');
    write(path.join(proj, 'app.js'), 'uno\ntwo\nthree\nfour\n');
    git(proj, 'commit', '-qam', 'project edit');
    const r = (await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) })).json();
    expect(r).toMatchObject({ landed: false, conflict: ['app.js'] });
    expect(git(proj, 'status', '--porcelain')).toBe('');
    expect(allCards(t.ctx.db).find((c) => c.id === id)!.status).toBe('open');
  });

  it('with Own-copy sessions off, the job is not merged and the card stays open', async () => {
    const { id } = await jobInCopy('app.js');
    expect((await setFeature(app, t, 'own-copies', false)).statusCode).toBe(200);
    const r = await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Own-copy sessions is turned off/);
    expect(allCards(t.ctx.db).find((c) => c.id === id)!.status).toBe('open');
    expect((await setFeature(app, t, 'own-copies', true)).statusCode).toBe(200);
  });
});

describe('Land when the copy is gone, or not the card\'s own', () => {
  it('a gone folder with an unmerged branch is not closed: 409 naming the branch and Changes > Own copy', async () => {
    const { id, copy } = await jobInCopy('app.js');
    write(path.join(copy, 'app.js'), 'gone one\n');
    git(copy, 'commit', '-qam', 'unmerged work');
    git(proj, 'worktree', 'remove', '--force', copy);
    const r = await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/not in the project yet/);
    expect(r.json().error).toMatch(/Changes > Own copy/);
    expect(allCards(t.ctx.db).find((c) => c.id === id)!.status).toBe('open');
  });

  it('a gone folder whose branch is already in the project is closed', async () => {
    const { id, copy } = await jobInCopy('app.js');
    git(proj, 'worktree', 'remove', '--force', copy);
    const r = (await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) })).json();
    expect(r).toMatchObject({ landed: true });
    expect(allCards(t.ctx.db).find((c) => c.id === id)!.status).toBe('reviewed');
  });

  it('a copy recorded for another project than the card is refused (409)', async () => {
    const { id } = await jobInCopy('app.js');
    t.ctx.db.prepare(`UPDATE ${CARDS} SET project_path = ? WHERE id = ?`).run(path.join(tmp, 'elsewhere'), id);
    const r = await owner('/api/finished-work/land', { id, lastEvent: lastOf(id) });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/no longer belongs to this card's project/);
    expect(allCards(t.ctx.db).find((c) => c.id === id)!.status).toBe('open');
  });
});
