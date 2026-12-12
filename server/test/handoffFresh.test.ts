import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { HandoffFresh, fromHandoffPrompt, handoffFresh, stopHandoffFresh, CLEAR_WAIT_MS, RESTART_MARGIN_MS } from '../src/services/handoffFresh.js';
import { clearTyped, noteTyped, typedAt, realTypedAt } from '../src/services/typing.js';
import { sessionLocks, sessionLockWhy } from '../src/services/sessionLocks.js';
import type { Typist } from '../src/services/submit.js';
import type { SessionHandoff } from '../src/lib/state.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { owner } from '../src/lib/owner.js';

// Handoff, "Continue here, fresh": once the file is written and Claude's turn has ended, CodeWorks types /clear into the
// same session and then the handoff as the new conversation's first message, once. The terminal is a stand-in that draws
// Claude Code's input box and reports /clear through the same hook events a real one sends (so the pane really moves).

let t: TestCtx;
let clock: number;
let n = 0;

/** A terminal showing Claude's input line; Enter "submits" what was pasted, and /clear starts a new conversation. */
class FakeTerm implements Typist {
  text = '';
  submitted: string[] = [];
  gone = false;
  /** Draw no input box at all (Claude Code busy or stuck) from the next screen on. */
  noBox = false;
  onSubmit: (text: string) => void = () => undefined;
  async screen(): Promise<string> {
    if (this.gone) throw new Error('no such session');
    if (this.noBox) return 'Claude Code is starting up…';
    const rule = '─'.repeat(40);
    return `Some earlier output\n${rule}\n❯ ${this.text}\n${rule}\n  ? for shortcuts`;
  }
  async paste(_id: string, text: string) { this.text += text; }
  async sendKeys(_id: string, keys: string[]) {
    if (keys.includes('Enter')) { const sent = this.text; this.text = ''; this.submitted.push(sent); this.onSubmit(sent); }
  }
}

const hook = (id: string, kind: string, payload: Record<string, unknown>) =>
  t.ctx.sessions.ingest({ ts: clock, session_id: id, project: 'demo', agent: 'main', kind, summary: kind, payload: { hook_event_name: kind, ...payload } });

/** A CodeWorks session in its own pane, idle since its turn ended just after the handoff file was written. */
function make(handoff: Partial<SessionHandoff> | null = {}, extra: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  const tmux = `cw-demo-${++n}`;
  const cwd = '/srv/www/demo';
  hook(id, 'session_start', { cwd });
  (t.ctx.sessions as unknown as { tmuxMap: Record<string, string> }).tmuxMap[tmux] = id;
  const v = t.ctx.sessions.get(id)!;
  const file = `${cwd}/.codeworks/handoff-2026-10-18-1000.md`;
  Object.assign(v, { tmux, cwd, status: 'idle', turnEndedAt: clock - 10_000, taskFile: `${cwd}/.codeworks/task-x.md`, ...extra });
  if (handoff) t.ctx.sessions.setHandoff(id, { file, askedAt: clock - 120_000, writtenAt: clock - 30_000, mode: 'fresh', ...handoff });
  return { id, tmux, file, cwd };
}

function runner(term: FakeTerm, o: { clearWaitMs?: number } = {}) {
  // Time only moves when the runner sleeps, so the 60 second wait costs nothing.
  const sleep = async (ms: number) => { clock += ms; };
  return new HandoffFresh(t.ctx, { now: () => clock, termOf: () => term, sleep, pollMs: 500, ...o });
}

/** What a real /clear does: the old conversation ends and a new one starts in the same pane (the hooks fire). */
function clearsInto(term: FakeTerm, id: string, cwd: string, newId: string) {
  term.onSubmit = (text) => {
    if (text !== '/clear') return;
    hook(id, 'session_end', { reason: 'clear' });
    hook(newId, 'session_start', { source: 'clear', cwd });
  };
}

