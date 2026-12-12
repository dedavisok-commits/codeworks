import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backfillState, eachLine, runBackfill, slugOf, startBackfill, transcriptRoots } from '../src/services/artifactBackfill.js';
import { itemOf, listArtifacts, readRecord } from '../src/services/artifacts.js';
import { makeCtx, putTranscript, line, type TestCtx } from './testctx.js';

// The one-time pass over a project's transcripts: link-only versions for publishes made before capture existed.

let t: TestCtx;
let root: string;
let proj: string;
let near: string;
const use = (id: string, input: Record<string, unknown>, o: { cwd: string; ts: string; type?: string; session?: string }) =>
  line({ type: o.type ?? 'assistant', sessionId: o.session ?? 's1', cwd: o.cwd, timestamp: o.ts, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Artifact', input }] } });
const result = (id: string, text: string, o: { cwd: string; ts: string; url?: string; isError?: boolean; type?: string; title?: string; version?: number }) =>
  line({ type: o.type ?? 'user', sessionId: 's1', cwd: o.cwd, timestamp: o.ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(o.isError ? { is_error: true } : {}) }] }, ...(o.url ? { toolUseResult: { url: o.url, ...(o.title ? { title: o.title } : {}), ...(o.version ? { version: o.version } : {}) } } : {}) });
