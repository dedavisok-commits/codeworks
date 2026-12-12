import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';

// The real openPanel (layout/dock.ts) runs here, so a shortcut is checked all the way to the page it opens.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/shell/Shortcuts.sheet.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../win/pages/Workbook', () => ({ ensureWindow: () => undefined }));
const { default: Shortcuts } = await import('./Shortcuts');
const { useNav } = await import('../win/nav');
const { useApp } = await import('../store/app');

const key = (k: string, el: Element = document.body) => act(() => { fireEvent.keyDown(el, { key: k }); });
const page = () => useNav.getState().route.page;
const sheet = () => screen.queryByRole('dialog', { name: 'Keyboard shortcuts' });
let now = 1_000_000;

beforeEach(() => {
  document.body.classList.add('win');
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  useApp.setState({ sessions: [], activeTmux: null });
  useNav.getState().go({ page: 'home' });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.classList.remove('win'); });

describe.skipIf(!reactDevBuild)('the Keyboard shortcuts sheet', () => {
  it('pressing ? opens the Keyboard shortcuts sheet, which lists Ctrl+Shift+F as Search the scrollback', () => {
    render(createElement(Shortcuts));
    expect(sheet()).toBeNull();
    key('?');
    const s = sheet();
    expect(s).not.toBeNull();
    const k = within(s!).getByText('Ctrl+Shift+F');
    expect(k.nextElementSibling?.textContent).toBe('Search the scrollback');
  });

  it('Escape closes the Keyboard shortcuts sheet', () => {
    render(createElement(Shortcuts));
    key('?');
    expect(sheet()).not.toBeNull();
    key('Escape');
    expect(sheet()).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('G then a letter goes to a view', () => {
  it('G then S goes to the System view', () => {
    render(createElement(Shortcuts));
    key('g'); key('s');
    expect(page()).toBe('system');
  });

  it('the second key still works just inside 1500 ms after G', () => {
    render(createElement(Shortcuts));
    key('g');
    now += 1499;
    key('s');
    expect(page()).toBe('system');
  });

  it('after 1500 ms the second key no longer does anything', () => {
    render(createElement(Shortcuts));
    key('g');
    now += 1500;
    key('s');
    expect(page()).toBe('home');
    now += 5000;
    key('a');
    expect(page()).toBe('home');
  });

  it('G then A goes to the Activity view and G then comma goes to Settings', () => {
    render(createElement(Shortcuts));
    key('g'); key('a');
    expect(page()).toBe('activity');
    key('g'); key(',');
    expect(page()).toBe('settings');
  });
});
