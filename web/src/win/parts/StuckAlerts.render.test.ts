import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView, StuckSign, StuckState } from '../../lib/types';

// The title bar's "may be stuck" alert (server/src/services/stuck.ts). Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/StuckAlerts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }>, fail: null as Error | null }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, opts: { body?: unknown } = {}) => { h.calls.push({ path, body: opts.body }); if (h.fail) throw h.fail; return { ok: true }; },
}));

const { default: StuckAlerts, StuckTabMark } = await import('./StuckAlerts');
const { stuckRows, alertText, tabText } = await import('./stuck');
const { useApp } = await import('../../store/app');

const T = Date.UTC(2026, 9, 16, 7, 5);
const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, name: id, project: 'p', cwd: '/srv/www/p', status: 'working', since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...extra,
});
const sign = (kind: StuckSign['kind'], text: string, key: string = kind): StuckSign => ({ kind, text, since: T, key });
const state = (sessions: StuckState['sessions']): StuckState => ({ at: T, sessions });
const label = (s: SessionView) => s.name ?? s.id;
const opened: string[] = [];
const view = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(StuckAlerts, { label, open: (s: SessionView) => opened.push(s.id) }));
const alert = () => screen.queryByTestId('stuck-alert');
const shown: string[] = [];
class FakeNotification { static permission = 'granted'; constructor(title: string, o?: { body?: string }) { shown.push(`${title} | ${o?.body}`); } }

afterEach(() => {
  cleanup(); h.calls.length = 0; h.fail = null; opened.length = 0; shown.length = 0; localStorage.clear(); vi.unstubAllGlobals();
  useApp.setState({ sessions: [], stuck: null, showHidden: false, connected: false, settings: null, health: null });
});

describe('the words and which sessions', () => {
  it('only working sessions, never test sessions, in the sessions list\'s order', () => {
    const st = state({ a: [sign('quiet', 'q')], b: [sign('over', 'o')], c: [sign('quiet', 'q')], d: [], e: [sign('quiet', 'q')] });
    const rows = stuckRows(st, [sess('b'), sess('a'), sess('c', { status: 'idle' }), sess('d'), sess('e', { test: true }), sess('f', { hostDown: true })]);
    expect(rows.map((r) => r.session.id)).toEqual(['b', 'a']);
    expect(stuckRows(null, [sess('a')])).toEqual([]);
    expect(alertText(rows.slice(0, 1), label)).toBe('b: may be stuck');
    expect(alertText(rows, label)).toBe('2 sessions may be stuck');
    expect(tabText([sign('quiet', 'Nothing from Claude for 15 min, and no command running')])).toBe('May be stuck: Nothing from Claude for 15 min, and no command running');
    expect(tabText([sign('quiet', 'A'), sign('over', 'B')])).toBe('May be stuck: A (+1 more)');
    expect(tabText(undefined)).toBe('');
  });
});