const U = (s: string) => `https://claude.ai/artifact/${s}`;
const tdir = (p: string) => slugOf(p);

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwbf-')));
  proj = path.join(root, 'projects', 'test');
  near = path.join(root, 'projects', 'test-x'); // starts with the same name
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(near, { recursive: true });
  fs.mkdirSync(path.join(proj, 'sub'));
  t = makeCtx([path.join(root, 'projects')]);
});
afterAll(async () => { await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('runBackfill', () => {
  it('pairs publishes with their results and adds link-only versions, skipping everything else', async () => {
    const c = { cwd: path.join(proj, 'sub') };
    const main = [
      line({ type: 'summary', cwd: proj }), // not a user or assistant line
      use('t1', { file_path: '/tmp/report.html', title: 'Report', description: 'The report' }, { ...c, ts: '2026-10-01T10:00:00.000Z' }),
      result('t1', 'Published', { ...c, ts: '2026-10-01T10:00:05.000Z', url: U('report1234'), title: 'Result title', version: 1 }),
      // Same artifact updated later; the url only in the result text.
      use('t2', { url: U('report1234'), file_path: '/tmp/report.html' }, { ...c, ts: '2026-10-02T10:00:00.000Z' }),
      result('t2', `Done: ${U('report1234')} updated`, { ...c, ts: '2026-10-02T10:00:03.000Z' }),
      // Not publishes: list, read, asset upload, an error, a result that never arrived.
      use('t3', { action: 'list', limit: 5 }, { ...c, ts: '2026-10-03T10:00:00.000Z' }),
      result('t3', `ok ${U('listed12345')}`, { ...c, ts: '2026-10-03T10:00:01.000Z', url: U('listed12345') }),
      use('t4', { url: U('asset123456'), asset: true, file_path: '/tmp/a.png' }, { ...c, ts: '2026-10-03T11:00:00.000Z' }),
      result('t4', `ok ${U('asset123456')}`, { ...c, ts: '2026-10-03T11:00:01.000Z', url: U('asset123456') }),
      use('t5', { file_path: '/tmp/e.html' }, { ...c, ts: '2026-10-03T12:00:00.000Z' }),
      result('t5', `failed ${U('errored1234')}`, { ...c, ts: '2026-10-03T12:00:01.000Z', url: U('errored1234'), isError: true }),
      use('t6', { file_path: '/tmp/n.html' }, { ...c, ts: '2026-10-03T13:00:00.000Z' }),
      // The copies of requests the transcript also holds are never read.
      use('t7', { file_path: '/tmp/b.html', title: 'Blob' }, { ...c, ts: '2026-10-04T10:00:00.000Z', type: 'api-request-blob' }),
      result('t7', `x ${U('blobbed1234')}`, { ...c, ts: '2026-10-04T10:00:01.000Z', url: U('blobbed1234'), type: 'api-request-blob' }),
      // A line over 8 MB is skipped whole.
      `${JSON.stringify({ type: 'assistant', cwd: proj, timestamp: '2026-10-05T10:00:00.000Z', message: { content: [{ type: 'tool_use', id: 't8', name: 'Artifact', input: { file_path: 'Artifact' + 'x'.repeat(8 * 1024 * 1024) } }] } })}\n`,
      'not json "Artifact"\n',
    ].join('');
    putTranscript(t, tdir(proj), 's1', main);
    // A subagent's transcript, one folder down.
    const sub = path.join(t.transcripts, tdir(proj), 's1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-a.jsonl'), use('sa1', { file_path: '/tmp/s.html' }, { ...c, ts: '2026-09-30T10:00:00.000Z' }) + result('sa1', 'ok', { ...c, ts: '2026-09-30T10:00:02.000Z', url: U('subagent123') }));
    // Another project whose folder name starts the same: its transcripts' cwd is outside this project.
    putTranscript(t, tdir(near), 'n1', use('x1', { file_path: '/tmp/o.html' }, { cwd: near, ts: '2026-10-01T09:00:00.000Z' }) + result('x1', 'ok', { cwd: near, ts: '2026-10-01T09:00:01.000Z', url: U('otherproj12') }));
    // A transcript in this project's folder whose first cwd is elsewhere.
    putTranscript(t, tdir(proj), 'elsewhere', line({ type: 'user', cwd: near, timestamp: '2026-10-01T09:00:00.000Z', message: { content: 'hi' } }) + use('y1', {}, { cwd: proj, ts: '2026-10-01T09:30:00.000Z' }) + result('y1', 'ok', { cwd: proj, ts: '2026-10-01T09:30:01.000Z', url: U('elsewhere12') }));

    expect(backfillState(proj)).toEqual({ state: 'never', found: 0 });
    const found = await runBackfill(t.ctx, proj);
    expect(found).toBe(3);

    const ids = listArtifacts(proj).map((a) => a.id).sort();
    expect(ids).toEqual(['report1234', 'subagent123']);
    const rec = itemOf(proj, 'report1234')!;
    expect(rec.title).toBe('Result title'); // the result's title, then the call's own
    expect(rec.description).toBe('The report');
    expect(rec.versions.map((v) => v.n)).toEqual([2, 1]);
    expect(rec.versions[1]).toMatchObject({ n: 1, source: 'transcript', linkOnly: true, page: null, files: [], toolUseId: 't1', at: Date.parse('2026-10-01T10:00:05.000Z'), sessionId: 's1', version: 1 });
    expect(rec.versions[0]).toMatchObject({ source: 'transcript', toolUseId: 't2', at: Date.parse('2026-10-02T10:00:03.000Z') });
    expect(rec.seenAt).toBeGreaterThan(0); // never shown as new
    expect(listArtifacts(proj).every((a) => !a.isNew)).toBe(true);
    expect(readRecord(proj, 'subagent123')!.title).toBe('s.html');
    expect(readRecord(near, 'otherproj12')).toBeNull();

    const done = JSON.parse(fs.readFileSync(path.join(proj, '.codeworks', 'artifacts', 'backfill.json'), 'utf8'));
    expect(done).toMatchObject({ v: 1, found: 3 });
    expect(done.files).toBe(4); // s1, elsewhere, the subagent's, and test-x's (named alike; its cwd is outside, so it is read for nothing)
    expect(typeof done.doneAt).toBe('number');
    expect(backfillState(proj)).toEqual({ state: 'done', found: 3 });
  });

  it('is idempotent: running it again adds nothing', async () => {
    const before = JSON.stringify(listArtifacts(proj));
    fs.rmSync(path.join(proj, '.codeworks', 'artifacts', 'backfill.json'));
    expect(await runBackfill(t.ctx, proj)).toBe(3);
    expect(JSON.stringify(listArtifacts(proj))).toBe(before);
    expect(readRecord(proj, 'report1234')!.versions).toHaveLength(2);
  });

  it('startBackfill does nothing once it is done, and runs in the background otherwise', async () => {
    const f = path.join(proj, '.codeworks', 'artifacts', 'backfill.json');
    const stamp = fs.readFileSync(f, 'utf8');
    startBackfill(t.ctx, proj);
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.readFileSync(f, 'utf8')).toBe(stamp);
    // A project with nothing to find still gets its marker (and the window is told).
    const empty = path.join(root, 'projects', 'empty');
    fs.mkdirSync(empty);
    const told: unknown[] = [];
    t.ctx.bus.on('broadcast', (m: unknown) => told.push(m));
    startBackfill(t.ctx, empty);
    for (let i = 0; i < 50 && backfillState(empty).state !== 'done'; i++) await new Promise((r) => setTimeout(r, 20));
    expect(backfillState(empty)).toEqual({ state: 'done', found: 0 });
    expect(told).toContainEqual({ t: 'artifacts', project: empty });
  });
});

