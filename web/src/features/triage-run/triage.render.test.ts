import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Triage Run, drawn: the walk, its two kinds of card, the pause on permissions, a prompt that moves on, a session that ends,
// a session on another box, and the key. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/triage-run/triage.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ waiting: { items: [] as unknown[], hidden: [], sessionsCleared: {} } as Record<string, unknown>, fail: false, calls: [] as string[], answered: [] as string[], opened: [] as string[] }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, o?: unknown) => {
    h.calls.push(path + (o ? ` ${JSON.stringify((o as { body?: unknown }).body ?? '')}` : ''));
    if (path === '/api/waiting') { if (h.fail) throw new Error('gone'); return h.waiting; }
    return {};
  },
}));
// The Needs you card's own answer buttons: the real one reads a terminal screen. A button here records what was answered.
// The prompt it "shows" is changed by a window event, as the real one's changes when the screen does.
vi.mock('../../win/parts/Approval', async () => {
  const { useEffect, useState } = await import('react');
  return {
    default: ({ session, onPrompt }: { session: { id: string }; onPrompt?: (s: string) => void }) => {
      const [sig, setSig] = useState('sig-1');
      useEffect(() => { const f = (e: Event) => setSig((e as CustomEvent<string>).detail); window.addEventListener('test-sig', f); return () => window.removeEventListener('test-sig', f); }, []);
      useEffect(() => { onPrompt?.(sig); }, [sig]);
      return createElement('button', { 'data-testid': 'approval-choice', onClick: () => { h.answered.push(session.id); } }, 'Yes');
    },
  };
});
vi.mock('../../win/parts/actions', () => ({ openSheet: async (p: { sessionId: string }) => { h.opened.push(p.sessionId); } }));
vi.mock('../../win/pages/Workbook', () => ({ ensureWindow: (k: string) => { h.opened.push(`window:${k}`); } }));

const { default: TriageRun, UNLOCK_MS, ADVANCE_MS, SETTLE_MS } = await import('./TriageRun');
const { default: TriageButton } = await import('./TriageButton');
vi.mock('../../layout/dock', () => ({ openPanel: () => undefined, openTerminal: () => undefined }));
const { default: Shortcuts } = await import('../../shell/Shortcuts');
const { pickEntries } = await import('../Slot');
const { WEB_FEATURES } = await import('../all');
const { setFeatures } = await import('../state');
const { drawAndScan } = await import('../../test/a11y/harness');
const { useApp } = await import('../../store/app');
const { useConsoleStore } = await import('../../win/parts/consoleJobs');

const sess = (id: string, at: number, extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, name: `Work on ${id}`, project: 'alpha', cwd: '/home/dev/projects/alpha', status: 'needs_input', since: at, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: at, source: 'codeworks',
  needs: { kind: 'permission_request', message: 'Allow: Bash(npm install left-pad)', detail: 'npm install left-pad', tool: 'Bash', at }, ...extra,
} as SessionView);
const question = (id: string, at: number) => sess(id, at, { needs: { kind: 'permission_request', message: 'Claude is asking you a question', tool: 'AskUserQuestion', at } as never });
const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));
const walk = (onClose = vi.fn()) => { wrap(createElement(TriageRun, { onClose })); return onClose; };
/** Let `ms` pass twice: the card's lock restarts once when its prompt is first read, a moment after the card appears. */
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms + 50); }); await act(async () => { await vi.advanceTimersByTimeAsync(ms + 50); }); };
const counter = () => screen.getByTestId('triage-counter').textContent;

beforeEach(() => {
  h.waiting = { items: [], hidden: [], sessionsCleared: {} }; h.fail = false; h.calls.length = 0; h.answered.length = 0; h.opened.length = 0;
  useApp.setState({ sessions: [], projects: [], showHidden: false } as never);
  useConsoleStore.setState({ waiting: [] });
});
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); });

