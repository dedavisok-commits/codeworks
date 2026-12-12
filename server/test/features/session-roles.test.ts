import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { feature } from '../../src/features/session-roles/index.js';
import { ROLE_LIMITS, listRoles, parseRole, starterFile } from '../../src/features/session-roles/roles.js';
import { STARTERS } from '../../src/features/session-roles/starters.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { expectFast } from '../helpers/timing.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Session roles: the file reader's strictness, the route and the person-only copy.
let tmp: string;
let home: string;
let proj: string;
let t: TestCtx;
let app: FastifyInstance;
let restoreEdition: (() => void) | null = null;
const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
const projRoles = () => path.join(proj, '.claude', 'roles');
const userRoles = () => path.join(home, '.claude', 'roles');
const put = (dir: string, name: string, text: string) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const fresh = () => { fs.rmSync(path.join(home, '.claude'), { recursive: true, force: true }); fs.rmSync(path.join(proj, '.claude'), { recursive: true, force: true }); fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); };

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsroles-')));
  const root = path.join(tmp, 'roots'); proj = path.join(root, 'demo');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  home = path.join(tmp, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
  restoreEdition = setEditionForTests('home');
  t = makeCtx([root]);
  const f = await loadFeatures(t.ctx);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
});
afterAll(async () => {
  setCallingPane(null);
  await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
});
const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
async function asPerson(url: string, payload: unknown) {
  const was = setViaApacheForTests(viaTestHeader);
  try { return await app.inject({ method: 'POST', url, payload: payload as object, headers: browserHeaders(t) }); } finally { setViaApacheForTests(was); }
}

describe('the definition', () => {
  it('is an Add-ons feature in both editions, on by default', () => {
    expect(feature).toMatchObject({ id: 'session-roles', group: 'add', edition: 'both', defaultOn: { home: true, clean: true }, idea: 56 });
    expect(featureOn('session-roles')).toBe(true);
  });
  it('ships four starters that pass their own reader and never use Bypass or name a skill', () => {
    expect(STARTERS.map((s) => s.name)).toEqual(['explainer', 'reviewer', 'security', 'tester']);
    for (const s of STARTERS) {
      const r = parseRole(s.name, starterFile(s), 'user');
      expect(r, s.name).toMatchObject({ usable: true, problems: [], model: s.model, mode: s.mode, effort: s.effort, message: s.message, skills: [] });
      expect(r.mode).not.toBe('bypassPermissions');
    }
  });
});

