import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { Settings } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/Settings.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Settings only needs the version number from the shell; the shell itself is not loaded.
vi.mock('../../win/Shell', () => ({ VERSION: '3.1-test' }));

const { default: SettingsPanel } = await import('./index');
const { useApp } = await import('../../store/app');

/** The server's own refusal (server/src/routes/projects.ts, PUT /api/settings). */
const ROOTS_REFUSED = 'Project roots must be folders under /data or /srv, or a folder inside your home directory (not the home directory itself, / or system folders)';

const base: Settings = {
  projectRoots: ['/srv/www'], theme: 'dark', fontSize: 14, fontFamily: 'monospace', linkTarget: 'window',
  copyOnSelect: false, sounds: false, notifications: false, hostname: '', snippets: [], androidRoot: '/srv/www/apphub',
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stand-in CodeWorks server: settings, the hook installer and the project list.
const srv = {
  settings: { ...base } as Settings,
  hooks: (() => json(404, { error: 'Not found' })) as () => Response,
  guard: (() => json(404, { error: 'Not found' })) as () => Response,
  /** "Can CodeWorks hear Claude?"; by default the stand-in answers like a server that has no such route. */
  hearing: (() => json(200, { ok: true })) as () => Response,
  calls: [] as Array<{ method: string; path: string; body?: unknown }>,
};
function serve(path: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  srv.calls.push({ method, path, body });
  if (path === '/api/settings' && method === 'PUT') {
    const patch = body as Partial<Settings>;
    if (patch.projectRoots && !patch.projectRoots.every((r) => r.startsWith('/srv/') || r.startsWith('/srv/'))) return json(400, { error: ROOTS_REFUSED });
    srv.settings = { ...srv.settings, ...patch };
    return json(200, srv.settings);
  }
  if (path === '/api/hooks/guard/status') return srv.guard();
  if (path === '/api/settings') return json(200, srv.settings);
  if (path === '/api/hooks/status') return srv.hooks();
  if (path === '/api/hearing?recheck=1') return srv.hearing();
  if (path === '/api/projects') return json(200, { projects: [] });
  return json(200, { ok: true });
}

const show = () => render(createElement(SettingsPanel));
const hooksCard = () => document.querySelector('[data-card="hooks"]') as HTMLElement;
const themeButton = (name: 'Light' | 'Dark') => within(screen.getByRole('group', { name: 'Theme' })).getByRole('button', { name });

beforeEach(() => {
  Object.assign(srv, { settings: { ...base }, hooks: () => json(404, { error: 'Not found' }), hearing: () => json(200, { ok: true }), guard: () => json(404, { error: 'Not found' }), calls: [] });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => serve(path, init)));
  useApp.setState({ settings: { ...base }, projects: [], hearing: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Settings › Theme', () => {
  it('choosing Light saves the theme setting and marks Light as chosen; Dark switches it back', async () => {
    show();
    expect(themeButton('Dark').className).toBe('on');
    fireEvent.click(themeButton('Light'));
    await waitFor(() => expect(useApp.getState().settings?.theme).toBe('light'));
    expect(srv.calls).toContainEqual({ method: 'PUT', path: '/api/settings', body: { theme: 'light' } });
    expect(themeButton('Light').className).toBe('on');
    expect(themeButton('Dark').className).toBe('');

    fireEvent.click(themeButton('Dark'));
    await waitFor(() => expect(useApp.getState().settings?.theme).toBe('dark'));
    expect(srv.calls).toContainEqual({ method: 'PUT', path: '/api/settings', body: { theme: 'dark' } });
    expect(themeButton('Dark').className).toBe('on');
  });
});

// Ctrl+V in the Terminal: Paste by default, or Send to the program (server-side, like Copy on select).
describe.skipIf(!reactDevBuild)('Settings › Ctrl+V in the Terminal', () => {
  const ctrlV = (name: 'Paste' | 'Send to the program') => within(screen.getByRole('group', { name: 'Ctrl+V in the Terminal' })).getByRole('button', { name });
  it('shows Paste chosen when nothing is saved; Send to the program saves "key"; Paste saves "paste"', async () => {
    show();
    expect(ctrlV('Paste').getAttribute('aria-pressed')).toBe('true');
    expect(ctrlV('Send to the program').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(ctrlV('Send to the program'));
    await waitFor(() => expect(useApp.getState().settings?.terminalCtrlV).toBe('key'));
    expect(srv.calls).toContainEqual({ method: 'PUT', path: '/api/settings', body: { terminalCtrlV: 'key' } });
    expect(ctrlV('Send to the program').className).toBe('on');
    expect(ctrlV('Paste').className).toBe('');

    fireEvent.click(ctrlV('Paste'));
    await waitFor(() => expect(useApp.getState().settings?.terminalCtrlV).toBe('paste'));
    expect(srv.calls).toContainEqual({ method: 'PUT', path: '/api/settings', body: { terminalCtrlV: 'paste' } });
    expect(ctrlV('Paste').getAttribute('aria-pressed')).toBe('true');
  });
});

describe.skipIf(!reactDevBuild)('Settings › Claude Code hooks card', () => {
  it('says "Hook installer not available." when the server has no hook installer (404), with no Install or Remove', async () => {
    show();
    await waitFor(() => expect(hooksCard().textContent).toContain('Hook installer not available.'));
    expect(within(hooksCard()).queryByRole('button', { name: 'Install' })).toBeNull();
    expect(within(hooksCard()).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(within(hooksCard()).queryByRole('alert')).toBeNull();
  });

  it('not installed: shows "Not installed" with Install (Remove is greyed out); Install asks the server and then shows "Installed"', async () => {
    let installed = false;
    srv.hooks = () => json(200, installed
      ? { installed: true, events: ['PreToolUse', 'Stop'], missing: [], tokenEnvSet: true }
      : { installed: false, events: [], missing: ['PreToolUse', 'Stop'], tokenEnvSet: false });
    show();
    const card = await waitFor(() => { const c = hooksCard(); expect(c.textContent).toContain('Status'); return c; });
    expect(within(card).getByText('Not installed')).toBeTruthy();
    expect((within(card).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(true);
    const install = within(card).getByRole('button', { name: 'Install' }) as HTMLButtonElement;
    expect(install.disabled).toBe(false);

    installed = true;
    fireEvent.click(install);
    await waitFor(() => expect(within(card).getByText('Installed')).toBeTruthy());
    expect(srv.calls).toContainEqual({ method: 'POST', path: '/api/hooks/install', body: {} });
    expect(within(card).getByRole('button', { name: 'Reinstall' })).toBeTruthy();
    expect((within(card).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('partly installed: shows "Partly installed", the missing events, and Install and Remove; Remove asks the server', async () => {
    srv.hooks = () => json(200, { installed: false, events: ['PreToolUse'], missing: ['Stop', 'Notification'], tokenEnvSet: true });
    show();
    const card = await waitFor(() => { const c = hooksCard(); expect(c.textContent).toContain('Partly installed'); return c; });
    expect(card.textContent).toContain('1 events registered, 2 missing');
    expect(card.textContent).toContain('Stop, Notification');
    expect(within(card).getByRole('button', { name: 'Install' })).toBeTruthy();
    const remove = within(card).getByRole('button', { name: 'Remove' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);
    fireEvent.click(remove);
    await waitFor(() => expect(srv.calls).toContainEqual({ method: 'POST', path: '/api/hooks/uninstall', body: {} }));
  });
});

describe.skipIf(!reactDevBuild)('Settings › Claude Code hooks card › newer events', () => {
  const base = { installed: true, events: ['PreToolUse', 'Stop'], missing: [] as string[], tokenEnvSet: true };

  it('all five there: "5 of 5 installed" with the Claude Code version, in the quiet style, and no warning', async () => {
    srv.hooks = () => json(200, { ...base, optional: { claudeVersion: '2.1.316 (Claude Code)', installed: ['ConfigChange', 'InstructionsLoaded', 'Elicitation', 'FileChanged', 'PermissionDenied'], missing: [], unavailable: [] } });
    show();
    const row = await waitFor(() => { const r = hooksCard().querySelector('[data-testid="hooks-optional"]'); expect(r).toBeTruthy(); return r as HTMLElement; });
    expect(row.textContent).toContain('5 of 5 installed (Claude Code 2.1.316)');
    expect(within(hooksCard()).getByText('Installed')).toBeTruthy();
    expect(row.textContent).not.toContain('Reinstall adds');
  });

  it('an older Claude Code: the rest "need a newer Claude Code", and the install is still plain "Installed"', async () => {
    srv.hooks = () => json(200, { ...base, optional: { claudeVersion: '2.1.70 (Claude Code)', installed: [], missing: ['ConfigChange', 'InstructionsLoaded'], unavailable: ['Elicitation', 'FileChanged', 'PermissionDenied'] } });
    show();
    const row = await waitFor(() => { const r = hooksCard().querySelector('[data-testid="hooks-optional"]'); expect(r).toBeTruthy(); return r as HTMLElement; });
    expect(row.textContent).toContain('0 of 5 installed (Claude Code 2.1.70)');
    expect(row.textContent).toContain('Reinstall adds ConfigChange, InstructionsLoaded');
    expect(row.textContent).toContain('3 need a newer Claude Code: Elicitation, FileChanged, PermissionDenied');
    expect(within(hooksCard()).getByText('Installed')).toBeTruthy();
  });

  it('an unknown Claude Code version says so; the last settings change Claude Code reported is shown', async () => {
    srv.hooks = () => json(200, { ...base, optional: { claudeVersion: null, installed: [], missing: [], unavailable: ['ConfigChange'] }, configChanges: [{ at: 1_700_000_000_000, session: 's', summary: "Settings changed under this session: this project's settings (.claude/settings.json)" }] });
    show();
    const card = await waitFor(() => { const c = hooksCard(); expect(c.querySelector('[data-testid="hooks-optional"]')).toBeTruthy(); return c; });
    expect(card.querySelector('[data-testid="hooks-optional"]')!.textContent).toContain("Claude Code's version is unknown");
    expect(card.querySelector('[data-testid="hooks-config-changes"]')!.textContent).toContain("Settings changed under this session: this project's settings");
  });

  it('an older CodeWorks server (no optional field) shows no such row', async () => {
    srv.hooks = () => json(200, base);
    show();
    await waitFor(() => expect(within(hooksCard()).getByText('Installed')).toBeTruthy());
    expect(hooksCard().querySelector('[data-testid="hooks-optional"]')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Settings › Claude Code hooks card › can CodeWorks hear them', () => {
  const allThere = { installed: true, events: ['PreToolUse', 'Stop'], missing: [], tokenEnvSet: true };
  const hearing = (o: Record<string, unknown> = {}) => ({
    at: Date.now(), ok: true, problems: [], since: null, hooks: { found: 17, missing: [] }, settingsKey: 'match', fileKey: 'match', keyFile: '/home/dev/.codeworks/hook-auth-header',
    otherPorts: [], port: 7600, refused: { hooks: 0, bridge: 0, recent: 0, recentSince: null, lastAt: null, sessions: [] }, ...o,
  });

  it('every hook there and both keys right: "Installed", both keys "Matches CodeWorks\' key", no refused calls', async () => {
    srv.hooks = () => json(200, allThere);
    srv.hearing = () => json(200, hearing());
    show();
    await waitFor(() => expect(hooksCard().querySelector('[data-testid="hooks-file-key"]')).toBeTruthy());
    const card = hooksCard();
    expect(within(card).getByText('Installed')).toBeTruthy();
    expect(card.querySelector('[data-testid="hooks-settings-key"]')!.textContent).toContain("Matches CodeWorks' key");
    expect(card.querySelector('[data-testid="hooks-file-key"]')!.textContent).toContain("Matches CodeWorks' key");
    expect(card.querySelector('[data-testid="hooks-file-key"]')!.textContent).toContain('/home/dev/.codeworks/hook-auth-header');
    expect(card.querySelector('[data-testid="hooks-refused"]')!.textContent).toContain('None');
    expect(card.querySelector('[data-testid="hooks-port"]')).toBeNull();
    expect(srv.calls).toContainEqual({ method: 'GET', path: '/api/hearing?recheck=1', body: undefined });
  });

  it('every hook there but the key file holds another key and calls were refused: no longer just "Installed"', async () => {
    srv.hooks = () => json(200, allThere);
    srv.hearing = () => json(200, hearing({
      ok: false, fileKey: 'wrong', problems: [{ code: 'file-key', text: "the key file the hooks send doesn't hold CodeWorks' key" }, { code: 'refused', text: '7 calls refused for a wrong key' }],
      refused: { hooks: 7, bridge: 2, recent: 7, recentSince: Date.now() - 60_000, lastAt: Date.now(), sessions: [] },
    }));
    show();
    await waitFor(() => expect(hooksCard().querySelector('[data-testid="hooks-cant-hear"]')).toBeTruthy());
    const card = hooksCard();
    expect(card.querySelector('[data-testid="hooks-cant-hear"]')!.textContent).toBe("Installed, but CodeWorks can't hear them");
    expect(within(card).queryByText('Installed')).toBeNull();
    expect(card.querySelector('[data-testid="hooks-file-key"]')!.textContent).toContain("Doesn't match CodeWorks' key");
    expect(card.querySelector('[data-testid="hooks-refused"]')!.textContent).toContain('9 for a wrong key since CodeWorks started');
    expect(card.querySelector('[data-testid="hooks-refused"]')!.textContent).toContain('7 hooks, 2 bridge');
    expect(card.textContent).toContain('Refused calls are counted for CodeWorks as a whole, not by session');
    expect(card.textContent).toContain('restart any session whose Heard line says its bridge has gone quiet');
    expect(card.textContent).not.toContain('named in the title bar');
    expect(within(card).getByRole('button', { name: 'Reinstall' })).toBeTruthy();
  });

  it('hooks sending to another port say so', async () => {
    srv.hooks = () => json(200, allThere);
    srv.hearing = () => json(200, hearing({ ok: false, otherPorts: [7601], problems: [{ code: 'port', text: 'the hooks send to port 7601, not 7600' }] }));
    show();
    await waitFor(() => expect(hooksCard().querySelector('[data-testid="hooks-port"]')).toBeTruthy());
    expect(hooksCard().querySelector('[data-testid="hooks-port"]')!.textContent).toContain('The hooks send to 7601; this CodeWorks listens on 7600');
  });
});

describe.skipIf(!reactDevBuild)('Settings › Claude Code hooks › Session guard', () => {
  const guardPart = () => hooksCard().querySelector('[data-part="guard"]') as HTMLElement;
  const btn = (name: string) => within(guardPart()).getByRole('button', { name }) as HTMLButtonElement;

  it('off: says "Off" and what it refuses; Install guard asks the server and then it says "On"', async () => {
    let on = false;
    srv.guard = () => json(200, on ? { installed: true, current: true, scriptPath: '/x/session-guard.mjs' } : { installed: false, current: false, scriptPath: '/x/session-guard.mjs' });
    show();
    await waitFor(() => expect(guardPart().textContent).toContain('Off'));
    expect(guardPart().textContent).toContain('tmux kill-server');
    expect(guardPart().textContent).toContain('question card');
    expect(btn('Remove guard').disabled).toBe(true);
    on = true;
    fireEvent.click(btn('Install guard'));
    await waitFor(() => expect(within(guardPart()).getByText('On')).toBeTruthy());
    expect(srv.calls).toContainEqual({ method: 'POST', path: '/api/hooks/guard/install', body: {} });
    expect(btn('Update guard').disabled).toBe(true);
    expect(btn('Remove guard').disabled).toBe(false);
  });

  it('on with an older copy: says so, and Update guard reinstalls; Remove guard asks the server to take it out', async () => {
    srv.guard = () => json(200, { installed: true, current: false });
    show();
    await waitFor(() => expect(guardPart().textContent).toContain('On, older copy'));
    expect(guardPart().textContent).toContain('CodeWorks has a newer guard');
    fireEvent.click(btn('Update guard'));
    await waitFor(() => expect(srv.calls).toContainEqual({ method: 'POST', path: '/api/hooks/guard/install', body: {} }));
    fireEvent.click(btn('Remove guard'));
    await waitFor(() => expect(srv.calls).toContainEqual({ method: 'POST', path: '/api/hooks/guard/uninstall', body: {} }));
  });

  it('an entry whose guard file is gone: says "Entry present, guard file missing", and Remove guard stays clickable', async () => {
    let entry = true;
    srv.guard = () => json(200, { installed: false, current: false, entryPresent: entry, scriptPath: '/x/session-guard.mjs' });
    show();
    await waitFor(() => expect(guardPart().textContent).toContain('Entry present, guard file missing'));
    expect(guardPart().textContent).toContain('its file is gone');
    expect(guardPart().textContent).not.toContain('Off');
    expect(btn('Install guard').disabled).toBe(false);
    expect(btn('Remove guard').disabled).toBe(false);
    entry = false;
    fireEvent.click(btn('Remove guard'));
    await waitFor(() => expect(srv.calls).toContainEqual({ method: 'POST', path: '/api/hooks/guard/uninstall', body: {} }));
    await waitFor(() => expect(within(guardPart()).getByText('Off')).toBeTruthy());
    expect(btn('Remove guard').disabled).toBe(true);
  });

  it('shows the server\'s error, and "not available" when the server has no guard', async () => {
    srv.guard = () => json(200, { installed: false, current: false });
    show();
    await waitFor(() => expect(guardPart().textContent).toContain('Off'));
    // The install fails on the server (its settings file can't be read).
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => (path === '/api/hooks/guard/install' ? json(500, { error: 'settings.json is not valid JSON, refusing to touch it' }) : serve(path, init))));
    fireEvent.click(btn('Install guard'));
    await waitFor(() => expect(within(guardPart()).getByRole('alert').textContent).toContain('not valid JSON'));
    cleanup();
    srv.guard = () => json(404, { error: 'Not found' });
    show();
    await waitFor(() => expect(guardPart().textContent).toContain('Session guard not available.'));
    expect(within(guardPart()).queryByRole('button')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Settings › Project roots', () => {
  it('adding /etc and pressing Save roots shows the server\'s "Project roots must be…" refusal and saves nothing', async () => {
    show();
    fireEvent.change(screen.getByLabelText('New project root'), { target: { value: '/etc' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]!);
    expect(screen.getByTitle('/etc')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save roots' }));

    const alert = await screen.findByText(ROOTS_REFUSED);
    expect(alert.getAttribute('role')).toBe('alert');
    expect(srv.calls).toContainEqual({ method: 'PUT', path: '/api/settings', body: { projectRoots: ['/srv/www', '/etc'] } });
    // Nothing saved: the setting is unchanged and the unsaved list can still be saved or reverted.
    expect(useApp.getState().settings?.projectRoots).toEqual(['/srv/www']);
    expect((screen.getByRole('button', { name: 'Save roots' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Revert' })).toBeTruthy();
  });
});
