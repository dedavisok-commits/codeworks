import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import consoleRoutes from '../src/routes/console.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import { HOOK_TOKEN } from '../src/config.js';
import type { SessionView } from '../src/lib/state.js';
import { consoleWord, readsAsOrder, type WordVerdict } from '../src/lib/consoleWord.js';
import { SENT_MS, cleanCards, clearOwnerOrders, clearOwnerSent, dropOwnerSent, noteOwnerSent, takeOwnerSent } from '../src/services/ownerWord.js';
import { owner, ownerPossessive } from '../src/lib/owner.js';
import { askClaude } from '../src/services/askClaude.js';
import { ORDER_MS, consoleJobs, type ActResult, type ConsoleBrowser, type ConsoleJobs, type ConsoleLook } from '../src/services/consoleJobs.js';
import type { Typist } from '../src/services/submit.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { testSites } from './consoleSites.js';

// The owner's word on a console job (then). While a session's console job waits,
// a go-ahead he sends that session from the Conversation window approves it as the Approve button would; a clear no
// declines it; a wait, or anything else, leaves the card. Only his own Send counts: the bridge mod reports the prompt, and
// a report of words he never sent does nothing.

describe('reading the words (lib/consoleWord.ts)', () => {
  const cases: Array<[string, WordVerdict]> = [
    // Go-aheads: a short one, or one anywhere in a longer sentence (the owner: lean towards approving).
    ['approve', 'approve'], ['approved', 'approve'], ['Approved.', 'approve'], ['APPROVED!!', 'approve'], ['yes', 'approve'], ['Yes do it', 'approve'],
    ['go', 'approve'], ['Go.', 'approve'], ['go go go', 'approve'], ['do it', 'approve'], ['ok approved', 'approve'], ['ok', 'approve'], ['okay', 'approve'], ['k', 'approve'],
    ['yep', 'approve'], ['yeah', 'approve'], ['lgtm', 'approve'], ['👍', 'approve'], ['sure, do it', 'approve'], ['fine, go ahead', 'approve'],
    ['go ahead', 'approve'], ['go for it', 'approve'], ['run it', 'approve'], ['proceed', 'approve'], ['continue', 'approve'], ['carry on', 'approve'],
    ['go do the console job', 'approve'], ['do the job', 'approve'], ['go look at this', 'approve'], ['go fix the header, then do the console job', 'approve'],
    ['my word is rule, I give my word to do the console job, it is approved, do it', 'approve'],
    ['you have my approval', 'approve'], ['you have my permission', 'approve'], ['green light', 'approve'], ['permission granted', 'approve'], ['make it so', 'approve'],
    ["don't ask, just do it", 'approve'], ["Don’t ask me again, just go", 'approve'], ['stop asking and do it', 'approve'], ['no need to ask me, go', 'approve'],
    ["just go, don't wait for me", 'approve'], ['no problem, go ahead', 'approve'], ['yes, no more questions', 'approve'],
    ['can you go ahead?', 'approve'], ['could you do it please?', 'approve'], ['why did the card fail? just do it', 'approve'],
    ['I approve k3', 'approve'], ['approve k3', 'approve'], ['please go ahead with k4', 'approve'],
    // A clear no.
    ['no', 'decline'], ['No.', 'decline'], ['nope', 'decline'], ['nah', 'decline'], ['decline', 'decline'], ['declined', 'decline'], ['decline k3', 'decline'],
    ["don't", 'decline'], ["don't do it", 'decline'], ['do not approve', 'decline'], ['not approved', 'decline'], ["no, don't", 'decline'], ["please don't", 'decline'],
    ['nope, not that one', 'decline'], ['no I do not want that job, it is the wrong plan', 'decline'], ['cancel', 'decline'], ['cancel it', 'decline'],
    ['cancel the console job', 'decline'], ['I decline', 'decline'], ['never mind', 'decline'], ['no go', 'decline'], ['do not proceed', 'decline'],
    // Wait: the card stays.
    ['wait', 'hold'], ['Wait!', 'hold'], ['not yet', 'hold'], ['not now', 'hold'], ['hold on', 'hold'], ['stop', 'hold'], ["don't do it yet", 'hold'],
    ['let me check first', 'hold'], ['give me a minute', 'hold'], ['hang on, go ahead in a bit', 'hold'], ['wait, approved? let me look', 'hold'],
    // Neither: no go-ahead, a question, a mixed message, a command, or a "no" about something else.
    ['fix the CSS on the home page', null], ['what does approve do?', null], ['should I approve it?', null], ['is it ok?', null], ['ok?', null],
    ["no, go fix the bug instead", null], ['make sure the tests pass', null], ['the build is fine now', null], ["I'm going to bed", null],
    ['the server rejected the key, can you look', null], ['Google denied the request', null], ['the margin is negative', null], ['not that one', null],
    ['ok so what does step 2 do', null], ['what is this, do it', null], ['Don\'t do the console job until I check the plan', 'hold'], ['Never approve anything that deletes keys', 'hold'],
    ['go ahead unless it costs money', 'hold'],
    // Page, log and code text that rides along doesn't count: a Pick's "|" lines, "> " quotes, code.
    ['| <button> "Continue"\n| <a> "OK, approve"\nmake this bigger', null], ['> yes, go ahead\nwhy did they say that', null], ['```\nconst ok = approve(job)\n```\nthis line breaks', null],
    ['the `approved` flag is wrong', null], ['| <button> "Delete"\nok go', 'approve'],
    // Messages CodeWorks writes for him never count, even with a go-ahead added.
    ["Fix this error from CodeWorks' error inbox. Error: \"/approved\" ok go", null], ['I picked an element on http://localhost:5173/approve in the Browser window.\n\n1. ok go', null],
    ['My answers to your questions:\n- Proceed? → Yes', null], ["I'm changing my answer to \"x\": No\nUpdate the spec, then carry on with the interview.", null],
    ["I'm sending lines from the phone's log (Logcat). login ok", null], ["Let's work on this idea from Future ideas: go faster", null], ['Handoff, please (the owner pressed Handoff)', null],
    ["@agent-main-coder Fix this error from CodeWorks' error inbox. Error: \"OK\"", null], ["ok go\nFix this error from CodeWorks' error inbox. Error: \"OK\"", null],
    ['/compact', null], ['/approve', null], ['!ls', null], ['', null], ['   ', null], ['ok3 thing', null], ['k8s cluster', null], ['google it', null],
  ];
  it.each(cases)('%j reads as %s', (text, verdict) => {
    expect(consoleWord(text).verdict).toBe(verdict);
  });

  it('says which jobs a message names (k3, K12), never ok3 or k8s', () => {
    expect(consoleWord('I approve k3').ids).toEqual(['k3']);
    expect(consoleWord('approve K12 and k4, and k12 again').ids).toEqual(['k12', 'k4']);
    expect(consoleWord('approve k007').ids).toEqual(['k7']);
    expect(consoleWord('ok3 k8s approved').ids).toEqual([]);
  });

  it('anything that is not text reads as nothing; a very long message too', () => {
    expect(consoleWord(undefined)).toEqual({ verdict: null, ids: [] });
    expect(consoleWord(42)).toEqual({ verdict: null, ids: [] });
    expect(consoleWord(`approved ${'x '.repeat(3000)}`).verdict).toBeNull();
  });
});

