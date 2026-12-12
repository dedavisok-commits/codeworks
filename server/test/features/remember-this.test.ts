import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadFeatures, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { buildSuggestions, candidatesOf, correctionLine, groupCandidates, jaccard, lineTokenSets, NOT_YET_PREFIX, tokensOf, type Said } from '../../src/features/remember-this/service.js';
import { forgetCache } from '../../src/features/remember-this/collect.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { expectFast } from '../helpers/timing.js';

// Remember this: which lines count as corrections, how they are grouped, what is hidden (secrets, hidden characters, covered,
// dismissed), the five-suggestion cap, and the routes' gates, on invented text only.
// cd server && NODE_ENV=test npx vitest run test/features/remember-this.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
let n = 0;
const said = (text: string, session = 's1', ts = 1_000 + n++): Said => ({ text, ts, session });

describe('which lines count', () => {
  it('takes the note after "Not yet:" and short lines that start like a correction', () => {
    expect(correctionLine('Not yet: the header is still blue\n\nI looked at x\nThe parts that changed...')).toEqual({ line: 'the header is still blue', notYet: true });
    expect(correctionLine('not yet: lower case works too')?.notYet).toBe(true);
    expect(correctionLine("Don't use spaces, use tabs")).toEqual({ line: "Don't use spaces, use tabs", notYet: false });
    for (const t of ['No, not like that', 'stop asking before every small edit', 'Always run the tests first', 'Never touch the generated folder', 'Instead put it in utils', "I said use tabs"]) expect(correctionLine(t), t).not.toBeNull();
  });
  it('skips everything else: questions, plain instructions, notices, long messages, too short, secrets, hidden characters', () => {
    for (const t of ['Please add a delete button', 'How do I run this?', '<task-notification>stop everything</task-notification>', 'no', '', "Don't " + 'x'.repeat(600)]) expect(correctionLine(t), t).toBeNull();
    expect(correctionLine(`Don't use the key ${KEY} here`)).toBeNull();
    expect(correctionLine("Don't use the ‮wrong‬ way")).toBeNull();
    expect(correctionLine('x'.repeat(5000))).toBeNull();
  });
  it('the prefix is the one the Before and after view sends', () => { expect(NOT_YET_PREFIX).toBe('Not yet:'); });
});

