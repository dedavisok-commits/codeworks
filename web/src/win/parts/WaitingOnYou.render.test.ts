import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { CwEvent, SessionView } from '../../lib/types';
import type { WonPlanRow, WonState, WonTask } from './waitingOnYou';

// The Waiting On You window, against a stand-in server.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/WaitingOnYou.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
// The Conversation window's Copy button (tested with it): a stand-in that shows what it would copy.
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { CopyButton: ({ text, title }: { text: string; title?: string }) => h('button', { 'data-copy': text, title }, 'Copy') };
});

const { ApiError } = await import('../../lib/api');
const { default: WaitingOnYouView } = await import('./WaitingOnYou');
const { WON_POLL_MS, useWonFocus } = await import('./waitingOnYou');
const { useApp } = await import('../../store/app');

const PROJECT = '/srv/www/test';
const LIST = `/api/waiting-on-you?project=${encodeURIComponent(PROJECT)}`;
const HASH = `${LIST}&hashOnly=1`;
const SESSION = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: PROJECT, status: 'working', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const MIN = 60_000;
const T = (o: Partial<WonTask> = {}): WonTask => ({
  id: 'w1', title: 'Sign in to the Play Console', details: '', urls: [], steps: [], addedBy: { sessionId: 'S1', tmux: 'cw-test-1' },
  addedAt: Date.now() - 5 * MIN, updatedAt: Date.now() - 5 * MIN, status: 'open', thread: [], ...o,
});
const SIGN_IN = T({
  details: 'Google wants you to sign in yourself (see https://play.google.com/console). Never click javascript:alert(1).\n```bash\nadb devices\n```\nThen tell me.',
  urls: [{ url: 'https://play.google.com/console', label: 'Play Console' }, { url: 'https://support.google.com/x' }, { url: 'javascript:alert(1)', label: 'Bad one' }],
  steps: ['Open the Play Console.', 'Sign in as tester7.'],
});
const BUY = T({ id: 'w2', title: 'Buy the test phone charger', addedAt: Date.now() - 2 * MIN, addedBy: { sessionId: 'S2', tmux: 'cw-test-2' } });
const OLD = T({ id: 'w0', title: 'Pick a name for the app', status: 'done', doneAt: Date.now() - 60 * MIN, doneBy: 'owner' });
const PLAN: WonPlanRow = {
  id: 'plan:0123456789abcdef', source: 'plan', text: 'Try the tablet keyboard and say if it works', file: `${PROJECT}/PLAN.md`, n: 1,
  claude: { when: '', how: '', who: 'the owner', eta: '' }, thread: [],
};
/** What the server says after a button (services/waitingOnYou.ts act and lib/waitingOnYouText.ts sentNote). */
const LEAD: Record<string, string> = { done: 'Marked done.', explain: 'Asked for a fuller explanation.', ask: 'Question sent.' };
const serverReply = (action: string, id: string, state: 'live' | 'quiet' | 'ended' = 'live', label = 'cw-test-1') => {
  if (action === 'reopen') return { task: disk.tasks.find((x) => x.id === id), note: 'Reopened. Nothing was sent to Claude.' };
  const where = state === 'live' ? `Sent to Claude in ${label}; it arrives at Claude's next step.`
    : state === 'quiet' ? `Saved for Claude in ${label}. CodeWorks hasn't heard from Claude there in the last minute, so it arrives once Claude checks in again.`
      : `That session (${label}) isn't running: it gets this when it runs again.`;
  const task = disk.tasks.find((x) => x.id === id);
  return { ...(task ? { task } : { plan: { id, thread: [] } }), sentTo: { sessionId: 'S1', label, state }, note: `${LEAD[action]} ${where}` };
};

let disk: WonState;
let reply: (action: string, id: string, body: Record<string, unknown>) => unknown;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const view = (over: Partial<SessionView> = {}) => render(wrap(createElement(WaitingOnYouView, { session: { ...SESSION, ...over }, project: PROJECT })));
const row = (id: string) => screen.getAllByTestId('won-row').find((r) => r.dataset.id === id)!;
const ids = () => screen.queryAllByTestId('won-row').map((r) => r.dataset.id);
const toggle = (id: string) => within(row(id)).getByTestId('won-toggle');
const button = (name: string | RegExp, inside: HTMLElement) => within(inside).getByRole('button', { name }) as HTMLButtonElement;
const posts = () => calls.filter((c) => c.body !== undefined);

beforeEach(() => {
  calls.length = 0;
  disk = { project: PROJECT, tasks: [SIGN_IN, BUY, OLD], plan: [PLAN], wants: {}, hash: 'h1' };
  reply = (action, id) => serverReply(action, id);
  handler = (p, o) => {
    if (p === LIST) return structuredClone(disk);
    if (p === HASH) return { hash: disk.hash };
    const m = /^\/api\/waiting-on-you\/([^/]+)\/(done|reopen|explain|ask|handle|refuse)$/.exec(p);
    if (m && o.body) return reply(m[2], decodeURIComponent(m[1]), o.body as Record<string, unknown>);
    return {};
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [SESSION, { ...SESSION, id: 'S2', tmux: 'cw-test-2', name: 'Charger hunt' }], events: [] });
  localStorage.clear();
  useWonFocus.setState({ req: null });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); cleanup(); });

