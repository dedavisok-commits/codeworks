import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { HOOK_TOKEN } from '../src/config.js';
import historyRoutes from '../src/routes/history.js';
import interviewRoutes from '../src/routes/interview.js';
import modRoutes from '../src/routes/mod.js';
import todoRoutes from '../src/routes/todo.js';
import handoffRoutes from '../src/routes/handoffs.js';
import { boxProjectFolder, sessionProject, uploadDirFor } from '../src/routes/v2.js';
import type { SessionView } from '../src/lib/state.js';
import { askClaude } from '../src/services/askClaude.js';
import { errorInbox, onToolFailure } from '../src/services/errorInbox.js';
import { boxOfView, NOT_ON_BOXES_YET, notOnBoxesMessage } from '../src/services/remote/sessionBox.js';
import { SessionTools } from '../src/services/sessionTools.js';
import { TokenUsage, usageRoots } from '../src/services/tokenUsage.js';
import { todoTracker } from '../src/services/todo.js';
import {
  boxOfTranscript, findTranscript, transcriptDirsOf, transcriptFor, transcriptsDirOf, TranscriptTailer, type TranscriptCtx,
} from '../src/services/transcripts.js';
import { asstLine, makeCtx, userLine, type TestCtx } from './testctx.js';

/**
 * Sessions on another box (step 10 and the safety audit). The worst case is set up on purpose:
 * the box's project has the same path as a this server project (<root>/blog), and this server's folder holds a checklist, a
 * plan, a "sent" file and a .mcp.json at the paths the box session's log and view name. Nothing of this server's may show
 * for the box session, and nothing may be written there for it. No machine is contacted: the box's log copy is a file
 * written straight into the copy folder.
 */