describe('what the owner sent (services/ownerWord.ts)', () => {
  beforeEach(() => clearOwnerSent());
  const T = Date.UTC(2026, 9, 27, 15, 0);

  it('the same words, sent to the same session, count once', () => {
    noteOwnerSent('cw-a-1', 'approved', ['k3'], T);
    expect(takeOwnerSent('cw-b-1', 'approved', T + 10)).toBeNull(); // another session
    expect(takeOwnerSent('cw-a-1', 'approve', T + 10)).toBeNull(); // other words
    expect(takeOwnerSent('cw-a-1', '  approved \n', T + 10)).toEqual({ text: 'approved', said: 'approved', at: T, cards: ['k3'] }); // spaces and line ends don't matter
    expect(takeOwnerSent('cw-a-1', 'approved', T + 20)).toBeNull(); // taken
  });

  it('is kept only while a card showed; the card ids are checked', () => {
    expect(noteOwnerSent('cw-a-1', 'approved', [], T)).toBeNull();
    expect(noteOwnerSent('cw-a-1', 'approved', undefined, T)).toBeNull();
    expect(noteOwnerSent('cw-a-1', 'approved', ['x', 3, '../k1'], T)).toBeNull();
    expect(takeOwnerSent('cw-a-1', 'approved', T)).toBeNull();
    expect(cleanCards(['k3', 'k3', 'k12', 'bad', 7])).toEqual(['k3', 'k12']);
  });

  it('keeps what they wrote with its line ends for reading, beside the matching copy', () => {
    noteOwnerSent('cw-a-1', 'look at this\r\n| <button> "OK, go"\n\u001bthanks', ['k1'], T);
    expect(takeOwnerSent('cw-a-1', 'look at this | <button> "OK, go" thanks', T)).toEqual({ text: 'look at this | <button> "OK, go" thanks', said: 'look at this\n| <button> "OK, go"\nthanks', at: T, cards: ['k1'] });
  });

  it('a message that did not send is taken back', () => {
    const kept = noteOwnerSent('cw-a-1', 'go', ['k1'], T);
    dropOwnerSent('cw-a-1', kept);
    expect(takeOwnerSent('cw-a-1', 'go', T)).toBeNull();
    dropOwnerSent('cw-a-1', null); // nothing kept: nothing to take back
  });

  it('sent twice counts twice, newest first; after half an hour it no longer counts', () => {
    noteOwnerSent('cw-a-1', 'go', ['k1'], T);
    noteOwnerSent('cw-a-1', 'go', ['k1'], T + 1000);
    expect(takeOwnerSent('cw-a-1', 'go', T + 2000)?.at).toBe(T + 1000);
    expect(takeOwnerSent('cw-a-1', 'go', T + SENT_MS)).toBeNull();
  });

  it('control characters are dropped as when it is typed (submit.ts typeable); nothing typeable is not kept', () => {
    noteOwnerSent('cw-a-1', 'appro\u001bved', ['k1'], T);
    expect(takeOwnerSent('cw-a-1', 'approved', T)).not.toBeNull();
    expect(noteOwnerSent('cw-a-1', '\u001b\u0007', ['k1'], T)).toBeNull();
    expect(takeOwnerSent(undefined, 'approved', T)).toBeNull();
    expect(takeOwnerSent('cw-a-1', 42, T)).toBeNull();
  });
});

