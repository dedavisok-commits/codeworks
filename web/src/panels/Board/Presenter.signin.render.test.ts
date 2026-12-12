import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, Fragment } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Board/Presenter.signin.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// The board's runtime is a stand-in: the scene is read once per board, and each slide is drawn as an empty SVG.
vi.mock('./StylePanel', () => {
  const read = new WeakMap<object, unknown>();
  return {
    useSceneSelector: (getApi: () => object | null, select: (a: object) => unknown) => {
      const a = getApi();
      if (!a) return null;
      if (!read.has(a)) read.set(a, select(a));
      return read.get(a);
    },
    loadExcalidraw: async () => ({ exportToSvg: async () => document.createElementNS('http://www.w3.org/2000/svg', 'svg') }),
  };
});

const { default: Presenter } = await import('./Presenter');
const { default: Login } = await import('../../shell/Login');

const frame = (id: string, x: number, name: string) =>
  ({ id, type: 'frame', name, x, y: 0, width: 100, height: 80, angle: 0, version: 1, versionNonce: 1, isDeleted: false, frameId: null });
const board = { getSceneElements: () => [frame('f1', 0, 'Intro'), frame('f2', 200, 'Plan')], getFiles: () => ({}) };

beforeEach(() => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); // jsdom draws nothing
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  try { localStorage.clear(); } catch { /* blocked */ }
});

describe.skipIf(!reactDevBuild)('a board presentation when the login runs out (the sign-in comes up over it)', () => {
  it('keys typed into the sign-in reach it; the presentation ignores them, and takes its keys again afterwards', async () => {
    const onClose = vi.fn();
    const page = (signedOut: boolean) => createElement(Fragment, null,
      createElement(Presenter, { getApi: () => board as never, project: 'test', name: 'Plan', theme: 'dark', notify: () => undefined, onClose }),
      signedOut ? createElement(Login, { lapsed: true, onDone: () => undefined }) : null);
    const { rerender } = render(page(false));
    const presenter = screen.getByTestId('board-presenter');
    await waitFor(() => expect(presenter.textContent).toContain('1 / 2 · Intro'));
    const background = presenter.style.background;

    rerender(page(true)); // the login runs out mid-presentation
    const dialog = await screen.findByTestId('login-lapsed');
    expect(dialog.hasAttribute('data-cw-signin')).toBe(true);
    const password = within(dialog).getByLabelText('Password');
    const reached: string[] = [];
    for (const t of ['keydown', 'keyup', 'paste'] as const) password.addEventListener(t, (e) => { reached.push(t === 'paste' ? t : `${t} ${(e as KeyboardEvent).key}`); });

    // Digits, Enter, Backspace, Space and letters are the presenter's keys too; in the password field they are typing.
    const keys = ['2', 'Enter', 'Backspace', ' ', 'l', 'b', 'f', 'g', 'n', 'p', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
    for (const key of keys) {
      expect(fireEvent.keyDown(password, { key }), `${key} was held back`).toBe(true);
      fireEvent.keyUp(password, { key });
    }
    fireEvent.keyDown(password, { key: 'Escape' }); // the dialog's own: an alert dialog stays up
    fireEvent.paste(password);
    expect(reached).toEqual([...keys.flatMap((k) => [`keydown ${k}`, `keyup ${k}`]), 'keydown Escape', 'paste']);

    // Underneath, the presentation didn't jump, move, change its background or end.
    expect(presenter.textContent).toContain('1 / 2 · Intro');
    expect(presenter.textContent).not.toContain('Go to slide');
    expect(presenter.style.background).toBe(background);
    expect(presenter.querySelector('[aria-pressed="true"]')).toBeNull(); // laser and overview still off
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('login-lapsed')).toBe(dialog);

    rerender(page(false)); // signed in again: the presentation has its keys back
    await waitFor(() => expect(screen.queryByTestId('login-lapsed')).toBeNull());
    expect(fireEvent.keyDown(presenter, { key: '2' })).toBe(false);
    expect(presenter.textContent).toContain('Go to slide 2');
    fireEvent.keyDown(presenter, { key: 'Enter' });
    await waitFor(() => expect(presenter.textContent).toContain('2 / 2 · Plan'));
    fireEvent.keyDown(presenter, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
