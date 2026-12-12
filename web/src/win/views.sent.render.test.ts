import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../lib/types';

// Sent messages stay visible until Claude reads them: the Conversation window with its
// message box, a transcript that changes the way it does live, and the Ask AI list.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.sent.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, o: { body?: unknown } = {}) => { calls.push({ path: p, ...o }); return handler(p); }) };
});
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const { ConversationView } = await import('./views');
const { useApp } = await import('../store/app');

type M = { role: 'user' | 'assistant'; text: string; ts: number; tools: Array<{ name: string; summary: string }> };
const user = (text: string, ts = Date.now()): M => ({ role: 'user', text, ts, tools: [] });
const said = (text: string, ts = Date.now()): M => ({ role: 'assistant', text, ts, tools: [] });
let messages: M[] = [];
/** null: CodeWorks didn't start the session, so it has no Ask AI list. */
let askList: Array<{ id: string; text: string; askedAt: number; status: string; answers: unknown[] }> | null = [];
let inputReply: unknown = { ok: true };
let eventId = 0;
// A fresh session id per test: the sent list is kept per session for the life of the page.
let k = 0;
let session: SessionView;
const base = { tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' };

const view = (s: SessionView) => createElement(FluentProvider, { theme: webLightTheme }, createElement(ConversationView, { session: s }));
const show = () => render(view(session));
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const send = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(box().value).toBe(''));
};
/** The transcript changes and an event for the session comes in, as live. */
const arrive = (more: M[]) => { messages = [...messages, ...more]; act(() => { useApp.setState({ events: [{ id: ++eventId, session_id: session.id, kind: 'tool', ts: Date.now() }] as never }); }); };