describe('grouping and the list', () => {
  it('groups lines that share most of their words, counts sessions and Not yet lines, and needs two', () => {
    const list = buildSuggestions([
      said("Don't ask before every small edit", 'a'), said('Stop asking before each small edit', 'b'), said('Not yet: ask before every small edit again', 'c'),
      said('Always use tabs for indents', 'a'),
    ]);
    expect(list.suggestions).toHaveLength(1);
    expect(list.suggestions[0]).toMatchObject({ count: 3, sessions: 3, notYet: 1 });
    expect(list.suggestions[0].quotes).toHaveLength(3);
    expect(list.suggestions[0].tokens.length).toBeLessThanOrEqual(12);
  });
  it('the owner can raise the number of repeats, and the list is capped at five, most-said first', () => {
    const lines: Said[] = [];
    for (let g = 0; g < 7; g++) for (let k = 0; k < 2 + (g === 3 ? 2 : 0); k++) lines.push(said(`Never touch folder${g}alpha folder${g}beta thing`, `s${k}`));
    const r = buildSuggestions(lines);
    expect(r.suggestions).toHaveLength(5);
    expect(r.moreHidden).toBe(2);
    expect(r.suggestions[0].count).toBe(4);
    expect(buildSuggestions(lines, { min: 3 }).suggestions).toHaveLength(1);
    expect(buildSuggestions(lines, { min: 99 }).suggestions).toHaveLength(0);
  });
  it('the proposed line is the one said most often, cut to 200 characters; quotes are masked', () => {
    const r = buildSuggestions([said('Never use var in new code'), said('Never use var in new code'), said('No, never use var for new code anywhere')]);
    expect(r.suggestions[0].line).toBe('Never use var in new code');
    const long = `Never ${Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')}`.slice(0, 290);
    expect(buildSuggestions([said(long), said(long)]).suggestions[0].line.length).toBeLessThanOrEqual(200);
  });
  it('hides what CLAUDE.md or memory already says, and what was dismissed, and counts both', () => {
    const lines = [said("Don't ask before every small edit"), said('Stop asking before every small edit')];
    const have = lineTokenSets('# Rules\n- Do not ask before every small edit; just make it.\n');
    const r = buildSuggestions(lines, { existing: have });
    expect(r).toMatchObject({ suggestions: [], coveredHidden: 1 });
    const first = buildSuggestions(lines).suggestions[0];
    const d = buildSuggestions(lines, { dismissed: [new Set(first.tokens)] });
    expect(d).toMatchObject({ suggestions: [], dismissedHidden: 1 });
    expect(buildSuggestions(lines, { dismissed: [new Set(['unrelated', 'words', 'here'])] }).suggestions).toHaveLength(1);
  });
  it('a word over 30 characters is dropped, so "Not a rule" always has words the dismiss route accepts', () => {
    const blob = 'x'.repeat(31);
    expect([...tokensOf(`Never use ${blob} in tabs`)].sort()).toEqual(['tab', 'use']);
    const r = buildSuggestions([said(`Never use ${blob} for tabs`), said(`Never use ${blob} for tabs`)]);
    expect(r.suggestions[0].tokens.every((w) => w.length <= 30 && /^[a-z0-9']+$/.test(w))).toBe(true);
  });
  it('words: stop words and short words are dropped, a plural matches its singular', () => {
    expect([...tokensOf('Please do not use the tests folder')].sort()).toEqual(['folder', 'test', 'use']);
    expect(jaccard(tokensOf('use tabs'), tokensOf('use tab'))).toBe(1);
    expect(jaccard(new Set(), new Set(['a']))).toBe(0);
  });
  it('one million characters of correction-looking lines are read in time (bounded by the candidate cap)', () => {
    const many: Said[] = Array.from({ length: 20_000 }, (_, i) => said(`Never touch file${i % 700} alpha${i % 13} beta${i % 7}`, `s${i % 5}`));
    expectFast('candidates and groups over 20,000 lines', () => groupCandidates(candidatesOf(many)), 4000);
    const big: Said[] = [said("Don't " + 'a b '.repeat(150)), said('N'.repeat(900_000))];
    expectFast('lines of 1 MB', () => buildSuggestions(big), 1500);
  });
});

describe('two projects with the same name under different roots', () => {
  it('stay apart: only the sessions whose folder is this very project count', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrt2-')));
    const a = path.join(root, 'A', 'shop'); const b = path.join(root, 'B', 'shop');
    fs.mkdirSync(path.join(a, '.git'), { recursive: true }); fs.mkdirSync(path.join(b, '.git'), { recursive: true });
    const t = makeCtx([path.join(root, 'A'), path.join(root, 'B')]);
    const stamp = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    putTranscript(t, 'pa', 'aaaa1111-1111-4111-8111-111111111111', userLine('Never use tabs, use spaces for indents', { cwd: a, sessionId: 'aaaa1111-1111-4111-8111-111111111111' }, stamp(2)));
    putTranscript(t, 'pb', 'bbbb2222-2222-4222-8222-222222222222', userLine('Never use tabs, use spaces for indents', { cwd: b, sessionId: 'bbbb2222-2222-4222-8222-222222222222' }, stamp(1)));
    const f = await loadFeatures(t.ctx);
    const app = await buildApp(t.ctx, [f.routes]);
    const was = setViaApacheForTests(viaTestHeader);
    try {
      forgetCache();
      const get = async (p: string) => (await app.inject({ method: 'GET', url: `/api/remember-this?project=${encodeURIComponent(p)}`, headers: browserHeaders(t) })).json();
      const ra = await get(a); const rb = await get(b);
      expect(ra.scanned).toMatchObject({ sessions: 1, messages: 1 });
      expect(rb.scanned).toMatchObject({ sessions: 1, messages: 1 });
      // together they would be 2 lines in 2 sessions and a suggestion; apart each is said once
      expect(ra.suggestions).toEqual([]);
      expect(rb.suggestions).toEqual([]);
    } finally { setViaApacheForTests(was); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('the routes', () => {
  let t: TestCtx; let app: FastifyInstance; let root: string; let proj: string; let other: string; let wasVia: ((r: ViaReq) => boolean) | null = null;
  const stamp = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrt-')));
    proj = path.join(root, 'shop'); other = path.join(root, 'blog');
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true }); fs.mkdirSync(other, { recursive: true });
    t = makeCtx([root]);
    const mk = (id: string, cwd: string, texts: string[]) => putTranscript(t, 'p-' + id.slice(0, 4), id, texts.map((x, i) => userLine(x, { cwd, sessionId: id }, stamp(5 - i * 0.01))).join(''));
    mk('aaaa1111-1111-4111-8111-111111111111', proj, ["Don't use spaces, use tabs for indents", 'build the form please']);
    mk('bbbb2222-2222-4222-8222-222222222222', proj, ['Stop using spaces; use tabs for indents', `No, don't paste ${KEY} anywhere`]);
    mk('cccc3333-3333-4333-8333-333333333333', other, ['Never use tabs, use spaces for indents', 'Never use tabs, use spaces for indents']);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((x) => x.includes('remember-this'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
    wasVia = setViaApacheForTests(viaTestHeader);
  });
  afterAll(async () => { setViaApacheForTests(wasVia); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const q = encodeURIComponent;
  const get = (s: string, headers = browserHeaders(t)) => app.inject({ method: 'GET', url: `/api/remember-this${s}`, headers });
  const post = (url: string, payload: unknown, headers = browserHeaders(t)) => app.inject({ method: 'POST', url, payload: payload as object, headers });

  it('suggests only from this project\'s own sessions, with quotes, and never shows the key', async () => {
    forgetCache();
    const r = (await get(`?project=${q(proj)}`)).json();
    expect(r.scanned.sessions).toBe(2);
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({ count: 2, sessions: 2 });
    expect(JSON.stringify(r)).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(JSON.stringify(r)).not.toContain('Never use tabs'); // the other project's lines are not read
    expect(r.suggestions[0].tokens.length).toBeGreaterThan(1);
  });
  it('Not a rule is remembered per project, in the database; reset brings it back', async () => {
    const r = (await get(`?project=${q(proj)}`)).json();
    expect((await post('/api/remember-this/dismiss', { project: proj, tokens: r.suggestions[0].tokens })).statusCode).toBe(200);
    const again = (await get(`?project=${q(proj)}`)).json();
    expect(again).toMatchObject({ suggestions: [], dismissedHidden: 1 });
    expect(Object.keys(t.ctx.kv.get('feature:remember-this:dismissed', {}))).toEqual([proj]);
    expect((await post('/api/remember-this/dismiss', { project: proj, tokens: ['<script>'] })).statusCode).toBe(400);
    expect((await post('/api/remember-this/dismiss', { project: proj, tokens: [] })).statusCode).toBe(400);
    expect((await post('/api/remember-this/reset', { project: proj })).json()).toMatchObject({ brought: 1 });
    expect((await get(`?project=${q(proj)}`)).json().suggestions).toHaveLength(1);
  });
  it('what CLAUDE.md already says is not offered again', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), '# shop\n- Do not use spaces, use tabs for indents in every file.\n');
    const r = (await get(`?project=${q(proj)}`)).json();
    expect(r).toMatchObject({ suggestions: [], coveredHidden: 1, claudeMdState: 'ok', claudeMdLines: 2 });
    // Counted as the Rule budget counts: a last line with no newline is still a line.
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), '# shop\n- one\n- two');
    expect((await get(`?project=${q(proj)}`)).json().claudeMdLines).toBe(3);
    fs.rmSync(path.join(proj, 'CLAUDE.md'));
  });
  it('is the person\'s only: a session-style call is 403 and reads nothing; relative, outside and root folders are 400', async () => {
    setViaApacheForTests(null);
    try {
      const plain = { ...browserHeaders(t) } as Record<string, string>; delete plain['x-codeworks-via'];
      expect((await get(`?project=${q(proj)}`, plain)).statusCode).toBe(403);
      expect((await post('/api/remember-this/dismiss', { project: proj, tokens: ['tabs', 'indent'] }, plain)).statusCode).toBe(403);
      expect((await post('/api/remember-this/reset', { project: proj }, plain)).statusCode).toBe(403);
    } finally { setViaApacheForTests(viaTestHeader); }
    for (const bad of ['', '?project=rel', `?project=${q(os.tmpdir())}`, `?project=${q(root)}`]) expect((await get(bad)).statusCode).toBe(400);
    expect([401, 403]).toContain((await app.inject({ method: 'GET', url: `/api/remember-this?project=${q(proj)}` })).statusCode);
  });
});
