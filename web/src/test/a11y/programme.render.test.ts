import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

// The accessibility programme's pieces: the two per-device choices, the one-key shortcuts they turn off, the spoken
// announcements, and the motion rules in win.css. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/test/a11y/programme.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn(async () => ({})) }));

const css = (await import('node:fs')).readFileSync(`${process.cwd()}/src/win/win.css`, 'utf8'); // vitest runs from web/
const prefs = await import('../../lib/a11yPrefs');
const { default: Accessibility } = await import('../../panels/Settings/Accessibility');
const { default: Shortcuts } = await import('../../shell/Shortcuts');
const { default: Announcer, announcementFor } = await import('../../components/Announcer');
const { useApp } = await import('../../store/app');

beforeEach(() => { localStorage.clear(); document.body.className = ''; });
afterEach(() => { cleanup(); localStorage.clear(); document.body.className = ''; });

describe('the choices', () => {
  it('are kept on this device, and calm tabs put a class on the page', () => {
    expect(prefs.readPref(prefs.PREF_CALM)).toBe(false);
    prefs.setPref(prefs.PREF_CALM, true);
    expect(localStorage.getItem('cw-calm-tabs')).toBe('1');
    expect(document.body.classList.contains('cw-calm')).toBe(true);
    prefs.setPref(prefs.PREF_CALM, false);
    expect(document.body.classList.contains('cw-calm')).toBe(false);
    expect(prefs.singleKeysOff()).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the Settings card and the shortcuts', () => {
  it('the card has two labelled checkboxes that flip the choices', () => {
    render(createElement(Accessibility));
    const calm = screen.getByLabelText('Calm, high-contrast tabs') as HTMLInputElement;
    const rm = screen.getByLabelText("Follow my computer's reduce-motion for tabs") as HTMLInputElement;
    expect(rm.checked).toBe(false);
    fireEvent.click(rm);
    expect(prefs.readPref(prefs.PREF_RM_TABS)).toBe(true);
    expect(document.body.classList.contains('cw-rm')).toBe(true);
    fireEvent.click(rm);
    expect(document.body.classList.contains('cw-rm')).toBe(false);
    const keys = screen.getByLabelText('Turn off one-key shortcuts') as HTMLInputElement;
    expect([calm.checked, keys.checked]).toEqual([false, false]);
    fireEvent.click(calm); fireEvent.click(keys);
    expect([prefs.readPref(prefs.PREF_CALM), prefs.singleKeysOff()]).toEqual([true, true]);
    expect(document.body.classList.contains('cw-calm')).toBe(true);
  });

  it('? opens the cheat sheet, and does nothing once the one-key shortcuts are off (Escape and Ctrl keys are not affected)', () => {
    render(createElement(Shortcuts));
    const press = (key: string, init: KeyboardEventInit = {}) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init })); });
    press('?');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeNull();
    press('Escape');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
    prefs.setPref(prefs.PREF_KEYS_OFF, true);
    let newSession = 0;
    const count = () => { newSession++; };
    window.addEventListener('cw-new-session', count);
    press('?'); press('n');
    window.removeEventListener('cw-new-session', count);
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
    expect(newSession).toBe(0);
  });
});

