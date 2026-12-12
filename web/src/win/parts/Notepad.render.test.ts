import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Notepad.render.test.ts
// The one warning line when a note looks like it holds a key or password (the server's check: `secretish`).

const PROJECT = '/srv/www/test';
const NOTE = `${PROJECT}/.codeworks/notes/keys.md`;
let secretOnDisk = true;
let secretOnSave = false;
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, init?: { method?: string; body?: { text?: string } }) => {
      if (p.startsWith('/api/notes?')) return { notes: [{ name: 'keys', mtime: 1, size: 10, preview: 'x' }] };
      if (p.startsWith('/api/notes/read') && p.includes('hashOnly=1')) return { hash: 'h1', mtime: 1 };
      if (p.startsWith('/api/notes/read')) return { text: 'API_KEY=…', hash: 'h1', path: NOTE, mtime: 1, secretish: secretOnDisk };
      if (p === '/api/notes/write' && init?.method === 'PUT') return { hash: 'h2', path: NOTE, secretish: secretOnSave };
      return {};
    }),
  };
});

const { default: NotepadView, SECRET_WARNING } = await import('./Notepad');

const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NotepadView, { session, project: PROJECT })));

// jsdom has no ResizeObserver (Fluent's MessageBar uses it): one that never fires.
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); secretOnDisk = true; secretOnSave = false; });

describe('Notepad: a note that looks like it holds a key or password', () => {
  it('shows one warning line that Give to Claude would send it, and drops it once the saved text no longer looks like one', async () => {
    show();
    expect((await screen.findByTestId('notepad-secret')).textContent).toBe(SECRET_WARNING);
    expect(SECRET_WARNING).toBe('This note looks like it holds a key or password: Give to Claude would send it to Claude.');
    fireEvent.change(screen.getByLabelText('Note text'), { target: { value: 'just a plan' } });
    fireEvent.click(screen.getByLabelText('Save'));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('notepad-secret')).toBeNull();
  });

  it('shows nothing for an ordinary note', async () => {
    secretOnDisk = false;
    show();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(screen.queryByTestId('notepad-secret')).toBeNull();
  });
});