describe('runBackfill keeps to one project', () => {
  const pub = (id: string, cwd: string, ts: string) => use(`u-${id}`, { file_path: `/tmp/${id}.html` }, { cwd, ts }) + result(`u-${id}`, 'ok', { cwd, ts, url: U(id) });

  it('never runs for a project root or a folder inside a project', async () => {
    const projects = path.join(root, 'projects');
    expect(await runBackfill(t.ctx, projects)).toBe(0);
    startBackfill(t.ctx, projects);
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(path.join(projects, '.codeworks'))).toBe(false);
    expect(await runBackfill(t.ctx, path.join(proj, 'sub'))).toBe(0);
    expect(fs.existsSync(path.join(proj, 'sub', '.codeworks'))).toBe(false);
    expect(await runBackfill(t.ctx, path.join(root, 'nowhere'))).toBe(0);
  });

  it("leaves a nested project's transcripts and a sibling's named alike to them", async () => {
    // devw is a project; devw/app1 is a project of its own inside it (an app in the Android apps folder).
    const devw = path.join(root, 'projects', 'devw');
    const app1 = path.join(devw, 'app1');
    const sib = path.join(root, 'projects', 'devw-2');
    fs.mkdirSync(app1, { recursive: true });
    fs.mkdirSync(sib, { recursive: true });
    fs.mkdirSync(path.join(devw, 'notes'));
    fs.writeFileSync(path.join(app1, 'CLAUDE.md'), '## This app\n- Package id: com.example.app1\n');
    const before = t.ctx.settings.get().androidRoot;
    t.ctx.settings.update({ androidRoot: devw });
    try {
      putTranscript(t, tdir(devw), 'd1', pub('devwown123', devw, '2026-10-01T10:00:00.000Z'));
      putTranscript(t, tdir(path.join(devw, 'notes')), 'd2', pub('devwnotes1', path.join(devw, 'notes'), '2026-10-01T11:00:00.000Z'));
      putTranscript(t, tdir(app1), 'a1', pub('appown1234', app1, '2026-10-01T12:00:00.000Z'));
      putTranscript(t, tdir(sib), 's1', pub('sibling123', sib, '2026-10-01T13:00:00.000Z'));
      // A transcript filed under the parent's folder name whose session worked in the nested project: never the parent's.
      putTranscript(t, tdir(devw), 'd3', pub('appindevw1', path.join(app1, 'src'), '2026-10-01T14:00:00.000Z'));
      fs.mkdirSync(path.join(app1, 'src'));

      expect(await runBackfill(t.ctx, devw)).toBe(2);
      expect(listArtifacts(devw).map((a) => a.id).sort()).toEqual(['devwnotes1', 'devwown123']);
      expect(await runBackfill(t.ctx, app1)).toBe(1);
      expect(listArtifacts(app1).map((a) => a.id)).toEqual(['appown1234']);
      expect(await runBackfill(t.ctx, sib)).toBe(1);
      expect(listArtifacts(sib).map((a) => a.id)).toEqual(['sibling123']);
    } finally { t.ctx.settings.update({ androidRoot: before }); }
  });

  it('goes on past an artifact whose record cannot be read', async () => {
    const p = path.join(root, 'projects', 'damaged');
    fs.mkdirSync(p);
    putTranscript(t, tdir(p), 'x1', pub('damaged123', p, '2026-10-01T10:00:00.000Z') + pub('fine123456', p, '2026-10-01T11:00:00.000Z'));
    fs.mkdirSync(path.join(p, '.codeworks', 'artifacts', 'damaged123'), { recursive: true });
    fs.writeFileSync(path.join(p, '.codeworks', 'artifacts', 'damaged123', 'artifact.json'), '{oops');
    expect(await runBackfill(t.ctx, p)).toBe(2);
    expect(listArtifacts(p).map((a) => a.id)).toEqual(['fine123456']);
    expect(fs.readFileSync(path.join(p, '.codeworks', 'artifacts', 'damaged123', 'artifact.json'), 'utf8')).toBe('{oops');
    expect(backfillState(p).state).toBe('done');
  });
});