describe('the announcer', () => {
  it('says needs you, an error and finished once each, in plain words, and not what was already true', () => {
    expect(announcementFor('working', { status: 'needs_input' }, 'lesson')).toBe('lesson needs you.');
    expect(announcementFor('working', { status: 'failed' }, 'lesson')).toBe('lesson stopped with an error.');
    expect(announcementFor('working', { status: 'idle' }, 'lesson')).toBe('lesson finished.');
    expect(announcementFor('idle', { status: 'idle' }, 'lesson')).toBe('');
    expect(announcementFor(undefined, { status: 'working' }, 'lesson')).toBe('');
  });

  const ses = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, name: id, status, project: 'p', cwd: '/srv/p', tmux: `cw-${id}`, since: 0, activity: '', subagents: [], tasks: [], ...extra }) as never;
  const live = () => screen.getByTestId('announcer');
  beforeEach(() => { vi.stubGlobal('requestAnimationFrame', (f: () => void) => { f(); return 0; }); useApp.setState({ connected: true, health: {} as never, showHidden: false, sessions: [] }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it.skipIf(!reactDevBuild)('is a hidden polite live region; the first list (even with sessions waiting) is silent, and a change is spoken', () => {
    useApp.setState({ sessions: [ses('a', 'needs_input'), ses('b', 'working')] });
    render(createElement(Announcer));
    expect(live().getAttribute('aria-live')).toBe('polite');
    expect(live().getAttribute('role')).toBe('status');
    expect(live().textContent).toBe('');
    act(() => { useApp.setState({ sessions: [ses('a', 'needs_input'), ses('b', 'needs_input')] }); });
    expect(live().textContent).toBe('b needs you.');
  });

  it.skipIf(!reactDevBuild)('waits for the server: nothing is spoken for the list that arrives on a load or a reconnect', () => {
    useApp.setState({ connected: false, health: null, sessions: [] });
    render(createElement(Announcer));
    act(() => { useApp.setState({ connected: true, health: {} as never, sessions: [ses('a', 'needs_input')] }); });
    expect(live().textContent).toBe('');
    act(() => { useApp.setState({ connected: false }); });
    act(() => { useApp.setState({ connected: true, sessions: [ses('a', 'needs_input'), ses('c', 'needs_input')] }); });
    expect(live().textContent).toBe(''); // the list after a reconnect is a first list again
  });

  it.skipIf(!reactDevBuild)('names no hidden session, no test session and no finished helper; says "and N more" past three; says a repeat again', () => {
    useApp.setState({ sessions: [ses('a', 'working', { hidden: true }), ses('h', 'working', { helper: { of: 'x' } }), ses('w', 'working')] });
    render(createElement(Announcer));
    act(() => { useApp.setState({ sessions: [ses('a', 'needs_input', { hidden: true }), ses('h', 'idle', { helper: { of: 'x' } }), ses('w', 'idle')] }); });
    expect(live().textContent).toBe('w finished.');
    act(() => { useApp.setState({ sessions: [ses('a', 'needs_input', { hidden: true }), ses('h', 'idle', { helper: { of: 'x' } }), ses('w', 'working')] }); });
    act(() => { useApp.setState({ sessions: [ses('a', 'needs_input', { hidden: true }), ses('h', 'idle', { helper: { of: 'x' } }), ses('w', 'idle')] }); });
    expect(live().textContent).toBe('w finished.'); // spoken again: the area was emptied first
    const five = ['1', '2', '3', '4', '5'];
    act(() => { useApp.setState({ sessions: five.map((i) => ses(i, 'working')) }); });
    act(() => { useApp.setState({ sessions: five.map((i) => ses(i, 'needs_input')) }); });
    expect(live().textContent).toBe('1 needs you. 2 needs you. 3 needs you. And 2 more.');
  });
});

describe('win.css', () => {
  it('stops the blinking under reduced motion without losing the cue, and has the calm tabs', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n  .cw-flash'));
    expect(reduced).toContain('body.win.cw-rm .cw-tab.cw-tab-needs { animation: none;'); // only when this device opts in
    expect(reduced).not.toMatch(/\n {2}body\.win \.cw-tab/); // the owner's tabs are never changed by the system setting alone
    expect(reduced).toContain('box-shadow: inset 0 -4px 0'); // a shape cue, not colour alone
    expect(css).toContain('body.win.cw-calm .cw-tab.cw-tab-needs');
    expect(css).toMatch(/body\.win\.cw-calm \.cw-tab\.cw-tab-on \{ background: #1d4ed8; color: #fff; \}/);
  });
});