describe.skipIf(!reactDevBuild)('may be stuck alert', () => {
  it('hidden until a working session shows a sign; flashing red with the session and what was seen', () => {
    useApp.setState({ sessions: [sess('webapp-2')] });
    render(view());
    expect(alert()).toBeNull();
    act(() => useApp.setState({ stuck: state({}) }));
    expect(alert()).toBeNull();
    act(() => useApp.setState({ stuck: state({ 'webapp-2': [sign('failing', 'The same command failed 3 times in a row: npm test')] }) }));
    const b = alert()!;
    expect(b.textContent).toBe('webapp-2: may be stuck');
    expect(b.className).toMatch(/cw-flash-red/);
    expect(b.getAttribute('title')).toMatch(/^webapp-2: The same command failed 3 times in a row: npm test \(since .+\)$/);
    act(() => useApp.setState({ sessions: [sess('webapp-2', { status: 'idle' })] }));
    expect(alert()).toBeNull(); // went idle: gone at once
  });

  it('a hidden session raises no alert, and turning "Show them" on or off takes effect at once', () => {
    useApp.setState({ sessions: [sess('quiet-one', { hidden: true })], stuck: state({ 'quiet-one': [sign('quiet', 'q')] }), showHidden: false });
    render(view());
    expect(alert()).toBeNull();
    act(() => useApp.setState({ showHidden: true }));
    expect(alert()!.textContent).toBe('quiet-one: may be stuck');
    act(() => useApp.setState({ showHidden: false }));
    expect(alert()).toBeNull();
  });

  it('click: each session with what was seen; Open, Stop Claude (Esc) and Not stuck only when clicked', async () => {
    useApp.setState({
      sessions: [sess('one'), sess('two', { tmux: undefined, source: 'external' })],
      stuck: state({ one: [sign('quiet', 'Nothing from Claude for 15 min, and no command running'), sign('over', 'Step 2 has had 1 h of work')], two: [sign('retrying', 'An API error, retrying')] }),
    });
    render(view());
    expect(alert()!.textContent).toBe('2 sessions may be stuck');
    expect(h.calls).toEqual([]); // nothing is ever sent by itself
    fireEvent.click(alert()!);
    const rows = await screen.findAllByTestId('stuck-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^oneNothing from Claude for 15 min, and no command running \(since .+\)Step 2 has had 1 h of work \(since .+\)OpenStop ClaudeNot stuck$/),
      expect.stringMatching(/^twoAn API error, retrying \(since .+\)OpenStop ClaudeNot stuck$/),
    ]);
    // A session outside CodeWorks can't be opened or stopped from here.
    expect((within(rows[1]).getByText('Open').closest('button') as HTMLButtonElement).disabled).toBe(true);
    expect((within(rows[1]).getByText('Stop Claude').closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(rows[0]).getByText('Stop Claude'));
    await waitFor(() => expect(within(screen.getAllByTestId('stuck-row')[0]).queryByText('Esc sent')).not.toBeNull());
    expect(h.calls).toEqual([{ path: '/api/sessions/cw-one/keys', body: { keys: ['Escape'] } }]);
    fireEvent.click(within(screen.getAllByTestId('stuck-row')[1]).getByText('Not stuck'));
    expect(h.calls[1]).toEqual({ path: '/api/stuck/dismiss', body: { id: 'two' } });
    fireEvent.click(within(screen.getAllByTestId('stuck-row')[0]).getByText('Open'));
    expect(opened).toEqual(['one']);
  });

  it('says why when Stop Claude fails', async () => {
    useApp.setState({ sessions: [sess('one')], stuck: state({ one: [sign('quiet', 'q')] }) });
    render(view());
    fireEvent.click(alert()!);
    h.fail = new Error('No such session');
    fireEvent.click(within((await screen.findAllByTestId('stuck-row'))[0]).getByText('Stop Claude'));
    expect(await screen.findByText('No such session')).toBeTruthy();
  });

  it('one notification per new sign, none on first load, none for a test session', () => {
    vi.stubGlobal('Notification', FakeNotification);
    useApp.setState({ connected: true, settings: { notifications: true } as never, health: {} as never, sessions: [sess('one'), sess('e2e', { test: true })], stuck: state({ one: [sign('quiet', 'old', 'k1')] }) });
    render(view());
    expect(shown).toEqual([]); // there before this window opened
    act(() => useApp.setState({ stuck: state({ one: [sign('quiet', 'old', 'k1')], e2e: [sign('quiet', 'x', 'k9')] }) }));
    expect(shown).toEqual([]);
    act(() => useApp.setState({ stuck: state({ one: [sign('quiet', 'old', 'k1'), sign('over', 'Step 3 is way over', 'k2')] }) }));
    expect(shown).toEqual(['CodeWorks: a session may be stuck | one: Step 3 is way over']);
    act(() => useApp.setState({ stuck: state({ one: [sign('quiet', 'old', 'k1'), sign('over', 'Step 3 is way over', 'k2')] }) }));
    expect(shown).toHaveLength(1);
  });
});

describe.skipIf(!reactDevBuild)('the worksheet tab mark', () => {
  const mark = (s?: SessionView) => { cleanup(); render(createElement('div', { className: 'cw-tab' }, createElement(StuckTabMark, { session: s }))); return screen.queryByTestId('sheet-stuck'); };

  it('a sign in the tab\'s own text colour, only while the session is working and shows a sign', () => {
    useApp.setState({ stuck: state({ one: [sign('quiet', 'Nothing from Claude for 15 min, and no command running')] }) });
    const m = mark(sess('one'))!;
    expect(m.textContent).toBe('⚠︎');
    expect(m.getAttribute('aria-label')).toBe('May be stuck: Nothing from Claude for 15 min, and no command running');
    expect(m.style.color).toBe('inherit');
    expect(m.style.background).toBe('');
    expect(m.className).toBe('');
    expect(mark(sess('one', { status: 'idle' }))).toBeNull();
    expect(mark(sess('one', { hostDown: true }))).toBeNull();
    expect(mark(sess('two'))).toBeNull();
    expect(mark(undefined)).toBeNull();
  });

  it('a stop sign: Show the screen reveals the masked copy, Open opens the worksheet, and nothing is sent by itself', async () => {
    const screenText = " Do you want to turn on fast mode?\n ❯ Turn it on\n   Not now\n Enter to confirm · Esc to cancel";
    useApp.setState({
      sessions: [sess('one')],
      stuck: state({ one: [{ ...sign('stop', "Claude Code stopped at a screen CodeWorks doesn't know, 1 min", 'stop:1'), screen: screenText }] }),
    });
    render(view());
    fireEvent.click(alert()!);
    const row = (await screen.findAllByTestId('stuck-row'))[0];
    expect(within(row).queryByTestId('stuck-screen')).toBeNull();
    expect(within(row).getByText('Open')).toBeTruthy();
    fireEvent.click(within(row).getByText('Show the screen'));
    expect(within(row).getByTestId('stuck-screen').textContent).toBe(screenText);
    fireEvent.click(within(row).getByText('Hide the screen'));
    expect(within(row).queryByTestId('stuck-screen')).toBeNull();
    fireEvent.click(within(row).getByText('Open'));
    expect(opened).toEqual(['one']);
    expect(h.calls).toEqual([]);
  });

  it('a sign with no screen has no Show the screen part, and its button stays Open', async () => {
    useApp.setState({ sessions: [sess('one')], stuck: state({ one: [sign('quiet', 'q')] }) });
    render(view());
    fireEvent.click(alert()!);
    const row = (await screen.findAllByTestId('stuck-row'))[0];
    expect(within(row).queryByText('Show the screen')).toBeNull();
    expect(within(row).getByText('Open')).toBeTruthy();
  });
});
