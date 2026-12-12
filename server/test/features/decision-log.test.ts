import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadFeatures, setFeatureOn, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { feature, DECISIONS_NOTE } from '../../src/features/decision-log/index.js';
import { cleanInput, INDEX_HEAD, isChosen, keepDecision, listDecisions, normQuestion, parseDecision, renderDecision, slugOf, standingMatches, today } from '../../src/features/decision-log/store.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';

// Decision log: the file text, the checks on what goes in, the files and folders it writes (links, clashes,
// replace lines, the index), the two routes and their gates, and the one line a new session is told.
// cd server && NODE_ENV=test npx vitest run test/features/decision-log.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
const Q = { question: 'SQLite or MariaDB?', header: 'Database', answer: 'MariaDB', options: [{ label: 'SQLite', description: 'One file, no server' }, { label: 'MariaDB', description: 'A real server' }] };
const NOW = new Date(2026, 10, 2, 9, 30);

describe('the file', () => {
  it('holds the question, the choice, the options not chosen, the date and the session', () => {
    const t = renderDecision(cleanInput(Q), { date: today(NOW), session: 'Shop app (ab12cd34)' });
    expect(t).toContain('# SQLite or MariaDB?');
    expect(t).toContain('- Date: 2026-11-02');
    expect(t).toContain('- Session: Shop app (ab12cd34)');
    expect(t).toContain('**Question:** SQLite or MariaDB?');
    expect(t).toContain('## Decision\n\nMariaDB\n');
    expect(t).toContain('## Options not chosen\n\n- SQLite: One file, no server\n');
    expect(t).not.toContain('- MariaDB: A real server');
    expect(t).not.toContain('- Replaces:');
    expect(renderDecision(cleanInput({ ...Q, answer: 'SQLite, MariaDB' }), { date: 'd', session: 's' })).not.toContain('Options not chosen');
  });
  it('is read back: question, date, decision and the replaces line (only from the top block)', () => {
    const t = renderDecision(cleanInput({ ...Q, replaces: '2026-10-01-sqlite-or-mariadb.md', answer: 'x\n## Decision\n- Replaces: 2020-01-01-evil.md' }), { date: '2026-11-02', session: 's' });
    const m = parseDecision('2026-11-02-sqlite-or-mariadb.md', t)!;
    expect(m).toMatchObject({ question: 'SQLite or MariaDB?', date: '2026-11-02', replaces: ['2026-10-01-sqlite-or-mariadb.md'] });
  });
  it('slugs are short and safe', () => {
    expect(slugOf('SQLite or MariaDB for the shop app?')).toBe('sqlite-or-mariadb-for-the-shop');
    expect(slugOf('../../etc/passwd ¿?')).toBe('etc-passwd');
    expect(slugOf('¿¿')).toBe('decision');
    expect(normQuestion('  SQLite   or MariaDB? ')).toBe('sqlite or mariadb?');
  });
});

