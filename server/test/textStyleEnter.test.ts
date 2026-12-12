import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isTextStyleScreen } from '../src/lib/prompt.js';
import type { SessionView } from '../src/lib/state.js';
import { HelperCloser } from '../src/services/helperEnd.js';
import { setEditionForTests } from '../src/profile/index.js';
import { sessionLocks } from '../src/services/sessionLocks.js';
import { noteTyped, onTyped, realTypedAt, typedAt } from '../src/services/typing.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Claude Code's first-run text style screen on client servers (Sessions.pressAuto, from the prompt atlas): CodeWorks
// presses one Enter on it, and on nothing else. The screens are as real Claude Code 2.1.316 drew them in a fresh home.

const LIST = ['Auto (match terminal)', '❯ ✔ Dark mode', 'Light mode', 'Dark mode (colorblind-friendly)', 'Light mode (colorblind-friendly)', 'Dark mode (ANSI colors only)', 'Light mode (ANSI colors only)'];
const picker = (o: { list?: string[]; intro?: string | null; heading?: string; hint?: string; above?: string[]; below?: string[]; syntax?: null } = {}) => [
  'Welcome to Claude Code v2.1.316', '..........................................................', '       █████████', '.......█ █   █ █..........................................', '',
  ...(o.above ?? []),
  ...(o.intro === null ? [] : [` ${o.intro ?? "Let's get started."}`, '']),
  ` ${o.heading ?? 'Choose the text style that looks best with your terminal'}`, ` ${o.hint ?? 'To change this later, run /theme'}`, '',
  ...(o.list ?? LIST).map((l) => (l.startsWith('❯') ? ` ${l}` : `     ${l}`)),
  '', ` ${'╌'.repeat(100)}`, '  1  function greet() {', '  2 -  console.log("Hello, World!");', '  2 +  console.log("Hello, Claude!");', '  3  }', ` ${'╌'.repeat(100)}`,
  ...(o.below ?? []), ...(o.syntax === null ? [] : ['  Syntax theme: Monokai Extended (ctrl+t to disable)']), '',
].join('\n');
const RULE = '─'.repeat(100);
const LOGIN = ['Welcome to Claude Code v2.1.316', '', ' Select login method:', '', ' ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise', '   2. Anthropic Console account · API usage billing', ''].join('\n');
const NOTES = ['Welcome to Claude Code v2.1.316', '', ' Security notes:', '', ' 1. Claude can make mistakes.', '', ' Press Enter to continue…', ''].join('\n');
const TRUST = [RULE, ' Accessing workspace:', '', ' /home/dev/projects/a', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel', ''].join('\n');
/** The trust question laid out as parsePrompt reads it (server/test/trustQuestion.test.ts). */
const TRUST_REAL = ['', RULE, ' Accessing workspace:', '', ' /home/dev/projects/a', '', " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this", ' folder first.', '', " Claude Code'll be able to read, edit, and execute files here.", '', ' Security guide', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel', ''].join('\n');
const IDLE = ['some output', '', RULE, '❯ ', RULE, '  ? for shortcuts', ''].join('\n');

describe('isTextStyleScreen', () => {
  it('knows the real screen, as captured raw from Claude Code 2.1.316 in a fresh home', () => {
    expect(isTextStyleScreen(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'text-style-screen.txt'), 'utf8'))).toBe(true);
    expect(isTextStyleScreen(picker())).toBe(true);
  });
  it('takes a non-breaking space after the marks too', () => {
    expect(isTextStyleScreen(picker({ list: LIST.map((l) => l.replace('❯ ✔ ', '❯\u00a0✔\u00a0')) }))).toBe(true);
  });
  it('says no when anything else is under the block, however the rules went off the screen', () => {
    expect(isTextStyleScreen(picker({ below: [' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'], syntax: null }))).toBe(false);
    expect(isTextStyleScreen(picker({ below: ['  Press Enter to continue…'], syntax: null }))).toBe(false);
    expect(isTextStyleScreen(picker({ syntax: null }))).toBe(false);
  });
  it('says no when a question sits above the block', () => {
    expect(isTextStyleScreen(picker({ above: [' Do you want to proceed?'] }))).toBe(false);
    expect(isTextStyleScreen(picker({ above: [' ❯ 1. Yes'] }))).toBe(false);
  });
  it("takes the highlight on Dark mode without its tick (the tick is what's in use, not what's highlighted)", () => {
    expect(isTextStyleScreen(picker({ list: LIST.map((l) => l.replace('✔ ', '')) }))).toBe(true);
  });
  it('says no to every other first-run screen', () => {
    for (const s of [LOGIN, NOTES, TRUST, IDLE, '']) expect(isTextStyleScreen(s)).toBe(false);
  });
  it('says no to any wording it does not know, so a reworded screen is left alone', () => {
    expect(isTextStyleScreen(picker({ heading: 'Choose the text style' }))).toBe(false);
    expect(isTextStyleScreen(picker({ heading: 'Choose a text style that looks best with your terminal' }))).toBe(false);
    expect(isTextStyleScreen(picker({ hint: 'Change this later with /theme' }))).toBe(false);
    expect(isTextStyleScreen(picker({ intro: 'Welcome!' }))).toBe(false);
    expect(isTextStyleScreen(picker({ list: [...LIST.slice(0, 6), 'Light mode (ANSI)'] }))).toBe(false);
  });
  it("says no to the /theme command's own list, which has no \"Let's get started.\"", () => {
    expect(isTextStyleScreen(picker({ intro: null }))).toBe(false);
  });
  it('says no unless the highlight is on Dark mode, the choice Enter must take', () => {
    expect(isTextStyleScreen(picker({ list: ['Auto (match terminal)', '✔ Dark mode', '❯ Light mode', ...LIST.slice(3)] }))).toBe(false);
    expect(isTextStyleScreen(picker({ list: ['❯ Auto (match terminal)', '✔ Dark mode', ...LIST.slice(2)] }))).toBe(false);
    expect(isTextStyleScreen(picker({ list: LIST.map((l) => l.replace('❯ ', '')) }))).toBe(false);
    expect(isTextStyleScreen(picker({ list: ['❯ Auto (match terminal)', ...LIST.slice(1)] }))).toBe(false);
  });
  it('says no to a list that is cut off, has a row missing, or has a row between', () => {
    expect(isTextStyleScreen(picker({ list: LIST.slice(0, 6) }))).toBe(false);
    expect(isTextStyleScreen(picker({ list: [LIST[0], LIST[1], 'Something new', ...LIST.slice(2)] }))).toBe(false);
    const cut = picker().split('\n').slice(0, -14).join('\n');
    expect(isTextStyleScreen(cut)).toBe(false);
  });
  it('says no when those exact lines sit above an input box: they are text in a conversation or a file', () => {
    expect(isTextStyleScreen(picker({ below: [RULE, '❯ ', RULE, '  ? for shortcuts'] }))).toBe(false);
    expect(isTextStyleScreen(picker({ above: [RULE, '● Here is the screen you asked about:', RULE] }))).toBe(false);
  });
  it('says no to the same words as Claude writes them in a conversation', () => {
    const talk = ["● Let's get started.", '  Choose the text style that looks best with your terminal', '  To change this later, run /theme', ...LIST.map((l) => `  ${l}`), '', '✻ Baked for 3s'].join('\n');
    expect(isTextStyleScreen(talk)).toBe(false);
    expect(isTextStyleScreen([...talk.split('\n'), RULE, '❯ ', RULE].join('\n'))).toBe(false);
  });
  it('says no to a pane whose Claude has exited', () => { expect(isTextStyleScreen(`${picker()}\nPane is dead (status 0)`)).toBe(false); });
});