// The routes: a stub browser and a fake terminal, made-up projects.
class StubBrowser implements ConsoleBrowser {
  tabs = new Map<string, string>();
  released: string[] = [];
  failOpen: string | null = null;
  openGate: Promise<void> | null = null;
  async openConsoleTab(key: string, url: string) {
    if (this.openGate) await this.openGate;
    if (this.failOpen) throw new Error(this.failOpen);
    this.tabs.set(key, url);
  }
  releaseConsoleTab(key: string) { this.released.push(key); this.tabs.delete(key); }
  hasConsoleTab(key: string) { return this.tabs.has(key); }
  async look(key: string): Promise<ConsoleLook> { return { url: this.tabs.get(key) ?? '', title: 'x', snapshot: '', dialog: null, downloads: [] }; }
  async act(): Promise<ActResult> { return { did: 'Clicked' }; }
  async googleSignedIn() { return false; }
}

const RULER = '─'.repeat(40);
const box = (input: string) => ['Claude: done.', '', RULER, `❯ ${input}`, RULER, '  ⏵⏵ auto mode on'].join('\n');
/** Claude's input line in a fake terminal: a paste fills it and an Enter empties it (unless `swallow`: it stays unsent). */
const term = { swallow: false };
function fakeTerm() {
  const r = { screen: box(''), pasted: [] as string[] };
  const t: Typist = {
    screen: async () => r.screen,
    paste: async (_id, text) => { r.pasted.push(text); r.screen = box(text); },
    sendKeys: async (_id, keys) => { if (keys.includes('Enter') && !term.swallow) r.screen = box(''); },
  };
  return { t, r };
}

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let cj: ConsoleJobs;
let stub: StubBrowser;
let now = Date.now();

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwword-')));
  t = makeCtx([root]);
  const f = fakeTerm();
  t.ctx.tmux = Object.assign(Object.create(Object.getPrototypeOf(t.ctx.tmux)), { has: async () => true, ...f.t }) as typeof t.ctx.tmux;
  app = await buildApp(t.ctx, [consoleRoutes, askClaudeRoutes]);
  cj = consoleJobs(t.ctx);
  cj.clock = () => now;
  askClaude(t.ctx).clock = () => now;
  const state = path.join(root, '.state');
  cj.dir = path.join(state, 'console-jobs');
  cj.notesDir = path.join(state, 'console-notes');
  cj.downloadsDir = path.join(state, 'console-downloads');
  cj.googleFile = path.join(state, 'data', 'google-login.json');
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  now = Date.now();
  stub = new StubBrowser();
  cj.browser = stub;
  term.swallow = false;
  clearOwnerSent();
  clearOwnerOrders();
  for (const e of fs.readdirSync(root)) fs.rmSync(path.join(root, e), { recursive: true, force: true });
  t.ctx.kv.set('consoleSites', testSites());
});