describe('what goes in is checked', () => {
  it('hides a key or a password\'s value but keeps the decision; refuses only what still looks secret', () => {
    const k = cleanInput({ ...Q, answer: `use ${KEY}`, question: `Use ${KEY}?`, options: [{ label: KEY, description: `the ${KEY} one` }] });
    expect(JSON.stringify(k)).not.toContain(KEY.slice(0, 12));
    expect(k.answer).toBe('use ••••');
    // An ordinary decision about passwords is a decision.
    const pw = cleanInput({ question: 'password: bcrypt or argon2?', answer: 'argon2' });
    expect(pw.answer).toBe('argon2');
    expect(pw.question).toContain('or argon2?');
    expect(pw.question).not.toContain('bcrypt');
    // A bare password-like answer is not masked as a pattern, still looks secret, and refuses the whole thing.
    expect(() => cleanInput({ ...Q, answer: 'Hunter2!xq9' })).toThrow(/still looks like a key or password/);
  });
  it('a key that straddles the cut is hidden before the cut, so no piece of it is left', () => {
    const filler = 'we weighed the options for this question carefully and at length '; // about 66 characters
    for (const pad of [8, 9, 10, 11]) {
      const q = `${filler.repeat(pad)}${KEY} and then some more words after it`;
      const c = cleanInput({ question: q, answer: 'yes' });
      expect(c.question, `pad ${pad}`).not.toContain('sk-');
      expect(c.question).not.toContain('api03');
      expect(c.question.length).toBeLessThanOrEqual(600);
    }
    // And in the answer, across a line break.
    const a = cleanInput({ question: 'Which?', answer: `${'x y z '.repeat(160)}\nuse ${KEY}\nlater` });
    expect(a.answer).not.toContain('sk-');
  });

  it('cuts long text instead of refusing it, and refuses bad shapes', () => {
    const c = cleanInput({ question: 'why '.repeat(175), answer: 'a few plain words on one line\n'.repeat(60), options: Array.from({ length: 12 }, (_, i) => ({ label: `option ${i} ${'word '.repeat(60)}` })) });
    expect(c.question.length).toBeLessThanOrEqual(600);
    expect(c.question.endsWith('…')).toBe(true);
    expect(c.answer.length).toBeLessThanOrEqual(1000);
    expect(c.answer.endsWith('…')).toBe(true);
    // One unbroken run over 1000 characters is a blob, not a decision: its line is hidden, so the keep is refused.
    expect(() => cleanInput({ ...Q, answer: 'a'.repeat(1500) })).toThrow(/still looks like a key or password/);
    expect(c.options).toHaveLength(8);
    expect(c.options![0].label.length).toBeLessThanOrEqual(200);
    expect(c.options![0].label.endsWith('…')).toBe(true);
    expect(() => cleanInput({ ...Q, answer: '' })).toThrow(/answer is required/);
    expect(() => cleanInput({ ...Q, options: 'x' })).toThrow(/must be a list/);
    expect(() => cleanInput({ ...Q, answer: 42 })).toThrow(/must be text/);
    expect(() => cleanInput({ ...Q, replaces: '../../x.md' })).toThrow(/file name of an earlier decision/);
    expect(cleanInput({ ...Q }).question).toBe('SQLite or MariaDB?');
  });
  it('a text longer than four times its limit with no line break is refused, never saved as a lone "…"', () => {
    // Past the masking bound (2400 for the question, 4000 for the answer) the text has no whole line to keep.
    expect(() => cleanInput({ ...Q, answer: 'MariaDB because it is a real server. '.repeat(130) })).toThrow(/too long to check/);
    expect(() => cleanInput({ ...Q, answer: 'a'.repeat(5000) })).toThrow(/too long to check/);
    expect(() => cleanInput({ ...Q, question: 'Which database '.repeat(200) })).toThrow(/too long to check/);
    // A long text with a line break before the bound is still cut, not refused.
    const c = cleanInput({ ...Q, answer: `${'short line here\n'.repeat(10)}${'b '.repeat(3000)}` });
    expect(c.answer.endsWith('…')).toBe(true);
    expect(c.answer.length).toBeGreaterThan(1);
    // A header or an option that is one line too long to check keeps just the mark, as before: the decision is still saved.
    const h = cleanInput({ ...Q, header: 'h'.repeat(300), options: [{ label: 'l'.repeat(900), description: 'd'.repeat(1700) }] });
    expect(h.header).toBe('…');
    expect(h.options).toEqual([{ label: '…', description: '…' }]);
    // Lots of leading space before a long line: the line cut by the first bound is dropped whole, never masked as if whole.
    const spaced = cleanInput({ ...Q, answer: `${' '.repeat(7000)}\nkept line\n${'z'.repeat(5000)}` });
    expect(spaced.answer).toBe('kept line…');
    // A huge text is cut before any pattern runs over it: the answer is the same as for its first part.
    const big = `${'short line here\r\n'.repeat(10)}${'b '.repeat(2_000_000)}`;
    expect(cleanInput({ ...Q, answer: big }).answer).toBe(cleanInput({ ...Q, answer: big.slice(0, 8000) }).answer);
  });
  it('knows which options were chosen without splitting on the commas inside a label', () => {
    expect(isChosen('Yes, always', 'Yes, always')).toBe(true);
    expect(isChosen('Salad, Soup, garlic bread', 'Soup')).toBe(true);
    expect(isChosen('Yes, always, Soup', 'Yes, always')).toBe(true);
    expect(isChosen('Soup', 'Sou')).toBe(false);
    const t = renderDecision(cleanInput({ question: 'Q?', answer: 'Yes, always', options: [{ label: 'Yes, always' }, { label: 'Yes' }, { label: 'No' }] }), { date: 'd', session: 's' });
    expect(t).toContain('- Yes\n');
    expect(t).toContain('- No\n');
    expect(t).not.toContain('- Yes, always\n');
  });
});

