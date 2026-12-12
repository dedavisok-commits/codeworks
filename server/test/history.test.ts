import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import historyRoutes from '../src/routes/history.js';
import { TranscriptIndex } from '../src/services/transcripts.js';
import type { FastifyInstance } from 'fastify';
import { SAMPLES_HERE } from './fixtures.js';
import { makeCtx, putTranscript, userLine, asstLine, SAMPLE_SESSION, SAMPLE_ID, type TestCtx } from './testctx.js';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_EMPTY = '33333333-3333-4333-8333-333333333333';

let t: TestCtx;
let app: FastifyInstance;
const get = (url: string, cookie = true) => app.inject({ method: 'GET', url, headers: cookie ? { cookie: t.cookie } : {} });

beforeAll(async () => {
  t = makeCtx(['/srv/www']);
  putTranscript(t, '-srv-www-demo', ID_A,
    userLine('Please refactor the Zebra module', { cwd: '/srv/www/demo' }, '2026-10-01T10:00:00.000Z') +
    asstLine('a1', [{ type: 'text', text: 'Refactoring the zebra code now. Needle-in-haystack marker.' }], { input_tokens: 1, output_tokens: 1 }, '2026-10-01T10:00:05.000Z'));
  putTranscript(t, '-srv-www-other', ID_B,
    userLine('Add a button to the settings page', { cwd: '/srv/www/other/sub' }, '2026-10-02T10:00:00.000Z') +
    asstLine('b1', [{ type: 'text', text: 'Done.' }], undefined, '2026-10-02T10:00:09.000Z'));
  if (SAMPLES_HERE) putTranscript(t, '-srv-www-demo', SAMPLE_ID, fs.readFileSync(SAMPLE_SESSION, 'utf8'));
  putTranscript(t, '-srv-www-demo', ID_EMPTY, '{"type":"mode","mode":"normal"}\n');
  // a subagents dir must be ignored
  fs.mkdirSync(`${t.transcripts}/-srv-www-demo/${ID_A}/subagents`, { recursive: true });
  fs.writeFileSync(`${t.transcripts}/-srv-www-demo/${ID_A}/subagents/agent-x.jsonl`, userLine('subagent only zebra'));
  app = await buildApp(t.ctx, [historyRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('GET /api/history', () => {
  it('requires login', async () => {
    expect((await get('/api/history', false)).statusCode).toBe(401);
    expect((await get(`/api/history/${ID_A}`, false)).statusCode).toBe(401);
  });
  it.skipIf(!SAMPLES_HERE)('lists sessions newest first and skips empty ones', async () => {
    const r = (await get('/api/history')).json();
    expect(r.sessions.map((s: { id: string }) => s.id)).toEqual([SAMPLE_ID, ID_B, ID_A]);
    expect(r.projects).toContain('demo');
    const a = r.sessions.find((s: { id: string }) => s.id === ID_A);
    expect(a).toMatchObject({ title: 'Please refactor the Zebra module', project: 'demo', cwd: '/srv/www/demo', messageCount: 2 });
    expect(a.sizeBytes).toBeGreaterThan(100);
    expect(a.startedAt).toBeLessThan(a.lastActivity);
    const b = r.sessions.find((s: { id: string }) => s.id === ID_B);
    expect(b.project).toBe('other'); // first path segment below the root
  });
  it('filters by project and honours limit', async () => {
    const r = (await get('/api/history?project=other')).json();
    expect(r.sessions.map((s: { id: string }) => s.id)).toEqual([ID_B]);
    const l = (await get('/api/history?limit=1')).json();
    expect(l.sessions).toHaveLength(1);
    expect(l.total).toBe(SAMPLES_HERE ? 3 : 2); // the captured sample session is one of them where it is carried
  });
  it('searches user and assistant text case-insensitively with a snippet', async () => {
    const r = (await get('/api/history?q=NEEDLE-in')).json();
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0].id).toBe(ID_A);
    expect(r.sessions[0].snippet).toContain('Needle-in-haystack');
    const z = (await get('/api/history?q=zebra')).json();
    expect(z.sessions.map((s: { id: string }) => s.id)).toEqual([ID_A]); // subagent file not indexed
    expect((await get('/api/history?q=nothing-matches-this')).json().sessions).toEqual([]);
    expect((await get('/api/history?q=zebra&project=other')).json().sessions).toEqual([]);
  });
  it('picks up appended text after the file changes', async () => {
    fs.appendFileSync(`${t.transcripts}/-srv-www-demo/${ID_A}.jsonl`, asstLine('a2', [{ type: 'text', text: 'late addition quokka' }]));
    const idx = new TranscriptIndex(t.transcripts, () => ['/srv/www']);
    expect((await idx.list({ q: 'quokka' })).sessions.map((s) => s.id)).toEqual([ID_A]);
    await new Promise((r) => setTimeout(r, 2100)); // refresh throttle in the shared index
    expect((await get('/api/history?q=quokka')).json().sessions).toHaveLength(1);
  });
});

describe('GET /api/history/:id', () => {
  it.skipIf(!SAMPLES_HERE)('returns messages and metadata', async () => {
    const res = await get(`/api/history/${SAMPLE_ID}`);
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.session).toMatchObject({ id: SAMPLE_ID, title: 'Notes.txt and PLAN.md subagent run' });
    expect(d.messages[0].role).toBe('user');
    expect(d.model).toBe('claude-sonnet-5-5');
    expect(d.contextTokens).toBeGreaterThan(0);
    expect(d.total).toBe(d.messages.length);
  });
  it('validates the id and 404s unknown sessions', async () => {
    expect((await get('/api/history/not-a-uuid')).statusCode).toBe(400);
    expect((await get('/api/history/..%2F..%2Fetc%2Fpasswd')).statusCode).toBe(400);
    expect((await get('/api/history/99999999-9999-4999-8999-999999999999')).statusCode).toBe(404);
  });
  it('caps messages at 2000, newest last', async () => {
    let body = '';
    for (let i = 0; i < 2100; i++) body += userLine(`prompt number ${i}`);
    const id = '44444444-4444-4444-8444-444444444444';
    putTranscript(t, '-srv-www-demo', id, body);
    const d = (await get(`/api/history/${id}`)).json();
    expect(d.messages).toHaveLength(2000);
    expect(d.total).toBe(2100);
    expect(d.messages.at(-1).text).toBe('prompt number 2099');
    expect(d.messages[0].text).toBe('prompt number 100');
  });
});

describe('GET /api/history/:id/sent-file (files Claude sent with SendUserFile)', () => {
  const ID_SENT = '44444444-4444-4444-8444-444444444444';
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const url = (tool: string, i: number | string) => `/api/history/${ID_SENT}/sent-file?tool=${encodeURIComponent(tool)}&i=${i}`;
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsent-'));
    fs.writeFileSync(path.join(dir, 'sketch.png'), PNG);
    fs.writeFileSync(path.join(dir, 'shot.png'), PNG);
    fs.writeFileSync(path.join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    fs.writeFileSync(path.join(dir, 'page.html'), '<script>alert(1)</script>');
    fs.symlinkSync(path.join(dir, 'sketch.png'), path.join(dir, 'link.png'));
    fs.writeFileSync(path.join(dir, '.credentials.json'), '{"token":"x"}');
    const dataDir = process.env.CODEWORKS_DATA_DIR!;
    fs.writeFileSync(path.join(dataDir, 'secret.txt'), 'codeworks data');
    const files = ['sketch.png', 'pic.svg', 'page.html', 'link.png', 'gone.png', '.credentials.json'].map((n) => path.join(dir, n));
    putTranscript(t, '-srv-www-demo', ID_SENT,
      userLine('show me the sketch', { cwd: '/srv/www/demo' }) +
      asstLine('s1', [{ type: 'tool_use', id: 'toolu_s1', name: 'SendUserFile', input: { files, caption: 'Sketch' } }]) +
      asstLine('s2', [{ type: 'tool_use', id: 'toolu_s2', name: 'SendUserFile', input: { files: [path.join(dataDir, 'secret.txt')] } }]) +
      asstLine('s3', [{ type: 'tool_use', id: 'toolu_s3', name: 'Read', input: { file_path: path.join(dir, 'sketch.png') } }]) +
      // Claude Code 2.1.300 can log the request first, with the input as the model wrote it (a string, not a list).
      JSON.stringify({ type: 'api-request-blob', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s4', name: 'SendUserFile', input: { files: 'shot.png' } }] } }) + '\n' +
      asstLine('s4', [{ type: 'tool_use', id: 'toolu_s4', name: 'SendUserFile', input: { files: [path.join(dir, 'shot.png')] } }]));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('lists the files on the message that sent them', async () => {
    const d = (await get(`/api/history/${ID_SENT}`)).json();
    const m = d.messages.find((x: { files?: unknown[] }) => x.files);
    expect(m.files.map((f: { name: string }) => f.name)).toEqual(['sketch.png', 'pic.svg', 'page.html', 'link.png', 'gone.png', '.credentials.json']);
    expect(m.files[0]).toMatchObject({ tool: 'toolu_s1', index: 0, caption: 'Sketch' });
  });

  it('serves a sent image inline and keeps a copy for when the original is gone', async () => {
    const r = await get(url('toolu_s1', 0));
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toMatch(/^inline; filename="sketch.png"/);
    expect(r.rawPayload.equals(PNG)).toBe(true);
    fs.rmSync(path.join(dir, 'sketch.png'));
    const again = await get(url('toolu_s1', 0));
    expect(again.statusCode).toBe(200);
    expect(again.rawPayload.equals(PNG)).toBe(true);
  });

  it('sandboxes SVG, downloads HTML, refuses symlinks and missing files', async () => {
    const svg = await get(url('toolu_s1', 1));
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.headers['content-security-policy']).toMatch(/sandbox/);
    const html = await get(url('toolu_s1', 2));
    expect(html.headers['content-type']).toBe('application/octet-stream');
    expect(html.headers['content-disposition']).toMatch(/^attachment/);
    expect((await get(url('toolu_s1', 3))).statusCode).toBe(410); // a symlink
    expect((await get(url('toolu_s1', 4))).statusCode).toBe(410); // gone
  });

  it("never serves credentials or CodeWorks's own data, even when a transcript names them", async () => {
    expect((await get(url('toolu_s1', 5))).statusCode).toBe(410);
    expect((await get(url('toolu_s2', 0))).statusCode).toBe(410);
  });

  it('serves the call as the conversation logged it, not a logged request that came first', async () => {
    const r = await get(url('toolu_s4', 0));
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/filename="shot.png"/);
  });

  it('only files Claude sent: other tools, unknown calls and bad input are refused; login required', async () => {
    expect((await get(url('toolu_s3', 0))).statusCode).toBe(404); // a Read, not a SendUserFile
    expect((await get(url('toolu_nope', 0))).statusCode).toBe(404);
    expect((await get(url('toolu_s1', 9))).statusCode).toBe(404);
    expect((await get(url('../etc', 0))).statusCode).toBe(400);
    expect((await get(url('toolu_s1', 'x'))).statusCode).toBe(400);
    expect((await get(`/api/history/not-a-uuid/sent-file?tool=toolu_s1&i=0`)).statusCode).toBe(400);
    expect((await get(url('toolu_s1', 0), false)).statusCode).toBe(401);
  });
});