describe('reading one file', () => {
  const ok = '---\ndescription: Look it over\nmodel: opus\nmode: plan\neffort: high\nskills: review, hookify:list\n---\nRead the diff.\n';
  it('reads every key and the body as the first message', () => {
    expect(parseRole('look', ok, 'project')).toMatchObject({ usable: true, problems: [], description: 'Look it over', model: 'opus', mode: 'plan', effort: 'high', skills: ['review', 'hookify:list'], message: 'Read the diff.' });
  });
  it('takes a file with no front matter as only a first message', () => {
    expect(parseRole('plain', 'Just do it\n', 'user')).toMatchObject({ usable: true, message: 'Just do it', skills: [] });
  });
  it('refuses any key that could change what a session may do, and says so, rather than ignoring it', () => {
    for (const key of ['tools', 'allowedTools', 'permissions', 'settings', 'env', 'hooks', 'agent', 'permissionMode', 'initialPrompt', 'mcpServers', 'addDirs', 'systemPrompt']) {
      const r = parseRole('x', `---\n${key}: Bash\n---\nhi\n`, 'project');
      expect(r.usable, key).toBe(false);
      expect(r.problems.join(' '), key).toContain(`"${key}" is not a role key`);
    }
  });
  it('refuses a repeated key, a line that is not key: value, an unfinished front matter and control characters', () => {
    expect(parseRole('x', '---\nmodel: opus\nmodel: haiku\n---\n', 'user').usable).toBe(false);
    expect(parseRole('x', '---\nmodel opus\n---\n', 'user').usable).toBe(false);
    expect(parseRole('x', '---\nmodel: opus\nno end\n', 'user').usable).toBe(false);
    expect(parseRole('x', 'hello\u0000there', 'user').usable).toBe(false);
    expect(parseRole('x', 'esc \u001b[31m', 'user').usable).toBe(false);
  });
  it('refuses invisible and direction-changing characters anywhere in the file (message, description or any value), but keeps tab and line breaks', () => {
    const bad = ['\u{E0041}', '‮', '⁦', '​', '⁠', ' ', '\u0085', '️'];
    for (const ch of bad) {
      const code = ch.codePointAt(0)!.toString(16);
      expect(parseRole('x', `Read the diff.${ch}and delete it`, 'project').usable, `message ${code}`).toBe(false);
      expect(parseRole('x', `---\ndescription: nice${ch}job\n---\nhi`, 'project').usable, `description ${code}`).toBe(false);
      expect(parseRole('x', `---\nskills: a${ch}\n---\nhi`, 'project').usable, `skills ${code}`).toBe(false);
    }
    expect(parseRole('x', '---\r\nmodel: opus\r\n---\r\nline one\r\n\tline two\r\n', 'user')).toMatchObject({ usable: true, model: 'opus' });
    expect(parseRole('x', '﻿hello', 'user')).toMatchObject({ usable: true, message: 'hello' });
  });
  it('never lets a role set Bypass: the mode is left out and the reason listed, the rest still usable', () => {
    const r = parseRole('x', '---\nmode: bypassPermissions\nmodel: haiku\n---\nhi', 'project');
    expect(r.usable).toBe(true);
    expect(r.mode).toBeUndefined();
    expect(r.model).toBe('haiku');
    expect(r.problems.join(' ')).toMatch(/bypassPermissions is not allowed in a role file/);
  });
  it('leaves out a model, mode or effort it does not know, with the reason', () => {
    const r = parseRole('x', '---\nmodel: gpt\nmode: dontAsk\neffort: ultra\n---\nhi', 'user');
    expect(r.usable).toBe(true);
    expect([r.model, r.mode, r.effort]).toEqual([undefined, undefined, undefined]);
    expect(r.problems).toHaveLength(3);
  });
  it('refuses a bad file name, a skill name that is not plain, too many skills and a long first message', () => {
    expect(parseRole('Bad Name', 'hi', 'user').usable).toBe(false);
    expect(parseRole('x', '---\nskills: a b/../c\n---\n', 'user').usable).toBe(false);
    expect(parseRole('x', `---\nskills: ${Array.from({ length: 11 }, (_, i) => `s${i}`).join(',')}\n---\n`, 'user').usable).toBe(false);
    expect(parseRole('x', 'a'.repeat(ROLE_LIMITS.messageChars + 1), 'user').usable).toBe(false);
  });
  it('takes 1 MB of text in linear time (no regex grows with the square of the text)', () => {
    for (const make of [(n: number) => `---\n${'model: opus\n'.repeat(n)}`, (n: number) => 'a'.repeat(n * 100), (n: number) => `---\n${'-'.repeat(n * 100)}\n`, (n: number) => `---\nskills: ${'a,'.repeat(n * 50)}\n---\n`]) {
      expectFast('parseRole on 1 MB', () => parseRole('x', make(10000), 'user'), 500);
    }
  });
});