describe.skipIf(!reactDevBuild)('Waiting On You window', () => {
  it('one line per task, folded shut; the arrow opens it, and it stays open after a reload', async () => {
    const v = view();
    await waitFor(() => expect(ids()).toEqual(['w1', 'w2', PLAN.id]));
    expect(screen.getByTestId('won-count').textContent).toBe('2 tasks waiting on you · 1 from the plan and checklists');
    expect(within(row('w1')).getByTestId('won-title').textContent).toBe('Sign in to the Play Console');
    expect(within(row('w1')).getByTestId('won-note').textContent).toBe('added by test-1 · 5 min ago');
    expect(within(row('w2')).getByTestId('won-note').textContent).toBe('added by Charger hunt · 2 min ago');
    for (const id of ['w1', 'w2', PLAN.id]) {
      expect(toggle(id).getAttribute('aria-expanded')).toBe('false');
      expect(within(row(id)).queryByTestId('won-details')).toBeNull();
    }
    fireEvent.click(toggle('w1'));
    expect(toggle('w1').getAttribute('aria-expanded')).toBe('true');
    const d = within(row('w1')).getByTestId('won-details');
    expect(within(d).getByTestId('won-steps').textContent).toBe('StepsOpen the Play Console.Sign in as tester7.');
    expect(within(d).getByRole('button', { name: 'Done' })).toBeTruthy();
    v.unmount();
    view();
    await waitFor(() => expect(within(row('w1')).getByTestId('won-details')).toBeTruthy());
    expect(within(row('w2')).queryByTestId('won-details')).toBeNull();
    fireEvent.click(toggle('w1'));
    expect(within(row('w1')).queryByTestId('won-details')).toBeNull();
  });

  it('links open in a new tab, and only http and https addresses are links', async () => {
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(toggle('w1'));
    const d = within(row('w1')).getByTestId('won-details');
    const links = within(d).getAllByTestId('won-link') as HTMLAnchorElement[];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['https://play.google.com/console', 'https://play.google.com/console'],
      ['Play Console', 'https://play.google.com/console'],
      ['https://support.google.com/x', 'https://support.google.com/x'],
    ]);
    for (const a of links) { expect(a.target).toBe('_blank'); expect(a.rel).toBe('noopener noreferrer'); }
    expect(d.querySelector('a[href^="javascript"]')).toBeNull();
    expect(d.textContent).toContain('Never click javascript:alert(1).');
    expect(within(d).getByTestId('won-links').textContent).toContain('Bad one (not a web address, so not a link)');
  });

  it('a code block shows as code with its own Copy button', async () => {
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(toggle('w1'));
    const code = within(row('w1')).getByTestId('won-code');
    expect(code.querySelector('pre')!.textContent).toBe('adb devices');
    expect(within(code).getByRole('button', { name: 'Copy' }).getAttribute('data-copy')).toBe('adb devices');
  });

  it('Done, Explain more and Ask send to the right route with this window\'s session, and say what happened', async () => {
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(toggle('w1'));
    const d = () => within(row('w1')).getByTestId('won-details');
    fireEvent.click(button('Explain more', d()));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ path: '/api/waiting-on-you/w1/explain', body: { project: PROJECT, session: 'S1' } });
    expect((await within(d()).findByTestId('won-sent')).textContent).toBe("Asked for a fuller explanation. Sent to Claude in cw-test-1; it arrives at Claude's next step.");

    fireEvent.click(button('Ask…', d()));
    const box = within(d()).getByRole('textbox', { name: 'Your question or details' });
    fireEvent.change(box, { target: { value: '  Which Google account?  ' } });
    fireEvent.click(button('Send', d()));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]).toEqual({ path: '/api/waiting-on-you/w1/ask', body: { project: PROJECT, session: 'S1', text: 'Which Google account?' } });
    await waitFor(() => expect(within(d()).queryByTestId('won-ask')).toBeNull());
    expect(within(d()).getByTestId('won-sent').textContent).toBe("Question sent. Sent to Claude in cw-test-1; it arrives at Claude's next step.");

    disk = { ...disk, tasks: [{ ...SIGN_IN, status: 'done', doneAt: Date.now(), doneBy: 'owner' }, BUY, OLD] };
    fireEvent.click(button('Done', d()));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]).toEqual({ path: '/api/waiting-on-you/w1/done', body: { project: PROJECT, session: 'S1' } });
    // It moved to the Done group (folded shut), and the top says so.
    await waitFor(() => expect(ids()).toEqual(['w2', PLAN.id]));
    expect(screen.getByTestId('won-top-sent').textContent).toBe(`"Sign in to the Play Console" moved to Done. Marked done. Sent to Claude in cw-test-1; it arrives at Claude's next step.`);
    expect(screen.getByTestId('won-done-toggle').textContent).toBe('Done (2)');
  });

  it("Ask's box: Send is greyed out while empty, Ctrl+Enter sends, Esc and Cancel close it unsent", async () => {
    view();
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w2'));
    const d = within(row('w2')).getByTestId('won-details');
    const ask = button('Ask…', d);
    fireEvent.click(ask);
    expect(ask.getAttribute('aria-expanded')).toBe('true');
    expect(button('Send', d).disabled).toBe(true);
    const box = () => within(d).getByRole('textbox', { name: 'Your question or details' });
    fireEvent.change(box(), { target: { value: 'Any brand?' } });
    expect(button('Send', d).disabled).toBe(false);
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(within(d).queryByTestId('won-ask')).toBeNull();
    fireEvent.click(ask);
    fireEvent.change(box(), { target: { value: 'Any brand?' } });
    fireEvent.click(button('Cancel', d));
    expect(within(d).queryByTestId('won-ask')).toBeNull();
    expect(posts()).toHaveLength(0);
    fireEvent.click(ask);
    fireEvent.change(box(), { target: { value: 'USB-C, 25 W?' } });
    fireEvent.keyDown(box(), { key: 'Enter' }); // Enter alone makes a new line
    expect(posts()).toHaveLength(0);
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/w2/ask', body: { project: PROJECT, session: 'S1', text: 'USB-C, 25 W?' } }]));
  });

  it('a refused button says why, under the buttons, and the box keeps the text', async () => {
    reply = () => { throw new ApiError(400, 'A question needs 1 to 4,000 characters.'); };
    view();
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w2'));
    const d = within(row('w2')).getByTestId('won-details');
    fireEvent.click(button('Ask…', d));
    fireEvent.change(within(d).getByRole('textbox', { name: 'Your question or details' }), { target: { value: 'Hm' } });
    fireEvent.click(button('Send', d));
    expect((await within(d).findByTestId('won-sent')).textContent).toBe("That didn't work: A question needs 1 to 4,000 characters.");
    expect((within(d).getByRole('textbox', { name: 'Your question or details' }) as HTMLTextAreaElement).value).toBe('Hm');
  });

  it("a session that isn't running: it says so, and what is sent waits for it", async () => {
    reply = (action, id) => serverReply(action, id, 'ended');
    view({ status: 'done' });
    expect((await screen.findByTestId('won-stopped')).textContent).toContain("This session isn't running.");
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w2'));
    const d = within(row('w2')).getByTestId('won-details');
    fireEvent.click(button('Explain more', d));
    expect((await within(d).findByTestId('won-sent')).textContent).toBe("Asked for a fuller explanation. That session (cw-test-1) isn't running: it gets this when it runs again.");
  });

  it("the server's own words for what happened win", async () => {
    reply = (action, id) => serverReply(action, id, 'quiet');
    view();
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w2'));
    const d = within(row('w2')).getByTestId('won-details');
    fireEvent.click(button('Explain more', d));
    expect((await within(d).findByTestId('won-sent')).textContent).toBe("Asked for a fuller explanation. Saved for Claude in cw-test-1. CodeWorks hasn't heard from Claude there in the last minute, so it arrives once Claude checks in again.");
  });

  it('the badges: asked for more (Explain more greyed out, saying so), question sent, and Claude answered until opened', async () => {
    const at = Date.now() - MIN;
    disk = {
      ...disk,
      tasks: [
        { ...SIGN_IN, want: { kind: 'explain', sessionId: 'S1', at } },
        { ...BUY, want: { kind: 'ask', text: 'Any brand?', sessionId: 'S1', at } },
        T({ id: 'w5', title: 'Approve the release', addedAt: at, thread: [{ from: 'owner', kind: 'ask', text: 'Which one?', at: at - 1000 }, { from: 'claude', kind: 'answer', text: 'The 2.1 build: https://example.com/r', at }] }),
      ],
    };
    view();
    await waitFor(() => expect(ids()).toEqual(['w1', 'w2', 'w5', PLAN.id]));
    expect(within(row('w1')).getByTestId('won-badge').textContent).toBe('Asked for more · waiting for Claude');
    expect(within(row('w2')).getByTestId('won-badge').textContent).toBe('Question sent · waiting for Claude');
    expect(within(row('w5')).getByTestId('won-badge').textContent).toBe('Claude answered');
    fireEvent.click(toggle('w1'));
    const d = within(row('w1')).getByTestId('won-details');
    expect(button('Explain more', d).disabled).toBe(true);
    expect(within(d).getByTestId('won-held').textContent).toBe('Already asked for more: waiting for Claude to pick it up. Explain more and Ask… open again once it has.');
    fireEvent.click(toggle('w5'));
    const thread = within(row('w5')).getByTestId('won-thread');
    expect(within(thread).getAllByTestId('won-entry').map((e) => e.dataset.from)).toEqual(['owner', 'claude']);
    expect(thread.textContent).toContain('«Which one?»');
    expect((within(thread).getByTestId('won-link') as HTMLAnchorElement).href).toBe('https://example.com/r');
    await waitFor(() => expect(within(row('w5')).queryByTestId('won-badge')).toBeNull());
    // Seen stays seen: folded shut again, or after a reload, the badge doesn't come back.
    fireEvent.click(toggle('w5'));
    expect(within(row('w5')).queryByTestId('won-badge')).toBeNull();
  });

  it("a request Claude hasn't picked up yet greys out Explain more and Ask… (a second would replace it on the server)", async () => {
    const at = Date.now() - MIN;
    disk = {
      ...disk,
      tasks: [{ ...SIGN_IN, want: { kind: 'ask', text: 'Which account?', sessionId: 'S1', at } }, { ...BUY, want: { kind: 'ask', text: 'Any brand?', sessionId: 'S1', at, handedAt: at + 1 } }],
      wants: { [PLAN.id]: { kind: 'done', sessionId: 'S1', at } },
    };
    view({ status: 'idle' });
    await waitFor(() => expect(ids()).toEqual(['w1', 'w2', PLAN.id]));
    for (const id of ['w1', 'w2', PLAN.id]) fireEvent.click(toggle(id));
    const d1 = within(row('w1')).getByTestId('won-details');
    expect(button('Explain more', d1).disabled).toBe(true);
    expect(button('Ask…', d1).disabled).toBe(true);
    expect(button('Explain more', d1).title).toBe('Waiting for Claude to pick up your question first');
    expect(button('Done', d1).disabled).toBe(false);
    expect(within(d1).getByTestId('won-held').textContent).toBe('Your question is waiting for Claude to pick it up. Explain more and Ask… open again once it has.');
    fireEvent.click(button('Explain more', d1));
    // Claude has the question already: the next one can go.
    const d2 = within(row('w2')).getByTestId('won-details');
    expect(button('Explain more', d2).disabled).toBe(false);
    expect(button('Ask…', d2).disabled).toBe(false);
    // A plan row marked done: Claude must still be told to tick it.
    const dp = within(row(PLAN.id)).getByTestId('won-details');
    expect(button('Ask…', dp).disabled).toBe(true);
    expect(within(dp).getByTestId('won-held').textContent).toBe('Marked done: waiting for Claude to pick it up. Explain more and Ask… open again once it has.');
    fireEvent.click(button('Explain more', d2));
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/w2/explain', body: { project: PROJECT, session: 'S1' } }]));
  });

  it("a request waiting for a session that isn't running holds nothing: Ask… and Explain more send it on from here", async () => {
    const at = Date.now() - MIN;
    // S0 ended (the window of that session showed "isn't running"); this window's session S1 runs.
    useApp.setState({ sessions: [SESSION, { ...SESSION, id: 'S0', tmux: 'cw-test-0', status: 'done' }] });
    disk = { ...disk, tasks: [{ ...SIGN_IN, want: { kind: 'ask', text: 'Which account?', sessionId: 'S0', at } }] };
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(toggle('w1'));
    const d = within(row('w1')).getByTestId('won-details');
    expect(button('Explain more', d).disabled).toBe(false);
    expect(button('Ask…', d).disabled).toBe(false);
    expect(within(d).getByTestId('won-held').textContent).toBe("Your last request waits for a session that isn't running. Explain more, Ask… or Handle it for me sends it on to a session of this project that runs.");
    fireEvent.click(button('Explain more', d));
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/w1/explain', body: { project: PROJECT, session: 'S1' } }]));
  });

  it("Claude's answers to a plan row show in its thread, with the Claude answered badge", async () => {
    const at = Date.now() - MIN;
    disk = { ...disk, plan: [{ ...PLAN, thread: [{ from: 'owner', kind: 'explain', text: 'the owner asked for a fuller explanation.', at: at - 1000 }, { from: 'claude', kind: 'answer', text: 'Use the tablet with the keyboard cover on.', at, sessionId: 'S2' }] }] };
    view();
    await waitFor(() => expect(ids()).toContain(PLAN.id));
    expect(within(row(PLAN.id)).getByTestId('won-badge').textContent).toBe('Claude answered');
    fireEvent.click(toggle(PLAN.id));
    const thread = within(row(PLAN.id)).getByTestId('won-thread');
    expect(thread.textContent).toContain('Use the tablet with the keyboard cover on.');
    // The server's words for a button's entry are never shown as the owner's own; Claude's answer says which session gave it.
    expect(thread.textContent).not.toContain('«');
    expect(within(thread).getAllByTestId('won-entry').map((e) => e.textContent?.replace(/ · .*$/s, ''))).toEqual(['You asked for more', 'Claude answered in Charger hunt']);
  });

  it('a thread entry where Claude closed the task says so', async () => {
    const at = Date.now() - MIN;
    disk = { ...disk, tasks: [{ ...OLD, doneBy: 'claude', thread: [{ from: 'owner', kind: 'done', text: 'the owner marked it done.', at: at - 1000 }, { from: 'claude', kind: 'done', text: 'Claude marked it done.', at, sessionId: 'S1' }] }] };
    view();
    fireEvent.click(await screen.findByTestId('won-done-toggle'));
    fireEvent.click(toggle('w0'));
    const entries = within(row('w0')).getAllByTestId('won-entry').map((e) => e.textContent);
    expect(entries[0]).toMatch(/^You marked it done · [^«]*$/);
    expect(entries[1]).toMatch(/^Claude marked it done in test-1 · [^.]*$/);
  });

  it('"how long ago" keeps counting while the window stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    expect(within(row('w1')).getByTestId('won-note').textContent).toBe('added by test-1 · 5 min ago');
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
    expect(within(row('w1')).getByTestId('won-note').textContent).toBe('added by test-1 · 15 min ago');
  });

  it("one row's button finishing never frees another row's, and a sent Ask closes only its own box", async () => {
    const pending: Array<() => void> = [];
    reply = (action, id) => new Promise((res) => { pending.push(() => res(serverReply(action, id))); });
    view();
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w1'));
    fireEvent.click(toggle('w2'));
    const d1 = () => within(row('w1')).getByTestId('won-details');
    const d2 = () => within(row('w2')).getByTestId('won-details');
    fireEvent.click(button('Explain more', d1()));
    fireEvent.click(button('Explain more', d2()));
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(button('Done', d2()).disabled).toBe(true);
    await act(async () => { pending[0](); });
    await waitFor(() => expect(button('Done', d1()).disabled).toBe(false));
    expect(button('Done', d2()).disabled).toBe(true);
    await act(async () => { pending[1](); });
    await waitFor(() => expect(button('Done', d2()).disabled).toBe(false));

    // Ask on w2 sent; while it goes, the owner opens w1's box: w2's answer must leave w1's box open.
    fireEvent.click(button('Ask…', d2()));
    fireEvent.change(within(d2()).getByRole('textbox'), { target: { value: 'Any brand?' } });
    fireEvent.click(button('Send', d2()));
    await waitFor(() => expect(pending).toHaveLength(3));
    fireEvent.click(button('Ask…', d1()));
    expect(within(d1()).getByTestId('won-ask')).toBeTruthy();
    await act(async () => { pending[2](); });
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(within(d1()).getByTestId('won-ask')).toBeTruthy();
  });

  it("folding a row shut keeps what was typed in its Ask box", async () => {
    view();
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w2'));
    fireEvent.click(button('Ask…', within(row('w2')).getByTestId('won-details')));
    fireEvent.change(within(row('w2')).getByRole('textbox'), { target: { value: 'USB-C?' } });
    fireEvent.click(toggle('w2'));
    fireEvent.click(toggle('w2'));
    expect((within(row('w2')).getByRole('textbox') as HTMLTextAreaElement).value).toBe('USB-C?');
  });

  it("Home's Task row: the window folds that task open and scrolls to it", async () => {
    const scrolled: string[] = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.dataset.id ?? ''); };
    try {
      useWonFocus.getState().open(PROJECT, 'w2');
      view();
      await waitFor(() => expect(scrolled).toEqual(['w2']));
      expect(toggle('w2').getAttribute('aria-expanded')).toBe('true');
      expect(toggle('w1').getAttribute('aria-expanded')).toBe('false');
      // Taken once: the next window opened doesn't do it again.
      cleanup();
      view();
      await waitFor(() => expect(ids()).toContain('w2'));
      expect(scrolled).toEqual(['w2']);
      // Another project's request is left alone.
      useWonFocus.getState().open('/srv/www/other', 'w1');
      await act(async () => { await Promise.resolve(); });
      expect(toggle('w1').getAttribute('aria-expanded')).toBe('false');
    } finally { Element.prototype.scrollIntoView = orig; }
  });

  it('done tasks wait in a folded Done group, each with Reopen', async () => {
    view();
    const toggleDone = await screen.findByTestId('won-done-toggle');
    expect(toggleDone.textContent).toBe('Done (1)');
    expect(toggleDone.getAttribute('aria-expanded')).toBe('false');
    expect(ids()).not.toContain('w0');
    fireEvent.click(toggleDone);
    expect(within(row('w0')).getByTestId('won-note').textContent).toBe('Done 1 hr ago · by you');
    expect(within(row('w0')).queryByRole('button', { name: 'Done' })).toBeNull();
    fireEvent.click(button('Reopen', row('w0')));
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/w0/reopen', body: { project: PROJECT, session: 'S1' } }]));
  });

  it('plan and checklist rows: their own group, the file when opened, and the same three buttons', async () => {
    const STEP: WonPlanRow = { id: 'plan:fedcba9876543210', source: 'step', text: 'Plug the tablet in', file: `${PROJECT}/.codeworks/task-1.md`, sessionId: 'S2', n: 1, claude: { when: '', how: '', who: 'the owner', eta: '' }, thread: [] };
    disk = { ...disk, plan: [PLAN, STEP], wants: { [STEP.id]: { kind: 'done', sessionId: 'S1', at: 1 } } };
    view();
    const group = await screen.findByTestId('won-plan');
    expect(within(group).getByText('From the plan and checklists')).toBeTruthy();
    expect(within(row(PLAN.id)).getByTestId('won-note').textContent).toBe('from PLAN.md');
    expect(within(row(STEP.id)).getByTestId('won-note').textContent).toBe('checklist step · Charger hunt');
    expect(within(row(STEP.id)).getByTestId('won-badge').textContent).toBe('Marked done · Claude is told to tick it');
    fireEvent.click(toggle(PLAN.id));
    const d = within(row(PLAN.id)).getByTestId('won-details');
    expect(within(d).getByTestId('won-file').textContent).toBe(`${PROJECT}/PLAN.md`);
    expect(button('Done', d).title).toBe("Tell Claude it's done, so it ticks it in PLAN.md");
    fireEvent.click(button('Done', d));
    await waitFor(() => expect(posts()).toEqual([{ path: `/api/waiting-on-you/${encodeURIComponent(PLAN.id)}/done`, body: { project: PROJECT, session: 'S1' } }]));
    // A plan row stays where it is (it goes once ticked in its file), with the line under its buttons.
    expect((await within(row(PLAN.id)).findByTestId('won-sent')).textContent).toBe("Marked done. Sent to Claude in cw-test-1; it arrives at Claude's next step.");
  });

  it('nothing waiting: says so, and what the window is for', async () => {
    disk = { project: PROJECT, tasks: [OLD], plan: [], wants: {}, hash: 'h0' };
    view();
    expect((await screen.findByTestId('won-empty')).textContent).toContain('Nothing is waiting on you in this project. When Claude needs you to do something, it adds it here with the links and steps.');
    expect(screen.getByTestId('won-done-toggle').textContent).toBe('Done (1)');
  });

  it('reloads on a Waiting On You event, and when the 5 s check finds the list changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    view();
    await waitFor(() => expect(ids()).toEqual(['w1', 'w2', PLAN.id]));
    const reads = () => calls.filter((c) => c.path === LIST).length;
    const before = reads();
    disk = { ...disk, tasks: [SIGN_IN, BUY, T({ id: 'w3', title: 'Plug in the phone', addedAt: Date.now() }), OLD], hash: 'h2' };
    act(() => { useApp.setState({ events: [{ id: 7, ts: Date.now(), session_id: 'S1', project: 'test', agent: '', kind: 'waiting_on_you_added', summary: '', payload: null } as CwEvent] }); });
    await waitFor(() => expect(ids()).toEqual(['w1', 'w2', 'w3', PLAN.id]));
    expect(reads()).toBe(before + 1);
    disk = { ...disk, tasks: [BUY, OLD], hash: 'h3' };
    await act(async () => { await vi.advanceTimersByTimeAsync(WON_POLL_MS + 50); });
    await waitFor(() => expect(ids()).toEqual(['w2', PLAN.id]));
    expect(calls.some((c) => c.path === HASH)).toBe(true);
  });
});

