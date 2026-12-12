import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { setSwitches } from '../../test/switches';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewProjectDialog.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// The edition is fixed when the page is built; here a flag stands in for it.
const edition = vi.hoisted(() => ({ clean: false }));
vi.mock('../../profile', async (orig) => ({ ...(await orig<typeof import('../../profile')>()), get IS_CLEAN() { return edition.clean; } }));

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
const opened: unknown[] = [];
vi.mock('./actions', () => ({ openSheet: vi.fn(async (p: unknown) => { opened.push(p); }) }));
vi.mock('./MicButton', async () => {
  const { createElement: h } = await import('react');
  return { default: (p: { onError: (m: string) => void }) => h('button', { 'data-testid': 'mic-button', onClick: () => p.onError('Microphone blocked') }, 'Dictate') };
});

const { default: NewProjectDialog } = await import('./NewProjectDialog');
const { useApp } = await import('../../store/app');

const TEMPLATE = { main: '/home/x/.claude/CLAUDE.md', sections: [{ id: 'rule', title: 'HARD RULE', text: '## HARD RULE\n\nNever.\n', required: true }], roots: ['/srv/www'] };
const wrap = (onClose = () => undefined) => createElement(FluentProvider, { theme: webLightTheme }, createElement(NewProjectDialog, { onClose }));
const create = () => screen.queryByRole('button', { name: /Create and start/ }) as HTMLButtonElement | null;