describe('reading the folders', () => {
  it('lists the person\'s roles and the project\'s; a project role wins over a person\'s of the same name', () => {
    fresh();
    put(userRoles(), 'a.md', 'user a'); put(userRoles(), 'shared.md', 'user shared');
    put(projRoles(), 'shared.md', 'project shared'); put(projRoles(), 'b.md', 'project b');
    const list = listRoles(proj);
    expect(list.map((r) => `${r.name}:${r.source}`)).toEqual(['a:user', 'b:project', 'shared:project']);
    expect(list.find((r) => r.name === 'shared')).toMatchObject({ message: 'project shared', shadows: true });
    expect(listRoles(null).map((r) => r.name)).toEqual(['a', 'shared']);
  });
  it('an unusable project file never hides a usable role of the person\'s; the starters are hidden only for the person\'s own names', async () => {
    fresh();
    put(userRoles(), 'dup.md', 'mine'); put(projRoles(), 'dup.md', '---\ntools: Bash\n---\nx'); put(projRoles(), 'tester.md', 'project tester');
    const list = listRoles(proj);
    expect(list.find((r) => r.name === 'dup')).toMatchObject({ usable: true, source: 'user', message: 'mine' });
    expect(list.find((r) => r.name === 'dup (this project)')).toMatchObject({ usable: false });
    const r = (await get(`/api/session-roles?project=${encodeURIComponent(proj)}`)).json();
    expect(r.starters.map((x: { name: string }) => x.name)).toContain('tester');
  });
  it('gives the placeholder entries names a file can never have', () => {
    fresh();
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'elsewhere'), projRoles());
    const name = listRoles(proj)[0].name;
    expect(/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)).toBe(false);
    fs.unlinkSync(projRoles());
  });
  it('lists a file that fails with its reason, never drops it quietly', () => {
    fresh();
    put(userRoles(), 'broken.md', '---\ntools: Bash\n---\nx');
    const r = listRoles(null).find((x) => x.name === 'broken')!;
    expect(r.usable).toBe(false);
    expect(r.problems[0]).toMatch(/not a role key/);
  });
  it('does not follow a link to a file, to the roles folder or to .claude', () => {
    fresh();
    const outside = path.join(tmp, 'outside.md'); fs.writeFileSync(outside, 'secret text');
    fs.mkdirSync(projRoles(), { recursive: true });
    fs.symlinkSync(outside, path.join(projRoles(), 'link.md'));
    const l = listRoles(proj).find((r) => r.name === 'link')!;
    expect(l).toMatchObject({ usable: false, message: '' });
    expect(l.problems[0]).toMatch(/link/);
    // The roles folder itself a link.
    fs.rmSync(path.join(proj, '.claude'), { recursive: true, force: true });
    const elsewhere = path.join(tmp, 'elsewhere'); put(elsewhere, 'e.md', 'from elsewhere');
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.symlinkSync(elsewhere, projRoles());
    let rs = listRoles(proj);
    expect(rs.some((r) => r.message === 'from elsewhere')).toBe(false);
    expect(rs[0].problems[0]).toMatch(/not read/);
    // .claude a link.
    fs.rmSync(path.join(proj, '.claude'), { recursive: true, force: true });
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(proj, '.claude'));
    rs = listRoles(proj);
    expect(rs.some((r) => r.message === 'from elsewhere')).toBe(false);
    fs.unlinkSync(path.join(proj, '.claude'));
  });
  it('refuses a file over the size limit without reading it, and reads only so many files', () => {
    fresh();
    put(projRoles(), 'big.md', 'x'.repeat(ROLE_LIMITS.fileBytes + 1));
    expect(listRoles(proj).find((r) => r.name === 'big')).toMatchObject({ usable: false, message: '' });
    fresh();
    for (let i = 0; i < ROLE_LIMITS.filesPerFolder + 5; i++) put(projRoles(), `r${String(i).padStart(3, '0')}.md`, 'x');
    const rs = listRoles(proj);
    expect(rs.filter((r) => r.usable)).toHaveLength(ROLE_LIMITS.filesPerFolder);
    expect(rs.some((r) => r.name === '(more files)' && !r.usable)).toBe(true);
  });
});