describe('the one Enter', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  let screen: string;
  let keys: string[][];
  let n: number;
  let back: () => void;
  const s = () => t.ctx.sessions;
  const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
  const start = async (o: { resume?: string } = {}) => await s().start({ project: proj, ...o });
  const noteCount = () => t.ctx.events.query({ kind: 'note' }).length;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwstyle-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(proj);
    t = makeCtx([root]);
    n = 0; keys = []; screen = picker();
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}-${path.basename(root)}`, create: async () => undefined, kill: async () => undefined, tmux: async () => '', list: async () => [],
      screen: async () => screen, sendKeys: async (_n: string, k: string[]) => { keys.push(k); },
    });
    s().trustWatch = { everyMs: 5, forMs: 200 };
    back = setEditionForTests('clean');
  });
  afterEach(async () => { back(); await wait(230); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

  it('presses Enter once on a clean server, and says so on the timeline', async () => {
    const a = await start();
    await wait();
    expect(keys).toEqual([['Enter']]);
    const note = t.ctx.events.query({ kind: 'note' })[0];
    expect(note).toMatchObject({ session_id: a.sessionId });
    expect(note.summary).toContain('Dark mode');
  });

  it('never presses twice, however long the screen stays', async () => {
    await start();
    await wait(120);
    expect(keys).toEqual([['Enter']]);
    expect(noteCount()).toBe(1);
  });

  it('a restart of the same session doesn\'t press again', async () => {
    const a = await start();
    await wait();
    await s().restart(a.tmux, () => false);
    await wait();
    expect(keys).toHaveLength(1);
  });

  it('waits until the screen has held still for two looks', async () => {
    const screens = [picker(), LOGIN, picker(), NOTES];
    let i = 0;
    Object.assign(t.ctx.tmux, { screen: async () => screens[Math.min(i++, 3)] });
    await start();
    await wait();
    expect(keys).toEqual([]);
  });

  it('waits for the very same screen, not just the same kind: a screen that keeps changing is not pressed', async () => {
    let i = 0;
    Object.assign(t.ctx.tmux, { screen: async () => (i++ % 2 ? picker().replace('v2.1.316', 'v2.1.317') : picker()) });
    await start();
    await wait(120);
    expect(keys).toEqual([]);
    Object.assign(t.ctx.tmux, { screen: async () => picker().replace('v2.1.316', 'v2.1.317') });
    await wait(60);
    expect(keys).toEqual([['Enter']]);
  });

  it('once per session in all: a second recognised screen later in the same session is not pressed', async () => {
    const a = await start();
    await wait();
    expect(keys).toEqual([['Enter']]);
    // the same session restarted keeps its single press, whatever the screen is (there is only one row with a key today,
    // but the rule is the session's, not the screen's)
    await s().restart(a.tmux, () => false);
    screen = picker().replace('v2.1.316', 'v2.1.317');
    await wait();
    expect(keys).toHaveLength(1);
  });

  it('never runs on the home edition', async () => {
    back(); back = setEditionForTests('home');
    await start();
    await wait();
    expect(keys).toEqual([]);
    expect(noteCount()).toBe(0);
  });

  it('never runs on a resume', async () => {
    const a = await start();
    await wait();
    await s().kill(a.tmux);
    keys = [];
    const other = await start();
    await s().kill(other.tmux);
    await wait();
    keys = [];
    await s().start({ project: proj, resume: other.sessionId });
    await wait();
    expect(keys).toEqual([]);
  });

  it('leaves it alone once the client has typed in the session', async () => {
    let name = '';
    Object.assign(t.ctx.tmux, { create: async (x: string) => { name = x; }, screen: async () => { noteTyped(name); return screen; } });
    await start();
    await wait();
    expect(keys).toEqual([]);
  });

  it('a draft in the message box or a click doesn\'t strand them on the screen', async () => {
    let name = '';
    Object.assign(t.ctx.tmux, { create: async (x: string) => { name = x; }, screen: async () => { noteTyped(name, Date.now(), { auto: true }); return screen; } });
    await start();
    await wait();
    expect(keys).toEqual([['Enter']]);
  });

  it('typing from before this session in a reused pane name doesn\'t count', async () => {
    noteTyped(`cw-shop-1-${path.basename(root)}`, Date.now() - 5000);
    await start();
    await wait();
    expect(keys).toEqual([['Enter']]);
  });

  it('waits while something else types in the session', async () => {
    let name = '';
    Object.assign(t.ctx.tmux, { create: async (x: string) => { name = x; sessionLocks.add(x); } });
    await start();
    await wait();
    expect(keys).toEqual([]);
    sessionLocks.delete(name);
    await wait();
    expect(keys).toEqual([['Enter']]);
  });

  it('counts as nobody\'s typing', async () => {
    const heard = vi.fn();
    const stop = onTyped(heard);
    const a = await start();
    await wait();
    stop();
    expect(keys).toEqual([['Enter']]);
    expect(heard).not.toHaveBeenCalled();
    expect(typedAt(a.tmux)).toBeUndefined();
    expect(realTypedAt(a.tmux)).toBeUndefined();
  });

  it('a helper it presses Enter in stays a helper, not kept', async () => {
    const closer = new HelperCloser(t.ctx);
    closer.start();
    try {
      const a = await s().start({ project: proj, starter: { tmux: 'cw-boss-1', id: '11111111-1111-4111-8111-111111111111' } });
      await wait();
      expect(keys).toHaveLength(1);
      expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    } finally { closer.close(); }
  });

  it('leaves status, needs and since as they were, and the trust question still raises needs-you after it', async () => {
    const a = await start();
    const before = s().get(a.sessionId)!;
    const was = { status: before.status, since: before.since, needs: before.needs };
    await wait();
    const v = s().get(a.sessionId)!;
    expect({ status: v.status, since: v.since, needs: v.needs }).toEqual(was);
    screen = TRUST_REAL;
    await wait();
    expect(keys).toHaveLength(1);
    expect(s().get(a.sessionId)!.needs?.kind).toBe('trust');
  });

  it('never lets a failed note out of the timer', async () => {
    await start();
    vi.spyOn(t.ctx.sessions, 'ingest').mockImplementation(() => { throw new Error('disk full'); });
    await wait();
    expect(keys).toEqual([['Enter']]);
    vi.restoreAllMocks();
  });

  it('holds the session\'s lock while the key goes, and lets it go', async () => {
    let held = false;
    let name = '';
    Object.assign(t.ctx.tmux, { create: async (x: string) => { name = x; }, sendKeys: async (x: string) => { held = sessionLocks.has(x); keys.push(['Enter']); } });
    await start();
    await wait();
    expect(held).toBe(true);
    expect(sessionLocks.has(name)).toBe(false);
  });

  it('a pane name that went to another session in the meantime gets no key', async () => {
    let id = '';
    let looks = 0;
    Object.assign(t.ctx.tmux, { screen: async () => { if (++looks === 2) (s().get(id) as SessionView).status = 'done'; return screen; } });
    id = (await start()).sessionId;
    await wait();
    expect(looks).toBe(2); // the second look saw the screen, and the session had gone by the time of the key
    expect(keys).toEqual([]);
  });

  it('stops looking at Claude\'s first hook event', async () => {
    screen = LOGIN;
    const a = await start();
    s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'session_start', summary: 'start', payload: { hook_event_name: 'SessionStart' } });
    screen = picker();
    await wait();
    expect(keys).toEqual([]);
  });

  it('presses nothing on sign-in, Security notes, folder trust or a running session', async () => {
    for (const shown of [LOGIN, NOTES, TRUST, IDLE]) {
      screen = shown;
      const a = await start();
      await wait(30);
      expect(keys).toEqual([]);
      await s().kill(a.tmux);
    }
  });

  it('a pane that went between the look and the key says nothing', async () => {
    Object.assign(t.ctx.tmux, { sendKeys: async () => { throw new Error('no pane'); } });
    await start();
    await wait();
    expect(noteCount()).toBe(0);
  });
});
