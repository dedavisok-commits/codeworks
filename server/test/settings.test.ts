import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { openDb, KV } from '../src/lib/db.js';
import { SettingsStore } from '../src/services/settings.js';
import projectRoutes, { isAllowedRoot } from '../src/routes/projects.js';
import type { Ctx } from '../src/ctx.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { profile } from '../src/profile/index.js';

describe('isAllowedRoot', () => {
  // The home folder these expectations mean (isAllowedRoot locks every other user's home): not whatever HOME the run has.
  const H = { home: '/home/owner' };
  it.skipIf(IN_CLEAN_SOURCE)('accepts user data areas and rejects system or sensitive folders', () => {
    for (const r of ['/srv/www', '/data', '/home/owner/projects', '/srv/x/']) expect(isAllowedRoot(r, H), r).toBe(true);
    for (const r of ['/', '/etc', '/home', 'relative', '/srv/../etc', '/home/owner/.ssh', '/home/owner/.claude/x', '', 5]) expect(isAllowedRoot(r, H), String(r)).toBe(false);
  });
  it.skipIf(IN_CLEAN_SOURCE)('never a folder the folder browser locks: logins and keys, other users, backups, CodeWorks\' own data', () => {
    for (const r of ['/home/sam/.config/rclone', ...profile().lockedConfigFolders.map((f) => `/home/sam/.config/${f}`), '/home/sam/.android', '/home/sam/.gemini', '/home/sam/.grok',
      '/home/owner/.local/share/mkcert', '/home/owner/.local/state/codeworks', '/home/openclaw/x', '/srv/backups', '/srv/backups/x', '/srv/x/.git', '/srv/x/.copilot']) {
      expect(isAllowedRoot(r, H), r).toBe(false);
    }
    for (const r of ['/srv/www', '/srv/backupsx', '/home/owner/projects']) expect(isAllowedRoot(r, H), r).toBe(true);
  });
  it('never a hidden settings folder in a home, or anything inside one (the locked folders in it would open)', () => {
    for (const r of ['/home/owner/.config', '/home/owner/.local', '/home/owner/.local/share', '/home/owner/.cache/x', '/home/owner/.npm-global']) {
      expect(isAllowedRoot(r, H), r).toBe(false);
    }
    expect(isAllowedRoot('/home/owner/projects', H)).toBe(true);
  });
});

describe('PUT /api/settings validation', () => {
  let app: FastifyInstance; const broadcasts: unknown[] = [];
  beforeAll(async () => {
    const ctx = { settings: new SettingsStore(new KV(openDb(':memory:'))), bus: { broadcast: (m: unknown) => broadcasts.push(m) }, sessions: {} } as unknown as Ctx;
    app = Fastify(); await projectRoutes(app, ctx); await app.ready();
  });
  afterAll(() => app.close());
  const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/settings', payload: payload as object });

  it('applies valid patches, including snippets, and broadcasts', async () => {
    const r = await put({ theme: 'light', fontSize: 16, snippets: [{ name: 'a', text: 'b' }] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ theme: 'light', fontSize: 16, snippets: [{ name: 'a', text: 'b' }] });
    expect(broadcasts.length).toBeGreaterThan(0);
  });
  it('rejects wrong types, bad enums, bad roots and out-of-range font sizes', async () => {
    expect((await put({ theme: 'blue' })).statusCode).toBe(400);
    expect((await put({ sounds: 'yes' })).statusCode).toBe(400);
    expect((await put({ linkTarget: 'popup' })).statusCode).toBe(400);
    expect((await put({ fontSize: 99 })).statusCode).toBe(400);
    const r = await put({ projectRoots: ['/etc'] });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/Project roots/);
  });
  it('keeps tourDone (the first-run tour was finished or skipped): false at first, a boolean only, kept across other saves', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().tourDone).toBe(false);
    expect((await put({ tourDone: 'yes' })).statusCode).toBe(400);
    expect((await put({ tourDone: true })).json().tourDone).toBe(true);
    expect((await put({ fontSize: 15 })).json().tourDone).toBe(true);
  });
  it("keeps Ctrl+V in the Terminal (2026-11-09): 'paste' by default, 'key' or 'paste' only, kept across other saves", async () => {
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().terminalCtrlV).toBe('paste');
    for (const bad of ['bogus', 'KEY', '', 1, null]) {
      const r = await put({ terminalCtrlV: bad });
      expect(r.statusCode, String(bad)).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().terminalCtrlV).toBe('paste'); // nothing saved by a refusal
    expect((await put({ terminalCtrlV: 'key' })).json().terminalCtrlV).toBe('key');
    expect((await put({ fontSize: 14 })).json().terminalCtrlV).toBe('key');
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().terminalCtrlV).toBe('key');
    expect((await put({ terminalCtrlV: 'paste' })).json().terminalCtrlV).toBe('paste');
  });
});