beforeEach(() => {
  setSwitches(); // Android tools, OpenClaw and Other boxes on, as on the home edition's first start
  edition.clean = false;
  calls.length = 0; opened.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

async function fillAndCreate(answer: Record<string, unknown>) {
  handler = (p) => (p === '/api/projects/template' ? TEMPLATE : p === '/api/projects/new' ? answer : p === '/api/sessions' ? { tmux: 'cw-parts-1', sessionId: 'S9' } : {});
  render(wrap());
  fireEvent.change(await screen.findByLabelText('Folder name'), { target: { value: 'parts' } });
  fireEvent.click(create()!);
}

describe.skipIf(!reactDevBuild)('New project dialog', () => {
  it('#11: made but the session failed: Create is gone, Start the session starts one in the new folder', async () => {
    await fillAndCreate({ dir: '/srv/www/parts', commit: 'abc1234', gitError: null, sessionError: "The project was made, but the session didn't start: tmux failed" });
    await screen.findByTestId('new-project-made');
    expect(screen.getByText(/tmux failed/)).toBeTruthy();
    expect(screen.getByTestId('new-project-made').textContent).toContain('Made /srv/www/parts (first commit abc1234).');
    expect(create()).toBeNull();
    expect((screen.getByLabelText('Folder name') as HTMLInputElement).closest('fieldset')!.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S9', tmux: 'cw-parts-1', cwd: '/srv/www/parts' }]));
    expect(calls.filter((c) => c.path === '/api/projects/new')).toHaveLength(1);
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ project: '/srv/www/parts', model: 'opus', permissionMode: 'auto', effort: 'high', snapshot: true, prompt: undefined });
  });

  it('#12: git failed: the dialog stays open with gitError, and Open the session goes to the running session', async () => {
    await fillAndCreate({ dir: '/srv/www/parts', commit: null, gitError: 'git commit failed: no identity', sessionId: 'S5', tmux: 'cw-parts-1' });
    await screen.findByTestId('new-project-made');
    expect(screen.getByTestId('new-project-made').textContent).toContain("It isn't under git yet: git commit failed: no identity.");
    expect(opened).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Open the session' }));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S5', tmux: 'cw-parts-1', cwd: '/srv/www/parts' }]));
  });

  it('everything worked: opens the session and closes', async () => {
    const onClose = vi.fn();
    handler = (p) => (p === '/api/projects/template' ? TEMPLATE : { dir: '/srv/www/parts', commit: 'abc', gitError: null, sessionId: 'S1', tmux: 't' });
    render(wrap(onClose));
    fireEvent.change(await screen.findByLabelText('Folder name'), { target: { value: 'parts' } });
    fireEvent.click(create()!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(opened).toEqual([{ sessionId: 'S1', tmux: 't', cwd: '/srv/www/parts' }]);
  });

  it('#14: a Bypass default shows Bypass picked and is sent with Bypass allowed', async () => {
    useApp.setState({ settings: { defaultMode: 'bypassPermissions', allowBypass: false } as never });
    handler = (p) => (p === '/api/projects/template' ? TEMPLATE : {});
    render(wrap());
    expect((await screen.findByRole('radio', { name: 'Bypass' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'parts' } });
    fireEvent.click(create()!);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/projects/new')).toBe(true));
    expect((calls.find((c) => c.path === '/api/projects/new')!.body as { session: unknown }).session).toMatchObject({ permissionMode: 'bypassPermissions', allowBypass: true });
  });

  it('#16: says why Create is disabled; #13: memory dictation errors show', async () => {
    handler = (p) => (p === '/api/projects/template' ? TEMPLATE : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect(screen.getByTestId('create-blocker').textContent).toBe('Type a folder name.');
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'parts' } });
    expect(screen.queryByTestId('create-blocker')).toBeNull();
    fireEvent.click(screen.getByText('Add a memory entry'));
    expect(screen.getByTestId('create-blocker').textContent).toBe('Memory entry 1 needs a title and text, or remove it.');
    expect(screen.getByTestId('memory-draft-problem')).toBeTruthy();
    expect(create()!.disabled).toBe(true);
    const mics = screen.getAllByTestId('mic-button');
    fireEvent.click(mics[mics.length - 1]);
    expect(screen.getByTestId('new-project-error').textContent).toBe('Microphone blocked');
  });

  it('#16: no project root: a warning points to Settings and the hint names no path', async () => {
    handler = (p) => (p === '/api/projects/template' ? { ...TEMPLATE, roots: [] } : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect(screen.getAllByText(/Settings › Project roots/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Creates \//)).toBeNull();
  });

  it('#10, #15: the body is capped by the zoomed screen with only the content scrolling; the root column fits the dropdown', async () => {
    handler = (p) => (p === '/api/projects/template' ? TEMPLATE : {});
    render(wrap());
    const name = await screen.findByLabelText('Folder name');
    const body = screen.getByTestId('new-project-body');
    expect(body.style.maxHeight).toBe('calc(100dvh / var(--cw-scale, 1) - 48px)');
    expect(screen.getByTestId('claude-md-preview').style.maxHeight).toBe('calc(68dvh / var(--cw-scale, 1))');
    const content = body.querySelector('.fui-DialogContent') as HTMLElement;
    expect(content.style.overflowY).toBe('auto');
    const row = name.closest('.fui-Field')!.parentElement as HTMLElement; // the In + Folder name row
    expect(row.style.gridTemplateColumns).toMatch(/^minmax\(260px/);
    expect((screen.getByRole('combobox', { name: 'Project folder' }).closest('.fui-Dropdown') as HTMLElement).style.minWidth).toBe('0px');
  });
});

const ANDROID = { root: '/srv/www/apphub', template: '<!-- codeworks:android-apps:start -->\n## Android apps in this folder (kept current by CodeWorks)\n\nBuild with cw-android-build.\n<!-- codeworks:android-apps:end -->', rootClaudeMd: 'outdated' as const };
const WITH_ANDROID = { ...TEMPLATE, android: ANDROID };
const androidRadio = () => screen.getByRole('radio', { name: 'Android app' }) as HTMLInputElement;

async function openAndroid(template: unknown = WITH_ANDROID, answer: unknown = {}) {
  handler = (p) => (p === '/api/projects/template' ? template : p === '/api/projects/new' ? answer : p === '/api/interviews' ? { tmux: 'cw-parts-2', sessionId: 'I1' } : p === '/api/sessions' ? { tmux: 'cw-parts-3', sessionId: 'S3' } : {});
  const onClose = vi.fn();
  render(wrap(onClose));
  await screen.findByLabelText('Folder name');
  fireEvent.click(androidRadio());
  await screen.findByTestId('android-fields');
  return onClose;
}
const fillApp = (name: string, pkg: string) => {
  fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Package id'), { target: { value: pkg } });
};
const newBody = () => calls.find((c) => c.path === '/api/projects/new')?.body as Record<string, unknown> | undefined;

describe.skipIf(!reactDevBuild)('New project › Android app', () => {
  it('plain is the default and unchanged; Android is offered when the server has a usable folder', async () => {
    handler = (p) => (p === '/api/projects/template' ? WITH_ANDROID : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect((screen.getByRole('radio', { name: 'Plain project' }) as HTMLInputElement).checked).toBe(true);
    expect(androidRadio().disabled).toBe(false);
    expect(screen.getByRole('combobox', { name: 'Project folder' })).toBeTruthy();
    expect(screen.queryByTestId('android-fields')).toBeNull();
    expect(screen.queryByTestId('android-instructions')).toBeNull();
  });

  it('with Android tools switched off: no Type choice at all, a plain project only', async () => {
    setSwitches(['openclaw', 'remote-boxes']);
    handler = (p) => (p === '/api/projects/template' ? WITH_ANDROID : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect(screen.queryByRole('radio', { name: 'Android app' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Project folder' })).toBeTruthy();
  });

  it('no usable Android folder: the choice is disabled and says why', async () => {
    handler = (p) => (p === '/api/projects/template' ? { ...TEMPLATE, android: { ...ANDROID, root: null, why: '/srv/www/apphub is not inside a project root.', rootClaudeMd: 'missing' } } : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect(androidRadio().disabled).toBe(true);
    expect(screen.getByText(/Android app isn't available: \/srv\/www\/apphub is not inside a project root\./)).toBeTruthy();
  });

  it('an older server without android: disabled with a reason', async () => {
    handler = (p) => (p === '/api/projects/template' ? TEMPLATE : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect(androidRadio().disabled).toBe(true);
    expect(screen.getByText(/doesn't offer Android apps yet/)).toBeTruthy();
  });

  it('Android: no folder picker, Where follows the name, the app name is filled from it until typed over', async () => {
    await openAndroid();
    expect(screen.queryByRole('combobox', { name: 'Project folder' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'parts-app' } });
    expect(screen.getByTestId('android-where').textContent).toBe('/srv/www/apphub/parts-app');
    expect((screen.getByLabelText('App name') as HTMLInputElement).value).toBe('Parts App');
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Shop Parts' } });
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'partsapp' } });
    expect((screen.getByLabelText('App name') as HTMLInputElement).value).toBe('Shop Parts');
    expect((screen.getByLabelText('Package id') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/permanent id on Google Play/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Start with an interview about the app' }) as HTMLInputElement).checked).toBe(true);
  });

  it('validation messages, and why Create is disabled', async () => {
    await openAndroid();
    expect(screen.getByTestId('create-blocker').textContent).toBe('Type a folder name.');
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'parts' } });
    expect(screen.getByTestId('create-blocker').textContent).toBe('Type a package id.');
    expect(create()!.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Package id'), { target: { value: 'com.example.parts' } });
    expect(screen.getByText(/only for samples; Google Play refuses it/)).toBeTruthy();
    expect(screen.getByTestId('create-blocker').textContent).toBe('Fix the package id.');
    fireEvent.change(screen.getByLabelText('Package id'), { target: { value: 'Com.the owner.Parts' } });
    expect(screen.getByText('Use lower-case letters only.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: '   ' } });
    expect(screen.getByTestId('create-blocker').textContent).toBe('Type the app name.');
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: 'Parts' } });
    fireEvent.change(screen.getByLabelText('Package id'), { target: { value: 'com.sam.parts' } });
    expect(screen.queryByTestId('create-blocker')).toBeNull();
    expect(create()!.disabled).toBe(false);
  });

  it('the preview shows This app, and the Android instructions with the outdated note', async () => {
    await openAndroid();
    fillApp('parts', 'com.sam.parts');
    const md = screen.getByTestId('claude-md-preview').textContent!;
    expect(md).toContain('## This app\n\n- App name: Parts\n- Package id: com.sam.parts (permanent once the app is on Google Play)\n- Folder: /srv/www/apphub/parts\n');
    expect(md.indexOf('## HARD RULE')).toBeLessThan(md.indexOf('## This app'));
    expect(screen.getByText('Android instructions (in /srv/www/apphub/CLAUDE.md, for every app)')).toBeTruthy();
    expect(screen.getByTestId('android-template-preview').textContent).toBe(ANDROID.template);
    expect(screen.getByTestId('android-root-note').textContent).toMatch(/will be updated to the current version/);
  });

  it('the instructions line names the home build tool on the home edition only', async () => {
    await openAndroid();
    expect(screen.getByTestId('android-instructions').textContent).toContain('building with cw-android-build');
    cleanup();
    edition.clean = true;
    await openAndroid({ ...TEMPLATE, android: { ...ANDROID, template: '## Android apps in this folder\n\nFile each build in the drop folder.' } });
    const text = screen.getByTestId('android-instructions').textContent!;
    expect(text).toContain('building and filing each build in the drop folder');
    expect(text).not.toContain('cw-android-build');
  });

  it('unusable root CLAUDE.md: says it is left alone', async () => {
    await openAndroid({ ...TEMPLATE, android: { ...ANDROID, rootClaudeMd: 'unusable' } });
    expect(screen.getByTestId('android-root-note').textContent).toMatch(/can't be updated .* left alone/);
  });

  it('the request body: kind, name, app name, package, interview, no root; the first message is not used with an interview', async () => {
    const onClose = await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', sessionId: 'S1', tmux: 'cw-parts-1', kind: 'android', package: 'com.sam.parts', parentCommit: 'def' });
    fillApp('parts', ' com.sam.parts ');
    expect(screen.queryByLabelText('First message')).toBeNull();
    expect(screen.getByTestId('interview-first')).toBeTruthy();
    fireEvent.click(create()!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const b = newBody()!;
    expect(b).toMatchObject({ kind: 'android', name: 'parts', appName: 'Parts', package: 'com.sam.parts', interview: true, optional: [], notes: '', memories: [] });
    expect(b).not.toHaveProperty('root');
    expect((b.session as { prompt: string }).prompt).toBe('');
    expect(opened).toEqual([{ sessionId: 'S1', tmux: 'cw-parts-1', cwd: '/srv/www/apphub/parts', interview: true }]);
  });

  it('no interview: the first message box is back and its text is sent', async () => {
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', sessionId: 'S1', tmux: 't' });
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Start with an interview about the app' }));
    fireEvent.change(screen.getByLabelText('First message'), { target: { value: 'Make it blue.' } });
    fireEvent.click(create()!);
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(newBody()).toMatchObject({ kind: 'android', interview: false, session: { prompt: 'Make it blue.' } });
    expect(opened[0]).not.toHaveProperty('interview');
  });

  it('the result screen shows the parent commit and the parent warning', async () => {
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', sessionId: 'S1', tmux: 'cw-parts-1', kind: 'android', parentCommit: 'def1234', parentWarning: "CLAUDE.md is a link, so it was left alone." });
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(create()!);
    await screen.findByTestId('new-project-made');
    expect(screen.getByTestId('new-project-parent-commit').textContent).toContain('commit def1234');
    // The server doesn't say which files that commit holds (after the first app usually only .gitignore).
    expect(screen.getByTestId('new-project-parent-commit').textContent).not.toMatch(/CLAUDE\.md/);
    expect(screen.getByTestId('new-project-parent-warning').textContent).toContain('CLAUDE.md is a link, so it was left alone.');
    expect(opened).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Open the session' }));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S1', tmux: 'cw-parts-1', cwd: '/srv/www/apphub/parts', interview: true }]));
  });

  it('a refused package (409) shows the server words and the form stays editable', async () => {
    handler = (p) => { if (p === '/api/projects/template') return WITH_ANDROID; if (p === '/api/projects/new') throw new Error('com.sam.parts is already used by /srv/www/apphub/oldparts.'); return {}; };
    render(wrap());
    await screen.findByLabelText('Folder name');
    fireEvent.click(androidRadio());
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(create()!);
    expect((await screen.findByTestId('new-project-error')).textContent).toBe('com.sam.parts is already used by /srv/www/apphub/oldparts.');
    expect((screen.getByLabelText('Package id') as HTMLInputElement).closest('fieldset')!.disabled).toBe(false);
    expect(create()).toBeTruthy();
  });

  it('made but the session failed: Start the session starts the same interview', async () => {
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', kind: 'android', parentCommit: 'def', sessionError: 'tmux failed' });
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(create()!);
    await screen.findByTestId('new-project-made');
    fireEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'I1', tmux: 'cw-parts-2', cwd: '/srv/www/apphub/parts', interview: true }]));
    const b = calls.find((c) => c.path === '/api/interviews')!.body as { project: string; idea: string };
    expect(b.project).toBe('/srv/www/apphub/parts');
    expect(b.idea).toMatch(/^New Android app "Parts" \(package com\.sam\.parts, folder \/srv\/www\/apphub\/parts\)/);
  });

  it('a coordinator app: the box shows the interview line, and the retried interview is a coordinator one', async () => {
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', kind: 'android', parentCommit: 'def', sessionError: 'tmux failed' });
    fillApp('parts', 'com.sam.parts');
    expect(screen.getByTestId('np-coordinator-hint').textContent).toMatch(/^The coordinator asks you the questions and writes the spec itself\./);
    fireEvent.click(screen.getByTestId('np-coordinator'));
    fireEvent.click(create()!);
    await screen.findByTestId('new-project-made');
    expect(newBody()).toMatchObject({ interview: true, session: { model: 'opus', coordinator: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(calls.find((c) => c.path === '/api/interviews')!.body).toMatchObject({ project: '/srv/www/apphub/parts', model: 'opus', coordinator: true });
  });

  it('made but the session failed, with the interview: the retry says it runs in Accept file edits instead of offering a mode it ignores', async () => {
    useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'bypassPermissions', defaultEffort: 'high', allowBypass: false } as never });
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', kind: 'android', sessionError: 'tmux failed' });
    expect(screen.getByRole('radiogroup', { name: 'How much should Claude ask you' })).toBeTruthy();
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(create()!);
    await screen.findByTestId('new-project-made');
    expect(newBody()).toMatchObject({ session: { permissionMode: 'bypassPermissions', allowBypass: true } });
    expect(screen.queryByRole('radiogroup', { name: 'How much should Claude ask you' })).toBeNull();
    expect(screen.getByTestId('interview-retry-mode').textContent).toMatch(/runs in Accept file edits/);
    fireEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(calls.find((c) => c.path === '/api/interviews')!.body).not.toHaveProperty('permissionMode');
  });

  it('made without interview but the session failed: Start the session sends the starter-app message', async () => {
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', kind: 'android', sessionError: 'tmux failed' });
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Start with an interview about the app' }));
    fireEvent.click(create()!);
    await screen.findByTestId('new-project-made');
    fireEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect((calls.find((c) => c.path === '/api/sessions')!.body as { prompt: string }).prompt).toMatch(/^Set up the starter app exactly as the Android instructions in \/srv\/www\/apphub\/CLAUDE\.md/);
  });

  it('made without interview but the session failed: the mode choice stays and is sent with the retry', async () => {
    await openAndroid(WITH_ANDROID, { dir: '/srv/www/apphub/parts', commit: 'abc', kind: 'android', sessionError: 'tmux failed' });
    fillApp('parts', 'com.sam.parts');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Start with an interview about the app' }));
    fireEvent.click(create()!);
    await screen.findByTestId('new-project-made');
    expect(screen.queryByTestId('interview-retry-mode')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Plan only' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ permissionMode: 'plan' });
  });

  it('the app name is not marked wrong before anything is typed, and is once the folder name is there and it is cleared', async () => {
    await openAndroid();
    expect(screen.queryByText('Type the app name shown on the phone.')).toBeNull();
    expect((screen.getByLabelText('App name') as HTMLInputElement).getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.getByText(/Shown under the app icon on the phone/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'parts' } });
    fireEvent.change(screen.getByLabelText('App name'), { target: { value: '' } });
    expect(screen.getByText('Type the app name shown on the phone.')).toBeTruthy();
    expect((screen.getByLabelText('App name') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');
  });

  it('a reason that points at Settings says the Settings window has no such field', async () => {
    handler = (p) => (p === '/api/projects/template' ? { ...TEMPLATE, android: { ...ANDROID, root: null, why: "The Android apps folder /srv/www/apphub doesn't exist yet. Make it, or pick another in Settings.", rootClaudeMd: 'missing' } } : {});
    render(wrap());
    await screen.findByLabelText('Folder name');
    expect(androidRadio().disabled).toBe(true);
    expect(screen.getByText(/doesn't exist yet\. Make it, or pick another in Settings\. \(The Settings window doesn't have the Android apps folder; ask the CodeWorks session to change it\.\)/)).toBeTruthy();
  });
});