describe('the folder', () => {
  const mk = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdl-')));
  const dirs: string[] = [];
  const proj = () => { const d = mk(); dirs.push(d); return d; };
  afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

  it('writes docs/decisions/<date>-<title>.md, numbers a clash, and keeps an index of what stands', () => {
    const root = proj();
    const a = keepDecision(root, cleanInput(Q), 'Shop (ab)', NOW);
    expect(a).toMatchObject({ file: '2026-11-02-sqlite-or-mariadb.md', relPath: path.join('docs', 'decisions', '2026-11-02-sqlite-or-mariadb.md'), indexed: true });
    const b = keepDecision(root, cleanInput({ ...Q, answer: 'SQLite' }), 'Shop (ab)', NOW);
    expect(b.file).toBe('2026-11-02-sqlite-or-mariadb-2.md');
    expect(fs.readFileSync(path.join(root, 'docs', 'decisions', a.file), 'utf8')).toContain('MariaDB');
    const index = fs.readFileSync(path.join(root, 'docs', 'decisions', 'README.md'), 'utf8');
    expect(index).toContain('## Standing');
    expect(index).toContain(`[SQLite or MariaDB?](${a.file})`);
    expect(index).toContain(`[SQLite or MariaDB?](${b.file})`);
    expect(index).not.toContain('## Replaced');
  });

  it('a replacing decision names the old one, never edits it, and the index moves the old one to Replaced', () => {
    const root = proj();
    const a = keepDecision(root, cleanInput(Q), 's', new Date(2026, 9, 1));
    const before = fs.readFileSync(path.join(root, 'docs', 'decisions', a.file), 'utf8');
    expect(standingMatches(root, '  sqlite or mariadb? ').map((m) => m.file)).toEqual([a.file]);
    const b = keepDecision(root, cleanInput({ ...Q, answer: 'SQLite', replaces: a.file }), 's', NOW);
    expect(b.replaced).toEqual([a.file]);
    expect(fs.readFileSync(path.join(root, 'docs', 'decisions', b.file), 'utf8')).toContain(`- Replaces: ${a.file}`);
    expect(fs.readFileSync(path.join(root, 'docs', 'decisions', a.file), 'utf8')).toBe(before); // the old file is never edited
    expect(standingMatches(root, Q.question).map((m) => m.file)).toEqual([b.file]); // no longer asks about the replaced one
    const index = fs.readFileSync(path.join(root, 'docs', 'decisions', 'README.md'), 'utf8');
    expect(index).toMatch(/## Replaced[\s\S]*replaced by \[2026-11-02/);
    // A file that does not stand cannot be replaced (twice, or one that is not there).
    expect(() => keepDecision(root, cleanInput({ ...Q, replaces: a.file }), 's', NOW)).toThrow(/does not stand|not a decision that stands/);
    expect(() => keepDecision(root, cleanInput({ ...Q, replaces: '2026-01-01-nothing.md' }), 's', NOW)).toThrow(/stands/);
  });

  it('"Replace it" with two standing decisions for one question replaces both: a Replaces line each, and neither stands after', () => {
    const root = proj();
    const a = keepDecision(root, cleanInput(Q), 's', new Date(2026, 9, 1));
    const b = keepDecision(root, cleanInput({ ...Q, answer: 'SQLite' }), 's', new Date(2026, 9, 2)); // "Keep both"
    expect(standingMatches(root, Q.question).map((m) => m.file).sort()).toEqual([a.file, b.file].sort());
    const c = keepDecision(root, cleanInput({ ...Q, answer: 'MariaDB', replaces: [b.file, a.file] }), 's', NOW);
    expect(c.replaced).toEqual([b.file, a.file]);
    const text = fs.readFileSync(path.join(root, 'docs', 'decisions', c.file), 'utf8');
    expect(text).toContain(`- Replaces: ${a.file}`);
    expect(text).toContain(`- Replaces: ${b.file}`);
    expect(parseDecision(c.file, text)!.replaces).toEqual([b.file, a.file]);
    expect(standingMatches(root, Q.question).map((m) => m.file)).toEqual([c.file]);
    const index = fs.readFileSync(path.join(root, 'docs', 'decisions', 'README.md'), 'utf8');
    expect(index.split('## Replaced')[0]).not.toContain(`(${a.file})`);
    expect(index.split('## Replaced')[0]).not.toContain(`(${b.file})`);
    // One of them no longer standing refuses the whole replace, and nothing is written.
    const before = fs.readdirSync(path.join(root, 'docs', 'decisions')).sort();
    expect(() => keepDecision(root, cleanInput({ ...Q, replaces: [c.file, a.file] }), 's', NOW)).toThrow(/stands/);
    expect(fs.readdirSync(path.join(root, 'docs', 'decisions')).sort()).toEqual(before);
    // A list is checked like a single name, and a single name still works.
    expect(() => cleanInput({ ...Q, replaces: [a.file, '../../x.md'] })).toThrow(/file name of an earlier decision/);
    expect(cleanInput({ ...Q, replaces: a.file }).replaces).toEqual([a.file]);
  });

  it('refuses a link where docs or docs/decisions should be, and writes nothing through it', () => {
    const root = proj(); const away = mk(); dirs.push(away);
    fs.symlinkSync(away, path.join(root, 'docs'));
    expect(() => keepDecision(root, cleanInput(Q), 's', NOW)).toThrow(/link or a file/);
    expect(fs.readdirSync(away)).toEqual([]);
    const root2 = proj(); fs.mkdirSync(path.join(root2, 'docs'));
    fs.symlinkSync(away, path.join(root2, 'docs', 'decisions'));
    expect(() => keepDecision(root2, cleanInput(Q), 's', NOW)).toThrow(/link or a file/);
    expect(() => listDecisions(root2)).toThrow(/link or a file/);
    expect(fs.readdirSync(away)).toEqual([]);
  });

  it('a dangling link where the file would go is not written through; README as a link or folder is left alone', () => {
    const root = proj(); const away = mk(); dirs.push(away);
    const dir = path.join(root, 'docs', 'decisions'); fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(away, 'planted.md'), path.join(dir, '2026-11-02-sqlite-or-mariadb.md'));
    fs.symlinkSync(path.join(away, 'readme.md'), path.join(dir, 'README.md'));
    const k = keepDecision(root, cleanInput(Q), 's', NOW);
    expect(k.file).toBe('2026-11-02-sqlite-or-mariadb-2.md'); // the link's name counts as taken
    expect(k.indexed).toBe(false);
    expect(fs.readdirSync(away)).toEqual([]);
    const root2 = proj(); fs.mkdirSync(path.join(root2, 'docs', 'decisions', 'README.md'), { recursive: true });
    expect(keepDecision(root2, cleanInput(Q), 's', NOW).indexed).toBe(false);
  });

  it('a refused replace makes no folder; a README that is not the index is left as it is; the index is replaced and keeps its permissions', () => {
    const root = proj();
    expect(() => keepDecision(root, cleanInput({ ...Q, replaces: '2026-01-01-nothing.md' }), 's', NOW)).toThrow(/stands/);
    expect(fs.existsSync(path.join(root, 'docs'))).toBe(false);
    const dir = path.join(root, 'docs', 'decisions'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'README.md'), '# My own notes about decisions\n');
    const k = keepDecision(root, cleanInput(Q), 's', NOW);
    expect(k.indexed).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('# My own notes about decisions\n');
    fs.writeFileSync(path.join(dir, 'README.md'), `${INDEX_HEAD}\n\nold\n`, { mode: 0o600 });
    fs.chmodSync(path.join(dir, 'README.md'), 0o600);
    const k2 = keepDecision(root, cleanInput({ ...Q, answer: 'SQLite' }), 's', NOW);
    expect(k2.indexed).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toContain(k2.file);
    expect(fs.statSync(path.join(dir, 'README.md')).mode & 0o777).toBe(0o600);
  });

  it('a hard link to a file from elsewhere is not read as a decision', () => {
    const root = proj(); const other = mk(); dirs.push(other);
    const dir = path.join(root, 'docs', 'decisions'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(other, 'secret.md'), '# Not mine\n**Question:** SQLite or MariaDB?\n');
    try { fs.linkSync(path.join(other, 'secret.md'), path.join(dir, '2026-01-01-sqlite-or-mariadb.md')); } catch { return; /* different devices: nothing to test */ }
    expect(standingMatches(root, Q.question)).toEqual([]);
  });
});

