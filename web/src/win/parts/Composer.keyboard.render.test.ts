import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Composer.keyboard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});
vi.mock('./MicButton', () => ({ default: () => null }));

const { default: Composer } = await import('./Composer');
const { useApp } = await import('../../store/app');

const session = { id: 'S-kb', tmux: 'cw-p-kb', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], sessions: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); });

// A tablet: the on-screen keyboard shrinks the page, and the message box must stay above it.
// The picture strip (Mark up pictures, 2026-10-16) added about 96 px over the box that nothing could take back, so with
// the keyboard up the box ended below the bottom of the window (e2e/v2-upload-keyboard.spec.ts: 650 against 554). jsdom
// lays nothing out, so this checks the rules that let the strip give up its height first; the e2e measures the real thing.
describe.skipIf(!reactDevBuild)('the message box stays on screen in a short window (tablet keyboard)', () => {
  it('the message box column may shrink, and the picture strip is the part that does, scrolling instead of pushing the box down', () => {
    localStorage.setItem('cw-draft:S-kb', 'look at /p/.codeworks/uploads/shot.png and /p/.codeworks/uploads/notes.txt');
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session })));
    const strip = screen.getByTestId('composer-pictures');
    expect(screen.getAllByTestId('composer-picture')).toHaveLength(1);
    const st = getComputedStyle(strip);
    expect(st.overflowY).toBe('auto');
    expect(st.minHeight).toBe('0px');
    expect(st.flexShrink).toBe('1');
    // Its column (the Composer) is a flex column that can be shorter than its content, so the strip's shrinking counts.
    const wrap = strip.parentElement!;
    const ws = getComputedStyle(wrap);
    expect(ws.display).toBe('flex');
    expect(ws.flexDirection).toBe('column');
    expect(ws.minHeight).toBe('0px');
    // The box's own row keeps its full height (no zero minimum, nothing hidden).
    const row = screen.getByRole('textbox').closest('div')!;
    expect(row.parentElement).toBe(wrap);
    expect(getComputedStyle(row).minHeight).not.toBe('0px');
  });
});

describe.skipIf(!reactDevBuild)('a short window folds the message box down', () => {
  it('the tools fold behind one button, the box takes one line and Send sits beside it', () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session, short: true })));
    expect(screen.getByTestId('composer-tools').style.display).toBe('none');
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.rows).toBe(1);
    expect(box.placeholder).toBe('Message Claude…');
    expect(getComputedStyle(screen.getByTestId('composer-send-row')).flexDirection).toBe('row');
    fireEvent.click(screen.getByTestId('composer-tools-toggle'));
    expect(screen.getByTestId('composer-tools').style.display).toBe('');
  });

  it('at full height nothing folds', () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session })));
    expect(screen.queryByTestId('composer-tools-toggle')).toBeNull();
    expect(screen.getByTestId('composer-tools').style.display).toBe('');
  });
});