describe('runBackfill reads both accounts', () => {
  const pub = (id: string, cwd: string, ts: string, input: Record<string, unknown> = { file_path: `/tmp/${id}.html` }) =>
    use(`u-${id}`, input, { cwd, ts }) + result(`u-${id}`, 'ok', { cwd, ts, url: U(id) });

  it("adds the second account's publishes, with the same exact-project checks, and reads a shared folder once", async () => {
    const p = path.join(root, 'projects', 'twoacct');
    const sibling = path.join(root, 'projects', 'twoacct-x');
    fs.mkdirSync(p);
    fs.mkdirSync(sibling);
    const second = path.join(root, 'second-projects');
    fs.mkdirSync(path.join(second, tdir(p)), { recursive: true });
    fs.mkdirSync(path.join(second, tdir(sibling)), { recursive: true });
    putTranscript(t, tdir(p), 'main1', pub('mainacct123', p, '2026-10-01T10:00:00.000Z', { title: 'From call', file_path: '/tmp/m.html' }));
    fs.writeFileSync(path.join(second, tdir(p), 'sec1.jsonl'), pub('secondacct1', p, '2026-10-02T10:00:00.000Z'));
    // A transcript in the second account whose first folder is a sibling named alike: not this project's.
    fs.writeFileSync(path.join(second, tdir(p), 'sec2.jsonl'), pub('wrongplace1', sibling, '2026-10-03T10:00:00.000Z'));
    fs.writeFileSync(path.join(second, tdir(sibling), 'sec3.jsonl'), pub('siblingacc1', sibling, '2026-10-03T11:00:00.000Z'));
    // The second account's projects folder linked to the first's (as it is on this box) is the same folder: read once.
    const linked = path.join(root, 'linked-projects');
    fs.symlinkSync(t.transcripts, linked);
    expect(transcriptRoots(t.ctx, { transcriptsDirs: [t.transcripts, linked, second, path.join(root, 'absent')] })).toEqual([t.transcripts, second]);
    expect(transcriptRoots(t.ctx)).toEqual([t.transcripts]); // tests never read the real second account

    expect(await runBackfill(t.ctx, p, { transcriptsDirs: [t.transcripts, linked, second] })).toBe(2);
    expect(listArtifacts(p).map((a) => a.id).sort()).toEqual(['mainacct123', 'secondacct1']);
    expect(readRecord(p, 'mainacct123')!.title).toBe('From call'); // the call's title when the result has none
    expect(readRecord(p, 'secondacct1')!.versions).toHaveLength(1);
    expect(readRecord(p, 'wrongplace1')).toBeNull();
    expect(readRecord(sibling, 'siblingacc1')).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(p, '.codeworks', 'artifacts', 'backfill.json'), 'utf8'))).toMatchObject({ found: 2 });
  });
});

describe('eachLine', () => {
  it('splits on newlines across chunks, drops a trailing CR, and skips an over-long line without holding it', async () => {
    const f = path.join(t.dir, 'lines.jsonl');
    const MB = 1024 * 1024;
    const y = Math.floor(0.9 * MB);
    fs.writeFileSync(f, ['a', 'x'.repeat(1.5 * MB), 'b\r', 'y'.repeat(y), '', 'c'].join('\n'));
    const got: string[] = [];
    await eachLine(f, (l) => { got.push(l.length > 10 ? `${l[0]}*${l.length}` : l); }, MB);
    expect(got).toEqual(['a', 'b', `y*${y}`, '', 'c']);
    const first: string[] = [];
    await eachLine(f, (l) => { first.push(l); return false; }, MB);
    expect(first).toEqual(['a']);
  });
});

