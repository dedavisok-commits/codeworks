import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Settings } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Board/BoardEditor.libraries.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

/** Where Excalidraw 0.18.1's "Browse libraries" link goes (LibraryMenuBrowseButton). */
const h = vi.hoisted(() => ({ libraries: 'https://libraries.excalidraw.com/?target=_blank&referrer=https://serverhost:7443/&useHash=true&token=t1&theme=dark&version=2' }));

// Excalidraw is a stand-in that draws its Library sidebar's link the way 0.18.1 does (a named target and no rel), and
// one of its own buttons.
vi.mock('@excalidraw/excalidraw', async () => {
  const { createElement: el, Fragment } = await import('react');
  return {
    Excalidraw: () => el(Fragment, null,
      el('a', { className: 'library-menu-browse-button', href: h.libraries, target: '_excalidraw_libraries' }, el('span', null, 'Browse libraries')),
      el('button', { type: 'button' }, 'Library menu')),
    CaptureUpdateAction: { IMMEDIATELY: 'IMMEDIATELY', NEVER: 'NEVER', EVENTUALLY: 'EVENTUALLY' },
    exportToBlob: async () => new Blob(['png'], { type: 'image/png' }),
    getSceneVersion: () => 0,
    restoreElements: (els: unknown[]) => els,
    serializeAsJSON: () => '{"elements":[]}',
  };
});
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  api: vi.fn(async () => ({ scene: { elements: [] }, hash: 'h1' })),
}));

const { default: BoardEditor } = await import('./BoardEditor');
const { useApp } = await import('../../store/app');

const show = () => render(createElement(BoardEditor, { project: 'test', name: 'Plan', theme: 'dark', onStatus: () => undefined }));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useApp.setState({ settings: null });
});

describe.skipIf(!reactDevBuild)("the board's Browse libraries link", () => {
  it('opens the library site the way Settings opens links, with no handle on CodeWorks (noopener)', async () => {
    useApp.setState({ settings: { linkTarget: 'tab' } as Settings });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    show();
    // The link's own navigation (its named target would keep window.opener) never happens.
    expect(fireEvent.click(await screen.findByText('Browse libraries'))).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(h.libraries, '_blank', 'noopener,noreferrer');
  });

  it('opens in a new window when Settings says so, and before the settings have loaded', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    for (const settings of [{ linkTarget: 'window' } as Settings, null]) {
      useApp.setState({ settings });
      show();
      expect(fireEvent.click(await screen.findByText('Browse libraries'))).toBe(false);
      expect(open).toHaveBeenLastCalledWith(h.libraries, '_blank', expect.stringMatching(/^noopener,noreferrer,popup,/));
      cleanup();
    }
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('leaves every other click on the board alone', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    show();
    expect(fireEvent.click(await screen.findByText('Library menu'))).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });
});