let panes = 0;
function session(project: string): SessionView {
  const id = crypto.randomUUID();
  const cwd = path.join(root, project);
  fs.mkdirSync(cwd, { recursive: true });
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = t.ctx.sessions.get(id)!;
  v.taskFile = path.join(root, project, '.codeworks', `task-${id.slice(0, 8)}.md`);
  v.tmux = `cw-${project}-${++panes}`;
  v.status = 'idle';
  return v;
}
const proj = (name: string) => path.join(root, name);
const request = (v: SessionView, title = 'Turn on the Maps API') => cj.request(v.id, { site: 'Google Cloud Console', title, steps: ['Open APIs & Services', 'Turn on the Maps API'] }, now - 60_000).job;
const statusOf = (name: string, id: string) => cj.list(proj(name)).jobs.find((j) => j.id === id)?.status;
const logOf = (name: string, id: string) => cj.list(proj(name)).jobs.find((j) => j.id === id)?.log.map((l) => l.text) ?? [];
/** The session's waiting jobs, as its card shows them (what the Conversation window's Send names in consoleJobs). */
const cardsOf = (v: SessionView) => cj.waitingEverywhere(now).filter((j) => j.sessionId === v.id).map((j) => j.id);
/** The owner presses Send in the Conversation window (the real route, into a fake terminal), with the card it shows named. */
const send = async (v: SessionView, text: string, extra: Record<string, unknown> = {}) => {
  const r = await app.inject({ method: 'POST', url: `/api/sessions/${v.tmux}/input`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { text, submit: true, consoleJobs: cardsOf(v), ...extra } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
/** The bridge mod's UserPromptSubmit hook reports the prompt the session got. */
const word = (body: Record<string, unknown>, auth = `Bearer ${HOOK_TOKEN}`) =>
  app.inject({ method: 'POST', url: '/api/mod/console/word', payload: body, headers: { authorization: auth }, remoteAddress: '127.0.0.1' });

describe('the word route (POST /api/mod/console/word)', () => {
  it(`${ownerPossessive()} go-ahead approves the waiting job as the Approve button does: its page opens, the history says it was their message, and the session gets its plan`, async () => {
    const v = session('alpha');
    const j = request(v);
    await send(v, 'approved');
    const r = await word({ sessionId: v.id, prompt: 'approved' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().context).toBe(`CodeWorks: the owner's message "approved" approved console job ${j.id} (Turn on the Maps API), as the card's Approve button would.`);
    expect(statusOf('alpha', j.id)).toBe('approved');
    expect(stub.tabs.has(`${v.id}:console-${j.id}`)).toBe(true);
    expect(logOf('alpha', j.id)).toContain('Approved by the owner\'s message in the chat: "approved"');
    // The plan comes as after the button: Ask Claude's delivery, which the mod asks right after with the same prompt.
    const plan = await app.inject({ method: 'POST', url: '/api/mod/ask-claude/next', payload: { sessionId: v.id, at: 'prompt' }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
    expect(String(plan.json().context)).toContain(`the owner approved console job ${j.id} (Turn on the Maps API) on Google Cloud Console. Do it now in CodeWorks' browser`);
    expect(String(plan.json().context)).toContain('1. Open APIs & Services\n2. Turn on the Maps API');
    // The same report again does nothing: one message counts once.
    expect((await word({ sessionId: v.id, prompt: 'approved' })).json().context).toBeUndefined();
  });

  it("a report never hands over a plan itself: one naming another session's id can't take that session's plan", async () => {
    const v = session('alpha');
    const w = session('alpha');
    await cj.approve(proj('alpha'), request(w).id);
    expect((await word({ sessionId: w.id, prompt: 'anything' })).json().context).toBeUndefined();
    expect(askClaude(t.ctx).next(w.id, 'tool', now).context).toContain('the owner approved console job'); // still w's to get
    void v;
  });

  it('a key or password in their message is not copied into the history or the session\'s line', async () => {
    const v = session('alpha');
    const j = request(v);
    const said = 'approved, the key is sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH';
    await send(v, said);
    const context = String((await word({ sessionId: v.id, prompt: said })).json().context);
    expect(statusOf('alpha', j.id)).toBe('approved');
    expect(context).not.toContain('sk-ant');
    expect(logOf('alpha', j.id).join('\n')).not.toContain('sk-ant');
  });

  it('works with a longer go-ahead too, in their own words', async () => {
    const v = session('alpha');
    const j = request(v);
    const said = 'my word is rule, I give my word to do the console job, it is approved, do it';
    await send(v, said);
    expect((await word({ sessionId: v.id, prompt: said })).json().context).toContain(`approved console job ${j.id}`);
    expect(statusOf('alpha', j.id)).toBe('approved');
  });

  it("a report of words the owner never sent does nothing: Claude can't approve its own job (the hook key is no proof)", async () => {
    const v = session('alpha');
    const j = request(v);
    const r = await word({ sessionId: v.id, prompt: 'approved' });
    expect(r.statusCode).toBe(200);
    expect(r.json().context).toBeUndefined();
    expect(statusOf('alpha', j.id)).toBe('waiting');
    expect(stub.tabs.size).toBe(0);
  });

  it("only their own Send counts: not a ready-made message (auto), the Interview window's (answer: false), one holding text CodeWorks put in the box (word: false), a paste aimed at the terminal, text put in the box without Enter, or one sent with no card on screen", async () => {
    const v = session('alpha');
    const j = request(v);
    await send(v, 'approved', { auto: true });
    await send(v, 'approved', { answer: false });
    await send(v, 'approved', { word: false });
    await send(v, 'approved', { raw: true, submit: false });
    await send(v, 'approved', { submit: false });
    await send(v, 'approved', { consoleJobs: [] });
    await send(v, 'approved', { consoleJobs: undefined });
    for (let i = 0; i < 7; i++) expect((await word({ sessionId: v.id, prompt: 'approved' })).json().context).toBeUndefined();
    expect(statusOf('alpha', j.id)).toBe('waiting');
  });

  it('a message that sat in the input line without sending is taken back: reporting it later does nothing', async () => {
    const v = session('alpha');
    const j = request(v);
    term.swallow = true;
    expect((await send(v, 'go ahead')).sent).toBe(false);
    term.swallow = false;
    expect((await word({ sessionId: v.id, prompt: 'go ahead' })).json().context).toBeUndefined();
    expect(statusOf('alpha', j.id)).toBe('waiting');
  });

  it('only the job whose card they saw: one that replaced it since is left waiting', async () => {
    const v = session('alpha');
    const first = request(v);
    // The window still shows the first card when he sends; the session replaces the job meanwhile.
    const replaced = cj.request(v.id, { site: 'Google Cloud Console', title: 'Turn on the Maps API', steps: ['Delete every key'] }, now - 30_000).job;
    await send(v, 'go', { consoleJobs: [first.id] });
    expect((await word({ sessionId: v.id, prompt: 'go' })).json().context).toBeUndefined();
    expect(statusOf('alpha', replaced.id)).toBe('waiting');
  });

  it('a go-ahead only quoted on a later line (a "| …" or "> …" line) does not approve: their lines are read as they wrote them', async () => {
    const v = session('alpha');
    const j = request(v);
    for (const said of ['look at this\n> yes, go ahead', 'make this bigger\n| <button> "OK, approve"']) {
      await send(v, said);
      expect((await word({ sessionId: v.id, prompt: said.replace(/\n/g, ' ') })).json().context).toBeUndefined();
    }
    expect(statusOf('alpha', j.id)).toBe('waiting');
    await send(v, 'yes, go ahead\n> the plan above');
    expect((await word({ sessionId: v.id, prompt: 'yes, go ahead\n> the plan above' })).json().context).toContain(`approved console job ${j.id}`);
  });

  it('a message sent before the job was asked for does not approve it', async () => {
    const v = session('alpha');
    await send(v, 'go ahead');
    now += 60_000;
    const j = cj.request(v.id, { site: 'Google Cloud Console', title: 'Later', steps: ['One'] }, now).job;
    expect((await word({ sessionId: v.id, prompt: 'go ahead' })).json().context).toBeUndefined();
    expect(statusOf('alpha', j.id)).toBe('waiting');
  });

  it("a clear no declines it, the history says so, and the session is told not to do it", async () => {
    const v = session('alpha');
    const j = request(v);
    await send(v, 'no');
    const context = String((await word({ sessionId: v.id, prompt: 'no' })).json().context);
    expect(context).toBe(`CodeWorks: the owner's message "no" declined console job ${j.id} (Turn on the Maps API), as the card's Decline button would.`);
    expect(askClaude(t.ctx).next(v.id, 'prompt', now).context).toBe(`the owner declined console job ${j.id} (Turn on the Maps API); don't do it.`);
    expect(statusOf('alpha', j.id)).toBe('declined');
    expect(logOf('alpha', j.id)).toContain('Declined by the owner\'s message in the chat: "no"');
    expect(stub.tabs.size).toBe(0);
  });

  it('a wait, a question or anything else leaves the card as it is (and that message is used up)', async () => {
    const v = session('alpha');
    const j = request(v);
    for (const said of ['wait', 'not yet', 'what does approve do?', 'fix the header first']) {
      await send(v, said);
      expect((await word({ sessionId: v.id, prompt: said })).json().context).toBeUndefined();
    }
    expect(statusOf('alpha', j.id)).toBe('waiting');
  });

  it("is per session: their go-ahead to one session never touches another session's job, whatever session id the report names", async () => {
    const v = session('alpha');
    const w = session('alpha');
    const mine = request(v);
    const theirs = request(w, 'Theirs');
    await send(v, 'approved');
    expect((await word({ sessionId: w.id, prompt: 'approved' })).json().context).toBeUndefined(); // sent to v, reported as w
    expect(statusOf('alpha', theirs.id)).toBe('waiting');
    expect((await word({ sessionId: v.id, prompt: 'approved' })).json().context).toContain(`approved console job ${mine.id}`);
    expect(statusOf('alpha', theirs.id)).toBe('waiting');
  });

  it('a message naming another job leaves this one alone', async () => {
    const v = session('alpha');
    const j = request(v);
    await send(v, 'approve k9');
    expect((await word({ sessionId: v.id, prompt: 'approve k9' })).json().context).toBeUndefined();
    expect(statusOf('alpha', j.id)).toBe('waiting');
    await send(v, `approve ${j.id}`);
    expect((await word({ sessionId: v.id, prompt: `approve ${j.id}` })).json().context).toContain(`approved console job ${j.id}`);
  });

  it("when the browser can't open the job's page the card stays, and the session is told why so it can tell them", async () => {
    const v = session('alpha');
    const j = request(v);
    stub.failOpen = 'That address is off limits to the browser.';
    await send(v, 'go');
    const context = String((await word({ sessionId: v.id, prompt: 'go' })).json().context);
    expect(context).toContain(`approves console job ${j.id}, but CodeWorks couldn't do it: The browser couldn't open the job's page: That address is off limits to the browser.`);
    expect(context).toContain('Tell the owner that in one line in your reply.');
    expect(statusOf('alpha', j.id)).toBe('waiting');
  });

  it('a slow page answers { pending: true } first; the wait call then gets the line and the plan', async () => {
    const v = session('alpha');
    const j = request(v);
    let open!: () => void;
    stub.openGate = new Promise<void>((r) => { open = r; });
    await send(v, 'do it');
    const first = await word({ sessionId: v.id, prompt: 'do it' });
    expect(first.json()).toMatchObject({ ok: true, pending: true });
    expect(first.json().context).toBeUndefined();
    setTimeout(() => open(), 50);
    const later = await word({ sessionId: v.id, wait: true });
    expect(String(later.json().context)).toContain(`approved console job ${j.id}`);
    expect(statusOf('alpha', j.id)).toBe('approved');
    // Nothing pending any more.
    expect((await word({ sessionId: v.id, wait: true })).json()).toEqual({ events: expect.any(Number), ok: true });
  });

  it('needs the hook key; a session CodeWorks did not start, or one that ended, is refused; no prompt is a 400', async () => {
    const v = session('alpha');
    request(v);
    expect((await word({ sessionId: v.id, prompt: 'approved' }, 'Bearer nope')).statusCode).toBe(401);
    expect((await word({ sessionId: v.id })).statusCode).toBe(400);
    expect((await word({ sessionId: crypto.randomUUID(), prompt: 'approved' })).statusCode).toBe(404);
    const w = session('alpha');
    request(w);
    await send(w, 'approved');
    w.status = 'done';
    expect((await word({ sessionId: w.id, prompt: 'approved' })).statusCode).toBe(403);
  });

  it("the owner's window routes don't take it: it is the hook's alone", async () => {
    const r = await app.inject({ method: 'POST', url: '/api/mod/console/word', payload: { sessionId: 'x', prompt: 'approved' }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, remoteAddress: '127.0.0.1' });
    expect(r.statusCode).toBe(401);
  });
});

describe("a typed order (never asked twice for an order already given)", () => {
  // As the bridge's route calls it with the session's own pane key (routes/console.ts); the shared key never approves (below).
  const ask = (v: SessionView, at = now) => cj.request(v.id, { site: 'Google Cloud Console', title: 'Fix grok', steps: ['Open the API page', 'Turn the key back on'] }, at, { ownKey: true });
  /** The turn ends (Claude Code's Stop hook, as CodeWorks files it). */
  const stop = (v: SessionView) => t.ctx.bus.emitEvent({ id: 0, ts: Date.now(), session_id: v.id, project: 'alpha', agent: 'main', kind: 'stop', summary: '', payload: {} });
  /** He types a message in the Conversation window and the session reports getting it (the mod's UserPromptSubmit report). */
  // The clock moves on to when he sent it (his message is stamped with the real time; a busy machine can take seconds).
  const order = async (v: SessionView, text: string, extra: Record<string, unknown> = {}) => { await send(v, text, extra); now = Date.now(); expect((await word({ sessionId: v.id, prompt: text })).statusCode).toBe(200); };

  it('a job asked for while the session works on their own typed message approves itself: no card to click, the session is told to go on', async () => {
    const v = session('alpha');
    await order(v, 'Start a console job and fix grok');
    const r = ask(v);
    expect(r.job.status).toBe('approved');
    expect(r.text).toContain(`CodeWorks approved ${r.job.id} for ${owner()}: their own message "Start a console job and fix grok" asked for this work`);
    expect(r.text).toContain("Don't stop or end your turn to wait: start now.");
    expect(r.text).toContain('1. Open the API page\n2. Turn the key back on');
    const listed = cj.list(proj('alpha')).jobs.find((j) => j.id === r.job.id)!;
    expect(listed).toMatchObject({ approvedBy: 'order', approvedWords: 'Start a console job and fix grok' });
    expect(logOf('alpha', r.job.id)).toContain(`Approved by ${ownerPossessive()} own message that asked for this work: "Start a console job and fix grok"`);
    // Told once, in the tool's answer: Ask Claude's delivery doesn't hand it over again.
    expect(askClaude(t.ctx).next(v.id, 'tool', now).context ?? '').not.toContain(r.job.id);
    // Its page opens at the first look, which says so plainly (not "gone").
    expect((await cj.look(v.id, { id: r.job.id }, now)).text).toContain(`The job's page was opened at`);
    expect(stub.tabs.has(`${v.id}:console-${r.job.id}`)).toBe(true);
    // Through the bridge's route: only with the session's own pane key, never the shared key every process can read.
    await cj.finish(v.id, { id: r.job.id, summary: 'Turned the key back on' }, now);
    const viaShared = await app.inject({ method: 'POST', url: '/api/mod/console/request', payload: { sessionId: v.id, site: 'Google Cloud Console', title: 'Second part', steps: ['One'] }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
    expect(viaShared.statusCode, viaShared.body).toBe(200);
    expect(viaShared.json().text).toContain('is waiting for');
    cj.decline(proj('alpha'), viaShared.json().id, now);
    await order(v, 'Start a console job and fix grok');
    const issued = t.ctx.sessions.keys.issue(v.tmux!);
    issued.settle(true);
    const key = /Bearer (\S+)/.exec(fs.readFileSync(issued.file, 'utf8'))![1];
    const viaOwn = await app.inject({ method: 'POST', url: '/api/mod/console/request', payload: { sessionId: v.id, site: 'Google Cloud Console', title: 'Second part', steps: ['One'] }, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });
    expect(viaOwn.statusCode, viaOwn.body).toBe(200);
    expect(viaOwn.json().text).toContain('CodeWorks approved');
    t.ctx.sessions.keys.revoke(v.tmux!);
  });

  it('with no message of theirs behind the turn (a timer, the mod, an Up next job, CodeWorks\' own text), the job waits for Approve', async () => {
    const v = session('alpha');
    expect(ask(v).job.status).toBe('waiting'); // nothing typed at all
    const w = session('beta');
    await order(w, 'Start a console job and fix grok');
    expect((await word({ sessionId: w.id, prompt: 'Up next: check the logs' })).statusCode).toBe(200); // a prompt that isn't his
    expect(ask(w).job.status).toBe('waiting');
    const x = session('gamma');
    await order(x, 'Handoff, please: fix grok', { auto: true }); // CodeWorks wrote it
    expect(ask(x).job.status).toBe('waiting');
    const y = session('delta');
    await order(y, 'fix grok with a console job', { word: false }); // text CodeWorks put in the box
    expect(ask(y).job.status).toBe('waiting');
  });

  it('a question, a wait or a no is no order', async () => {
    for (const [i, text] of ['why is grok broken?', 'wait, not yet', 'no, leave grok alone'].entries()) {
      const v = session(`q${i}`);
      await order(v, text);
      expect(ask(v).job.status, text).toBe('waiting');
    }
    const r = session('req');
    await order(r, 'can you fix grok?');
    expect(ask(r).job.status).toBe('approved');
  });

  it('a background helper reporting back keeps their order; it runs out after ORDER_MS', async () => {
    const v = session('alpha');
    await order(v, 'fix grok');
    await word({ sessionId: v.id, prompt: '<task-notification>\n<task-id>a1</task-id> done</task-notification>' });
    const j = ask(v).job;
    expect(j.status).toBe('approved');
    cj.finish(v.id, { id: j.id, summary: 'done' }, now);
    const k = ask(v, now + ORDER_MS - 60_000).job; // still his order just before it runs out
    expect(k.status).toBe('approved');
    cj.finish(v.id, { id: k.id, summary: 'done' }, now);
    expect(ask(v, now + ORDER_MS + 10_000).job.status).toBe('waiting');
  });

  it('ends with the turn, unless the turn left background helpers working on it; and with the session', async () => {
    const v = session('alpha');
    await order(v, 'fix grok');
    v.subagents = [{ id: 'a1', type: 'general-purpose', description: 'fix grok', startedAt: now } as never];
    stop(v); // the coordinator handed it on and ended its turn: the helper still works on his order
    const j = ask(v).job;
    expect(j.status).toBe('approved');
    cj.finish(v.id, { id: j.id, summary: 'done' }, now);
    v.subagents = [];
    stop(v); // the work is over: a later turn (a timer's, a helper's on other work) asks again
    expect(ask(v).job.status).toBe('waiting');
    const w = session('beta');
    await order(w, 'fix grok');
    t.ctx.bus.emitEvent({ id: 0, ts: Date.now(), session_id: w.id, project: 'beta', agent: 'main', kind: 'session_end', summary: '', payload: {} });
    expect(cj['orders'].has(w.id)).toBe(false);
    // A scheduled wake-up is a timer, not his work going on: it doesn't keep the order past the turn.
    const x = session('gamma');
    await order(x, 'fix grok');
    (x as { background?: string[] }).background = ['scheduled wake-up: check the build'];
    stop(x);
    expect(ask(x).job.status).toBe('waiting');
  });

  it("a job's page that opens only after the job was stopped is closed again, and the look is refused", async () => {
    const v = session('alpha');
    await order(v, 'fix grok');
    const j = ask(v).job;
    let open!: () => void;
    stub.openGate = new Promise<void>((r) => { open = r; });
    const look = cj.look(v.id, { id: j.id }, now);
    cj.stop(proj('alpha'), j.id, now);
    open();
    await expect(look).rejects.toThrow(/stopped; it can't be used any more/);
    expect(stub.tabs.has(`${v.id}:console-${j.id}`)).toBe(false);
  });

  it("a coordinator session is told to hand an approved job on, not to do it itself", async () => {
    const v = session('alpha');
    (v as { launch?: unknown }).launch = { coordinator: true };
    const j = request(v);
    await cj.approve(proj('alpha'), j.id, now);
    const text = String(askClaude(t.ctx).next(v.id, 'tool', now).context);
    expect(text).toContain("Don't do it yourself: send it now to the background agent that asked for it");
    expect(text).toContain(`console_look and console_do on job ${j.id}`);
  });

  it("Stop ends a working job: its page closes, the session is told once, its tools refuse it, and their order no longer approves the next one", async () => {
    const v = session('alpha');
    await order(v, 'fix grok');
    const j = ask(v).job;
    await cj.look(v.id, { id: j.id }, now);
    const r = await app.inject({ method: 'POST', url: `/api/console/jobs/${j.id}/stop`, payload: { project: proj('alpha') }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().job).toMatchObject({ status: 'stopped', stoppedBy: 'owner' });
    expect(stub.tabs.has(`${v.id}:console-${j.id}`)).toBe(false);
    expect(logOf('alpha', j.id)).toContain(`Stopped by ${owner()}.`);
    expect(askClaude(t.ctx).next(v.id, 'tool', now).context).toContain(`${owner()} stopped console job ${j.id} (Fix grok) with its Stop button.`);
    expect(askClaude(t.ctx).next(v.id, 'tool', now).context ?? '').not.toContain('stopped console job');
    await expect(cj.look(v.id, { id: j.id }, now)).rejects.toThrow(/stopped; it can't be used any more/);
    expect(ask(v).job.status).toBe('waiting');
    // Only a working job stops: a waiting one is declined instead.
    const w = await app.inject({ method: 'POST', url: `/api/console/jobs/${ask(v).job.id}/stop`, payload: { project: proj('alpha') }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(w.statusCode).toBe(409);
  });

  it('a Decline ends their order too: the next job they are asked about again', async () => {
    const v = session('alpha');
    const waiting = ask(v).job; // asked for before any order of his
    await order(v, 'fix grok');
    expect(statusOf('alpha', waiting.id)).toBe('waiting'); // an order is no word on a card he hasn't answered
    cj.decline(proj('alpha'), waiting.id, now);
    expect(ask(v).job.status).toBe('waiting');
  });

  it('readsAsOrder: what counts as an order', () => {
    for (const yes of ['Start a console job and fix grok', 'fix grok', 'can you fix grok?', 'Set up the Maps key. Thanks', 'go']) expect(readsAsOrder(yes), yes).toBe(true);
    for (const yes of ['@agent-main-coder fix grok', 'grok is broken, fix it', 'please set up the key', 'I want you to fix grok', 'ok', 'yes']) expect(readsAsOrder(yes), yes).toBe(true);
    for (const no of ['why is grok broken?', 'what does step 2 do', 'wait', 'not yet, fix it later', 'no', '/compact', '!ls', '', 'Fix this error from CodeWorks\' Error inbox: x', 42,
      'thanks', 'got it', "I'm going to bed", 'Leave the Google console alone, just fix the CSS', "don't touch the console", 'The header is wrong']) expect(readsAsOrder(no), String(no)).toBe(false);
  });
});