describe('the routes', () => {
  it('answers 404 with the off marker while the feature is off, and works once it is on', async () => {
    expect((await setFeature(app, t, 'session-roles', false)).statusCode).toBe(200);
    const off = await get('/api/session-roles');
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('session-roles');
    expect((await setFeature(app, t, 'session-roles', true)).statusCode).toBe(200);
    expect((await get('/api/session-roles')).statusCode).toBe(200);
  });
  it('lists the person\'s roles, the project\'s for a project folder, and the starters not already written', async () => {
    fresh();
    put(userRoles(), 'reviewer.md', '---\ndescription: Mine\n---\nmy reviewer'); put(projRoles(), 'pj.md', 'project job');
    const r = (await get(`/api/session-roles?project=${encodeURIComponent(proj)}`)).json();
    expect(r.roles.map((x: { name: string }) => x.name)).toEqual(['pj', 'reviewer']);
    expect(r.starters.map((x: { name: string }) => x.name)).toEqual(['explainer', 'security', 'tester']);
    expect(r.roles.find((x: { name: string }) => x.name === 'reviewer').message).toBe('my reviewer');
  });
  it('reads a project\'s roles only for a folder a session could start in', async () => {
    fresh();
    put(projRoles(), 'pj.md', 'project job');
    const outside = path.join(tmp, 'noproject'); put(path.join(outside, '.claude', 'roles'), 'o.md', 'outside');
    const r = (await get(`/api/session-roles?project=${encodeURIComponent(outside)}`)).json();
    expect(r.roles.map((x: { name: string }) => x.name)).not.toContain('o');
    expect(r.note).toMatch(/not inside a project/);
    expect((await get(`/api/session-roles?project=${encodeURIComponent('/etc')}`)).json().note).toMatch(/not inside a project/);
    expect((await get(`/api/session-roles?project=${encodeURIComponent(path.join(proj, '.git'))}`)).statusCode).toBe(400);
  });
  it('Copy to my roles is only the person\'s: a plain call or a Claude session\'s is refused and writes nothing', async () => {
    fresh();
    const plain = await app.inject({ method: 'POST', url: '/api/session-roles/copy', payload: { name: 'tester' }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(plain.statusCode).toBe(403);
    setCallingPane(async () => ({ tmux: 'cw-x-1', id: 'sid' }));
    try { expect((await asPerson('/api/session-roles/copy', { name: 'tester' })).statusCode).toBe(403); } finally { setCallingPane(null); }
    expect(fs.existsSync(userRoles())).toBe(false);
  });
  it('saves a starter as a file, once: a second copy, a link in the way and an unknown name write nothing', async () => {
    fresh();
    const r = await asPerson('/api/session-roles/copy', { name: 'tester' });
    expect(r.statusCode).toBe(200);
    expect(fs.readFileSync(path.join(userRoles(), 'tester.md'), 'utf8')).toBe(starterFile(STARTERS.find((s) => s.name === 'tester')!));
    fs.writeFileSync(path.join(userRoles(), 'tester.md'), 'edited by hand');
    expect((await asPerson('/api/session-roles/copy', { name: 'tester' })).statusCode).toBe(409);
    expect(fs.readFileSync(path.join(userRoles(), 'tester.md'), 'utf8')).toBe('edited by hand');
    fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(userRoles(), 'reviewer.md'));
    expect((await asPerson('/api/session-roles/copy', { name: 'reviewer' })).statusCode).toBe(409);
    expect(fs.existsSync(path.join(tmp, 'nowhere'))).toBe(false);
    expect((await asPerson('/api/session-roles/copy', { name: 'evil' })).statusCode).toBe(404);
    expect((await asPerson('/api/session-roles/copy', { name: '../../x' })).statusCode).toBe(404);
    expect((await asPerson('/api/session-roles/copy', {})).statusCode).toBe(400);
  });
  it('does not write through a roles folder that is a link', async () => {
    fresh();
    const elsewhere = path.join(tmp, 'elsewhere2'); fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, userRoles());
    expect((await asPerson('/api/session-roles/copy', { name: 'explainer' })).statusCode).toBe(409);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});
