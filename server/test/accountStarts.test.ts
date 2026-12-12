import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import interviewRoutes from '../src/routes/interview.js';
import newProjectRoutes from '../src/routes/newProject.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Interview me and New project take the Claude account (Main or claude2) the session starts on, like New session does.
describe('the Claude account on Interview me and New project', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwacst-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
    const home = path.join(root, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Main\n\n## A standing rule\n\nText.\n');
    process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
    t = makeCtx([root]);
    app = await buildApp(t.ctx, [interviewRoutes, newProjectRoutes]);
  });
  afterAll(async () => {
    await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
  });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('an interview starts on the account asked for; none asked means none passed (the default, Main)', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-shop-1', sessionId: 'sid' });
    try {
      expect((await post('/api/interviews', { project: proj, idea: 'A parts screen', account: '2' })).statusCode).toBe(200);
      expect(start.mock.calls[0][0]).toMatchObject({ project: proj, account: '2', interview: { idea: 'A parts screen' } });
      expect((await post('/api/interviews', { project: proj, idea: 'A parts screen', account: '1' })).statusCode).toBe(200);
      expect(start.mock.calls[1][0]).toMatchObject({ account: '1' });
      expect((await post('/api/interviews', { project: proj, idea: 'A parts screen' })).statusCode).toBe(200);
      expect('account' in start.mock.calls[2][0]).toBe(false);
    } finally { start.mockRestore(); }
  });

  it('an interview refuses an account that is not 1 or 2, before starting anything', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-shop-1', sessionId: 'sid' });
    try {
      for (const account of ['3', 2, 'claude2', {}]) {
        const r = await post('/api/interviews', { project: proj, idea: 'x', account });
        expect(r.statusCode).toBe(400);
        expect(r.json().error).toBe('account must be 1 or 2');
      }
      expect(start).not.toHaveBeenCalled();
    } finally { start.mockRestore(); }
  });

  it('a new project starts its session on session.account; a bad one is refused before anything is made', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-acct-1', sessionId: 'sid' });
    try {
      const bad = await post('/api/projects/new', { root, name: 'acctbad', session: { account: '9' } });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toBe('account must be 1 or 2');
      expect(fs.existsSync(path.join(root, 'acctbad'))).toBe(false);
      expect(start).not.toHaveBeenCalled();

      const r = await post('/api/projects/new', { root, name: 'acct2', session: { account: '2', snapshot: false } });
      expect(r.statusCode).toBe(200);
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ project: path.join(root, 'acct2'), account: '2' }));

      const main = await post('/api/projects/new', { root, name: 'acctnone', session: { snapshot: false } });
      expect(main.statusCode).toBe(200);
      expect('account' in start.mock.calls[1][0]).toBe(false);
    } finally { start.mockRestore(); }
  });

  it('Interview me and New project pass Coordinator on only when it is true', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-shop-1', sessionId: 'sid' });
    try {
      for (const coordinator of [true, false, 'true', undefined]) expect((await post('/api/interviews', { project: proj, idea: 'A parts screen', coordinator })).statusCode).toBe(200);
      expect(start.mock.calls.map((c) => c[0].coordinator)).toEqual([true, undefined, undefined, undefined]);
      expect(start.mock.calls[0][0]).toMatchObject({ interview: { idea: 'A parts screen' }, coordinator: true });
      start.mockClear();
      expect((await post('/api/projects/new', { root, name: 'coord1', session: { coordinator: true, snapshot: false } })).statusCode).toBe(200);
      expect((await post('/api/projects/new', { root, name: 'coord2', session: { coordinator: 'yes', snapshot: false } })).statusCode).toBe(200);
      expect(start.mock.calls[0][0]).toMatchObject({ project: path.join(root, 'coord1'), coordinator: true });
      expect('coordinator' in start.mock.calls[1][0]).toBe(false);
    } finally { start.mockRestore(); }
  });
});