// Check the list and Handle it for me.
describe.skipIf(!reactDevBuild)('Waiting On You window: Check the list and Handle it for me', () => {
  const CHECK_NOTE = "Check sent: 2 items to cw-test-1, 1 item to cw-test-2. Each session goes through its items, closes what's stale, does what it can itself and makes the rest complete; this window shows when each reports back.";
  let checkReply: () => unknown;
  beforeEach(() => {
    checkReply = () => ({ check: { at: Date.now(), to: [], none: [], skipped: [] }, note: CHECK_NOTE });
    const base = handler;
    handler = (p, o) => {
      if (p === '/api/waiting-on-you/check' && o.body) return checkReply();
      const m = /^\/api\/waiting-on-you\/([^/]+)\/handle$/.exec(p);
      if (m && o.body) return reply('handle', decodeURIComponent(m[1]), o.body as Record<string, unknown>);
      return base(p, o);
    };
  });

  it("Check the list posts this window's project and session, and the top says where it went", async () => {
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    const b = screen.getByTestId('won-check-button') as HTMLButtonElement;
    expect(b.textContent).toBe('Check the list');
    expect(b.title).toContain("Ask each item's Claude session whether it still belongs here");
    fireEvent.click(b);
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/check', body: { project: PROJECT, session: 'S1' } }]));
    expect((await screen.findByTestId('won-top-sent')).textContent).toBe(CHECK_NOTE);
  });

  it('a refused check says why at the top (no session running)', async () => {
    checkReply = () => { throw new ApiError(409, '1 item not sent: no session of this project is running to take it. Start a session in this project, then press Check the list again.'); };
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(screen.getByTestId('won-check-button'));
    expect((await screen.findByTestId('won-top-sent')).textContent).toBe("Check the list didn't go out: 1 item not sent: no session of this project is running to take it. Start a session in this project, then press Check the list again.");
  });

  it("is greyed out with nothing open; the last check shows each session's report-back", async () => {
    const at = Date.now() - 10 * MIN;
    disk = {
      ...disk,
      tasks: [{ ...SIGN_IN, want: { kind: 'check', sessionId: 'S1', at, handedAt: at } }, BUY, OLD],
      check: {
        at, none: ['w7'], skipped: [],
        to: [
          { sessionId: 'S1', ids: ['w1', PLAN.id], label: 'cw-test-1', state: 'live', left: 1 },
          { sessionId: 'S2', ids: ['w2'], label: 'cw-test-2', state: 'quiet', left: 0, reportedAt: Date.now() - 2 * MIN },
        ],
      },
    };
    view();
    const box = await screen.findByTestId('won-check');
    expect(box.dataset.done).toBe('false');
    const lines = within(box).getAllByTestId('won-check-line');
    expect(lines.map((l) => [l.dataset.tone, l.textContent])).toEqual([
      ['wait', 'cw-test-1: 2 items · going through them (1 left)'],
      ['ok', expect.stringMatching(/^cw-test-2: 1 item · reported back /)],
      ['warn', '1 item not sent: no session of this project was running to take it. Start a session in this project, then press Check the list again'],
    ]);
    expect(within(row('w1')).getByTestId('won-badge').textContent).toBe('Being checked by Claude');
    // A check is list upkeep: none of the row's buttons waits for it.
    fireEvent.click(toggle('w1'));
    const d = within(row('w1')).getByTestId('won-details');
    for (const name of ['Explain more', 'Ask…', 'Handle it for me']) expect(button(name, d).disabled).toBe(false);
    cleanup();
    disk = { project: PROJECT, tasks: [OLD], plan: [], wants: {}, hash: 'h0' };
    view();
    await screen.findByTestId('won-empty');
    expect((screen.getByTestId('won-check-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Handle it for me: sent for that row with this window’s session, the line says what happens, and the row waits for what Claude did', async () => {
    reply = (action, id) => (action === 'handle'
      ? { task: { ...SIGN_IN, want: { kind: 'handle', sessionId: 'S1', at: Date.now() } }, sentTo: { sessionId: 'S1', label: 'cw-test-1', state: 'live' }, note: "Handed to Claude in cw-test-1; it gets it at its next step. Claude does it itself if it can and marks it done with what it did, or says here why it needs you." }
      : serverReply(action, id));
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(toggle('w1'));
    const d = () => within(row('w1')).getByTestId('won-details');
    const h = button('Handle it for me', d());
    expect(h.title).toBe('Have Claude do this for you instead, if it can: it does it and marks it done with what it did, or says plainly why it needs you');
    disk = { ...disk, tasks: [{ ...SIGN_IN, want: { kind: 'handle', sessionId: 'S1', at: Date.now() } }, BUY, OLD] };
    fireEvent.click(h);
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/w1/handle', body: { project: PROJECT, session: 'S1' } }]));
    expect((await within(d()).findByTestId('won-sent')).textContent).toBe("Handed to Claude in cw-test-1; it gets it at its next step. Claude does it itself if it can and marks it done with what it did, or says here why it needs you.");
    await waitFor(() => expect(within(row('w1')).getByTestId('won-badge').textContent).toBe('Handed to Claude · waiting for what it did'));
    // While it is handed over: no second hand-over and no Explain more; Ask… still adds to it.
    expect(button('Handle it for me', d()).disabled).toBe(true);
    expect(button('Explain more', d()).disabled).toBe(true);
    expect(button('Ask…', d()).disabled).toBe(false);
    expect(within(d()).getByTestId('won-held').textContent).toBe('Handed to Claude: waiting for Claude to pick it up. Ask… adds to it.');
  });

  it("Claude's outcome: an answer that it needs you is its own badge; what Claude closed shows at the top for a day, with why", async () => {
    const now = Date.now();
    const NEEDS = T({ id: 'w3', title: 'Buy the domain', thread: [
      { from: 'owner', kind: 'handle', text: 'the owner asked Claude to handle it.', at: now - 3 * MIN },
      { from: 'claude', kind: 'answer', text: 'This needs your card: buying a domain takes a payment only you can make.', at: now - MIN, sessionId: 'S1' },
    ] });
    const DID = T({ id: 'w4', title: 'Turn on the Maps API', status: 'done', doneBy: 'claude', doneAt: now - MIN, thread: [
      { from: 'owner', kind: 'handle', text: 'the owner asked Claude to handle it.', at: now - 5 * MIN },
      { from: 'claude', kind: 'answer', text: 'Turned it on in the console and saved the key.\nMore detail here.', at: now - MIN, sessionId: 'S1' },
      { from: 'claude', kind: 'done', text: 'Claude marked it done.', at: now - MIN, sessionId: 'S1' },
    ] });
    const STALE = T({ id: 'w5', title: 'Sign in to the old box', status: 'done', doneBy: 'claude', doneAt: now - 2 * MIN, thread: [
      { from: 'owner', kind: 'check', text: 'the owner pressed Check the list.', at: now - 4 * MIN },
      { from: 'claude', kind: 'answer', text: 'Stale: the box was retired.', at: now - 2 * MIN, sessionId: 'S1' },
      { from: 'claude', kind: 'done', text: 'Claude marked it done.', at: now - 2 * MIN, sessionId: 'S1' },
    ] });
    disk = { ...disk, tasks: [SIGN_IN, NEEDS, DID, STALE, OLD], gone: [
      { id: 'plan:1111111111111111', title: 'Tick the release box', file: `${PROJECT}/PLAN.md`, source: 'plan', kind: 'check', at: now - MIN, sessionId: 'S2', thread: [] },
    ] };
    view();
    await waitFor(() => expect(ids()).toContain('w3'));
    expect(within(row('w3')).getByTestId('won-badge').textContent).toBe('Claude says this needs you');
    const closed = screen.getByTestId('won-closed');
    expect(within(closed).getByText('Closed by Claude')).toBeTruthy();
    expect(within(row('w4')).getByTestId('won-note').textContent).toBe('Done for you 1 min ago · Turned it on in the console and saved the key.');
    expect(within(row('w5')).getByTestId('won-note').textContent).toBe('Closed 2 min ago · Stale: the box was retired.');
    expect(within(row('w5')).getByRole('button', { name: 'Reopen' })).toBeTruthy();
    // The Done group keeps only the rest.
    expect(screen.getByTestId('won-done-toggle').textContent).toBe('Done (1)');
    const gone = screen.getByTestId('won-gone');
    expect(within(gone).getByText('Cleared from the plan and checklists')).toBeTruthy();
    expect(within(row('plan:1111111111111111')).getByTestId('won-note').textContent).toBe('after Check the list · Charger hunt · 1 min ago');
    // Opening a row shows the messages, with what the owner pressed.
    fireEvent.click(toggle('w4'));
    const entries = within(row('w4')).getAllByTestId('won-entry').map((e) => e.textContent ?? '');
    expect(entries[0]).toMatch(/^You handed it to Claude · /);
  });

  it('Refuse…: a box like Ask\'s, Send refusal needs words, sends them for that row, and the row shows it is refused', async () => {
    const refusedTask = (text: string) => ({ ...SIGN_IN, want: { kind: 'refuse' as const, text, sessionId: 'S1', at: Date.now() }, thread: [{ from: 'owner', kind: 'refuse' as const, text, at: Date.now() }] });
    const note = 'Refusal sent to Claude in cw-test-1; it gets it at its next step. Claude rewrites the task the way you asked, or closes it with a one-line reason. It stays in your list, marked refused, until then.';
    reply = (action, id, body) => (action === 'refuse'
      ? { task: refusedTask(String(body.text)), sentTo: { sessionId: 'S1', label: 'cw-test-1', state: 'live' }, note }
      : serverReply(action, id));
    view();
    await waitFor(() => expect(ids()).toContain('w1'));
    fireEvent.click(toggle('w1'));
    const d = () => within(row('w1')).getByTestId('won-details');
    const refuse = button('Refuse…', d());
    expect(refuse.title).toBe('Turn this down and say why, or what you want changed: it stays in your list, marked refused, until Claude rewrites it the way you asked or closes it with why');
    fireEvent.click(refuse);
    expect(refuse.getAttribute('aria-expanded')).toBe('true');
    const box = () => within(d()).getByRole('textbox', { name: 'Why you refuse it, or what to change' }) as HTMLTextAreaElement;
    expect(box().placeholder).toMatch(/^Say why you're refusing this, or what you want changed/);
    expect(button('Send refusal', d()).disabled).toBe(true);
    // Only one box at a time: Ask… swaps it for its own, and back.
    fireEvent.click(button('Ask…', d()));
    expect(within(d()).queryByTestId('won-refuse')).toBeNull();
    expect(within(d()).getByTestId('won-ask')).toBeTruthy();
    fireEvent.click(button('Refuse…', d()));
    fireEvent.change(box(), { target: { value: 'I signed in last week; it needs the upload key.' } });
    // Folding the row shut keeps the words, and so does a reload of the window.
    fireEvent.click(toggle('w1'));
    fireEvent.click(toggle('w1'));
    expect(box().value).toBe('I signed in last week; it needs the upload key.');
    expect(JSON.parse(localStorage.getItem(`cw-won-drafts:${PROJECT}`) ?? '{}')).toEqual({ 'refuse:w1': 'I signed in last week; it needs the upload key.' });
    disk = { ...disk, tasks: [refusedTask('I signed in last week; it needs the upload key.'), BUY, OLD] };
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/waiting-on-you/w1/refuse', body: { project: PROJECT, session: 'S1', text: 'I signed in last week; it needs the upload key.' } }]));
    expect((await within(d()).findByTestId('won-sent')).textContent).toBe(note);
    expect(within(d()).queryByTestId('won-refuse')).toBeNull();
    expect(localStorage.getItem(`cw-won-drafts:${PROJECT}`)).toBeNull();
    await waitFor(() => expect(within(row('w1')).getByTestId('won-badge').textContent).toBe('Refused · Claude is reworking it'));
    const entry = within(d()).getAllByTestId('won-entry').at(-1)!;
    expect(entry.dataset.kind).toBe('refuse');
    expect(entry.textContent).toMatch(/^You refused it · .*«I signed in last week; it needs the upload key\.»$/);
    expect(button('Explain more', d()).disabled).toBe(true);
    expect(button('Handle it for me', d()).disabled).toBe(true);
    expect(button('Ask…', d()).disabled).toBe(false);
    expect(button('Refuse…', d()).disabled).toBe(false);
    expect(within(d()).getByTestId('won-held').textContent).toBe('Refused: waiting for Claude to pick it up. Ask… or Refuse… adds to what you said.');
  });

  it('a refused Refuse keeps the words in the box and says why; a typed draft comes back after the window reopens', async () => {
    reply = () => { throw new ApiError(409, 'No session of this project is running to take it. Start a session in this project (or resume one), then press the button again.'); };
    const v = view();
    await waitFor(() => expect(ids()).toContain('w2'));
    fireEvent.click(toggle('w2'));
    const d = () => within(row('w2')).getByTestId('won-details');
    fireEvent.click(button('Refuse…', d()));
    fireEvent.change(within(d()).getByRole('textbox'), { target: { value: 'Any charger will do.' } });
    fireEvent.click(button('Send refusal', d()));
    expect((await within(d()).findByTestId('won-sent')).textContent).toBe("That didn't work: No session of this project is running to take it. Start a session in this project (or resume one), then press the button again.");
    expect((within(d()).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Any charger will do.');
    v.unmount();
    view();
    await waitFor(() => expect(ids()).toContain('w2'));
    // The kept words are findable before the box is opened again.
    expect(within(row('w2')).getByTestId('won-draft').textContent).toBe('Not sent yet: your words are still in the Refuse… box.');
    fireEvent.click(button('Refuse…', within(row('w2')).getByTestId('won-details')));
    expect(within(row('w2')).queryByTestId('won-draft')).toBeNull();
    expect((within(row('w2')).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Any charger will do.');
  });

  it('what Claude closed after a refusal shows at the top; one it rewrote says Claude reworked it', async () => {
    const now = Date.now();
    const GONE = T({ id: 'w6', title: 'Sign the form', status: 'done', doneBy: 'claude', doneAt: now - MIN, thread: [
      { from: 'owner', kind: 'refuse', text: 'The office does this.', at: now - 3 * MIN },
      { from: 'claude', kind: 'answer', text: 'Not yours: the office signs it.', at: now - MIN, sessionId: 'S1' },
      { from: 'claude', kind: 'done', text: 'Claude marked it done.', at: now - MIN, sessionId: 'S1' },
    ] });
    const REDONE = T({ id: 'w7', title: 'Make the upload key', thread: [
      { from: 'owner', kind: 'refuse', text: 'It needs the key, not a sign-in.', at: now - 3 * MIN },
      { from: 'claude', kind: 'update', text: 'Claude changed the title, details.', at: now - MIN, sessionId: 'S1' },
    ] });
    disk = { ...disk, tasks: [REDONE, GONE, OLD] };
    view();
    await waitFor(() => expect(ids()).toContain('w6'));
    expect(within(row('w6')).getByTestId('won-note').textContent).toBe('Closed 1 min ago, after you refused it · Not yours: the office signs it.');
    expect(within(row('w7')).getByTestId('won-badge').textContent).toBe('Claude reworked it');
  });
});