describe('routes, the switch and the one line', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdlr-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((p) => p.includes('decision-log'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
    wasVia = setViaApacheForTests(viaTestHeader);
  });
  afterAll(async () => { setViaApacheForTests(wasVia); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  // Keep is the owner's only (personRefusal): calls here are the browser's (the login, its token and Apache's stamp, on a
  // connection counted as Apache's for this block).
  let wasVia: ((r: ViaReq) => boolean) | null = null;
  const req = (url: string, payload?: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: browserHeaders(t) });
  const session = (id: string, over: Record<string, unknown> = {}) => {
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    const v = t.ctx.sessions.get(id)!;
    Object.assign(v, { cwd: proj, name: 'Shop app' }, over);
    return v;
  };

  it('keeps a decision in the session\'s own project, records the event, and asks about a replace first', async () => {
    const id = 'cccccccc-1111-4222-8333-444444444441';
    session(id);
    const none = (await req('/api/decision-log/find', { sessionId: id, question: Q.question })).json();
    expect(none.matches).toEqual([]);
    const r = await req('/api/decision-log/keep', { sessionId: id, ...Q });
    expect(r.statusCode).toBe(200);
    expect(r.json().relPath).toMatch(/^docs\/decisions\/\d{4}-\d{2}-\d{2}-sqlite-or-mariadb\.md$/);
    const file = path.join(proj, r.json().relPath);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('Shop app (cccccccc)');
    const found = (await req('/api/decision-log/find', { sessionId: id, question: ' SQLITE or mariadb? ' })).json();
    expect(found.matches).toEqual([{ file: path.basename(file), date: expect.any(String), decision: 'MariaDB' }]);
    const again = await req('/api/decision-log/keep', { sessionId: id, ...Q, answer: 'SQLite', replaces: path.basename(file) });
    expect(again.json().replaced).toEqual([path.basename(file)]);
    expect(t.ctx.events.query({ session: id, kind: 'cw_decision_kept', limit: 10 }).length).toBe(2);
    expect(fs.readFileSync(file, 'utf8')).toBe(text); // the old one is untouched
  });

  it('a question over 600 characters is matched the way /keep saved it, so the replace offer still comes', async () => {
    const id = 'cccccccc-1111-4222-8333-444444444449';
    session(id);
    const long = `Which queue should the shop use for its jobs, ${'given the load and the team we have, '.repeat(18)}in the end?`;
    expect(long.length).toBeGreaterThan(600);
    const k = await req('/api/decision-log/keep', { sessionId: id, question: long, answer: 'Redis' });
    expect(k.statusCode).toBe(200);
    const f = await req('/api/decision-log/find', { sessionId: id, question: long });
    expect(f.statusCode).toBe(200);
    expect(f.json().matches.map((m: { file: string }) => m.file)).toEqual([path.basename(k.json().relPath)]);
  });

  it('find offers at most 20 standing decisions (the most one may replace) and says how many stand, so Replace it can succeed', async () => {
    const id = 'cccccccc-1111-4222-8333-44444444444a';
    session(id);
    const q = { question: 'Tabs or spaces in the shop code?', answer: 'Spaces' };
    for (let i = 0; i < 22; i++) expect((await req('/api/decision-log/keep', { sessionId: id, ...q })).statusCode).toBe(200);
    const f = (await req('/api/decision-log/find', { sessionId: id, question: q.question })).json();
    expect(f.total).toBe(22);
    expect(f.matches).toHaveLength(20);
    const r = await req('/api/decision-log/keep', { sessionId: id, ...q, answer: 'Tabs', replaces: f.matches.map((m: { file: string }) => m.file) });
    expect(r.statusCode).toBe(200);
    expect(r.json().replaced).toHaveLength(20);
  });

  it('a session-style call (the login and its token, no Apache) can\'t keep a decision: 403, no file, no event; find still answers', async () => {
    const id = 'cccccccc-1111-4222-8333-444444444448';
    session(id);
    const dir = path.join(proj, 'docs', 'decisions');
    const before = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
    const plain = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    const r = await app.inject({ method: 'POST', url: '/api/decision-log/keep', payload: { sessionId: id, question: 'Who decides?', answer: 'The session' }, headers: plain });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/^Only you can keep a decision, from your browser\. .*Apache/);
    expect(fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []).toEqual(before);
    expect(t.ctx.events.query({ session: id, kind: 'cw_decision_kept', limit: 10 })).toEqual([]);
    expect((await app.inject({ method: 'POST', url: '/api/decision-log/find', payload: { sessionId: id, question: 'Who decides?' }, headers: plain })).statusCode).toBe(200);
  });

  it('refuses what the sibling project routes refuse: no session, a key, another box, a folder session, a locked folder, a folder that is not a project', async () => {
    expect((await req('/api/decision-log/keep', { ...Q })).statusCode).toBe(400);
    expect((await req('/api/decision-log/keep', { sessionId: 'nope', ...Q })).statusCode).toBe(404);
    const id = 'cccccccc-1111-4222-8333-444444444442';
    session(id);
    const k = await req('/api/decision-log/keep', { sessionId: id, ...Q, answer: `use ${KEY}` });
    expect(k.statusCode).toBe(200); // the key is hidden, the decision is kept
    for (const n of fs.readdirSync(path.join(proj, 'docs', 'decisions'))) expect(fs.readFileSync(path.join(proj, 'docs', 'decisions', n), 'utf8')).not.toContain(KEY.slice(0, 14));
    expect((await req('/api/decision-log/keep', { sessionId: id, ...Q, answer: 'Hunter2!xq9' })).statusCode).toBe(400);
    expect((await req('/api/decision-log/keep', { sessionId: id, ...Q, options: 'x' })).statusCode).toBe(400);
    const box = 'cccccccc-1111-4222-8333-444444444443';
    session(box, { host: 'otherbox' });
    expect((await req('/api/decision-log/keep', { sessionId: box, ...Q })).statusCode).toBe(409);
    const locked = 'cccccccc-1111-4222-8333-444444444444';
    session(locked, { cwd: path.join(proj, '.git') });
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    expect((await req('/api/decision-log/keep', { sessionId: locked, ...Q })).statusCode).toBe(403);
    const folder = 'cccccccc-1111-4222-8333-444444444445';
    session(folder, { cwd: root });
    expect((await req('/api/decision-log/keep', { sessionId: folder, ...Q })).statusCode).toBe(400);
  });

  it('keeps decisions in the project\'s folder even for a session running in a folder inside it, and find hides secret-looking lines', async () => {
    const sub = path.join(proj, 'packages', 'web'); fs.mkdirSync(sub, { recursive: true });
    const id = 'cccccccc-1111-4222-8333-444444444447';
    session(id, { cwd: sub });
    const r = await req('/api/decision-log/keep', { sessionId: id, question: 'Which router?', answer: 'The small one' });
    expect(r.statusCode).toBe(200);
    expect(fs.existsSync(path.join(proj, 'docs', 'decisions', path.basename(r.json().relPath)))).toBe(true);
    expect(fs.existsSync(path.join(sub, 'docs'))).toBe(false);
    // A hand-edited decision file whose text looks like a password is hidden in what /find returns.
    const dir = path.join(proj, 'docs', 'decisions');
    fs.writeFileSync(path.join(dir, '2026-01-01-which-cache.md'), '# Which cache?\n\n- Date: 2026-01-01\n\n**Question:** Which cache?\n\n## Decision\n\ntoken: Hunter2!xq9\n');
    const found = (await req('/api/decision-log/find', { sessionId: id, question: 'which cache?' })).json();
    expect(found.matches).toHaveLength(1);
    expect(JSON.stringify(found)).not.toContain('Hunter2');
  });

  it('while off the routes answer the marked 404; a session started in a project with decisions is told the one line', async () => {
    const id = 'cccccccc-1111-4222-8333-444444444446';
    session(id);
    await setFeatureOn('decision-log', false);
    try {
      const r = await req('/api/decision-log/find', { sessionId: id, question: 'x' });
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('decision-log');
    } finally { await setFeatureOn('decision-log', true); }
    const input = { sessionId: 'x', cwd: proj, project: proj, kind: 'project', account: '1', resume: false, restart: false, coordinator: false, options: undefined, carried: undefined } as never;
    expect(await feature.launch!(input, t.ctx, {} as never)).toEqual({ promptNote: DECISIONS_NOTE });
    expect(DECISIONS_NOTE).toMatch(/Look there before you reopen/);
    expect(DECISIONS_NOTE.split('\n')).toHaveLength(1);
    const bare = path.join(root, 'bare'); fs.mkdirSync(bare);
    expect(await feature.launch!({ ...(input as object), cwd: bare, project: bare } as never, t.ctx, {} as never)).toBeNull();
    // A session started in a folder inside the project is told too: the decisions live in the project's folder.
    const sub = path.join(proj, 'src'); fs.mkdirSync(sub, { recursive: true });
    expect(await feature.launch!({ ...(input as object), cwd: sub } as never, t.ctx, {} as never)).toEqual({ promptNote: DECISIONS_NOTE });
    expect(await feature.launch!({ ...(input as object), kind: 'folder' } as never, t.ctx, {} as never)).toBeNull();
  });
});
