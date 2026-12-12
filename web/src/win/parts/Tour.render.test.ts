import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import Tour from './Tour';
import { useTour } from './tour';
import { useApp } from '../../store/app';
import { useNav } from '../nav';
import { useWorkbook } from '../workbook';
import { setFeatures } from '../../features/state';
import { useWindowFilter } from '../windowFilter';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Tour.render.test.ts

const puts: unknown[] = [];
const sized = (el: Element) => { (el as HTMLElement).getBoundingClientRect = () => ({ left: 20, top: 20, width: 120, height: 30, right: 140, bottom: 50, x: 20, y: 20, toJSON() {} }); };

function page(withTerminal: boolean) {
  document.body.innerHTML = `<nav><button data-tour="help">Help</button></nav><button data-tour="add-window">Add window</button>${withTerminal ? '<div data-view="terminal"></div>' : ''}<footer aria-label="Open sessions"></footer>`;
  document.body.querySelectorAll('button, [data-view], footer').forEach(sized);
}
const mount = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Tour)));
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

beforeEach(() => {
  puts.length = 0;
  localStorage.setItem('cw-test-tour', '1');
  vi.stubGlobal('fetch', vi.fn(async (_p: string, init?: RequestInit) => {
    if (init?.method === 'PUT') puts.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ tourDone: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  useNav.setState({ route: { page: 'sessions' } } as never);
  useWorkbook.setState({ sheets: [{ sessionId: 's' }] } as never);
  useApp.setState({ settings: { tourDone: false } } as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); document.body.innerHTML = ''; useWorkbook.setState({ sheets: [] } as never); });

describe('first-run tour', () => {
  it('shows by itself, skips steps with no element, saves tourDone on Finish, and not again after', async () => {
    page(false);
    const { unmount } = mount();
    await settle();
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
    // Sessions tab, the Add window button (stands in for step 4), Add window, Help: the conversation and terminal steps are skipped.
    expect(screen.getByText('Your sessions')).toBeTruthy();
    expect(screen.getByText(/Step 1 of 4/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(puts).toEqual([{ tourDone: true }]);
    unmount();
    mount();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Esc skips and still saves tourDone; focus is on the card', async () => {
    page(true);
    mount();
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    fireEvent.keyDown(document, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(puts).toEqual([{ tourDone: true }]);
  });

  it('does not show once tourDone is set, or with cw-no-tour=1', async () => {
    page(true);
    useApp.setState({ settings: { tourDone: true } } as never);
    mount();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    useApp.setState({ settings: { tourDone: false } } as never);
    localStorage.setItem('cw-no-tour', '1');
    mount();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a replay works when the tour is done, and changes nothing on the server', async () => {
    page(true);
    useApp.setState({ settings: { tourDone: true } } as never);
    useNav.setState({ route: { page: 'help' } } as never);
    mount();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useTour.getState().replay());
    await settle();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(useNav.getState().route.page).toBe('sessions');
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(puts).toEqual([]);
  });

  it('keeps the role it started with: the steps do not change under the card when the choice changes mid-tour', async () => {
    setFeatures([{ id: 'role-presets', title: 'Role presets', description: '', group: 'edu', edition: 'both', on: true, switchable: false }]);
    useWindowFilter.getState().setView({ role: 'guide', windows: ['conversation'], layout: 'guide' });
    try {
      page(false);
      document.body.insertAdjacentHTML('beforeend', '<div data-view="preview"></div>');
      sized(document.body.lastElementChild!);
      mount();
      await settle();
      expect(screen.getByText(/Step 1 of 4/)).toBeTruthy(); // sessions, Preview, Add window, Help
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(screen.getByText('Preview')).toBeTruthy();
      await act(async () => { useWindowFilter.getState().setView({ role: 'all', windows: null, layout: null }); });
      await settle();
      expect(screen.getByText('Preview')).toBeTruthy(); // still the guide's tour
      expect(screen.getByText(/Step 2 of 4/)).toBeTruthy();
    } finally { useWindowFilter.getState().setView({ role: null, windows: null, layout: null }); setFeatures([]); }
  });

  it('draws the Help step\'s outside link under its text: a new tab, no opener, no referrer, inside the card so Tab reaches it without leaving', async () => {
    page(false);
    mount();
    await settle();
    const last = () => screen.queryByRole('button', { name: 'Finish' });
    for (let i = 0; i < 10 && !last(); i++) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Help', { selector: 'h2' })).toBeTruthy();
    const link = screen.getByRole('link', { name: /Claude Code 101/ }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://academy.claude.com/courses/claude-code-101');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.getByTestId('tour-link').textContent).toBe('New to Claude Code? Anthropic has a free course: Claude Code 101 ↗(opens in a new tab)');
    expect(screen.getByRole('link', { name: 'Claude Code 101 (opens in a new tab)' })).toBe(link);
    expect(screen.getByTestId('tour').contains(link)).toBe(true);
  });
  it('draws no link on the other steps', async () => {
    page(false);
    mount();
    await settle();
    expect(screen.queryByTestId('tour-link')).toBeNull(); // step 1, Your sessions
  });
});
