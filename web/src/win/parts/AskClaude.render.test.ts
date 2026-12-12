import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { CwEvent, SessionView } from '../../lib/types';
import type { AskClaudeAnswer, AskClaudeQuestion } from './askClaude';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/AskClaude.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
// The Conversation window's answer text and Copy button (tested with it): stand-ins that show what they were given.
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return {
    RichText: ({ text }: { text: string }) => h('div', { 'data-testid': 'rich-text' }, text),
    CopyButton: ({ text, title }: { text: string; title?: string }) => h('button', { 'data-copy': text, title }, 'Copy'),
  };
});
vi.mock('./MicButton', () => ({ default: () => null }));

const { ApiError } = await import('../../lib/api');
const { default: AskClaudeView } = await import('./AskClaude');
const { default: AskClaudeNote } = await import('./AskClaudeNote');
const { useAskClaude } = await import('./askClaude');
const { useApp } = await import('../../store/app');
const { useNav } = await import('../nav');
const { useWorkbook } = await import('../workbook');
type Sheet = import('../workbook').Sheet;
const sheet = (sessionId: string) => ({ sessionId, cwd: '/srv/www/test', layout: {} }) as unknown as Sheet;

const LIST = '/api/sessions/S1/ask-claude';
const SESSION = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
/** Today at h:m, so the window prints the time alone. */
const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
const q = (over: Partial<AskClaudeQuestion> = {}): AskClaudeQuestion => ({
  id: 'q1', text: 'What is 7 times 6?', askedAt: today(10, 42), status: 'open', round: 1, want: 'ask', roundAt: today(10, 42), answers: [], ...over,
});
const ans = (text: string, over: Partial<AskClaudeAnswer> = {}): AskClaudeAnswer => ({ text, at: today(10, 47), round: 1, question: 'What is 7 times 6?', helper: false, ...over });
const ev = (id: number, session_id: string, kind: string) => ({ id, ts: id, session_id, project: 'test', agent: 'main', kind, summary: '', payload: null }) as CwEvent;

let list: AskClaudeQuestion[] | null;
let connected: boolean;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const view = (over: Partial<SessionView> = {}) => render(wrap(createElement(AskClaudeView, { session: { ...SESSION, ...over } })));
const box = () => screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement;
const button = (name: string, within_: HTMLElement = document.body) => within(within_).getByRole('button', { name }) as HTMLButtonElement;
const cards = () => screen.queryAllByTestId('ask-claude-question');
const card = (qid: string) => cards().find((c) => c.dataset.qid === qid)!;
const gets = () => calls.filter((c) => c.path === LIST && c.body === undefined).length;
const SEEN = '/api/sessions/S1/ask-claude/seen';
/** What the window asked the server to do, apart from marking answers seen (tested on their own below). */
const posts = () => calls.filter((c) => c.body !== undefined && c.path !== SEEN);
const seens = () => calls.filter((c) => c.path === SEEN).map((c) => c.body);

