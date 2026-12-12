import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests, profile } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { loadFeatures, setFeatureOn, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { feature } from '../../src/features/park/index.js';
import { Parker, parkerFor } from '../../src/features/park/parker.js';
import { pickSessions } from '../../src/features/park/pick.js';
import { backText, parkText } from '../../src/features/park/text.js';
import { parse } from '../../src/features/park/state.js';
import { hold, upNext, type UpNextJob } from '../../src/services/upNext.js';
import { TEST_FOLDER } from '../../src/lib/testRuns.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// Park the fleet: who is asked and who is left alone, the one request per session, the status as sessions answer, the
// stragglers, Bring back, the routes and who may press.   cd server && NODE_ENV=test npx vitest run test/features/park.test.ts
describe('Park the fleet', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  let created: string[][];
  let listed: Array<{ name: string; created: number; attached: number; cwd: string; command: string; dead: boolean }>;
  let app: FastifyInstance | null = null;
  let restoreEdition: (() => void) | null = null;
  const s = () => t.ctx.sessions;
  const u = () => upNext(t.ctx);

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwpark-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.codeworks'), { recursive: true });
    t = makeCtx([root]);
    let n = 0;
    created = []; listed = [];
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}`,
      create: async (name: string, cwd: string, argv: string[]) => { created.push(argv); listed.push({ name, created: Date.now(), attached: 0, cwd, command: 'claude', dead: false }); },
      kill: async (x: string) => { listed = listed.filter((l) => l.name !== x); },
      tmux: async () => '', list: async () => listed, screen: async () => '', has: async () => true,
    });
    vi.spyOn(t.ctx.sessions, 'panePidOf').mockResolvedValue(process.pid);
  });
  afterEach(async () => {
    vi.restoreAllMocks(); setCallingPane(null); setViaApacheForTests(null);
    if (app) { await stopFeatures(); restoreEdition?.(); await app.close(); app = null; }
    await t.cleanup(); fs.rmSync(root, { recursive: true, force: true });
  });

  /** A running session of the owner's in `dir`, with a conversation. */
  const running = async (dir = proj) => {
    const a = await s().start({ project: dir, snapshot: false });
    putTranscript(t, 'shop', a.sessionId, userLine('hello'));
    s().get(a.sessionId)!.status = 'idle';
    return a;
  };
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  const repo = (dir: string) => { git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 'a@b.c'); git(dir, 'config', 'user.name', 'T'); fs.writeFileSync(path.join(dir, 'a.txt'), '1'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'one'); fs.writeFileSync(path.join(dir, 'a.txt'), '2'); };
  const parker = () => { const p = new Parker(t.ctx); p.gapMs = 0; p.enabled = () => true; return p; };
  /** The request the session has answered: sent, and its turn ended. */
  const answer = (id: string, jid: string) => {
    const v = s().get(id)!;
    const file = u().fileOf(v)!;
    const data = u().read(file);
    const j = data.jobs.find((x) => x.id === jid)!;
    j.status = 'sent'; j.sentAt = Date.now() - 1000; j.endedAt = Date.now();
    (u() as unknown as { write(f: string, d: unknown): void }).write(file, data);
  };

  describe('who is asked', () => {
    it('asks a working session; leaves a question, a helper, a handoff, a sleeper, another box and a parked one alone, each with its reason', async () => {
      const a = await running();
      const q = await running(); s().get(q.sessionId)!.status = 'needs_input';
      const boss = await running();
      const h = await s().start({ project: proj, snapshot: false, starter: { tmux: boss.tmux, id: boss.sessionId } });
      const ho = await running(); s().get(ho.sessionId)!.handoff = { askedAt: Date.now(), file: 'handoff.md' } as never;
      const sl = await running(); s().get(sl.sessionId)!.asleep = { at: 1 };
      const bx = await running(); s().get(bx.sessionId)!.host = 'lamp2';
      const p = await pickSessions(t.ctx, { parked: new Set([a.sessionId]) });
      const why = Object.fromEntries(p.leave.map((l) => [l.id, l.why]));
      expect(why).toMatchObject({ [q.sessionId]: 'needs-you', [h.sessionId]: 'helper', [ho.sessionId]: 'handed-off', [sl.sessionId]: 'asleep', [bx.sessionId]: 'other-box', [a.sessionId]: 'parked' });
      expect(p.leave.every((l) => l.text.length > 10)).toBe(true);
      expect(p.ask.map((c) => c.id)).toEqual([boss.sessionId, ho.sessionId].filter((i) => i === boss.sessionId));
    });

    it('never lists a desk, a test session, an ended session, or a hidden one unless asked', async () => {
      const a = await running(); const desk = await running(); const tst = await running(); const hid = await running(); const ended = await running();
      const restore = setEditionForTests('home');
      try {
        vi.spyOn(s(), 'nameOf').mockImplementation((id: string) => (id === desk.sessionId ? `${profile().automaticSessionPrefix}desk-a` : undefined));
        s().get(tst.sessionId)!.cwd = path.join(TEST_FOLDER, 'x'); // a session in CodeWorks' own test folder
        s().setHidden(hid.sessionId, true);
        await s().kill(ended.tmux);
        const all = async (showHidden: boolean) => { const p = await pickSessions(t.ctx, { showHidden }); return [...p.ask.map((c) => c.id), ...p.leave.map((l) => l.id)]; };
        const ids = await all(false);
        expect(ids).toContain(a.sessionId);
        // a desk exists only where the profile names their prefix (home); the clean profile has none
        for (const x of [...(profile().automaticSessionPrefix ? [desk] : []), tst, hid, ended]) expect(ids).not.toContain(x.sessionId);
        expect(await all(true)).toContain(hid.sessionId);
      } finally { restore(); }
    });

    it('reads git read-only: a repository alone in its folder may be asked to commit; two sessions in one folder, or no repository, get the handoff only', async () => {
      const solo = path.join(root, 'solo'); fs.mkdirSync(path.join(solo, '.codeworks'), { recursive: true }); repo(solo);
      const a = await running(solo);
      const lone = await running(); // proj is no repository
      const twinA = path.join(root, 'twin'); fs.mkdirSync(path.join(twinA, '.codeworks'), { recursive: true }); repo(twinA);
      const b1 = await running(twinA); const b2 = await running(twinA);
      const p = await pickSessions(t.ctx);
      const by = new Map(p.ask.map((c) => [c.id, c]));
      expect(by.get(a.sessionId)).toMatchObject({ repo: true, changed: 1, commit: true, commitWhy: null });
      expect(by.get(lone.sessionId)).toMatchObject({ repo: false, commit: false });
      expect(by.get(lone.sessionId)!.commitWhy).toMatch(/not a git repository/);
      expect(by.get(b1.sessionId)).toMatchObject({ repo: true, commit: false });
      expect(by.get(b1.sessionId)!.mates).toHaveLength(1);
      expect(by.get(b2.sessionId)!.commitWhy).toMatch(/Another session works in this folder/);
      expect(git(solo, 'status', '--porcelain').toString()).toContain('a.txt'); // nothing was changed
    });
  });

  describe('when git was not read', () => {
    it('a session past the cap on git reads is told git was not checked, never that its folder is not a git repository', async () => {
      const r1 = path.join(root, 'r1'); fs.mkdirSync(path.join(r1, '.codeworks'), { recursive: true }); repo(r1);
      const r2 = path.join(root, 'r2'); fs.mkdirSync(path.join(r2, '.codeworks'), { recursive: true }); repo(r2);
      const a = await running(r1); const b = await running(r2);
      const p = await pickSessions(t.ctx, { gitCap: 1 });
      const mine = p.ask.filter((c) => c.id === a.sessionId || c.id === b.sessionId);
      expect(mine).toHaveLength(2);
      expect(mine[0]).toMatchObject({ repo: true, commit: true }); // the first one asked: git read
      expect(mine[1]).toMatchObject({ commit: false, changed: null }); // past the cap: git not run
      expect(mine[1].commitWhy).not.toMatch(/not a git repository/);
      expect(mine[1].commitWhy).toMatch(/not checked/);
    });

    it('a repository whose git status fails is not called "not a git repository"; it says git could not be read', async () => {
      const bad = path.join(root, 'bad'); fs.mkdirSync(path.join(bad, '.codeworks'), { recursive: true }); repo(bad);
      fs.writeFileSync(path.join(bad, '.git', 'index'), 'not an index'); // rev-parse still works; status fails
      const a = await running(bad);
      const c = (await pickSessions(t.ctx)).ask.find((x) => x.id === a.sessionId)!;
      expect(c).toMatchObject({ commit: false, changed: null });
      expect(c.commitWhy).not.toMatch(/not a git repository/);
      expect(c.commitWhy).toMatch(/could not read this folder's git state/);
    });
  });

  describe('the request', () => {
    it('is one Up next job at the front, not held by the checklist, asking for a safe stop and a file; the commit clause only where safe', async () => {
      const solo = path.join(root, 'solo'); fs.mkdirSync(path.join(solo, '.codeworks'), { recursive: true }); repo(solo);
      const a = await running(solo); const b = await running();
      u().add(s().get(b.sessionId)!, { text: 'an earlier job' });
      const p = parker();
      const st = await p.start([a.sessionId, b.sessionId]);
      expect(Object.values(st.rows).map((r) => r.state)).toEqual(['waiting', 'waiting']);
      const ja = u().read(u().fileOf(s().get(a.sessionId)!)!).jobs;
      expect(ja).toHaveLength(1);
      expect(ja[0]).toMatchObject({ park: true, byPerson: true, status: 'waiting' });
      expect(ja[0].text).toContain(st.rows[a.sessionId].file);
      expect(ja[0].text).toMatch(/stop at a safe point/i);
      expect(ja[0].text).toContain(`park/${a.sessionId.slice(0, 8)}`);
      expect(ja[0].text).toMatch(/do not clear this session/);
      const jb = u().read(u().fileOf(s().get(b.sessionId)!)!).jobs;
      expect(jb.map((j) => j.text.slice(0, 20))).toEqual([expect.stringContaining('Park, please'), 'an earlier job']); // at the front
      expect(jb[0].text).toMatch(/Do not commit or switch branches/);
      expect(path.basename(st.rows[a.sessionId].file)).toBe(`park-${a.sessionId.slice(0, 8)}.md`);
    });

    it('a park request is not held by unticked checklist steps, while a plain job is', () => {
      const job = (extra: Partial<UpNextJob> = {}): UpNextJob => ({ id: 'j1', text: 'x', addedAt: 1, status: 'waiting', paused: false, ...extra });
      const g = (j: UpNextJob) => hold({ v: { status: 'idle', tmux: 'cw-x-1' }, jobs: [j], now: 10_000_000, unchecked: 3, limits: null });
      expect(g(job())?.code).toBe('checklist');
      expect(g(job({ park: true }))).toBeNull();
    });

    it('waits for the turn like any job: a working session is held and nothing is typed into it', async () => {
      const a = await running();
      s().get(a.sessionId)!.status = 'working';
      await parker().start([a.sessionId]);
      const l = u().list(s().get(a.sessionId)!);
      expect(l.hold?.code).toBe('working');
    });

    it('a second Park while one is open is refused, and a stranger id is refused', async () => {
      const a = await running(); const b = await running();
      const p = parker();
      await p.start([a.sessionId]);
      await expect(p.start([b.sessionId])).rejects.toThrow(/already parked or being parked/);
      p.clear();
      await expect(p.start(['nobody'])).rejects.toThrow(/can no longer be parked/);
      await expect(p.start([b.sessionId])).resolves.toBeTruthy();
    });

    it('two presses at once (two devices): the second is refused while the first is still reading git, so no request is doubled', async () => {
      const a = await running(); const b = await running();
      const p = parker();
      const first = p.start([a.sessionId, b.sessionId]);
      const second = p.start([a.sessionId]);
      const [r1, r2] = await Promise.allSettled([first, second]);
      expect(r1.status).toBe('fulfilled');
      expect(r2.status).toBe('rejected');
      expect((r2 as PromiseRejectedResult).reason.message).toMatch(/already parked or being parked/);
      for (const id of [a.sessionId, b.sessionId]) expect(u().list(s().get(id)!).list!.filter((j) => j.park === true)).toHaveLength(1);
      p.clear();
      await expect(p.start([a.sessionId])).resolves.toBeTruthy(); // a failed or finished start does not leave it locked
    });

    it('words: the park text never asks to commit without a branch, and the way back names the file', () => {
      expect(parkText({ file: '/p/f.md', commitBranch: null })).not.toMatch(/git switch/);
      expect(backText('/p/f.md', 'park/ab')).toMatch(/Read `\/p\/f\.md`[\s\S]*park\/ab/);
    });
  });

  describe('the status', () => {
    it('waiting becomes parked when the request is answered, with the file as found; straggling, ended, taken-off and failed are told apart', async () => {
      const a = await running(); const b = await running(); const c = await running(); const d = await running(); const e = await running();
      const p = parker();
      const st = await p.start([a.sessionId, b.sessionId, c.sessionId, d.sessionId, e.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      fs.writeFileSync(st.rows[a.sessionId].file, 'the handoff');
      await s().kill(b.tmux);
      u().remove(s().get(c.sessionId)!, st.rows[c.sessionId].jobId);
      const file = u().fileOf(s().get(d.sessionId)!)!;
      const data = u().read(file); data.jobs[0].status = 'failed'; data.jobs[0].error = 'did not send';
      (u() as unknown as { write(f: string, d: unknown): void }).write(file, data);
      p.now = () => Date.now() + 11 * 60_000;
      const v = p.view()!;
      expect(v.rows[a.sessionId]).toMatchObject({ state: 'parked', found: { bytes: 11 } });
      expect(v.rows[b.sessionId]).toMatchObject({ state: 'gone' });
      expect(v.rows[c.sessionId].state).toBe('skipped');
      expect(v.rows[d.sessionId]).toMatchObject({ state: 'failed', why: 'did not send' });
      expect(v.rows[e.sessionId].state).toBe('waiting');
      expect(v.slow).toEqual([e.sessionId]);
    });

    it('a parked session with no file written says so (found null), never a made-up comfort', async () => {
      const a = await running();
      const p = parker();
      const st = await p.start([a.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      expect(p.view()!.rows[a.sessionId]).toMatchObject({ state: 'parked', found: null });
    });

    it("an old handoff file from an earlier park is not this park's: found null, and Bring back says none was written", async () => {
      const a = await running();
      const p = parker();
      const st = await p.start([a.sessionId]);
      const file = st.rows[a.sessionId].file;
      fs.writeFileSync(file, 'Monday\'s handoff');
      const old = new Date(Date.now() - 4 * 86_400_000);
      fs.utimesSync(file, old, old);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      expect(p.view()!.rows[a.sessionId]).toMatchObject({ state: 'parked', found: null });
      p.bringBack();
      await p.finished();
      const jobs = u().read(u().fileOf(s().get(a.sessionId)!)!).jobs;
      expect(jobs[0].text).toMatch(/No handoff was written/);
    });

    it('skip takes the request off the list and the row stops waiting; it survives a CodeWorks restart (the state is in the database)', async () => {
      const a = await running(); const b = await running();
      const p = parker();
      const st = await p.start([a.sessionId, b.sessionId]);
      p.skip(a.sessionId);
      expect(u().read(u().fileOf(s().get(a.sessionId)!)!).jobs).toEqual([]);
      expect(() => p.skip(a.sessionId)).toThrow(/not waiting/);
      const again = parse(t.ctx.kv.get('park:state', null))!;
      expect(again.rows[a.sessionId].state).toBe('skipped');
      expect(again.rows[b.sessionId]).toMatchObject({ state: 'waiting', jobId: st.rows[b.sessionId].jobId });
      expect(parse({ rows: { x: { jobId: 'j1', file: '/f', state: 'weird' } } })?.rows).toEqual({});
      expect(parse('junk')).toBeNull();
    });
  });

  describe('bring back', () => {
    it('a session still running gets the message; one that ended is resumed from its saved settings first, in turn with a gap, and each is pointed at its file', async () => {
      const a = await running(); const b = await running();
      const p = parker(); p.gapMs = 40;
      const st = await p.start([a.sessionId, b.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId); answer(b.sessionId, st.rows[b.sessionId].jobId);
      await s().kill(b.tmux);
      p.view();
      created.length = 0;
      p.bringBack();
      expect(() => p.bringBack()).toThrow(/already being brought back/);
      await p.finished();
      const v = p.view()!;
      expect(v.rows[a.sessionId].state).toBe('back');
      expect(v.rows[b.sessionId].state).toBe('back');
      expect(created).toHaveLength(1); // only the ended one was started
      expect(created[0][created[0].indexOf('--resume') + 1]).toBe(b.sessionId);
      for (const id of [a.sessionId, b.sessionId]) {
        const jobs = u().read(u().fileOf(s().get(id)!)!).jobs;
        expect(jobs[0].text).toContain(st.rows[id].file);
        expect(jobs[0].text).toMatch(/Welcome back/);
        expect(jobs[0]).toMatchObject({ park: true, byPerson: true });
      }
    });

    it('a start that is refused is reported and the rest go on; Stop leaves the rest parked; turned off, nothing starts', async () => {
      const a = await running(); const b = await running(); const c = await running();
      const p = parker();
      const st = await p.start([a.sessionId, b.sessionId, c.sessionId]);
      for (const id of [a.sessionId, b.sessionId, c.sessionId]) answer(id, st.rows[id].jobId);
      await s().kill(a.tmux); await s().kill(b.tmux); await s().kill(c.tmux);
      p.view();
      s().get(a.sessionId)!.launch!.cwd = path.join(root, 'gone');
      p.bringBack([a.sessionId, b.sessionId]);
      await p.finished();
      expect(p.view()!.rows[a.sessionId].state).toBe('failed');
      expect(p.view()!.rows[a.sessionId].why).toMatch(/./);
      expect(p.view()!.rows[b.sessionId].state).toBe('back');
      // Stop
      p.gapMs = 5_000;
      s().get(a.sessionId)!.launch!.cwd = proj;
      p.bringBack([a.sessionId, c.sessionId]);
      await vi.waitFor(() => expect(p.view()!.rows[a.sessionId].state).toBe('back'));
      expect(p.stop()).toBe(true);
      await p.finished();
      expect(p.view()!.rows[c.sessionId]).toMatchObject({ state: 'parked', why: expect.stringMatching(/Stopped/) });
      // off
      const q = parker(); q.enabled = () => false;
      q.bringBack([c.sessionId]);
      await q.finished();
      expect(q.view()!.rows[c.sessionId]).toMatchObject({ state: 'failed', why: expect.stringMatching(/turned off/) });
    });

    it('nothing is brought back that was not parked', async () => {
      const a = await running();
      const p = parker();
      await p.start([a.sessionId]);
      expect(() => p.bringBack()).toThrow(/None of those/);
      expect(() => new Parker(t.ctx).bringBack()).not.toThrow(/zzz/);
    });
  });

  describe('review fixes', () => {
    it('the way back goes to the front and past the checklist: unticked steps do not hold it', async () => {
      const a = await running();
      const task = s().get(a.sessionId)!.taskFile!;
      fs.mkdirSync(path.dirname(task), { recursive: true });
      fs.writeFileSync(task, '- [ ] one\n- [ ] two\n');
      const p = parker();
      const st = await p.start([a.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      u().add(s().get(a.sessionId)!, { text: 'a job added meanwhile' });
      p.view();
      p.bringBack();
      await p.finished();
      const jobs = u().read(u().fileOf(s().get(a.sessionId)!)!).jobs.filter((j) => j.status === 'waiting');
      expect(jobs[0]).toMatchObject({ park: true });
      expect(jobs[0].text).toMatch(/Welcome back/);
      expect(u().list(s().get(a.sessionId)!).hold?.code).not.toBe('checklist');
    });

    it('jobs waiting behind the request are held while parked and let go after the way-back message', async () => {
      const a = await running();
      u().add(s().get(a.sessionId)!, { text: 'the owner\'s own job' });
      const mine = u().add(s().get(a.sessionId)!, { text: 'paused by the owner', paused: true });
      const p = parker();
      const st = await p.start([a.sessionId]);
      const jobs = () => u().read(u().fileOf(s().get(a.sessionId)!)!).jobs;
      const own = () => jobs().find((j) => j.text === 'the owner\'s own job')!;
      expect(own()).toMatchObject({ paused: true, pausedWhy: 'parked' });
      expect(jobs().find((j) => j.id === mine.id)).toMatchObject({ paused: true }); // the owner's own pause is not ours
      expect(jobs().find((j) => j.id === mine.id)!.pausedWhy).toBeUndefined();
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      p.view();
      expect(own().paused).toBe(true); // still held after it is parked
      p.bringBack();
      await p.finished();
      expect(own()).toMatchObject({ paused: false });
      expect(own().pausedWhy).toBeUndefined();
      expect(jobs().find((j) => j.id === mine.id)!.paused).toBe(true); // the owner's pause stays
      expect(jobs()[0].text).toMatch(/Welcome back/); // and the message is first
    });

    it('a skipped or cleared list lets the held jobs go', async () => {
      const a = await running(); const b = await running();
      u().add(s().get(a.sessionId)!, { text: 'ja' }); u().add(s().get(b.sessionId)!, { text: 'jb' });
      const p = parker();
      await p.start([a.sessionId, b.sessionId]);
      p.skip(a.sessionId);
      expect(u().read(u().fileOf(s().get(a.sessionId)!)!).jobs.every((j) => !j.paused)).toBe(true);
      p.clear();
      expect(u().read(u().fileOf(s().get(b.sessionId)!)!).jobs.filter((j) => j.text === 'jb').every((j) => !j.paused)).toBe(true);
    });

    it('a restart in the middle of Bring back leaves nothing stuck: returning rows read as parked, with the reason', async () => {
      const a = await running();
      const p = parker();
      const st = await p.start([a.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      p.view();
      const saved = parse(t.ctx.kv.get('park:state', null))!;
      saved.rows[a.sessionId].state = 'returning';
      t.ctx.kv.set('park:state', saved);
      const after = new Parker(t.ctx); // a new CodeWorks: nothing is bringing anything back
      expect(after.view()!.rows[a.sessionId]).toMatchObject({ state: 'parked', why: 'CodeWorks restarted during Bring back.' });
    });

    it('a session that parked and then ended is parked, with its file, not "ended before it answered"', async () => {
      const a = await running();
      const p = parker();
      const st = await p.start([a.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      fs.writeFileSync(st.rows[a.sessionId].file, 'done');
      await s().kill(a.tmux);
      expect(p.view()!.rows[a.sessionId]).toMatchObject({ state: 'parked', found: { bytes: 4 } });
    });

    it('refuses a row that became a desk, a test session or another box, leaves a lost one to Recovery, and only adds the message to one still running', async () => {
      const mk = async () => { t.ctx.kv.set('park:state', null); const x = await running(); const p = parker(); const st = await p.start([x.sessionId]); answer(x.sessionId, st.rows[x.sessionId].jobId); p.view(); return { x, p }; };
      const { x: h, p: ph } = await mk(); s().get(h.sessionId)!.host = 'lamp2';
      ph.bringBack(); await ph.finished();
      expect(ph.view()!.rows[h.sessionId]).toMatchObject({ state: 'failed', why: expect.stringMatching(/another box/) });
      const { x: tt, p: pt } = await mk(); s().get(tt.sessionId)!.cwd = path.join(TEST_FOLDER, 'x');
      pt.bringBack(); await pt.finished();
      expect(pt.view()!.rows[tt.sessionId]).toMatchObject({ state: 'failed', why: expect.stringMatching(/test session/) });
      const restore = setEditionForTests('home');
      try {
        const { x: d, p: pd } = await mk();
        vi.spyOn(s(), 'nameOf').mockImplementation((id: string) => (id === d.sessionId ? `${profile().automaticSessionPrefix}x` : undefined));
        pd.bringBack(); await pd.finished();
        if (profile().automaticSessionPrefix) expect(pd.view()!.rows[d.sessionId]).toMatchObject({ state: 'failed', why: expect.stringMatching(/always-on/) });
      } finally { restore(); }
      const { x: l, p: pl } = await mk(); await s().kill(l.tmux); s().get(l.sessionId)!.lost = { at: 1, was: 'idle' };
      created.length = 0;
      pl.bringBack(); await pl.finished();
      expect(pl.view()!.rows[l.sessionId]).toMatchObject({ state: 'parked', why: expect.stringMatching(/Recovery card/) });
      expect(created).toEqual([]);
      const { x: r, p: pr } = await mk();
      created.length = 0;
      pr.bringBack(); await pr.finished();
      expect(created).toEqual([]); // running: no start
      expect(pr.view()!.rows[r.sessionId].state).toBe('back');
    });

    it('a session Bring back had to start keeps its held jobs paused as ended; one that stayed running gets them back', async () => {
      const a = await running(); const b = await running();
      u().add(s().get(a.sessionId)!, { text: 'job a' }); u().add(s().get(b.sessionId)!, { text: 'job b' });
      const p = parker();
      const st = await p.start([a.sessionId, b.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId); answer(b.sessionId, st.rows[b.sessionId].jobId);
      p.view();
      await s().kill(a.tmux); // a ends; b keeps running
      p.bringBack();
      await p.finished();
      const jobA = u().read(u().fileOf(s().get(a.sessionId)!)!).jobs.find((j) => j.text === 'job a')!;
      const jobB = u().read(u().fileOf(s().get(b.sessionId)!)!).jobs.find((j) => j.text === 'job b')!;
      expect(jobA).toMatchObject({ paused: true, pausedWhy: 'ended' }); // no Resume, no typing into the resumed conversation
      expect(jobB.paused).toBe(false);
    });

    it('a row that ends as gone leaves its held jobs paused as ended; a skipped running one releases them', async () => {
      const a = await running(); const b = await running();
      u().add(s().get(a.sessionId)!, { text: 'job a' }); u().add(s().get(b.sessionId)!, { text: 'job b' });
      const p = parker();
      await p.start([a.sessionId, b.sessionId]);
      await s().kill(a.tmux);
      p.view();
      p.skip(b.sessionId);
      expect(u().read(u().fileOf(s().get(a.sessionId)!)!).jobs.find((j) => j.text === 'job a')).toMatchObject({ paused: true, pausedWhy: 'ended' });
      expect(u().read(u().fileOf(s().get(b.sessionId)!)!).jobs.find((j) => j.text === 'job b')!.paused).toBe(false);
    });

    it('the prune deals with held jobs before it clears an old list', async () => {
      const a = await running();
      u().add(s().get(a.sessionId)!, { text: 'job a' });
      await parker().start([a.sessionId]);
      const saved = parse(t.ctx.kv.get('park:state', null))!;
      saved.at = Date.now() - 20 * 24 * 3_600_000;
      saved.rows[a.sessionId].state = 'skipped'; // finished with, but its job was left held
      t.ctx.kv.set('park:state', saved);
      expect(await feature.stores![0].prune!(t.ctx, Date.now())).toBe(1);
      expect(parse(t.ctx.kv.get('park:state', null))).toBeNull();
      expect(u().read(u().fileOf(s().get(a.sessionId)!)!).jobs.find((j) => j.text === 'job a')!.paused).toBe(false);
    });

    it('if holding the other jobs fails, the request is taken back off and the row says why', async () => {
      const a = await running();
      vi.spyOn(u(), 'holdForPark').mockImplementation(() => { throw new Error('disk full'); });
      const st = await parker().start([a.sessionId]);
      expect(st.rows[a.sessionId]).toMatchObject({ state: 'failed', why: 'disk full' });
      expect(u().read(u().fileOf(s().get(a.sessionId)!)!).jobs).toEqual([]);
    });

    it('the request asks background agents to stop at a safe point and wait, not to be stopped', () => {
      expect(parkText({ file: '/p/f.md', commitBranch: null })).toMatch(/background agents are running, ask them to stop at their next safe point and wait for their report; do not stop them/);
    });

    it('the poll runs no git: counts are cheap, the sheet carries the facts and they are reused for 30 s', async () => {
      const solo = path.join(root, 'solo'); fs.mkdirSync(path.join(solo, '.codeworks'), { recursive: true }); repo(solo);
      const a = await running(solo);
      const cheap = await pickSessions(t.ctx, { git: false });
      expect(cheap.ask[0]).toMatchObject({ id: a.sessionId, repo: false, changed: null, mates: [] });
      const p = parker();
      expect(await p.counts()).toEqual({ ask: 1, leave: 0 });
      const first = await p.pick();
      expect(first.ask[0]).toMatchObject({ repo: true, changed: 1 });
      expect(await p.pick()).toBe(first); // reused
      p.now = () => Date.now() + 31_000;
      expect(await p.pick()).not.toBe(first);
    });

    it('a request someone else changed is no longer Park\'s: the row says so', async () => {
      const a = await running();
      const p = parker();
      const st = await p.start([a.sessionId]);
      u().dropPerson(s().get(a.sessionId)!, st.rows[a.sessionId].jobId); // what a change that is not the person's does
      const j = u().read(u().fileOf(s().get(a.sessionId)!)!).jobs[0];
      expect(j.park).toBeUndefined();
      expect(j.byPerson).toBeUndefined();
      expect(p.view()!.rows[a.sessionId]).toMatchObject({ state: 'failed', why: 'The request was changed by someone else.' });
    });

    it('a session with background work running is left alone', async () => {
      const a = await running();
      (s().get(a.sessionId) as { background?: string[] }).background = ['bash: npm run dev'];
      const p = await pickSessions(t.ctx);
      expect(p.ask).toEqual([]);
      expect(p.leave[0]).toMatchObject({ id: a.sessionId, why: 'background' });
      expect(p.leave[0].text).toMatch(/Background work is running/);
    });

    it('Skip and Clear are refused while Bring back runs; ids are de-duplicated and more than 60 are refused; the path is quoted and clean', async () => {
      const a = await running();
      const p = parker(); p.gapMs = 5_000;
      const st = await p.start([a.sessionId, a.sessionId]);
      expect(Object.keys(st.rows)).toEqual([a.sessionId]);
      answer(a.sessionId, st.rows[a.sessionId].jobId);
      p.view();
      p.bringBack();
      expect(() => p.clear()).toThrow(/being brought back/);
      expect(() => p.skip(a.sessionId)).toThrow(/being brought back/);
      p.stop(); await p.finished();
      p.clear();
      await expect(parker().start(Array.from({ length: 61 }, (_, i) => `id${i}`))).rejects.toThrow(/At most 60/);
      const txt = parkText({ file: '/p/a`b\u0007c\n.md', commitBranch: null });
      expect(txt).toContain('`/p/abc.md`');
      expect(backText('/p/f.md', null, false)).toMatch(/No handoff was written[\s\S]*step checklist and the folder[\s\S]*report/);
    });

    it('the daily prune leaves a list in use alone and clears an old finished one', async () => {
      const a = await running();
      await parker().start([a.sessionId]);
      const saved = parse(t.ctx.kv.get('park:state', null))!;
      saved.at = Date.now() - 20 * 24 * 3_600_000;
      t.ctx.kv.set('park:state', saved);
      expect(await feature.stores![0].prune!(t.ctx, Date.now())).toBe(0);
      saved.rows[a.sessionId].state = 'back';
      t.ctx.kv.set('park:state', saved);
      expect(await feature.stores![0].prune!(t.ctx, Date.now())).toBe(1);
    });

    it('a desk is never asked, caught by its folder and by its own name', async () => {
      const restore = setEditionForTests('home');
      try {
        const folder = profile().automaticFolders[0];
        const byFolder = await running(); const byName = await running();
        if (folder) s().get(byFolder.sessionId)!.cwd = path.join(folder, 'x');
        s().get(byName.sessionId)!.name = `${profile().automaticSessionPrefix}desk-b`;
        const p = await pickSessions(t.ctx);
        const ids = [...p.ask, ...p.leave].map((x) => x.id);
        if (folder) expect(ids).not.toContain(byFolder.sessionId);
        if (profile().automaticSessionPrefix) expect(ids).not.toContain(byName.sessionId);
      } finally { restore(); }
    });
  });

  describe('through the loader and the routes', () => {
    const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
    const open = async () => {
      restoreEdition = setEditionForTests('home');
      setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
      const f = await loadFeatures(t.ctx);
      expect(f.problems.filter((p) => /park/.test(p))).toEqual([]);
      app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    };
    const get = (url: string) => app!.inject({ method: 'GET', url, headers: auth() });
    const post = (url: string, payload: unknown) => app!.inject({ method: 'POST', url, payload: payload as object, headers: auth() });

    it('is declared: Sessions and cost, both editions, on by default (it acts only on a press)', () => {
      expect(feature).toMatchObject({ id: 'park', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 31 });
      expect(feature.stores?.every((x) => x.perProject === false)).toBe(true);
    });

    it('the sheet lists who is asked; only the person parks, skips, brings back, stops or clears; a Claude session is refused', async () => {
      const a = await running();
      await open();
      const g = (await get('/api/park?sheet=1')).json();
      expect(g.picked.ask.map((c: { id: string }) => c.id)).toEqual([a.sessionId]);
      expect(g.counts).toEqual({ ask: 1, leave: 0 });
      const plain = (await get('/api/park')).json();
      expect(plain.picked).toBeUndefined(); // the poll gives counts and state, no list and no git
      expect(plain.counts).toEqual({ ask: 1, leave: 0 });
      expect(g.state).toBeNull();
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try {
        expect(Object.keys((await get('/api/park?sheet=1')).json())).toEqual(['state']); // a Claude session sees the state only
        for (const [url, body] of [['/api/park/start', { ids: [a.sessionId] }], ['/api/park/skip', { id: a.sessionId }], ['/api/park/back', {}], ['/api/park/stop', {}], ['/api/park/clear', {}]] as const) {
          const r = await post(url, body);
          expect(r.statusCode, url).toBe(403);
          expect(r.json().error).toMatch(/Only you can/);
        }
      } finally { setCallingPane(null); }
      expect((await app!.inject({ method: 'POST', url: '/api/park/start', payload: { ids: [a.sessionId] }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
      expect(u().read(u().fileOf(s().get(a.sessionId)!)!).jobs).toEqual([]); // nothing was asked
    });

    it('parks the pick, shows the state (reasons hidden from a session\'s call), skips and clears', async () => {
      const a = await running(); const b = await running();
      await open();
      expect((await post('/api/park/start', { ids: [] })).statusCode).toBe(400);
      expect((await post('/api/park/start', { ids: ['nobody'] })).statusCode).toBe(404);
      const r = await post('/api/park/start', { ids: [a.sessionId, b.sessionId] });
      expect(r.statusCode).toBe(200);
      expect((await post('/api/park/start', { ids: [a.sessionId] })).statusCode).toBe(409);
      expect((await post('/api/park/skip', { id: a.sessionId })).json().state.rows[a.sessionId].state).toBe('skipped');
      expect((await post('/api/park/skip', { id: a.sessionId })).statusCode).toBe(404);
      const with_ = (await get('/api/park')).json();
      expect(with_.state.rows[a.sessionId].why).toMatch(/chose not to wait/);
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try { expect((await get('/api/park')).json().state.rows[a.sessionId].why).toBeUndefined(); } finally { setCallingPane(null); }
      expect((await post('/api/park/back', {})).statusCode).toBe(409); // nothing is parked yet
      expect((await post('/api/park/clear', {})).json().ok).toBe(true);
      expect((await get('/api/park')).json().state).toBeNull();
    });

    it('a job added for a session while its row is parked is held too; Park\'s own requests are not', async () => {
      const a = await running();
      await open();
      await post('/api/park/start', { ids: [a.sessionId] });
      const added = u().add(s().get(a.sessionId)!, { text: 'added while parked' });
      expect(added).toMatchObject({ paused: true, pausedWhy: 'parked' });
      const jobs = u().read(u().fileOf(s().get(a.sessionId)!)!).jobs;
      expect(jobs.find((j) => j.park)!.paused).toBe(false);
      await post('/api/park/clear', {});
      expect(u().add(s().get(a.sessionId)!, { text: 'added after' }).paused).toBe(false);
    });

    it('turned off, the routes answer the marked 404 and a Bring back under way stops', async () => {
      const a = await running(); const b = await running();
      await open();
      await startFeatureServices(t.ctx); // the service whose stop the switch calls, as at CodeWorks' start
      const st = (await post('/api/park/start', { ids: [a.sessionId, b.sessionId] })).json().state;
      answer(a.sessionId, st.rows[a.sessionId].jobId); answer(b.sessionId, st.rows[b.sessionId].jobId);
      await s().kill(a.tmux); await s().kill(b.tmux);
      const p = parkerFor(t.ctx);
      p.view();
      p.gapMs = 60_000; // a long wait between the two, so the switch lands while b is still to come
      created.length = 0;
      expect((await post('/api/park/back', {})).statusCode).toBe(200);
      await vi.waitFor(() => expect(p.view()!.rows[a.sessionId].state).toBe('back'));
      await setFeatureOn('park', false); // through the switch: the service's stop, not a stand-in
      await vi.waitFor(() => expect(p.view()!.rows[b.sessionId]).toMatchObject({ state: 'parked', why: 'Stopped before it was brought back.' }), { timeout: 2_000 });
      await p.finished();
      expect(created).toHaveLength(1); // b was never started
      expect(created[0][created[0].indexOf('--resume') + 1]).toBe(a.sessionId);
      const r = await get('/api/park');
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('park');
    });
  });
});
