import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The Code window: the three states in plain words, the editor frame,
// the add-ons list with Install / Remove, and that no word on screen is a Microsoft product name.
// Against a stand-in server.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Code.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method: string }> = [];
const srv = vi.hoisted(() => ({
  status: { installed: true, running: true, version: '4.144.0', pinnedVersion: '4.144.0', path: '/usr/bin/code-server' } as unknown,
  statusFail: '',
  ext: { items: [], others: [], busy: null } as { items: Array<Record<string, unknown>>; others: unknown[]; busy: string | null },
  extFail: '',
  actionFail: null as null | { status: number; message: string },
  hold: null as null | Promise<void>,
  clean: false,
}));
// The edition is fixed when the page is built; here a flag stands in for it.
vi.mock('../../profile', async (orig) => ({ ...(await orig<typeof import('../../profile')>()), get IS_CLEAN() { return srv.clean; } }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o?: { body?: unknown; method?: string }) => {
      const method = o?.method ?? (o?.body !== undefined ? 'POST' : 'GET');
      calls.push({ path: p, method });
      if (p === '/api/code/status') { if (srv.statusFail) throw new Error(srv.statusFail); return srv.status; }
      if (p === '/api/code/extensions') { if (srv.extFail) throw new Error(srv.extFail); return srv.ext; }
      const m = /^\/api\/code\/extensions\/([^/]+)\/(install|uninstall)$/.exec(p);
      if (m && method === 'POST') {
        if (srv.hold) await srv.hold;
        if (srv.actionFail) throw new real.ApiError(srv.actionFail.status, srv.actionFail.message);
        const id = decodeURIComponent(m[1]);
        srv.ext = { ...srv.ext, items: srv.ext.items.map((i) => (i.id === id ? { ...i, installed: m[2] === 'install' ? i.version : null } : i)) };
        return { ok: true, ...srv.ext };
      }
      return {};
    }),
  };
});

const { default: Code } = await import('./Code');