beforeEach(() => { t = makeCtx(); clock = Date.now(); clearTyped(); sessionLocks.clear(); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { vi.restoreAllMocks(); stopHandoffFresh(t.ctx); await t.cleanup(); });

const kinds = (id: string) => t.ctx.events.query({ session: id, limit: 100 }).map((e) => e.kind);

describe('Handoff › continue here, fresh', () => {
  it('written and idle: /clear, then the handoff as the first message, exactly once', async () => {
    const s = make();
    const term = new FakeTerm();
    const newId = crypto.randomUUID();
    clearsInto(term, s.id, s.cwd, newId);
    const f = runner(term);
    expect(await f.check()).toBe(1);
    expect(term.submitted).toEqual(['/clear', fromHandoffPrompt(s.file)]);
    // The tab (pane) now belongs to the new conversation, which carries the finished handoff; the old one points at it.
    const fresh = { state: 'done', at: expect.any(Number) };
    expect(t.ctx.sessions.get(s.tmux)!.id).toBe(newId);
    expect(t.ctx.sessions.get(newId)!.handoff).toEqual({ file: s.file, askedAt: expect.any(Number), writtenAt: expect.any(Number), mode: 'fresh', fresh });
    expect(t.ctx.sessions.get(s.id)!.handoff).toMatchObject({ next: newId, fresh });
    expect(kinds(newId)).toContain('handoff_fresh_done');
    // Once: later looks send nothing more, even with the session idle again.
    expect(await f.check()).toBe(0);
    expect(term.submitted).toHaveLength(2);
    expect(sessionLocks.has(s.tmux)).toBe(false);
  });

  it('the handoff words are the ones the web app sends for "Start the new session"', () => {
    expect(fromHandoffPrompt('/p/.codeworks/handoff-x.md')).toBe('Read /p/.codeworks/handoff-x.md first: it is the handoff from the session before this one. Carry on from where it stops, starting with its next steps.');
    expect(fromHandoffPrompt('/p/my notes/handoff-x.md')).toMatch(/^Read "\/p\/my notes\/handoff-x\.md" first/);
  });

  it('never counts as the owner typing', async () => {
    const s = make();
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    await runner(term).check();
    expect(term.submitted).toHaveLength(2);
    expect(typedAt(s.tmux)).toBeUndefined();
  });

  it('waits while Claude is working, and goes at the next idle', async () => {
    const s = make({}, { status: 'working', turnEndedAt: clock - 60_000 }); // still on the turn that writes the file
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    const f = runner(term);
    expect(await f.check()).toBe(0);
    expect(term.submitted).toEqual([]);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toBeUndefined();
    Object.assign(t.ctx.sessions.get(s.id)!, { status: 'idle', turnEndedAt: clock + 1 });
    clock += 5000;
    expect(await f.check()).toBe(1);
    expect(term.submitted[0]).toBe('/clear');
  });

  it('waits while the turn that wrote the file has not ended yet, or Claude asks a question', async () => {
    const s = make({}, { turnEndedAt: clock - 60_000 }); // the last turn ended before the file was written
    const term = new FakeTerm();
    const f = runner(term);
    expect(await f.check()).toBe(0);
    Object.assign(t.ctx.sessions.get(s.id)!, { turnEndedAt: clock - 1000, status: 'needs_input' });
    expect(await f.check()).toBe(0);
    expect(term.submitted).toEqual([]);
  });

  it('waits a quiet minute after a send CodeWorks wrote itself, and while words sit in the input line (saying so)', async () => {
    const s = make();
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    const f = runner(term);
    noteTyped(s.tmux, clock - 5000, { auto: true }); // an auto send (Error cleanup, say) is not the owner carrying on
    expect(await f.check()).toBe(0);
    clock += 61_000;
    term.text = 'half a thought';
    expect(await f.check()).toBe(1); // the run started, saw the unsent words, and left everything alone
    expect(term.submitted).toEqual([]);
    expect(term.text).toBe('half a thought');
    // The banner can say why it is not clearing yet.
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'waiting', waiting: 'draft' });
    expect(await f.check()).toBe(1);
    term.text = '';
    expect(await f.check()).toBe(1);
    expect(term.submitted[0]).toBe('/clear');
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'done' });
  });

  it('says what it waits for: a question open, or no input line to be seen', async () => {
    const s = make();
    const term = new FakeTerm();
    const f = runner(term);
    term.noBox = true;
    await f.check();
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'waiting', waiting: 'input' });
    term.noBox = false;
    term.screen = async () => ['Bash command', '', '  rm -rf build', '', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'].join('\n');
    await f.check();
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'waiting', waiting: 'dialog' });
    expect(term.submitted).toEqual([]);
  });

  it('the owner really typing after the file was written calls the handoff off (no /clear over his follow-up)', async () => {
    const s = make();
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    const f = runner(term);
    noteTyped(s.tmux, clock - 5000); // a real send, after writtenAt (clock - 30 s)
    expect(realTypedAt(s.tmux)).toBeDefined();
    clock += 61_000; // even after the quiet minute
    expect(await f.check()).toBe(0);
    expect(term.submitted).toEqual([]);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/you carried on in the session/) });
    expect(kinds(s.id)).toContain('handoff_fresh_failed');
    expect(await f.check()).toBe(0); // not looked at again
  });

  it('answering Claude while it finishes the handoff turn does not call it off (only typing after the turn ended does)', async () => {
    const s = make(); // file written at clock - 30 s, turn ended at clock - 10 s
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    noteTyped(s.tmux, clock - 20_000); // a permission answer during that turn
    clock += 61_000;
    expect(await runner(term).check()).toBe(1);
    expect(term.submitted[0]).toBe('/clear');
  });

  it('a later turn his message started cannot hide that he carried on', async () => {
    const s = make();
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    const f = runner(term);
    Object.assign(t.ctx.sessions.get(s.id)!, { status: 'working' });
    expect(await f.check()).toBe(0); // the first turn end after the file is noted here
    noteTyped(s.tmux, clock - 5000); // he types after that end…
    Object.assign(t.ctx.sessions.get(s.id)!, { status: 'idle', turnEndedAt: clock - 1000 }); // …and Claude's answer ends later
    clock += 61_000;
    expect(await f.check()).toBe(0);
    expect(term.submitted).toEqual([]);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed' });
  });

  it('typing from before the file was written does not call it off', async () => {
    const s = make();
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    noteTyped(s.tmux, clock - 90_000); // before writtenAt
    clock += 61_000;
    expect(await runner(term).check()).toBe(1);
    expect(term.submitted[0]).toBe('/clear');
  });

  it('typing that lands while the run is looking at the screen calls it off too, before /clear', async () => {
    const s = make();
    const term = new FakeTerm();
    const real = term.screen.bind(term);
    term.screen = async () => { noteTyped(s.tmux, clock); return real(); };
    clock += 61_000;
    await runner(term).check();
    expect(term.submitted).toEqual([]);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/carried on/) });
  });

  it('a terminal that throws while /clear is typed ends the run: failed, never typed twice', async () => {
    const s = make();
    const term = new FakeTerm();
    term.paste = async (_id: string, text: string) => { term.text += text; throw new Error('tmux went away'); };
    const f = runner(term);
    await f.check();
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/stopped answering while \/clear was being typed/) });
    expect(await f.check()).toBe(0);
    expect(term.text).toBe('/clear'); // typed once
    expect(sessionLocks.has(s.tmux)).toBe(false);
  });

  it('a terminal that throws while the handoff is typed fails it, saying the session was cleared', async () => {
    const s = make();
    const term = new FakeTerm();
    clearsInto(term, s.id, s.cwd, crypto.randomUUID());
    let pastes = 0;
    const paste = term.paste.bind(term);
    term.paste = async (id: string, text: string) => { await paste(id, text); if (++pastes === 2) throw new Error('gone'); };
    await runner(term).check();
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/cleared, but the terminal stopped answering/) });
  });

  it('holds the session lock with a reason while it runs, and lets go after', async () => {
    const s = make();
    const term = new FakeTerm();
    const why: Array<string | undefined> = [];
    const screen = term.screen.bind(term);
    term.screen = async () => { why.push(sessionLockWhy.get(s.tmux)); return screen(); };
    await runner(term).check();
    expect(why[0]).toBe('handoff');
    expect(sessionLockWhy.has(s.tmux)).toBe(false);
  });

  it('a CodeWorks restart part-way (clearing, nothing running) fails the handoff after the longest a run takes', async () => {
    const s = make({ fresh: { state: 'clearing', at: clock - 5000 } });
    const term = new FakeTerm();
    const f = runner(term);
    expect(await f.check()).toBe(0);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'clearing' }); // a run could still be going
    clock += CLEAR_WAIT_MS + RESTART_MARGIN_MS;
    expect(await f.check()).toBe(0);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/CodeWorks restarted part-way/) });
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh!.why).not.toMatch(/was cleared/);
    expect(kinds(s.id)).toContain('handoff_fresh_failed');
    expect(term.submitted).toEqual([]);
  });

  it('a restart after /clear went in says the cleared conversation may not have the handoff', async () => {
    const s = make({ fresh: { state: 'clearing', at: clock - 5000 } });
    const newId = crypto.randomUUID();
    hook(s.id, 'session_end', { reason: 'clear' });
    hook(newId, 'session_start', { source: 'clear', cwd: s.cwd });
    clock += CLEAR_WAIT_MS + RESTART_MARGIN_MS + 1;
    await runner(new FakeTerm()).check();
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/\/clear went in.*may not have got the handoff/) });
  });

  it('a clearing run that is really in flight is never failed as stuck', async () => {
    const s = make();
    const term = new FakeTerm();
    term.onSubmit = (text) => { if (text === '/clear') term.noBox = true; };
    // The clock jumps past the limit while the run waits; the run, not the sweep, decides.
    const f = runner(term);
    const first = f.check();
    clock += 1;
    expect(await first).toBe(1);
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh!.why).toMatch(/didn't show up/);
  });

  it('does nothing for a handoff that is not fresh, not written, or already carried on', async () => {
    const term = new FakeTerm();
    const f = runner(term);
    make({ mode: 'new' });
    make({ mode: undefined });
    make({ writtenAt: undefined });
    make({ next: 'some-session' });
    make(null);
    make({ askedAt: clock - 25 * 3600_000, writtenAt: clock - 24.5 * 3600_000 }); // no longer watched
    expect(await f.check()).toBe(0);
    expect(term.submitted).toEqual([]);
  });

  it('does nothing when the session is gone (ended, or its pane is)', async () => {
    const ended = make({}, { status: 'done' });
    const pane = make();
    const term = new FakeTerm();
    term.gone = true;
    const f = runner(term);
    expect(await f.check()).toBe(1); // looked at the pane, found none
    expect(term.submitted).toEqual([]);
    expect(t.ctx.sessions.get(pane.id)!.handoff!.fresh).toBeUndefined();
    expect(t.ctx.sessions.get(ended.id)!.handoff!.fresh).toBeUndefined();
    expect(sessionLocks.has(pane.tmux)).toBe(false);
  });

  it('times out when the new conversation never shows: warns, says so, and does not send the handoff or try again', async () => {
    const s = make();
    const term = new FakeTerm();
    // /clear is accepted, but then no input box ever comes back.
    term.onSubmit = (text) => { if (text === '/clear') term.noBox = true; };
    const f = runner(term);
    expect(await f.check()).toBe(1);
    expect(term.submitted).toEqual(['/clear']);
    const h = t.ctx.sessions.get(s.id)!.handoff!;
    expect(h.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/didn't show up within 60 seconds/) });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('didn\'t show up within 60 seconds'));
    expect(kinds(s.id)).toContain('handoff_fresh_failed');
    // The new-session way stays open (the web shows Start the new session); nothing is retried.
    term.noBox = false;
    expect(await f.check()).toBe(0);
    expect(term.submitted).toEqual(['/clear']);
  });

  it('a prompt that is back without the start hook being heard is taken as the new conversation after a while', async () => {
    const s = make();
    const term = new FakeTerm(); // /clear "works" but no hook event reaches CodeWorks
    expect(await runner(term).check()).toBe(1);
    expect(term.submitted).toEqual(['/clear', fromHandoffPrompt(s.file)]);
    expect(t.ctx.sessions.get(s.id)!.handoff).toMatchObject({ fresh: { state: 'done' } });
    expect(t.ctx.sessions.get(s.id)!.handoff!.next).toBeUndefined(); // no new conversation id is known
  });

  it('if /clear stays in the input line it is reported, not retried', async () => {
    const s = make();
    const term = new FakeTerm();
    term.sendKeys = async () => undefined; // Enter does nothing: the text stays
    const f = runner(term);
    await f.check();
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/in Claude's input line/) });
    await f.check();
    expect(term.text).toBe('/clear');
  });

  it('a second Handoff pressed meanwhile is not overwritten by the run for the first', async () => {
    const s = make();
    const term = new FakeTerm();
    term.onSubmit = (text) => {
      if (text === '/clear') t.ctx.sessions.setHandoff(s.id, { file: s.file, askedAt: clock + 1, mode: 'fresh' }); // asked again
    };
    await runner(term).check();
    const h = t.ctx.sessions.get(s.id)!.handoff!;
    expect(h.fresh).toBeUndefined(); // the new request is untouched: the old run marks nothing on it
    expect(h.next).toBeUndefined();
  });

  /** A hook event at a given time (the clock is put back after). */
  const hookAt = (at: number, id: string, kind: string, payload: Record<string, unknown> = {}) => {
    const keep = clock; clock = at; hook(id, kind, payload); clock = keep;
  };
  const request = (file: string) => `Handoff, please (the owner pressed Handoff in CodeWorks): this session's context is getting full.\n2. Write ${file.split('/').pop()} in the same folder…`;

  describe(`never clears over something ${owner()} said after asking`, () => {
    it('a message he sent while Claude wrote the handoff, answered in its own later turn, calls it off (the check found it)', async () => {
      const s = make({}, { status: 'working', turnEndedAt: clock - 60_000 });
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      const f = runner(term);
      noteTyped(s.tmux, clock - 20_000); // "also add X", typed in the Terminal window while Claude is still on the handoff turn
      Object.assign(t.ctx.sessions.get(s.id)!, { status: 'idle', turnEndedAt: clock - 10_000 }); // the handoff turn ends
      await f.check(); // its end is noted (and kept on the handoff); his typing is inside the quiet minute
      expect(t.ctx.sessions.get(s.id)!.handoff!.turnEndAt).toBe(clock - 10_000);
      Object.assign(t.ctx.sessions.get(s.id)!, { status: 'working' }); // his queued message starts its own turn
      clock += 20_000; await f.check();
      Object.assign(t.ctx.sessions.get(s.id)!, { status: 'idle', turnEndedAt: clock }); // Claude answers it
      clock += 61_000;
      expect(await f.check()).toBe(0);
      expect(term.submitted).toEqual([]);
      expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed', why: expect.stringMatching(/carried on/) });
    });

    it('a Send of his own any time after Handoff was pressed calls it off, a CodeWorks restart included', async () => {
      const s = make({}, { status: 'working', turnEndedAt: clock - 60_000 });
      handoffFresh(t.ctx); // CodeWorks' own runner, which hears his messages as they go
      noteTyped(s.tmux, clock - 25_000, { sent: true }); // he sends a message while Claude writes the handoff
      expect(t.ctx.sessions.get(s.id)!.handoff!.saidAt).toBe(clock - 25_000); // kept on the handoff itself
      // CodeWorks restarts: what this run of it saw is gone, the handoff (saved with the session) is not.
      clearTyped(); stopHandoffFresh(t.ctx);
      Object.assign(t.ctx.sessions.get(s.id)!, { status: 'idle', turnEndedAt: clock - 5000 });
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      clock += 61_000;
      expect(await runner(term).check()).toBe(0);
      expect(term.submitted).toEqual([]);
      expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed' });
    });

    it("a Send that isn't his own (the Handoff request, an auto send) or came before the request is not carrying on", async () => {
      const s = make();
      handoffFresh(t.ctx);
      noteTyped(s.tmux, clock - 119_000, { auto: true, sent: true }); // the Handoff request itself
      noteTyped(s.tmux, clock - 200_000, { sent: true }); // a message from before Handoff was pressed
      expect(t.ctx.sessions.get(s.id)!.handoff!.saidAt).toBeUndefined();
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      clock += 61_000;
      expect(await runner(term).check()).toBe(1);
      expect(term.submitted[0]).toBe('/clear');
    });

    it('a prompt of his heard by its hook (a queued message) calls it off, read back from what CodeWorks keeps', async () => {
      const s = make({}, { status: 'working', turnEndedAt: clock - 60_000 });
      hookAt(clock - 110_000, s.id, 'prompt', { prompt: request(s.file) }); // CodeWorks' own request: not his
      hookAt(clock - 15_000, s.id, 'prompt', { prompt: 'also add the export button' });
      hookAt(clock - 5000, s.id, 'stop');
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      clock += 61_000;
      expect(await runner(term).check()).toBe(0); // a runner that never saw any of it happen (a restart)
      expect(term.submitted).toEqual([]);
      expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed' });
    });

    it("the request's own prompt, a background task's report and a Stop hook sending Claude on are not carrying on", async () => {
      const s = make({}, { status: 'working', turnEndedAt: clock - 60_000 });
      hookAt(clock - 110_000, s.id, 'prompt', { prompt: request(s.file) });
      hookAt(clock - 20_000, s.id, 'stop', { stop_hook_active: false }); // the handoff turn's end
      hookAt(clock - 18_000, s.id, 'stop', { stop_hook_active: true }); // a Stop hook kept Claude going a moment
      hookAt(clock - 15_000, s.id, 'prompt', { prompt: '<task-notification><status>completed</status><summary>build</summary></task-notification>' });
      hookAt(clock - 5000, s.id, 'stop', { stop_hook_active: false });
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      clock += 61_000;
      expect(await runner(term).check()).toBe(1);
      expect(term.submitted[0]).toBe('/clear');
    });

    it('a second turn end after the handoff turn with no prompt heard (something unheard started it) calls it off', async () => {
      const s = make({}, { status: 'working', turnEndedAt: clock - 60_000 });
      hookAt(clock - 20_000, s.id, 'stop');
      hookAt(clock - 5000, s.id, 'stop');
      const term = new FakeTerm();
      clock += 61_000;
      expect(await runner(term).check()).toBe(0);
      expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed' });
    });

    it('the handoff turn\'s end is kept on the handoff, so a restart still knows typing after it is carrying on', async () => {
      const s = make();
      const f = runner(new FakeTerm());
      noteTyped(s.tmux, clock - 2000, { auto: true }); // keeps the first look from running (the quiet minute)
      await f.check();
      expect(t.ctx.sessions.get(s.id)!.handoff!.turnEndAt).toBe(clock - 10_000);
      // Restart; then the session's last turn end moves on without any prompt CodeWorks heard.
      clearTyped();
      Object.assign(t.ctx.sessions.get(s.id)!, { turnEndedAt: clock + 5000 });
      clock += 61_000;
      const term = new FakeTerm();
      expect(await runner(term).check()).toBe(0);
      expect(term.submitted).toEqual([]);
      expect(t.ctx.sessions.get(s.id)!.handoff!.fresh).toMatchObject({ state: 'failed' });
    });

    it('answering a question or permission while Claude writes the handoff is not carrying on', async () => {
      const s = make({}, { status: 'needs_input', turnEndedAt: clock - 60_000 });
      handoffFresh(t.ctx);
      noteTyped(s.tmux, clock - 20_000); // the answer (Conversation window's buttons, or keys in the Terminal window)
      hookAt(clock - 10_000, s.id, 'stop');
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      clock += 61_000;
      expect(await runner(term).check()).toBe(1);
      expect(term.submitted[0]).toBe('/clear');
    });

    it('drafting in the message box or clicking in the Terminal window is not carrying on (Up next-style wait only)', async () => {
      const s = make();
      noteTyped(s.tmux, clock - 2000, { auto: true }); // a draft ping, or a click: noted as auto
      const term = new FakeTerm();
      clearsInto(term, s.id, s.cwd, crypto.randomUUID());
      const f = runner(term);
      expect(await f.check()).toBe(0); // waits the quiet minute…
      clock += 61_000;
      expect(await f.check()).toBe(1); // …then clears
      expect(term.submitted[0]).toBe('/clear');
    });
  });

  it('typing in the Terminal window while CodeWorks waits for the new conversation stops it, saying what to do', async () => {
    const s = make();
    const term = new FakeTerm();
    // /clear goes in; while the new conversation is starting, the owner types in the pane.
    term.onSubmit = (text) => { if (text === '/clear') { term.noBox = true; noteTyped(s.tmux, clock); } };
    expect(await runner(term).check()).toBe(1);
    expect(term.submitted).toEqual(['/clear']);
    const why = t.ctx.sessions.get(s.id)!.handoff!.fresh!.why!;
    expect(t.ctx.sessions.get(s.id)!.handoff!.fresh!.state).toBe('failed');
    expect(why).toMatch(/you typed in the session while CodeWorks was clearing it, so the handoff wasn't sent/);
    expect(why).toContain(fromHandoffPrompt(s.file));
    expect(why).not.toMatch(/didn't show up/);
  });
});