beforeEach(() => {
  messages = [];
  askList = [];
  inputReply = { ok: true };
  calls.length = 0;
  session = { ...base, id: `SV${++k}` } as unknown as SessionView;
  handler = (p) => {
    if (p.startsWith('/api/history/')) return { messages };
    if (p.endsWith('/ask-claude')) return { list: askList, connected: true };
    if (p.endsWith('/input')) return inputReply;
    return {};
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], sessions: [], events: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Conversation window: sent messages stay visible until Claude reads them', { timeout: 20_000 }, () => {
  it('after Send the message shows at once as a faint waiting bubble, then as a normal message once Claude takes it in', async () => {
    messages = [user('Earlier', Date.now() - 60_000), said('Hi')];
    show();
    await screen.findByText('Hi');
    await send('Run the tests');
    const waiting = await screen.findByTestId('sent-waiting');
    expect(waiting.textContent).toContain('Run the tests');
    expect(screen.getByTestId('sent-waiting-line').textContent).toMatch(/^Sent \d{1,2}:\d{2} [AP]M · waiting for Claude to read it$/);
    // It went to Claude as typed.
    expect(calls.find((c) => c.path.endsWith('/input'))?.body).toEqual({ text: 'Run the tests', submit: true });
    arrive([user('Run the tests')]);
    await waitFor(() => expect(screen.queryByTestId('sent-waiting')).toBeNull(), { timeout: 5000 });
    expect(screen.getAllByText('Run the tests')).toHaveLength(1);
  });

  it('while Claude works, the line says what it is busy with and for how long', async () => {
    session = { ...session, status: 'working', activity: 'Running: npm test', lastEventAt: Date.now() - 3 * 60_000 - 5000 } as SessionView;
    show();
    await send('Also check the log');
    expect((await screen.findByTestId('sent-waiting-line')).textContent).toMatch(/waiting for Claude to read it; it's busy with Running: npm test, 3 min$/);
  });

  // e2e v2-question, 2026-10-16: while Claude worked on a message, the row under it said "Prompt: <the same message>",
  // so the message showed twice (once as his bubble, once in that row).
  it('while Claude works on a message, the row under it says what Claude is doing, never the message again', async () => {
    const msg = 'Then reply with the words "line 1" to "line 60"';
    session = { ...session, status: 'working', since: Date.now() - 40_000, activity: `Prompt: ${msg}` } as SessionView;
    messages = [user(msg)];
    show();
    await screen.findByTitle('Copy what you wrote'); // his message from the transcript is shown
    expect(screen.getAllByText(msg, { exact: false })).toHaveLength(1);
    expect(screen.getByTestId('working-row').textContent).toMatch(/^Working 4\d s$/);
    expect(screen.queryByText(/Prompt:/)).toBeNull();
    // Sent from here and still waiting to be read: the waiting bubble is the one place it shows.
    cleanup();
    messages = [];
    show();
    await send(msg);
    await screen.findByTestId('sent-waiting');
    expect(screen.getAllByText(msg, { exact: false })).toHaveLength(1);
    // A real step still shows as it is.
    cleanup();
    session = { ...session, activity: 'Running: npm test' } as SessionView;
    show();
    expect((await screen.findByTestId('working-row')).textContent).toBe('Running: npm test');
  });

  it('the same words already in the conversation from before don\'t count as read', async () => {
    messages = [user('yes', Date.now() - 1000), said('Shall I go on?')];
    show();
    await screen.findByText('Shall I go on?');
    await send('yes');
    expect(await screen.findByTestId('sent-waiting')).toBeTruthy();
    arrive([said('Thinking about it')]);
    await screen.findByText('Thinking about it', {}, { timeout: 5000 });
    expect(screen.getByTestId('sent-waiting')).toBeTruthy();
    arrive([user('yes')]);
    await waitFor(() => expect(screen.queryByTestId('sent-waiting')).toBeNull(), { timeout: 5000 });
  });

  it('it stays through a reload until Claude reads it, and ✕ stops showing it', async () => {
    show();
    await send('Keep this');
    await screen.findByTestId('sent-waiting');
    cleanup();
    show();
    expect(await screen.findByTestId('sent-waiting')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sent-remove'));
    expect(screen.queryByTestId('sent-waiting')).toBeNull();
    cleanup();
    show();
    await screen.findByText(/No messages yet/);
    expect(screen.queryByTestId('sent-waiting')).toBeNull();
  });

  it('commands, shell lines and a message that didn\'t send make no waiting bubble', async () => {
    show();
    await send('/compact');
    await send('!ls');
    inputReply = { ok: true, sent: false, warning: "Your message is in Claude's input line but didn't send" };
    await send('stuck');
    await screen.findByText(/didn't send/);
    expect(screen.queryByTestId('sent-waiting')).toBeNull();
  });

  it('a question gets Track in Ask AI: one click puts it on the list, and the message keeps saying so once read', async () => {
    handler = ((h) => (p: string) => {
      if (p.endsWith('/ask-claude') && calls.at(-1)?.path === p && calls.at(-1)?.body) {
        const q = { id: 'q4', text: (calls.at(-1)!.body as { text: string }).text, askedAt: Date.now(), status: 'open', answers: [] };
        askList = [q];
        return { question: q };
      }
      return h(p);
    })(handler);
    show();
    await send('@agent-Explore Did the build pass?');
    const track = await screen.findByTestId('sent-track');
    expect(track.textContent).toBe('Track in Ask AI');
    fireEvent.click(track);
    await waitFor(() => expect(screen.getByTestId('sent-tracked').textContent).toBe('In Ask AI as q4'));
    // The question went on the list in the owner's words, through Ask Claude's own add call.
    expect(calls.find((c) => c.path === `/api/sessions/${session.id}/ask-claude` && c.body)?.body).toEqual({ text: 'Did the build pass?' });
    arrive([user('@agent-Explore Did the build pass?')]);
    await waitFor(() => expect(screen.queryByTestId('sent-waiting')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('sent-tracked').textContent).toBe('In Ask AI as q4');
  });

  it('a question read at once still offers Track in Ask AI on its normal bubble', async () => {
    show();
    await send('Where is the config?');
    await screen.findByTestId('sent-waiting');
    arrive([user('Where is the config?')]);
    await waitFor(() => expect(screen.queryByTestId('sent-waiting')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('sent-track')).toBeTruthy();
  });

  it('no Track button for a statement, or for a session that has no Ask AI list', async () => {
    show();
    await send('Do the thing.');
    await screen.findByTestId('sent-waiting');
    expect(screen.queryByTestId('sent-track')).toBeNull();
    cleanup();
    askList = null;
    session = { ...base, id: `SV${++k}` } as unknown as SessionView;
    show();
    await screen.findByText(/No messages yet/);
    await send('Is it done?');
    await screen.findByTestId('sent-waiting');
    expect(screen.queryByTestId('sent-track')).toBeNull();
  });
});