const PROJECT = '/srv/www/shop';
const session = () => ({ id: 'S1', tmux: 'cw-shop-1', name: 'Shop builder', project: 'shop', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as unknown as SessionView;
const ext = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Name of ${id}`, what: `What ${id} does.`, version: '1.0.0', platform: null, url: 'https://open-vsx.org/x', sha256: 'a'.repeat(64), licence: 'MIT', publisher: 'Pub', publisherVerified: true,
  preinstall: false, dependsOn: [], checked: { on: '2026-10-29', notes: 'read, clean' }, installed: null, ...over,
});
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Code, { session: session(), project: PROJECT, winId: 'w1' })));
const goAddons = async () => { fireEvent.click(screen.getByTestId('code-tab-addons')); await screen.findByTestId('code-addons'); };

let openSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  calls.length = 0;
  srv.status = { installed: true, running: true, version: '4.144.0', pinnedVersion: '4.144.0', path: '/usr/bin/code-server' };
  srv.clean = false; srv.statusFail = ''; srv.extFail = ''; srv.actionFail = null; srv.hold = null;
  srv.ext = { items: [], others: [], busy: null };
  openSpy = vi.fn();
  vi.stubGlobal('open', openSpy);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('the Code window', () => {
  it('running: the editor frame has the contract address, title and permissions, and no sandbox', async () => {
    show();
    const f = (await screen.findByTestId('code-frame')) as HTMLIFrameElement;
    expect(f.getAttribute('src')).toBe('/code-server/?folder=%2Fsrv%2Fwww%2Fshop');
    expect(f.getAttribute('title')).toBe('Code: shop');
    expect(f.getAttribute('allow')).toBe('clipboard-read; clipboard-write');
    expect(f.hasAttribute('sandbox')).toBe(false);
    expect(screen.getByTestId('code-bar').textContent).toBe('Code · runs code-server (free, open-source, MIT, by Coder) · not a Microsoft product');
    expect(calls[0]).toEqual({ path: '/api/code/status', method: 'GET' });
  });

  it('the bar has Editor, Add-ons, Reload and Open in a new tab', async () => {
    show();
    await screen.findByTestId('code-frame');
    expect(['code-tab-editor', 'code-tab-addons', 'code-reload', 'code-newtab'].map((t) => screen.getByTestId(t).textContent)).toEqual(['Editor', 'Add-ons', 'Reload', 'Open in a new tab']);
    fireEvent.click(screen.getByTestId('code-newtab'));
    expect(openSpy).toHaveBeenCalledWith('/code-server/?folder=%2Fsrv%2Fwww%2Fshop', '_blank', 'noopener');
  });

  it('Reload mounts the frame afresh and asks the status again', async () => {
    show();
    const before = await screen.findByTestId('code-frame');
    fireEvent.click(screen.getByTestId('code-reload'));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/code/status')).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('code-frame')).not.toBe(before));
  });

  it('not installed: says what it is, free and not Microsoft, and the install command for this box and the client servers tip', async () => {
    srv.status = { installed: false, running: false, version: '', pinnedVersion: '4.144.0', path: '' };
    show();
    const box = await screen.findByTestId('code-not-installed');
    expect(screen.queryByTestId('code-frame')).toBeNull();
    expect(box.textContent).toContain('free open-source software by Coder under the MIT licence');
    expect(box.textContent).toContain('installed at no charge');
    expect(box.textContent).toContain('It is not a Microsoft product.');
    expect(within(box).getByTestId('code-command').textContent).toBe('sudo deploy/dos/codeworks-code-install --user <you>');
    expect(box.textContent).toContain('press Add code-server on its row in the Client servers window');
  });

  it('not installed on a clean server: only asks whoever set the server up, and says what it is', async () => {
    srv.clean = true;
    srv.status = { installed: false, running: false, version: '', pinnedVersion: '4.144.0', path: '' };
    show();
    const box = await screen.findByTestId('code-not-installed');
    expect(within(box).getByTestId('code-ask-owner').textContent).toBe('code-server is not installed on this server yet. Ask whoever set up this server to add code-server: they have a button for it.');
    expect(box.textContent).toContain('It is not a Microsoft product.');
    expect(box.textContent).not.toContain('sudo');
    expect(box.textContent).not.toContain('Client servers');
  });

  it('installed but not running: the start command', async () => {
    srv.status = { installed: true, running: false, version: '4.144.0', pinnedVersion: '4.144.0', path: '/usr/bin/code-server' };
    show();
    const box = await screen.findByTestId('code-stopped');
    expect(box.textContent).toContain("isn't running");
    expect(within(box).getByTestId('code-command').textContent).toBe('sudo systemctl start codeworks-code');
    expect(screen.queryByTestId('code-frame')).toBeNull();
  });

  it('a status that cannot be fetched says why and can be tried again', async () => {
    srv.statusFail = 'Server down';
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not check code-server: Server down');
    srv.statusFail = '';
    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByTestId('code-frame')).toBeTruthy();
  });

  it('the Add-ons view lists each add-on with its facts, and keeps the editor mounted but hidden', async () => {
    srv.ext = {
      items: [
        ext('ms-python.python', { name: 'Python', version: '2026.1.0', checked: { on: '2026-10-29', notes: 'read every file, clean' } }),
        ext('xdebug.php-debug', { name: 'PHP Debug', publisherVerified: false, installed: '1.0.0' }),
        ext('anthropic.claude-code', { name: 'Claude Code' }),
      ],
      others: [{ id: 'some.other', version: '3.1.0' }], busy: null,
    };
    show();
    await screen.findByTestId('code-frame');
    await goAddons();
    expect(screen.getByTestId<HTMLIFrameElement>('code-frame').style.display).toBe('none'); // inline: a class loses to the stage's iframe rule
    const rows = await screen.findAllByTestId('code-addon');
    expect(rows.map((r) => r.getAttribute('data-id'))).toEqual(['ms-python.python', 'xdebug.php-debug', 'anthropic.claude-code']);
    const py = rows[0];
    expect(within(py).getByTestId('code-addon-name').textContent).toBe('Python');
    expect(within(py).getByTestId('code-addon-facts').textContent).toBe('Version 2026.1.0 · Licence: MIT · Publisher: Pub (verified)');
    expect(within(py).getByTestId('code-addon-checked').textContent).toBe('Checked 2026-10-29: read every file, clean');
    expect(within(py).getByTestId('code-addon-install').textContent).toBe('Install');
    expect(within(rows[1]).getByTestId('code-addon-facts').textContent).toContain('Publisher: Pub (not verified)');
    expect(within(rows[1]).getByTestId('code-addon-installed').textContent).toBe('Installed');
    expect(within(rows[1]).getByTestId('code-addon-remove').textContent).toBe('Remove');
    expect(within(rows[2]).getByTestId('code-addon-claude-note').textContent).toBe("Not installed for you: Anthropic's own add-on; install it yourself if you want it, under Anthropic's terms.");
    expect(screen.getByTestId('code-addons-others').textContent).toContain('Add-ons you installed another way');
    expect(screen.getByTestId('code-addon-other').textContent).toBe('some.other (version 3.1.0)');
    expect(screen.getByTestId('code-store-off').textContent).toBe('The store inside the editor is turned off: CodeWorks only offers add-ons it has checked.');
    // The frame stays mounted (the editor keeps its state) but is not shown; Editor brings it back.
    fireEvent.click(screen.getByTestId('code-tab-editor'));
    expect(screen.queryByTestId('code-addons')).toBeNull();
  });

  it('Install posts to the add-on, shows a busy state, then the row is Installed with a Remove button; Remove undoes it', async () => {
    srv.ext = { items: [ext('a.one'), ext('b.two')], others: [], busy: null };
    let release!: () => void;
    srv.hold = new Promise<void>((r) => { release = r; });
    show();
    await goAddons();
    const row = (await screen.findAllByTestId('code-addon'))[0];
    fireEvent.click(within(row).getByTestId('code-addon-install'));
    await within(row).findByTestId('code-addon-busy');
    // One job at a time: the other row's button waits.
    expect((within(screen.getAllByTestId('code-addon')[1]).getByTestId('code-addon-install') as HTMLButtonElement).disabled).toBe(true);
    expect(calls.at(-1)).toEqual({ path: '/api/code/extensions/a.one/install', method: 'POST' });
    release();
    await waitFor(() => expect(within(screen.getAllByTestId('code-addon')[0]).getByTestId('code-addon-installed').textContent).toBe('Installed'));
    srv.hold = null;
    fireEvent.click(within(screen.getAllByTestId('code-addon')[0]).getByTestId('code-addon-remove'));
    await waitFor(() => expect(within(screen.getAllByTestId('code-addon')[0]).queryByTestId('code-addon-installed')).toBeNull());
    expect(calls.at(-1)).toEqual({ path: '/api/code/extensions/a.one/uninstall', method: 'POST' });
  });

  it('a failed install says why in plain words; a 409 shows the server\'s own sentence', async () => {
    srv.ext = { items: [ext('a.one')], others: [], busy: null };
    srv.actionFail = { status: 500, message: 'The download did not match its checksum' };
    show();
    await goAddons();
    fireEvent.click(await screen.findByTestId('code-addon-install'));
    expect((await screen.findByTestId('code-addon-error')).textContent).toBe('Could not install Name of a.one: The download did not match its checksum');
    srv.actionFail = { status: 409, message: "Python can't be removed while Python Debugger needs it. Remove that one first." };
    fireEvent.click(await screen.findByTestId('code-addon-install'));
    await waitFor(() => expect(screen.getByTestId('code-addon-error').textContent).toBe("Python can't be removed while Python Debugger needs it. Remove that one first."));
  });

  it('an add-on behind the checked version offers Update beside Remove', async () => {
    srv.ext = { items: [ext('a.one', { version: '2.0.0', installed: '1.0.0' }), ext('b.two', { version: '1.0.0', installed: '1.0.0' })], others: [], busy: null };
    show();
    await goAddons();
    const rows = await screen.findAllByTestId('code-addon');
    expect(within(rows[0]).getByTestId('code-addon-update').textContent).toBe('Update');
    expect(within(rows[1]).queryByTestId('code-addon-update')).toBeNull();
  });

  it('a list that cannot be loaded says why', async () => {
    srv.extFail = 'Server down';
    show();
    await goAddons();
    expect((await screen.findByText('Could not load the add-ons: Server down'))).toBeTruthy();
  });

  it('no word on screen names a Microsoft product (states and add-ons)', async () => {
    srv.ext = { items: [ext('a.one'), ext('anthropic.claude-code')], others: [{ id: 'x.y', version: '1' }], busy: null };
    const { container } = show();
    await screen.findByTestId('code-frame');
    await goAddons();
    await screen.findAllByTestId('code-addon');
    expect(container.textContent).not.toMatch(/vs ?code|visual studio/i);
    cleanup();
    for (const st of [{ installed: false, running: false }, { installed: true, running: false }]) {
      srv.status = { ...st, version: '', pinnedVersion: '', path: '' };
      const r = show();
      await waitFor(() => expect(r.container.querySelector('[data-state="not-installed"],[data-state="stopped"]')).toBeTruthy());
      expect(r.container.textContent).not.toMatch(/vs ?code|visual studio/i);
      cleanup();
    }
  });
});
