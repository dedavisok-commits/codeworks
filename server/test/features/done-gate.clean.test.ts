import { ownDataDir, removeOwnDataDir } from '../ownDataDir.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { setEditionForTests } from '../../src/profile/index.js';
import { setAccessDepsForTests } from '../../src/lib/cfAccess.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { personRefusal } from '../../src/lib/personCheck.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { fakeFetch, jwks, keyPair, pass, writeAccess } from '../accessKeys.js';

// The Done gate's person-only actions on a clean server: there is no Apache between, so the Cloudflare Access pass stands for it.
const key = keyPair('kd');
const PASS = pass(key);
let t: TestCtx;
let restore: () => void;

beforeAll(() => {
  restore = setEditionForTests('clean');
  setAccessDepsForTests({ fetch: fakeFetch(() => jwks(key)).fn });
  writeAccess(ownDataDir);
  setCallingPane(async () => null);
  t = makeCtx();
});
afterAll(async () => { setCallingPane(null); await t.cleanup(); restore(); removeOwnDataDir(); });

const req = (over: { sess?: boolean; csrf?: string; pass?: string | null } = {}) => ({
  cwSession: over.sess === false ? undefined : { id: 's', csrf: 'tok' },
  headers: { 'x-csrf-token': over.csrf ?? 'tok', ...(over.pass === null ? {} : { 'cf-access-jwt-assertion': over.pass ?? PASS }) },
  socket: { remoteAddress: '127.0.0.1', remotePort: 1, localPort: 7600 },
}) as unknown as FastifyRequest;

describe('personRefusal on a clean server', () => {
  it('needs the login, its token and a good Access pass; a good call is let through', async () => {
    expect(await personRefusal(t.ctx, req())).toBeNull();
    expect(await personRefusal(t.ctx, req({ sess: false }))).toMatch(/no signed-in login/);
    expect(await personRefusal(t.ctx, req({ csrf: 'wrong' }))).toMatch(/CSRF/);
    expect(await personRefusal(t.ctx, req({ pass: null }))).toMatch(/Cloudflare Access pass/);
    expect(await personRefusal(t.ctx, req({ pass: 'not.a.jwt' }))).toMatch(/Cloudflare Access pass/);
  });
  it('still refuses a call from a Claude session\'s programs', async () => {
    setCallingPane(async () => ({ tmux: 'cw-x-1', id: 'X' }));
    try { expect(await personRefusal(t.ctx, req())).toMatch(/Claude session/); } finally { setCallingPane(async () => null); }
  });
});