describe.skipIf(!reactDevBuild)('the Triage Run walk', () => {
  it('with nothing waiting it says so', async () => {
    walk();
    expect(await screen.findByText('Nothing is waiting on you.')).toBeTruthy();
    expect(counter()).toBe('Finished');
  });

  it('walks the longest wait first with a counter, and Skip moves on without answering', async () => {
    useApp.setState({ sessions: [question('new', 5000), question('old', 1000), question('mid', 3000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    expect(counter()).toBe('1 of 3');
    expect(screen.getByTestId('triage-card').getAttribute('aria-label')).toMatch(/Work on old/);
    fireEvent.click(screen.getByTestId('triage-skip'));
    expect(counter()).toBe('2 of 3');
    expect(screen.getByTestId('triage-card').getAttribute('aria-label')).toMatch(/Work on mid/);
    fireEvent.click(screen.getByTestId('triage-back'));
    expect(counter()).toBe('1 of 3');
    expect(h.answered).toEqual([]);
  });

  it('a permission card is its own kind and keeps its buttons locked for a few seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [sess('p', 1000)] } as never);
    walk();
    const card = await screen.findByTestId('triage-card');
    expect(card.getAttribute('data-kind')).toBe('permission');
    expect(screen.getByTestId('triage-kind').textContent).toBe('Permission');
    expect(screen.queryByTestId('triage-full')).toBeNull(); // the request itself is Approval's, not drawn twice
    const fs = screen.getByTestId('triage-answers') as HTMLFieldSetElement;
    expect(fs.disabled).toBe(true);
    expect((screen.getByTestId('approval-choice') as HTMLButtonElement).matches(':disabled')).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(SETTLE_MS + 50); });
    expect(fs.disabled).toBe(true); // the short settle time is not enough for a permission
    expect(fs.contains(screen.getByTestId('approval-choice'))).toBe(true); // every answer button is inside the locked fieldset
    expect(screen.getByTestId('triage-locked')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(UNLOCK_MS + 50); });
    expect(fs.disabled).toBe(false);
    expect(screen.queryByTestId('triage-locked')).toBeNull();
    fireEvent.click(screen.getByTestId('approval-choice'));
    expect(h.answered).toEqual(['p']);
  });

  it('a question card has none of the permission frame, and its buttons unlock after a short settle time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [question('q', 1000)] } as never);
    walk();
    const card = await screen.findByTestId('triage-card');
    expect(card.getAttribute('data-kind')).toBe('question');
    expect(screen.getByTestId('triage-kind').textContent).toBe('Question');
    const fs = screen.getByTestId('triage-answers') as HTMLFieldSetElement;
    expect(fs.disabled).toBe(true); // a card is locked the moment it appears: a click aimed at the one before can't land on it
    await pass(SETTLE_MS);
    expect(fs.disabled).toBe(false);
  });

  it('only what is clearly a question is drawn as one: a wait CodeWorks cannot name (permission_prompt, trust) is a permission', async () => {
    for (const needs of [
      { kind: 'permission_prompt', message: 'Claude needs your permission to use Bash', at: 1000 },
      { kind: 'trust', message: 'Do you trust the files in this folder?', at: 1000 },
      { kind: 'blocked', message: 'Background session is waiting for you', at: 1000 },
    ]) {
      useApp.setState({ sessions: [sess('u', 1000, { needs: needs as never })] } as never);
      walk();
      expect((await screen.findByTestId('triage-card')).getAttribute('data-kind'), needs.kind).toBe('permission');
      cleanup();
    }
    useApp.setState({ sessions: [sess('e', 1000, { needs: { kind: 'elicitation', message: 'A server asks', at: 1000 } as never })] } as never);
    walk();
    expect((await screen.findByTestId('triage-card')).getAttribute('data-kind')).toBe('question');
  });

  it('a prompt that changes after the first gets the long lock even on a question card; a click on a disabled button is not an answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [question('q', 1000), question('r', 2000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    const fs = screen.getByTestId('triage-answers') as HTMLFieldSetElement;
    await pass(SETTLE_MS);
    expect(fs.disabled).toBe(false);
    act(() => { window.dispatchEvent(new CustomEvent('test-sig', { detail: 'sig-2' })); }); // a permission put up on a question card
    expect(fs.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(SETTLE_MS + 100); });
    expect(fs.disabled).toBe(true); // still locked: the long lock, not the settle time
    // a click on the (disabled) button while locked is not counted as an answer
    fireEvent.click(screen.getByTestId('approval-choice'));
    act(() => useApp.setState({ sessions: [{ ...question('q', 1000), status: 'working' }, question('r', 2000)] } as never));
    expect(screen.getByTestId('triage-answered').textContent).toBe('Moved on');
    await pass(UNLOCK_MS);
  });

  it('a new prompt on the card locks the buttons again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [question('q', 1000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    const fs = screen.getByTestId('triage-answers') as HTMLFieldSetElement;
    await pass(SETTLE_MS);
    expect(fs.disabled).toBe(false);
    act(() => { window.dispatchEvent(new CustomEvent('test-sig', { detail: 'sig-2' })); }); // the screen now asks something else
    expect(fs.disabled).toBe(true);
    await pass(UNLOCK_MS); // a prompt that changed is locked as long as a permission is
    expect(fs.disabled).toBe(false);
  });

  it('no key answers: Enter, a number and Space on the card do nothing; only the named buttons answer', async () => {
    useApp.setState({ sessions: [question('q', 1000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    const card = screen.getByTestId('triage-run');
    for (const key of ['Enter', '1', ' ', 'y', 'a']) fireEvent.keyDown(card, { key });
    expect(h.answered).toEqual([]);
    expect(h.calls.filter((c) => c.includes('/keys'))).toEqual([]);
  });

  it('after an answer the walk shows Answered and moves to the next, then ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [question('a', 1000), question('b', 2000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    expect(counter()).toBe('1 of 2');
    // The session was answered here: it no longer waits.
    await pass(SETTLE_MS);
    fireEvent.click(screen.getByTestId('approval-choice'));
    act(() => useApp.setState({ sessions: [{ ...question('a', 1000), status: 'working' }, question('b', 2000)] } as never));
    expect(screen.getByTestId('triage-answered').textContent).toBe('Answered');
    await act(async () => { await vi.advanceTimersByTimeAsync(ADVANCE_MS + 50); });
    expect(counter()).toBe('2 of 2');
    act(() => useApp.setState({ sessions: [{ ...question('a', 1000), status: 'working' }, { ...question('b', 2000), status: 'working' }] } as never));
    await act(async () => { await vi.advanceTimersByTimeAsync(ADVANCE_MS + 50); });
    expect(screen.getByText('Nothing is waiting on you.')).toBeTruthy();
    expect(screen.getByText('Every stop was answered or cleared.')).toBeTruthy();
  });

  it('a session that ends mid-walk is marked done and passed; the order does not move for new arrivals, which are counted at the end', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [question('a', 1000), question('b', 2000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    act(() => useApp.setState({ sessions: [question('a', 1000), question('b', 2000), question('late', 500)] } as never)); // older wait arrives
    expect(counter()).toBe('1 of 2'); // frozen: not slipped in ahead
    expect(screen.getByTestId('triage-card').getAttribute('aria-label')).toMatch(/Work on a/);
    act(() => useApp.setState({ sessions: [{ ...question('a', 1000), status: 'done' }, question('b', 2000), question('late', 500)] } as never));
    await act(async () => { await vi.advanceTimersByTimeAsync(ADVANCE_MS + 50); });
    expect(counter()).toBe('2 of 2');
    fireEvent.click(screen.getByTestId('triage-skip'));
    expect(screen.getByTestId('triage-end').textContent).toMatch(/1 still waits on you/); // b was skipped; the late one was never in the walk
    expect(screen.getByTestId('triage-new').textContent).toMatch(/1 new one has come in/);
    fireEvent.click(screen.getByTestId('triage-again'));
    await waitFor(() => expect(counter()).toBe('1 of 2')); // a fresh walk: b and the late one, the late one oldest
    expect(screen.getByTestId('triage-card').getAttribute('aria-label')).toMatch(/Work on late/);
  });

  it('a prompt that changes under the card is a new stop, not an answer to the old one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [sess('p', 1000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    act(() => useApp.setState({ sessions: [sess('p', 9000)] } as never)); // same session, a different request
    expect(screen.getByTestId('triage-answered').textContent).toBe('Moved on'); // the old stop is overtaken, not answered here
    await act(async () => { await vi.advanceTimersByTimeAsync(ADVANCE_MS + 50); });
    // A new stop is waiting, so the end never says nothing is.
    expect(screen.getByTestId('triage-end').textContent).not.toMatch(/Nothing is waiting on you/);
    expect(screen.getByTestId('triage-end').textContent).toMatch(/Everything in this walk was answered or cleared/);
    expect(screen.getByTestId('triage-new').textContent).toMatch(/1 new one has come in/);
    expect(screen.getByTestId('triage-again').textContent).toBe('Start again');
  });

  it('a session on another box gets its words and Open, never answer buttons', async () => {
    useApp.setState({ sessions: [sess('far', 1000, { host: 'b1' })] } as never);
    walk();
    await screen.findByTestId('triage-card');
    expect(screen.getByTestId('triage-box')).toBeTruthy();
    expect(screen.queryByTestId('triage-answers')).toBeNull();
    expect(screen.queryByTestId('approval-choice')).toBeNull();
    fireEvent.click(screen.getByTestId('triage-open'));
    await waitFor(() => expect(h.opened).toEqual(['far']));
  });

  it('other waiting items are cards with Open and Clear; Clear goes through the Needs you route and the walk moves on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.waiting = { items: [{ key: 'answer:s1:q1', kind: 'answer', text: 'Ask AI answered "which db?"', project: 'alpha', sessionId: 'o1', since: 100, basis: 'answered' }], hidden: [], sessionsCleared: {} };
    useApp.setState({ sessions: [question('o1', 5000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    expect(counter()).toBe('1 of 2');
    expect(screen.getByTestId('triage-card').textContent).toMatch(/Ask AI answered "which db\?"/);
    fireEvent.click(screen.getByTestId('triage-clear'));
    await waitFor(() => expect(h.calls.some((c) => c.startsWith('/api/waiting/clear') && c.includes('answer:s1:q1'))).toBe(true));
    await waitFor(() => expect(screen.getByTestId('triage-answered').textContent).toBe('Cleared'));
    await act(async () => { await vi.advanceTimersByTimeAsync(ADVANCE_MS + 50); });
    expect(counter()).toBe('2 of 2');
  });

  it('a console job is a permission-style card with Open only (its Approve and Decline stay in its own card)', async () => {
    useConsoleStore.setState({ waiting: [{ id: 'j1', title: 'Turn on the Maps API', site: 'Google Cloud', project: '/home/dev/projects/alpha', sessionId: 'o1', createdAt: 100, status: 'waiting', steps: [], log: [] } as never] });
    useApp.setState({ sessions: [{ ...question('o1', 5000), status: 'working' }] } as never);
    walk();
    const card = await screen.findByTestId('triage-card');
    expect(card.getAttribute('data-kind')).toBe('permission');
    expect(card.textContent).toMatch(/Turn on the Maps API/);
    expect(screen.queryByTestId('triage-clear')).toBeNull();
    fireEvent.click(screen.getByTestId('triage-open'));
    await waitFor(() => expect(h.opened).toEqual(['o1', 'window:conversation']));
  });

  it('keeps going if the other waiting items cannot be read, and says so', async () => {
    h.fail = true;
    useApp.setState({ sessions: [question('q', 1000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    expect(screen.getByRole('alert').textContent).toMatch(/could not be read/);
  });

  it('Esc closes, the arrow keys Skip and go Back, and Tab stays in the box', async () => {
    useApp.setState({ sessions: [question('a', 1000), question('b', 2000)] } as never);
    const onClose = walk();
    await screen.findByTestId('triage-card');
    const box = screen.getByTestId('triage-run');
    fireEvent.keyDown(box, { key: 'ArrowRight' });
    expect(counter()).toBe('2 of 2');
    fireEvent.keyDown(box, { key: 'ArrowLeft' });
    expect(counter()).toBe('1 of 2');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(true);
  });
});

describe.skipIf(!reactDevBuild)('the walk, more', () => {
  it('frequent pushes of the sessions list do not restart the Answered timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useApp.setState({ sessions: [question('a', 1000), question('b', 2000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    act(() => useApp.setState({ sessions: [{ ...question('a', 1000), status: 'working' }, question('b', 2000)] } as never));
    expect(screen.getByTestId('triage-answered')).toBeTruthy();
    // The sessions list is pushed every 150 ms (a busy box); the walk still moves on ADVANCE_MS after the answer.
    for (let t = 0; t < ADVANCE_MS - 100; t += 150) {
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      act(() => useApp.setState({ sessions: [{ ...question('a', 1000), status: 'working' }, question('b', 2000)] } as never));
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(counter()).toBe('2 of 2');
  });

  it('"Go through them again" reads the list again and does not bring back what was cleared', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answer = { key: 'answer:s1:q1', kind: 'answer', text: 'An old answer', project: 'alpha', sessionId: 'zz', since: 100, basis: 'answered' };
    h.waiting = { items: [answer], hidden: [], sessionsCleared: {} };
    useApp.setState({ sessions: [question('o1', 5000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    fireEvent.click(screen.getByTestId('triage-clear'));
    await waitFor(() => expect(screen.getByTestId('triage-answered').textContent).toBe('Cleared'));
    await act(async () => { await vi.advanceTimersByTimeAsync(ADVANCE_MS + 50); });
    fireEvent.click(screen.getByTestId('triage-skip')); // skip the session: the end shows it still waits
    const reads = h.calls.filter((c) => c === '/api/waiting').length;
    fireEvent.click(screen.getByTestId('triage-again'));
    await waitFor(() => expect(h.calls.filter((c) => c === '/api/waiting').length).toBe(reads + 1)); // read again
    await screen.findByTestId('triage-card');
    expect(counter()).toBe('1 of 1'); // the server (a stale copy here) still lists it, but it was cleared in this walk
    expect(screen.getByTestId('triage-card').textContent).not.toMatch(/An old answer/);
  });

  it('the focus returns to the box when a new card comes up', async () => {
    useApp.setState({ sessions: [question('a', 1000), question('b', 2000)] } as never);
    walk();
    await screen.findByTestId('triage-card');
    const box = screen.getByTestId('triage-run');
    const skip = screen.getByTestId('triage-skip');
    skip.focus();
    expect(document.activeElement).toBe(skip);
    fireEvent.click(skip);
    expect(counter()).toBe('2 of 2');
    expect(document.activeElement).toBe(box);
  });
});

describe.skipIf(!reactDevBuild)('the T key and the button', () => {
  const press = (key: string, target: EventTarget = document.body, over: KeyboardEventInit = {}) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over })); });

  it('T starts the walk from the page; the button and the cw-triage event do too; the button counts the sessions stopped on you', async () => {
    useApp.setState({ sessions: [question('a', 1), question('b', 2), { ...question('c', 3), hidden: true }] } as never);
    wrap(createElement(TriageButton));
    expect(screen.getByTestId('triage-count').textContent).toBe('2'); // hidden ones are not counted
    expect(screen.getByTestId('triage-button').getAttribute('aria-keyshortcuts')).toBe('T');
    press('t');
    expect(await screen.findByTestId('triage-run')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close Triage Run'));
    await waitFor(() => expect(screen.queryByTestId('triage-run')).toBeNull());
    fireEvent.click(screen.getByTestId('triage-button'));
    expect(await screen.findByTestId('triage-run')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close Triage Run'));
    await waitFor(() => expect(screen.queryByTestId('triage-run')).toBeNull());
    act(() => { window.dispatchEvent(new Event('cw-triage')); });
    expect(await screen.findByTestId('triage-run')).toBeTruthy();
  });

  it('T does nothing on a design board (Excalidraw\'s Text tool) or when something already took the key', async () => {
    wrap(createElement(TriageButton));
    const board = document.createElement('div'); board.className = 'excalidraw'; const canvas = document.createElement('canvas'); board.append(canvas); document.body.append(board);
    press('t', canvas);
    const taken = new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true });
    taken.preventDefault();
    act(() => { document.body.dispatchEvent(taken); });
    expect(screen.queryByTestId('triage-run')).toBeNull();
  });

  it('the count is the sessions the walk would start with: live, not cleared from Needs you, not hidden', async () => {
    const now = Date.now();
    h.waiting = { items: [], hidden: [], sessionsCleared: { cl: 5000 } };
    useApp.setState({ sessions: [
      question('ok', 1), { ...question('cl', 5000), since: 4000 }, { ...question('stale', 2), tmux: undefined, lastEventAt: now - 3 * 3600_000 }, { ...question('hid', 3), hidden: true },
    ].map((v) => ({ ...v, lastEventAt: v.lastEventAt === undefined ? now : v.lastEventAt })) } as never);
    useApp.setState((st) => ({ sessions: st.sessions.map((v) => (v.id === 'ok' || v.id === 'cl' || v.id === 'hid' ? { ...v, lastEventAt: now } : v)) }) as never);
    wrap(createElement(TriageButton));
    await waitFor(() => expect(screen.getByTestId('triage-count').textContent).toBe('1'));
  });

  it('T does nothing while typing, in a terminal or a dialog, with a modifier, held down, or as the second key of G then T', async () => {
    wrap(createElement(TriageButton));
    const ta = document.createElement('textarea'); document.body.append(ta);
    press('t', ta);
    const term = document.createElement('div'); term.className = 'xterm'; const inner = document.createElement('textarea'); term.append(inner); document.body.append(term);
    press('t', inner);
    press('t', document.body, { ctrlKey: true });
    press('t', document.body, { metaKey: true });
    press('t', document.body, { repeat: true });
    press('g'); press('t'); // Terminal's G then T
    expect(screen.queryByTestId('triage-run')).toBeNull();
    const dlg = document.createElement('div'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); document.body.append(dlg);
    press('t');
    expect(screen.queryByTestId('triage-run')).toBeNull();
    dlg.remove();
    await act(async () => { await new Promise((r) => setTimeout(r, 1600)); });
    press('t'); // a G long ago does not count
    expect(await screen.findByTestId('triage-run')).toBeTruthy();
  });

  it('starting a walk answers nothing and sends nothing', async () => {
    useApp.setState({ sessions: [sess('p', 1000)] } as never);
    wrap(createElement(TriageButton));
    press('t');
    await screen.findByTestId('triage-card');
    expect(h.answered).toEqual([]);
    expect(h.calls.filter((c) => c.includes('/keys') || c.includes('/messages') || c.includes('/clear'))).toEqual([]);
  });
});

describe.skipIf(!reactDevBuild)('where the feature shows', () => {
  const info = (on: boolean) => [{ id: 'triage-run', title: 'Triage Run', description: '', group: 'sess', edition: 'both', on, switchable: true }] as never;

  it('its top bar entry is drawn only while the feature is on', () => {
    expect(pickEntries(WEB_FEATURES, info(true), 'topbar.item').filter((e) => e.feature === 'triage-run').length).toBe(1);
    expect(pickEntries(WEB_FEATURES, info(false), 'topbar.item').filter((e) => e.feature === 'triage-run')).toEqual([]);
  });

  it('the cheat sheet lists T only while the feature is on', () => {
    for (const on of [true, false]) {
      setFeatures(info(on));
      const { unmount } = render(createElement(Shortcuts));
      act(() => { fireEvent.keyDown(document.body, { key: '?' }); });
      const sheet = screen.getByRole('dialog', { name: 'Keyboard shortcuts' }).textContent!;
      expect(/Triage Run: walk through everything waiting/.test(sheet)).toBe(on);
      unmount();
    }
  });

  it('passes the accessibility scan with a permission card up', async () => {
    useApp.setState({ sessions: [sess('p', 1000)] } as never);
    const run = await drawAndScan(createElement(TriageRun, { onClose: () => undefined }));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});