const BOX_ID = 'b0b0b0b0-1111-4222-8333-444444444444';
const LOCAL_ID = 'c0c0c0c0-1111-4222-8333-444444444444';
const PAST_BOX_ID = 'd0d0d0d0-1111-4222-8333-444444444444';
const UNKNOWN_ID = 'e0e0e0e0-1111-4222-8333-444444444444';
const FOLDER = '-srv-blog';

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let blog: string;
let remote: string;
let box: SessionView;
let local: SessionView;
let ctx: TestCtx['ctx'] & TranscriptCtx;

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
const mod = (url: string, body: unknown) => app.inject({ method: 'POST', url, payload: body as object, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
const write = (f: string, s: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const copyOf = (id: string, folder = FOLDER) => path.join(remote, 'lamp2', 'projects', folder, `${id}.jsonl`);

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwboxs-')));
  blog = path.join(root, 'blog');
  fs.mkdirSync(path.join(blog, '.codeworks'), { recursive: true });
  t = makeCtx([root]);
  ctx = t.ctx as TestCtx['ctx'] & TranscriptCtx;
  remote = path.join(t.dir, 'remote');
  ctx.remoteLogsDir = remote;
  t.ctx.settings.update({ boxes: [{ id: 'lamp2', label: 'Lamp 2', address: '192.168.200.102', user: 'cwbox', sshPort: 22, projectRoots: [root], hasSnap: false }] });
  app = await buildApp(t.ctx, [historyRoutes, interviewRoutes, modRoutes, todoRoutes, handoffRoutes]);

  for (const [id, host] of [[BOX_ID, 'lamp2'], [LOCAL_ID, undefined]] as const) {
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: host ? 'lamp2:blog' : 'blog', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: blog } });
    const v = t.ctx.sessions.get(id)!;
    v.cwd = blog;
    v.tmux = host ? 'cw-lamp2-blog-1' : 'cw-blog-1';
    v.taskFile = path.join(blog, '.codeworks', `task-${id.slice(0, 8)}.md`);
    if (host) v.host = host;
  }
  box = t.ctx.sessions.get(BOX_ID)!;
  local = t.ctx.sessions.get(LOCAL_ID)!;
  // This server's own files at the paths the box session names.
  write(box.taskFile!, '- [ ] this server step that must not show for the box session\n');
  write(path.join(blog, 'PLAN.md'), '- [ ] this server plan item\n');
  write(path.join(blog, '.mcp.json'), JSON.stringify({ mcpServers: { boxOnly: { command: 'x' } } }));
  write(path.join(blog, 'sent.png'), 'This server picture');
  // The box session's log copy (as remote/logs.ts leaves it), and a decoy log with its id in this server's own folder.
  write(copyOf(BOX_ID),
    userLine('box question', { cwd: blog }) +
    asstLine('m1', [{ type: 'text', text: 'box answer' }, { type: 'tool_use', id: 'toolu_b1', name: 'SendUserFile', input: { files: [path.join(blog, 'sent.png')] } }], { input_tokens: 3, output_tokens: 4 }));
  write(path.join(t.transcripts, '-decoy', `${BOX_ID}.jsonl`), userLine('DECOY on this server', { cwd: blog }));
  write(path.join(t.transcripts, FOLDER.replace('srv', 'x'), `${LOCAL_ID}.jsonl`), userLine('local question', { cwd: blog }));
  write(copyOf(LOCAL_ID, '-decoy'), userLine('DECOY from the box', { cwd: blog }));
  // A box session CodeWorks no longer has (History): only its copy is left.
  write(copyOf(PAST_BOX_ID), userLine('old box question', { cwd: blog }) + asstLine('p1', [{ type: 'tool_use', id: 'toolu_p1', name: 'SendUserFile', input: { files: [path.join(blog, 'sent.png')] } }]));
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('finding a session\'s Claude log', () => {
  it('lists this server\'s folder first, then each box\'s copy folder that exists (only real folders, only box ids)', () => {
    fs.mkdirSync(path.join(remote, 'Not_A_Box', 'projects'), { recursive: true });
    fs.symlinkSync(path.join(remote, 'lamp2'), path.join(remote, 'linked'));
    expect(transcriptDirsOf(ctx)).toEqual([t.transcripts, path.join(remote, 'lamp2', 'projects')]);
    // With no copies at all (no box ever used), it's this server's folder alone.
    expect(transcriptDirsOf({ transcriptsDir: t.transcripts, remoteLogsDir: path.join(t.dir, 'none') })).toEqual([t.transcripts]);
    expect(transcriptsDirOf(ctx)).toBe(t.transcripts);
  });

  it('searches several folders in order, or one', () => {
    expect(findTranscript(transcriptDirsOf(ctx), PAST_BOX_ID)).toBe(copyOf(PAST_BOX_ID));
    expect(findTranscript(t.transcripts, PAST_BOX_ID)).toBeNull();
    expect(findTranscript(transcriptDirsOf(ctx), 'not-a-uuid')).toBeNull();
  });

  it('looks a known session up only where it runs, and an unknown one everywhere, this server first', () => {
    expect(transcriptFor(ctx, BOX_ID)).toBe(copyOf(BOX_ID)); // never the this server decoy with its id
    expect(transcriptFor(ctx, LOCAL_ID)).toBe(path.join(t.transcripts, FOLDER.replace('srv', 'x'), `${LOCAL_ID}.jsonl`)); // never the box's decoy
    expect(transcriptFor(ctx, PAST_BOX_ID)).toBe(copyOf(PAST_BOX_ID));
    expect(transcriptFor(ctx, UNKNOWN_ID)).toBeNull();
    expect(boxOfTranscript(ctx, copyOf(BOX_ID))).toBe('lamp2');
    expect(boxOfTranscript(ctx, path.join(t.transcripts, 'x', 'y.jsonl'))).toBeUndefined();
  });

  it('the Conversation window reads a box session from its copy, named after its box; History\'s list stays this server\'s', async () => {
    const d = (await get(`/api/history/${BOX_ID}`)).json();
    expect(d.messages.map((m: { text: string }) => m.text)).toContain('box answer');
    expect(d.session.project).toBe('lamp2:blog');
    const listed = (await get('/api/history')).json().sessions.map((s: { id: string }) => s.id);
    expect(listed).not.toContain(PAST_BOX_ID);
    expect(listed).toContain(LOCAL_ID);
  });

  it('the usage tailer (context meter) follows a box session\'s copy', async () => {
    const n = await new TranscriptTailer(t.ctx).tick(Date.now());
    expect(n).toBeGreaterThanOrEqual(1);
    const usage = t.ctx.events.query({ session: BOX_ID, limit: 50 }).find((e) => e.kind === 'usage');
    expect(usage?.payload).toMatchObject({ inputTokens: 3, outputTokens: 4 });
  });
});