beforeEach(() => {
  calls.length = 0; list = []; connected = true;
  handler = (p, o) => (p === LIST && !o.body ? { list, connected } : { question: {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ events: [] });
  // The window in front: the Sessions page open, showing its session's worksheet.
  useNav.setState({ route: { page: 'sessions' } });
  useWorkbook.setState({ sheets: [sheet('S1')], active: 'S1' });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Ask AI window', () => {
  it('a session CodeWorks didn\'t start says so, and its question box is off', async () => {
    list = null; connected = false;
    view();
    expect((await screen.findByTestId('ask-claude-unavailable')).textContent).toContain('Ask AI works in sessions CodeWorks started. This one was started outside CodeWorks: use Home › Bring into CodeWorks to ask it questions here.');
    expect(box().disabled).toBe(true);
    expect(button('Ask').disabled).toBe(true);
    expect(screen.queryByText('No questions yet.')).toBeNull();
    expect(screen.queryByTestId('ask-claude-stopped')).toBeNull();
    expect(screen.queryByTestId('ask-claude-offline')).toBeNull();
  });

  it('a session that isn\'t running: questions wait for it, and can still be asked', async () => {
    connected = false;
    view({ tmux: undefined, status: 'done' });
    expect((await screen.findByTestId('ask-claude-stopped')).textContent).toContain("This session isn't running. Questions wait here and go to Claude when it runs again.");
    expect(screen.getByText('No questions yet.')).toBeTruthy();
    expect(screen.queryByTestId('ask-claude-offline')).toBeNull();
    expect(screen.getByText(/^Questions only: Claude answers between its steps, even mid-task, and won't finish a turn with one open\. For a job, use the Conversation window\.$/)).toBeTruthy();
    fireEvent.change(box(), { target: { value: '  Where are the logs?  ' } });
    fireEvent.click(button('Ask'));
    await waitFor(() => expect(posts()).toEqual([{ path: LIST, body: { text: 'Where are the logs?' } }]));
  });

  it('Enter asks (Shift+Enter is a new line); the box empties and the list reloads; a refusal keeps the words and says why', async () => {
    handler = (p, o) => {
      if (p === LIST && !o.body) return { list, connected };
      if (p === LIST) {
        const text = (o.body as { text: string }).text;
        if (text.includes('again')) throw new ApiError(409, '20 questions are already waiting for Claude. Wait for some answers first.');
        list = [q({ text, askedAt: Date.now(), roundAt: Date.now() })];
        return { question: list[0] };
      }
      return {};
    };
    view();
    await screen.findByText('No questions yet.');
    expect(box().placeholder).toBe('Ask Claude a question… (Enter asks · Shift+Enter new line)');
    expect(button('Ask').disabled).toBe(true);
    fireEvent.change(box(), { target: { value: 'What is 7 times 6?' } });
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(posts()).toHaveLength(0);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(posts()).toEqual([{ path: LIST, body: { text: 'What is 7 times 6?' } }]);
    expect(card('q1').dataset.status).toBe('open');
    expect(within(card('q1')).getByText('Open')).toBeTruthy();
    expect(within(card('q1')).getByTestId('ask-claude-asked').textContent).toMatch(/^Asked \d{1,2}:\d\d [AP]M$/);
    expect(within(card('q1')).getByTestId('ask-claude-state').textContent).toBe("Waiting for Claude's next step");
    expect(box().value).toBe('');
    expect(screen.queryByText('No questions yet.')).toBeNull();

    fireEvent.change(box(), { target: { value: 'Ask again' } });
    fireEvent.click(button('Ask'));
    expect((await screen.findByTestId('ask-claude-error')).textContent).toBe('20 questions are already waiting for Claude. Wait for some answers first.');
    expect(box().value).toBe('Ask again');
  });

  it('each card shows its status, when it was asked and where it stands; an answer sits under its question', async () => {
    list = [
      q({ id: 'q1', askedAt: today(9, 0) }),
      q({ id: 'q2', askedAt: today(9, 5), handedAt: today(9, 6), remindedAt: today(9, 8) }),
      q({ id: 'q3', askedAt: today(9, 10), status: 'helper', handedAt: today(9, 11), helperAt: today(9, 12) }),
      q({ id: 'q4', text: 'Which folder?', askedAt: today(9, 15), status: 'answered', handedAt: today(9, 16), answers: [ans('/srv/www/test', { at: today(9, 17), helper: true, question: 'Which folder?' })] }),
    ];
    view();
    await waitFor(() => expect(cards()).toHaveLength(4));
    expect(cards().map((c) => c.dataset.qid)).toEqual(['q4', 'q3', 'q2', 'q1']); // newest asked first
    expect(cards().map((c) => c.dataset.status)).toEqual(['answered', 'helper', 'open', 'open']);
    expect(within(card('q1')).getByTestId('ask-claude-asked').textContent).toBe('Asked 9:00 AM');
    expect(within(card('q1')).getByTestId('ask-claude-state').textContent).toBe("Waiting for Claude's next step");
    expect(within(card('q2')).getByTestId('ask-claude-state').textContent).toBe('Handed to Claude at 9:06 AM');
    const helper = card('q3');
    expect(within(helper).getByText('Being looked into by a helper')).toBeTruthy();
    expect(within(helper).getByTestId('ask-claude-state').textContent).toBe('Being looked into by a helper since 9:12 AM');
    expect(within(helper).getByRole('progressbar')).toBeTruthy();
    for (const id of ['q1', 'q2', 'q3']) {
      expect(within(card(id)).queryByTestId('ask-claude-answer')).toBeNull();
      expect(within(card(id)).queryAllByRole('button')).toHaveLength(0);
    }
    const done = card('q4');
    expect(within(done).getByText('Answered')).toBeTruthy();
    expect(within(done).getByText('Which folder?')).toBeTruthy();
    expect(within(done).getByTestId('ask-claude-answer').textContent).toBe('/srv/www/test');
    expect(within(done).getByTestId('ask-claude-answered-at').textContent).toBe('Answered 9:17 AM · found by a helper');
    expect(button('Copy', done).getAttribute('data-copy')).toBe('/srv/www/test');
    expect(within(done).queryByTestId('ask-claude-state')).toBeNull();
    expect(within(done).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy', 'Accepted', 'Dig deeper', 'Edit & resubmit']);
    // The question came above its answer.
    expect(within(done).getByText('Which folder?').compareDocumentPosition(within(done).getByTestId('ask-claude-answer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Dig deeper sends the question back with the answer folded away; every button waits while the call runs', async () => {
    list = [q({ id: 'q4', status: 'answered', answers: [ans('42')] })];
    let finish!: () => void;
    handler = (p, o) => {
      if (p === LIST && !o.body) return { list, connected };
      if (p.endsWith('/deeper')) {
        return new Promise((res) => {
          finish = () => { list = [q({ id: 'q4', status: 'open', round: 2, want: 'deeper', roundAt: today(10, 50), answers: [ans('42')] })]; res({ question: list[0] }); };
        });
      }
      return {};
    };
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Dig deeper' }));
    await waitFor(() => expect(button('Accepted').disabled).toBe(true));
    expect(button('Dig deeper').disabled).toBe(true);
    expect(button('Edit & resubmit').disabled).toBe(true);
    expect(posts()).toEqual([{ path: '/api/sessions/S1/ask-claude/q4/deeper', body: {} }]);
    await act(async () => { finish(); });
    await waitFor(() => expect(card('q4').dataset.status).toBe('open'));
    expect(within(card('q4')).getByTestId('ask-claude-state').textContent).toBe("Waiting for Claude's next step · You asked for more detail at 10:50 AM");
    expect(within(card('q4')).queryByTestId('ask-claude-answer')).toBeNull();
    expect(within(card('q4')).queryByRole('button', { name: 'Accepted' })).toBeNull();
    fireEvent.click(button('Earlier answers (1)'));
    expect(within(card('q4')).getByTestId('ask-claude-earlier').textContent).toContain('Answer 1 · 10:47 AM');
  });

  it('Accepted closes the question into the accepted group (no buttons there); a refused call says why on its card', async () => {
    list = [q({ id: 'q1', status: 'answered', answers: [ans('42')] }), q({ id: 'q2', text: 'Why?', askedAt: today(10, 43), status: 'answered', answers: [ans('Because', { question: 'Why?' })] })];
    handler = (p, o) => {
      if (p === LIST && !o.body) return { list, connected };
      if (p === '/api/sessions/S1/ask-claude/q2/accept') throw new ApiError(409, 'That question has no answer to act on yet.');
      if (p === '/api/sessions/S1/ask-claude/q1/accept') { list = [{ ...list![0], status: 'accepted', acceptedAt: today(10, 55) }, list![1]]; return { question: list[0] }; }
      return {};
    };
    view();
    await waitFor(() => expect(cards()).toHaveLength(2));
    fireEvent.click(button('Accepted', card('q1')));
    await waitFor(() => expect(cards().map((c) => c.dataset.qid)).toEqual(['q2']));
    expect(posts()).toEqual([{ path: '/api/sessions/S1/ask-claude/q1/accept', body: {} }]);
    fireEvent.click(button('Show accepted (1)'));
    const closed = card('q1');
    expect(closed.dataset.status).toBe('accepted');
    expect(within(closed).getByTestId('ask-claude-answer').textContent).toBe('42');
    expect(within(closed).getByTestId('ask-claude-accepted-at').textContent).toBe('Accepted 10:55 AM');
    expect(within(closed).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy']);
    fireEvent.click(button('Hide accepted (1)'));
    expect(card('q1')).toBeUndefined();

    fireEvent.click(button('Accepted', card('q2')));
    await waitFor(() => expect(within(card('q2')).getByText('That question has no answer to act on yet.')).toBeTruthy());
    expect(card('q2').dataset.status).toBe('answered');
  });

  it('Edit & resubmit: the wording to change, Esc or Cancel keeps it, Enter sends the new wording; the old answer folds under it', async () => {
    const before = 'Which folder is this session working in? Answer with the path only.';
    const after = 'What is the last part of the path of the folder this session works in?';
    list = [q({ id: 'q2', text: before, status: 'answered', answers: [ans('/srv/www/test', { question: before })] })];
    handler = (p, o) => {
      if (p === LIST && !o.body) return { list, connected };
      if (p.endsWith('/resubmit')) {
        list = [q({ id: 'q2', text: (o.body as { text: string }).text, previousText: before, status: 'open', round: 2, want: 'reworded', roundAt: today(10, 50), answers: [ans('/srv/www/test', { question: before })] })];
        return { question: list[0] };
      }
      return {};
    };
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit & resubmit' }));
    const edit = () => screen.getByRole('textbox', { name: 'Reworded question' }) as HTMLTextAreaElement;
    expect(edit().value).toBe(before);
    expect(button('Resubmit').disabled).toBe(true); // the same wording: nothing to resubmit yet
    fireEvent.keyDown(edit(), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Reworded question' })).toBeNull();
    fireEvent.click(button('Edit & resubmit'));
    fireEvent.change(edit(), { target: { value: 'something else' } });
    fireEvent.click(button('Cancel'));
    expect(screen.queryByRole('textbox', { name: 'Reworded question' })).toBeNull();
    fireEvent.click(button('Edit & resubmit'));
    expect(edit().value).toBe(before); // starts again from the question as asked
    fireEvent.change(edit(), { target: { value: after } });
    fireEvent.keyDown(edit(), { key: 'Enter', shiftKey: true });
    expect(posts()).toHaveLength(0);
    fireEvent.keyDown(edit(), { key: 'Enter' });
    await waitFor(() => expect(card('q2').dataset.status).toBe('open'));
    expect(posts()).toEqual([{ path: '/api/sessions/S1/ask-claude/q2/resubmit', body: { text: after } }]);
    expect(screen.queryByRole('textbox', { name: 'Reworded question' })).toBeNull();
    expect(within(card('q2')).getByText(after)).toBeTruthy();
    expect(within(card('q2')).getByTestId('ask-claude-state').textContent).toBe("Waiting for Claude's next step · You reworded it at 10:50 AM");
    fireEvent.click(button('Earlier answers (1)'));
    const early = within(card('q2')).getByTestId('ask-claude-earlier');
    expect(early.textContent).toContain('Answer 1 · 10:47 AM');
    expect(early.textContent).toContain(`To your earlier wording: "${before}"`);
    expect(within(early).getByTestId('rich-text').textContent).toBe('/srv/www/test');
  });

  it('an open rewording closes when the question is acted on in another window', async () => {
    list = [q({ id: 'q2', status: 'answered', answers: [ans('42')] })];
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit & resubmit' }));
    expect(screen.getByRole('textbox', { name: 'Reworded question' })).toBeTruthy();
    list = [q({ id: 'q2', status: 'open', round: 2, want: 'deeper', roundAt: today(10, 50), answers: [ans('42')] })];
    await act(async () => { useApp.setState({ events: [ev(1, 'S1', 'ask_claude_deeper')] }); });
    await waitFor(() => expect(card('q2').dataset.status).toBe('open'));
    expect(screen.queryByRole('textbox', { name: 'Reworded question' })).toBeNull();
    // Answered again: the three buttons are back, not the old editor.
    list = [q({ id: 'q2', status: 'answered', round: 2, want: 'deeper', roundAt: today(10, 50), answers: [ans('42'), ans('42, because…', { round: 2, at: today(10, 52) })] })];
    await act(async () => { useApp.setState({ events: [ev(2, 'S1', 'ask_claude_answered')] }); });
    await waitFor(() => expect(card('q2').dataset.status).toBe('answered'));
    expect(screen.queryByRole('textbox', { name: 'Reworded question' })).toBeNull();
    expect(button('Edit & resubmit')).toBeTruthy();
  });

  it('earlier answers stay folded under the current one; the same wording isn\'t repeated', async () => {
    list = [q({ id: 'q2', text: 'Why 42?', status: 'answered', answers: [
      ans('Because.', { at: today(10, 48), question: 'Why 42?' }),
      ans('Fuller, from a helper', { at: today(10, 50), round: 2, question: 'Why 42?', helper: true }),
      ans('Because 6 × 7 = 42…', { at: today(10, 52), round: 3, question: 'Why 42?' }),
    ] })];
    view();
    await waitFor(() => expect(within(card('q2')).getByTestId('ask-claude-answer').textContent).toBe('Because 6 × 7 = 42…'));
    expect(within(card('q2')).queryByTestId('ask-claude-earlier')).toBeNull();
    const toggle = button('Earlier answers (2)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const early = within(card('q2')).getAllByTestId('ask-claude-earlier');
    expect(early.map((e) => e.textContent)).toEqual(['Answer 1 · 10:48 AMBecause.', 'Answer 2 · 10:50 AM · found by a helperFuller, from a helper']);
    fireEvent.click(toggle);
    expect(within(card('q2')).queryByTestId('ask-claude-earlier')).toBeNull();
  });

  it('a running session the bridge hasn\'t called from is flagged once it has stayed quiet a while (a new one checks in within 15 s)', async () => {
    connected = false;
    let shift = 0;
    const realNow = Date.now.bind(Date);
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
    try {
      view();
      await screen.findByText('No questions yet.');
      expect(screen.queryByTestId('ask-claude-offline')).toBeNull();
      shift = 16_000; // the next reload (the 20 s poll, or an Ask AI event) still says so
      await act(async () => { useApp.setState({ events: [ev(1, 'S1', 'ask_claude_added')] }); });
      expect((await screen.findByTestId('ask-claude-offline')).textContent).toContain("Claude hasn't checked in with CodeWorks in the last minute, so new questions may wait until it does.");
      expect(box().disabled).toBe(false);
      connected = true;
      await act(async () => { useApp.setState({ events: [ev(1, 'S1', 'ask_claude_added'), ev(2, 'S1', 'ask_claude_handed')] }); });
      await waitFor(() => expect(screen.queryByTestId('ask-claude-offline')).toBeNull());
      // Quiet again: the wait starts over.
      connected = false;
      await act(async () => { useApp.setState({ events: [ev(3, 'S1', 'ask_claude_answered')] }); });
      await waitFor(() => expect(gets()).toBe(4));
      expect(screen.queryByTestId('ask-claude-offline')).toBeNull();
    } finally { spy.mockRestore(); }
  });

  it('reloads on this session\'s Ask AI events only', async () => {
    view();
    await waitFor(() => expect(gets()).toBe(1));
    await act(async () => { useApp.setState({ events: [ev(1, 'S2', 'ask_claude_answered'), ev(2, 'S1', 'post_tool_use'), ev(3, 'S1', 'prompt')] }); });
    await new Promise((r) => setTimeout(r, 30));
    expect(gets()).toBe(1);
    await act(async () => { useApp.setState({ events: [...useApp.getState().events, ev(4, 'S1', 'ask_claude_answered')] }); });
    await waitFor(() => expect(gets()).toBe(2));
  });

  it('the answers it shows are marked seen for Home\'s Needs you, once each; open and accepted ones never; nothing is accepted', async () => {
    list = [
      q({ id: 'q1', status: 'answered', answers: [ans('42')] }),
      q({ id: 'q2', status: 'answered', answers: [ans('Old')], seenAt: today(10, 50) }),
      q({ id: 'q3', status: 'open' }),
      q({ id: 'q4', status: 'accepted', answers: [ans('Yes')], acceptedAt: today(10, 48) }),
    ];
    // Each load a fresh copy, as a real reply parsed from JSON is.
    handler = (p, o) => (p === LIST && !o.body ? { list: structuredClone(list), connected } : { marked: 1 });
    const changed = vi.fn();
    window.addEventListener('cw-waiting', changed);
    try {
      view();
      await waitFor(() => expect(seens()).toEqual([{ ids: ['q1'] }]));
      await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      expect(posts()).toEqual([]);
      // Reloaded (an event): not marked again. A newer answer to q2 (Dig deeper answered): marked.
      await act(async () => { useApp.setState({ events: [ev(5, 'S1', 'ask_claude_answered')] }); });
      await waitFor(() => expect(gets()).toBe(2));
      await new Promise((r) => setTimeout(r, 30));
      expect(seens()).toHaveLength(1);
      list = [q({ id: 'q2', status: 'answered', answers: [ans('Old'), ans('Newer', { at: today(10, 55), round: 2 })], seenAt: today(10, 50) })];
      await act(async () => { useApp.setState({ events: [ev(6, 'S1', 'ask_claude_answered')] }); });
      await waitFor(() => expect(seens()).toEqual([{ ids: ['q1'] }, { ids: ['q2'] }]));
    } finally { window.removeEventListener('cw-waiting', changed); }
  });

  it('while the page is hidden nothing is marked; when it comes back in front, it is', async () => {
    list = [q({ id: 'q1', status: 'answered', answers: [ans('42')] })];
    let state: DocumentVisibilityState = 'hidden';
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    try {
      view();
      await waitFor(() => expect(gets()).toBe(1));
      await new Promise((r) => setTimeout(r, 30));
      expect(seens()).toEqual([]);
      state = 'visible';
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await waitFor(() => expect(seens()).toEqual([{ ids: ['q1'] }]));
    } finally { spy.mockRestore(); }
  });

  it('nothing is marked while the Sessions page is hidden behind Home; when the owner opens it, it is', async () => {
    list = [q({ id: 'q1', status: 'answered', answers: [ans('42')] })];
    useNav.setState({ route: { page: 'home' } });
    // As Shell.tsx keeps it: mounted, hidden, while Home is in front.
    render(wrap(createElement('div', { 'data-testid': 'sessions-page', style: { display: 'none' } }, createElement(AskClaudeView, { session: SESSION }))));
    await waitFor(() => expect(gets()).toBe(1));
    await act(async () => { useApp.setState({ events: [ev(7, 'S1', 'ask_claude_answered')] }); });
    await waitFor(() => expect(gets()).toBe(2));
    await new Promise((r) => setTimeout(r, 30));
    expect(seens()).toEqual([]);
    await act(async () => {
      screen.getByTestId('sessions-page').style.display = 'block';
      useNav.setState({ route: { page: 'sessions' } });
    });
    await waitFor(() => expect(seens()).toEqual([{ ids: ['q1'] }]));
  });

  it('nothing is marked while another worksheet is the one showing', async () => {
    list = [q({ id: 'q1', status: 'answered', answers: [ans('42')] })];
    useWorkbook.setState({ sheets: [sheet('S2'), sheet('S1')], active: 'S2' });
    view();
    await waitFor(() => expect(gets()).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(seens()).toEqual([]);
    await act(async () => { useWorkbook.setState({ active: 'S1' }); });
    await waitFor(() => expect(seens()).toEqual([{ ids: ['q1'] }]));
  });

  it('nothing is marked while the window itself is hidden; once it shows (it comes into view), it is', async () => {
    list = [q({ id: 'q1', status: 'answered', answers: [ans('42')] })];
    let seeIt: ((es: Array<{ isIntersecting: boolean }>) => void) | undefined;
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof seeIt) { seeIt = cb; } observe() {} unobserve() {} disconnect() {} });
    render(wrap(createElement('div', { 'data-testid': 'win-body', hidden: true }, createElement(AskClaudeView, { session: SESSION }))));
    await waitFor(() => expect(gets()).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(seens()).toEqual([]);
    expect(seeIt).toBeDefined();
    await act(async () => { screen.getByTestId('win-body').hidden = false; seeIt!([{ isIntersecting: true }]); });
    await waitFor(() => expect(seens()).toEqual([{ ids: ['q1'] }]));
  });
});

describe.skipIf(!reactDevBuild)('useAskClaude', () => {
  it('the window polls every 20 s; the Conversation window\'s copy (poll: false) only follows the events', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const win = renderHook(() => useAskClaude('S1'));
      const conv = renderHook(() => useAskClaude('S1', { poll: false }));
      await act(async () => { await Promise.resolve(); });
      expect(gets()).toBe(2);
      await act(async () => { vi.advanceTimersByTime(20_000); });
      expect(gets()).toBe(3);
      await act(async () => { vi.advanceTimersByTime(40_000); });
      expect(gets()).toBe(5);
      win.unmount();
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(gets()).toBe(5);
      expect(conv.result.current.data).toEqual({ list: [], connected: true });
      conv.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('a reply that comes back after a newer one was asked for is dropped', async () => {
    const replies: Array<(v: unknown) => void> = [];
    handler = (p, o) => (p === LIST && !o.body ? new Promise((res) => replies.push(res)) : {});
    const h = renderHook(() => useAskClaude('S1', { poll: false }));
    await act(async () => { void h.result.current.reload(); });
    expect(replies).toHaveLength(2);
    await act(async () => { replies[1]({ list: [q({ id: 'q2' })], connected: true }); });
    await act(async () => { replies[0]({ list: [q({ id: 'q1' })], connected: true }); });
    expect(h.result.current.data?.list?.map((x) => x.id)).toEqual(['q2']);
  });

  it('after /clear (a new session id) the previous id\'s list is never shown under the new one', async () => {
    list = [q()];
    const h = renderHook(({ id }) => useAskClaude(id, { poll: false }), { initialProps: { id: 'S1' } });
    await waitFor(() => expect(h.result.current.data?.list).toHaveLength(1));
    handler = () => new Promise(() => undefined);
    h.rerender({ id: 'S2' });
    expect(h.result.current.data).toBeNull();
    expect(calls.at(-1)?.path).toBe('/api/sessions/S2/ask-claude');
  });

  it('a failed load is reported, and an earlier list stays', async () => {
    list = [q()];
    const h = renderHook(() => useAskClaude('S1', { poll: false }));
    await waitFor(() => expect(h.result.current.data?.list).toHaveLength(1));
    handler = () => { throw new ApiError(404, 'Unknown session'); };
    await act(async () => { await h.result.current.reload(); });
    expect(h.result.current.error).toBe('Unknown session');
    expect(h.result.current.data?.list).toHaveLength(1);
  });
});

describe.skipIf(!reactDevBuild)('Ask Claude in the Conversation window', () => {
  it('the note names the question (cut to 80 characters), who found the answer, and when', () => {
    const long = `Why does ${'the build '.repeat(12)}fail?`;
    render(wrap(createElement('div', null,
      createElement(AskClaudeNote, { note: { key: 'q3:1', ts: today(10, 47), qid: 'q3', question: 'What is 7 times 6?', helper: false } }),
      createElement(AskClaudeNote, { note: { key: 'q4:1', ts: today(11, 5), qid: 'q4', question: long, helper: true } }))));
    const [mine, helper] = screen.getAllByTestId('ask-claude-note');
    expect(mine.textContent).toBe('Ask AI · Claude answered q3: "What is 7 times 6?". The answer is in the Ask AI window.10:47 AM');
    expect(helper.textContent).toContain(`Ask AI · A helper found the answer to q4: "${long.slice(0, 79)}…". The answer is in the Ask AI window.`);
    expect(helper.textContent!.endsWith('11:05 AM')).toBe(true);
  });

  it('shows a note between the messages where each answer came in (not ones from before this conversation)', async () => {
    const { ConversationView } = await vi.importActual<typeof import('../views')>('../views');
    const msg = (role: 'user' | 'assistant', text: string, ts: number) => ({ role, text, ts, tools: [] });
    list = [
      q({ id: 'q1', status: 'answered', answers: [ans('42', { at: today(10, 47) })] }),
      q({ id: 'q0', text: 'An old one', status: 'accepted', answers: [ans('x', { at: today(8, 0), question: 'An old one' })] }),
    ];
    handler = (p, o) => {
      if (p === LIST && !o.body) return { list, connected };
      if (p === '/api/history/S1?notices=1') return { messages: [msg('user', 'Make six files', today(10, 40)), msg('assistant', 'Working on it', today(10, 41)), msg('assistant', 'DONE', today(10, 50))] };
      return {};
    };
    render(wrap(createElement(ConversationView, { session: { ...SESSION, tmux: undefined } })));
    const note = await screen.findByTestId('ask-claude-note');
    expect(screen.getAllByTestId('ask-claude-note')).toHaveLength(1);
    expect(note.textContent).toContain('Claude answered q1: "What is 7 times 6?"');
    expect(screen.getByText('Working on it').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(screen.getByText('DONE')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The Conversation window doesn't poll: one load, then only Ask AI events.
    expect(gets()).toBe(1);
  });
});
