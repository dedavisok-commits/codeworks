import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature, setGroup } from '../helpers/featureSwitch.js';
import { restorePoints, type RestorePoints } from '../../src/services/restorePoints.js';
import { shownStep, type RawStep } from '../../src/services/stepDetail.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { CHECK_MAX, MAX_PARTS, WITHHELD_BIG, WITHHELD_KEYS, shownEdit, shownFile } from '../../src/features/replay/mask.js';
import { firstCwdOf } from '../../src/features/replay/replay.js';
import { pointTextOf } from '../../src/features/rewind/rail.js';
import { append } from '../../src/features/work-journal/store.js';
import { setRetentionSource } from '../../src/lib/retention.js';
import { asstLine, line, makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// Session replay: its own masking of edits and kept files (key shapes hidden, key files and anything too big withheld,
// masked whole before any cut), and the feature end to end: the ticks of a session from its log with the copy of its files
// before each message, a step's detail with its edit, the files of its own copies only, the work journal's saved moments when
// the log is gone, and off: the marked 404.

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const PGPASS = 'db:5432:app:admin:Sup3rS3cret';
const raw = (name: string, input: Record<string, unknown>, cwd = '/srv/p'): RawStep => ({ name, input, output: '', failed: false, done: true, cwd });

describe('masking edits and kept files', () => {
  it("an edit's removed and added text is masked whole", () => {
    const e = shownEdit(raw('Edit', { file_path: '/srv/p/a.ts', old_string: 'const k = 1;', new_string: `const k = "${KEY}";\n${PGPASS}\nok();` }), {})!;
    expect(e.path).toBe('/srv/p/a.ts');
    expect(e.parts[0].removed).toBe('const k = 1;');
    expect(e.parts[0].added).not.toMatch(/sk-ant-a|Sup3rS3cret/);
    expect(e.parts[0].added).toContain('ok();');
  });
  it('a MultiEdit has a part per edit; Write and NotebookEdit show what was written; other tools have no edit', () => {
    expect(shownEdit(raw('MultiEdit', { file_path: 'a', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }), {})!.parts).toHaveLength(2);
    const many = shownEdit(raw('MultiEdit', { file_path: 'a', edits: Array.from({ length: MAX_PARTS + 5 }, () => ({ old_string: 'a', new_string: 'b' })) }), {})!;
    expect(many.parts).toHaveLength(MAX_PARTS);
    expect(many.partsLeftOut).toBe(5);
    expect(shownEdit(raw('Write', { file_path: 'a', content: 'hello' }), {})!.parts).toEqual([{ removed: '', added: 'hello', cut: false }]);
    expect(shownEdit(raw('NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'x = 1' }), {})!.parts[0].added).toBe('x = 1');
    expect(shownEdit(raw('Bash', { command: 'ls' }), {})).toBeNull();
  });
  it('an edit of a key file, or one too big to check, is withheld whole', () => {
    expect(shownEdit(raw('Write', { file_path: '/srv/p/.env', content: 'A=1' }), {})).toMatchObject({ parts: [], withheld: WITHHELD_KEYS });
    expect(shownEdit(raw('Edit', { file_path: 'a', old_string: 'x', new_string: 'y'.repeat(CHECK_MAX + 1) }), {})).toMatchObject({ parts: [], withheld: WITHHELD_BIG });
  });
  it("an edit is withheld whenever its step is: a Write to .codeworks from the home folder (CodeWorks' own folder there)", () => {
    const w = raw('Write', { file_path: '.codeworks/notes.md', content: 'my notes' }, os.homedir());
    const step = shownStep(w);
    expect(step.withheld).toBeTruthy();
    expect(shownEdit(w, step)).toMatchObject({ parts: [], withheld: step.withheld });
  });
  it('a long edit is cut to whole lines after masking, and says so', () => {
    const e = shownEdit(raw('Write', { file_path: 'a', content: Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n') }), {})!;
    expect(e.parts[0].cut).toBe(true);
    expect(e.parts[0].added.split('\n').every((l) => /^line \d+$/.test(l))).toBe(true);
  });
  it('a kept file is masked; a key file, a link, a binary or a big one is not shown', () => {
    const f = shownFile('/srv/p', 'src/config.js', { then: `export const key = "${KEY}";\n${PGPASS}\nexport const a = 1;` });
    expect(f.text).not.toMatch(/sk-ant-a|Sup3rS3cret/);
    expect(f.text).toContain('export const a = 1;');
    expect(shownFile('/srv/p', '.env', { then: 'A=1' })).toMatchObject({ text: '', withheld: WITHHELD_KEYS });
    expect(shownFile('/srv/p', 'deploy/server.pem', { then: 'x' })).toMatchObject({ text: '', withheld: WITHHELD_KEYS });
    // The key-file names are checked on the full path too: a plain name inside the SSH folder.
    expect(shownFile(path.join(os.homedir(), '.ssh'), 'notes.txt', { then: 'x' })).toMatchObject({ text: '', withheld: WITHHELD_KEYS });
    expect(shownFile('/srv/p', 'a', { then: '', link: true }).note).toMatch(/link/);
    expect(shownFile('/srv/p', 'a', { then: '', binary: true }).note).toMatch(/binary/);
    expect(shownFile('/srv/p', 'a', { then: '', tooLarge: true }).withheld).toBe(WITHHELD_BIG);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  let real: string;
  let rp: RestorePoints;
  const sid = crypto.randomUUID();
  let pointId = '';
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwreplay-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    rp = restorePoints(t.ctx, { dir: path.join(tmp, 'store') });
    real = fs.realpathSync(proj);
    rp.setEnabled(real, true);
    fs.writeFileSync(path.join(proj, 'login.js'), `const key = "${KEY}";\nold login\n`);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    const at = Date.now();
    const r = await rp.take(real, { reason: 'prompt', text: pointTextOf('rewrite the login'), sessionId: sid });
    if (!('id' in r)) throw new Error(r.skipped);
    pointId = r.id;
    fs.writeFileSync(path.join(proj, 'login.js'), 'new login\n');
    const iso = (ms: number) => new Date(ms).toISOString();
    putTranscript(t, '-tmp-demo', sid,
      userLine('rewrite the login', { cwd: proj, sessionId: sid }, iso(at - 1000))
      + asstLine('a1', [
        { type: 'text', text: `On it. Using ${KEY}.` },
        { type: 'tool_use', id: 'toolu_edit1', name: 'Edit', input: { file_path: path.join(proj, 'login.js'), old_string: 'old login', new_string: `new login ${KEY}` } },
      ], { input_tokens: 1, output_tokens: 1 }, iso(at + 2000))
      + line({ type: 'user', sessionId: sid, cwd: proj, timestamp: iso(at + 2500), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_edit1', content: 'The file was edited.' }] } })
      + userLine('/clear', { cwd: proj, sessionId: sid }, iso(at + 3000))
      + userLine('and the tests', { cwd: proj, sessionId: sid }, iso(at + 60_000)));
    restore = setEditionForTests('home');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { await stopFeatures(); restore(); await app.close(); rp.stop(); await rp.idle(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is on at home and in clean (a read-only Engineering tool)', () => { expect(featureOn('replay')).toBe(true); });

  it("builds the ticks from the log: messages with their files' copy, replies and steps, masked; slash commands left out", async () => {
    const res = await get(`/api/replay?session=${sid}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const r = res.json();
    expect(r).toMatchObject({ session: sid, source: 'log', folder: real, droppedTicks: 0 });
    expect(r.ticks.map((x: { kind: string }) => x.kind)).toEqual(['message', 'reply', 'step', 'message']);
    expect(r.ticks[0]).toMatchObject({ i: 0, label: 'rewrite the login', files: 'kept', point: pointId, changed: 1 });
    expect(r.ticks[2]).toMatchObject({ kind: 'step', name: 'Edit', tool: 'toolu_edit1' });
    expect(r.ticks[3]).toMatchObject({ label: 'and the tests', files: 'none' });
    expect(JSON.stringify(r)).not.toMatch(/sk-ant-a/);
    expect(JSON.stringify(r)).not.toContain('/clear');
    expect(r.notes[0]).toMatch(/Built from Claude Code's own log/);
  });

  it('says how long copies are kept from the Restore points period in Data and retention, not a fixed 48 hours', async () => {
    setRetentionSource(() => ({ restoreHours: 168 }));
    try {
      const r = (await get(`/api/replay?session=${sid}`)).json();
      expect(r.keepMs).toBe(168 * 3600_000);
      expect(r.notes[0]).toMatch(/kept 168 hours/);
    } finally { setRetentionSource(null); }
  });

  it("opens a step with its edit, masked; a step that isn't in the log is a 404", async () => {
    const s = (await get(`/api/replay/step?session=${sid}&tool=toolu_edit1`)).json();
    expect(s).toMatchObject({ name: 'Edit', done: true, edit: { parts: [{ removed: 'old login' }] } });
    expect(s.edit.parts[0].added).toMatch(/^new login /);
    expect(JSON.stringify(s)).not.toMatch(/sk-ant-a/);
    expect((await get(`/api/replay/step?session=${sid}&tool=toolu_nope`)).statusCode).toBe(404);
    expect((await get(`/api/replay/step?session=${sid}&tool=../x`)).statusCode).toBe(400);
  });

  it("shows the files of its own copy, masked; another session's copy is refused", async () => {
    const list = (await get(`/api/replay/file-list?session=${sid}&point=${pointId}`)).json();
    expect(list.changes).toEqual([{ path: 'login.js', status: 'changed', open: true }]);
    const f = (await get(`/api/replay/file?session=${sid}&point=${pointId}&path=login.js`)).json();
    expect(f.text).toContain('old login');
    expect(f.text).not.toMatch(/sk-ant-a/);
    expect(f).not.toHaveProperty('now');
    expect((await get(`/api/replay/file?session=${sid}&point=${pointId}&path=../etc/passwd`)).statusCode).toBe(400);
    const other = crypto.randomUUID();
    const theirs = await rp.take(real, { reason: 'prompt', text: 'theirs', sessionId: other });
    if (!('id' in theirs)) throw new Error(theirs.skipped);
    expect((await get(`/api/replay/file-list?session=${sid}&point=${theirs.id}`)).statusCode).toBe(403);
    expect((await get(`/api/replay/file-list?session=${sid}&point=1`)).statusCode).toBe(404);
  });

  it("falls back on the work journal's saved moments when the log is gone (only while the journal is on), and says so", async () => {
    const gone = crypto.randomUUID();
    // Off (the Education switch is off at home): no fallback.
    append(t.ctx.db, real, gone, Date.now() - 6000, [{ kind: 'prompt', text: 'first' }]);
    expect((await get(`/api/replay?session=${gone}`)).json().source).toBe('none');
    await setGroup(app, t, 'edu', true);
    append(t.ctx.db, real, gone, Date.now() - 5000, [{ kind: 'prompt', text: 'make it blue' }, { kind: 'step', text: 'Editing a.css' }]);
    append(t.ctx.db, real, gone, Date.now() - 4000, [{ kind: 'reply', text: 'Done' }, { kind: 'commit', text: 'Commit abc on main: blue' }]);
    const r = (await get(`/api/replay?session=${gone}`)).json();
    expect(r.source).toBe('journal');
    expect(r.ticks.map((x: { kind: string }) => x.kind)).toEqual(['message', 'message', 'step', 'reply', 'note']);
    expect(r.notes[0]).toMatch(/log of this session is gone/);
    // A journal replay never shows files (the note says so): its messages, seconds old here, carry no files state, so none of
    // them reads "older than copies are kept".
    expect(r.ticks.filter((x: { kind: string }) => x.kind === 'message').map((x: { files?: string }) => x.files ?? null)).toEqual([null, null]);
    // Lines of a folder the journal no longer follows (not a project folder any more): none is shown, and the note says why.
    const moved = crypto.randomUUID();
    append(t.ctx.db, '/srv/moved-away/app', moved, Date.now(), [{ kind: 'prompt', text: 'in there' }]);
    const h = (await get(`/api/replay?session=${moved}`)).json();
    expect(h).toMatchObject({ source: 'none', ticks: [] });
    expect(h.notes[0]).toMatch(/no longer follows/);
    const none = (await get(`/api/replay?session=${crypto.randomUUID()}`)).json();
    expect(none).toMatchObject({ source: 'none', ticks: [] });
    expect(none.notes[0]).toMatch(/nothing to replay/);
    await setGroup(app, t, 'edu', false);
  });

  it('bad session ids are refused', async () => {
    expect((await get('/api/replay?session=nope')).statusCode).toBe(400);
  });

  it("a step from the home folder that writes to .codeworks is withheld, its edit too", async () => {
    const home = crypto.randomUUID();
    const iso = new Date().toISOString();
    putTranscript(t, '-home', home, userLine('note it', { cwd: os.homedir(), sessionId: home }, iso)
      + line({ type: 'assistant', cwd: os.homedir(), timestamp: iso, message: { id: 'a8', role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'toolu_w1', name: 'Write', input: { file_path: '.codeworks/notes.md', content: 'private notes' } }] } }));
    const s = (await get(`/api/replay/step?session=${home}&tool=toolu_w1`)).json();
    expect(s.withheld).toBeTruthy();
    expect(s.edit).toMatchObject({ parts: [], withheld: s.withheld });
    expect(JSON.stringify(s)).not.toContain('private notes');
  });

  it('a log without a folder field: the live session gives the folder, else there are no files (and it still replays)', async () => {
    const nofolder = crypto.randomUUID();
    putTranscript(t, '-tmp-nofolder', nofolder, line({ type: 'user', sessionId: nofolder, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } }));
    expect(firstCwdOf('/nonexistent/file')).toBe('');
    const r = (await get(`/api/replay?session=${nofolder}`)).json();
    expect(r).toMatchObject({ source: 'log', folder: null, ticks: [{ kind: 'message', label: 'hello', files: 'elsewhere' }] });
    expect(r.notes.join(' ')).toMatch(/isn't in a project folder/);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: nofolder, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    expect((await get(`/api/replay?session=${nofolder}`)).json().folder).toBe(real);
  });

  it('off: its routes answer the marked 404', async () => {
    await setFeature(app, t, 'replay', false);
    const r = await get(`/api/replay?session=${sid}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('replay');
    await setFeature(app, t, 'replay', true);
  });
});