describe('token counts', () => {
  it('count a box\'s logs only for that box, and keep them out of this server\'s totals and the credits pill', async () => {
    const reply = (id: string, out: number, cwd: string, sessionId: string) => JSON.stringify({ type: 'assistant', cwd, sessionId, timestamp: new Date().toISOString(), message: { id, usage: { output_tokens: out } } }) + '\n';
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cwboxtok-'));
    write(path.join(base, 'local', '-p', 'l.jsonl'), reply('a', 10, '/srv/blog', 'l'));
    write(path.join(base, 'remote', 'lamp2', 'projects', '-p', 'r.jsonl'), reply('b', 1000, '/srv/blog', 'r'));
    write(path.join(base, 'remote', 'BAD', 'projects', '-p', 'x.jsonl'), reply('c', 5, '/srv/blog', 'x'));
    const roots = usageRoots(path.join(base, 'local'), path.join(base, 'remote'));
    expect(roots).toEqual([{ dir: path.join(base, 'local') }, { dir: path.join(base, 'remote', 'lamp2', 'projects'), host: 'lamp2' }]);
    const tok = new TokenUsage(() => roots);
    expect((await tok.forProject('/srv/blog')).project.total).toBe(10);
    const onBox = await tok.forProject('/srv/blog', 'r', Date.now(), 'lamp2');
    expect(onBox.project.total).toBe(1000);
    expect(onBox.session?.total).toBe(1000);
    expect((await tok.usageSince(Date.now() - 3_600_000)).total).toBe(10);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('take a box session\'s folder as text against that box\'s project folders', () => {
    expect(boxProjectFolder(t.ctx, 'lamp2', path.join(blog, 'src'))).toBe(blog);
    expect(boxProjectFolder(t.ctx, 'lamp2', blog)).toBe(blog);
    for (const bad of [root, '/etc', `${blog}/../x`, 'relative', `${root}//blog`, undefined]) expect(boxProjectFolder(t.ctx, 'lamp2', bad)).toBeNull();
    expect(boxProjectFolder(t.ctx, 'other', blog)).toBeNull();
  });
});

describe('nothing on this server\'s disk is read or written for a box session', () => {
  it('knows which sessions are on a box', () => {
    expect(boxOfView(box)).toBe('lamp2');
    expect(boxOfView(local)).toBeUndefined();
    expect(notOnBoxesMessage('lamp2')).toBe('Not available for sessions on other boxes yet (this session runs on lamp2).');
    expect(NOT_ON_BOXES_YET).toBe('Not available for sessions on other boxes yet.');
  });

  it('files Claude sent: refused, for a live box session and for a past one', async () => {
    for (const [id, tool] of [[BOX_ID, 'toolu_b1'], [PAST_BOX_ID, 'toolu_p1']]) {
      const r = await get(`/api/history/${id}/sent-file?tool=${tool}&i=0`);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/^Not available for sessions on other boxes yet/);
      expect(r.body).not.toContain('This server picture');
    }
  });

  it('project, uploads (drops, pastes, phone, Browser shots, Pick, Phone window): no this server folder; uploads refused', () => {
    expect(sessionProject(t.ctx, local)?.path).toBe(blog);
    expect(sessionProject(t.ctx, box)).toBeNull();
    let err: { statusCode?: number; message: string } | null = null;
    try { uploadDirFor(t.ctx, box); } catch (e) { err = e as { statusCode?: number; message: string }; }
    expect(err?.statusCode).toBe(409);
    expect(err?.message).toBe(notOnBoxesMessage('lamp2'));
    expect(fs.existsSync(path.join(blog, '.codeworks', 'uploads'))).toBe(false);
  });

  it('Ask Claude: no list file (says why), and asking is refused without writing anything', () => {
    const ask = askClaude(t.ctx);
    expect(ask.fileOf(box)).toBeNull();
    expect(ask.list(box)).toEqual({ list: null, connected: false, reason: 'other-box' });
    let code: number | undefined;
    try { ask.add(box, 'Why?'); } catch (e) { code = (e as { statusCode?: number }).statusCode; }
    expect(code).toBe(409);
    expect(fs.readdirSync(path.join(blog, '.codeworks')).filter((f) => f.startsWith('ask-'))).toEqual([]);
    expect(ask.fileOf(local)).toBe(path.join(blog, '.codeworks', `ask-${LOCAL_ID.slice(0, 8)}.json`));
  });

  it('To-do & plan: shows Claude\'s own to-do list only, never this server\'s checklist or PLAN.md at that path', async () => {
    const projects = [{ path: blog, plan: { file: 'PLAN.md' } }];
    t.ctx.snapshot.projects = projects;
    const r = (await get(`/api/sessions/${BOX_ID}/todo`)).json();
    expect(r.file).toBeNull();
    expect(r.steps).toEqual([]);
    expect(r.plan).toBeNull();
    box.tasks = [{ id: '1', subject: 'Box task', status: 'in_progress' }];
    box.tasksAt = Date.now();
    const withTasks = (await get(`/api/sessions/${BOX_ID}/todo`)).json();
    expect(withTasks.steps.map((s: { text: string }) => s.text)).toEqual(['Box task']);
    expect(todoTracker(t.ctx).meters(box, path.join(blog, 'PLAN.md')).plan).toBeNull();
    expect(todoTracker(t.ctx).facts(box)).toBeNull();
    // The same files do count for the this server session in that folder (so the refusal above is about the box).
    write(local.taskFile!, '- [ ] Local step\n');
    const l = (await get(`/api/sessions/${LOCAL_ID}/todo`)).json();
    expect(l.steps.map((s: { text: string }) => s.text)).toEqual(['Local step']);
    expect(l.plan?.source).toBe('PLAN.md');
    box.tasks = [];
  });

  it('the bridge mod\'s checklist and /cw-board: nothing from or into this server\'s folder', async () => {
    expect((await mod('/api/mod/checklist', { sessionId: BOX_ID })).json()).toEqual({ file: null });
    expect((await mod('/api/mod/checklist', { sessionId: LOCAL_ID })).json().file).toBe(local.taskFile);
    const b = await mod('/api/mod/board', { sessionId: BOX_ID, name: 'sketch', cwd: blog });
    expect(b.statusCode).toBe(409);
    expect(fs.existsSync(path.join(blog, 'docs'))).toBe(false);
  });

  it('an interview: refused (its spec is a file on the box)', async () => {
    box.interview = { idea: 'x', spec: path.join(blog, 'docs', 'specs', 'x.md') };
    const r = await get(`/api/interviews/${BOX_ID}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(notOnBoxesMessage('lamp2'));
    box.interview = undefined;
  });

  it('the Error inbox: a box session\'s failed test isn\'t looked up on this server', () => {
    const inbox = errorInbox(t.ctx);
    const count = () => (t.ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE source = 'test'").get() as { n: number }).n;
    const fail = (id: string) => onToolFailure(t.ctx, inbox, {
      id: 1, ts: Date.now(), session_id: id, project: 'blog', agent: 'main', kind: 'tool_failure', summary: '',
      payload: { tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, error: 'Exit code 1\nAssertionError: expected 1 to be 2\n ❯ PLAN.md:1:1', cwd: blog },
    });
    fail(BOX_ID);
    expect(count()).toBe(0);
    fail(LOCAL_ID);
    expect(count()).toBe(1);
  });

  it('Tools & connectors: what the log shows, but no connector settings read from this server', () => {
    const tools = new SessionTools(t.dir);
    expect(tools.report(copyOf(BOX_ID), null).servers.map((s) => s.name)).not.toContain('boxOnly');
    expect(tools.report(copyOf(BOX_ID), blog).servers.map((s) => s.name)).toContain('boxOnly');
  });

  it('handoffs: a box session\'s folder is never read', async () => {
    const state = path.join(root, 'state');
    write(path.join(state, 'handoff-x.md'), '# Box handoff\n');
    (box as { launch?: unknown }).launch = { kind: 'folder', stateDir: state };
    const titles = (await get('/api/handoffs')).json().handoffs.map((h: { title: string }) => h.title);
    expect(titles).not.toContain('Box handoff');
    (box as { launch?: unknown }).launch = undefined;
  });
});
