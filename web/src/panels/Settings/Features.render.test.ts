import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { act, render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { FeatureInfo } from '../../features/types';

// Lane 1A: Settings › Features. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/Features.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// One web feature draws a settings.card; another's card throws (the page must survive it).
vi.mock('../../features/all', async () => {
  const { createElement: h } = await import('react');
  return {
    WEB_FEATURES: [
      { id: 'cards-ok', slots: [{ slot: 'settings.card', label: 'Greeting', render: ({ value, save }: { value: { greeting: string }; save(n: unknown): Promise<string | null> }) =>
        h('div', { 'data-testid': 'ok-card' }, h('span', null, `Greeting: ${value.greeting}`), h('button', { onClick: () => void save({ greeting: 'bye' }) }, 'Say bye')) }] },
      { id: 'cards-bad', slots: [{ slot: 'settings.card', label: 'Broken', render: () => { throw new Error('boom'); } }] },
    ],
    WEB_FEATURE_PROBLEMS: [],
  };
});

const { default: Features, SWITCH_TEXT } = await import('./Features');
const { setFeatures } = await import('../../features/state');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const f = (id: string, over: Partial<FeatureInfo> = {}): FeatureInfo => ({ id, title: `Title ${id}`, description: `Does ${id}.`, group: 'eng', edition: 'both', on: false, switchable: true, ...over });

let list: FeatureInfo[];
let calls: Array<{ method: string; path: string; body?: unknown }>;
let putError: string | null;
let serverGreeting = 'hi';
let settingsFail = false;
function serve(path: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, body });
  if (path === '/api/features' && method === 'PUT') {
    if (putError) return json(400, { error: putError });
    const b = body as { id?: string; group?: string; on: boolean };
    list = list.map((x) => (b.group ? (x.group === b.group ? { ...x, on: b.on } : x) : x.id === b.id ? { ...x, on: b.on } : x));
    return json(200, { features: list });
  }
  if (path.endsWith('/settings') && method === 'GET' && settingsFail) return json(500, { error: 'down' });
  if (path.endsWith('/settings') && method === 'GET') return json(200, { value: { greeting: serverGreeting }, defaults: { greeting: 'hi' } });
  if (path.endsWith('/settings') && method === 'PUT') return json(200, { value: body });
  return json(200, { features: list });
}

beforeEach(() => {
  calls = []; putError = null; serverGreeting = 'hi'; settingsFail = false;
  list = [
    f('safe-one', { group: 'safety' }), f('eng-one'), f('cards-ok', { on: true }), f('cards-bad', { on: true }),
    f('edu-a', { group: 'edu', switchable: false }), f('edu-b', { group: 'edu', switchable: false }),
    f('plain', { group: 'none', switchable: false, on: true }),
    f('broken', { group: 'add', switchable: false, problem: 'its migrate failed: disk full' }),
  ];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => serve(path, init)));
  setFeatures(list);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Settings › Features', () => {
  it('lists the switches by group, says what switching does in the contract\'s words, and Education has one switch', () => {
    render(createElement(Features));
    expect(screen.getByText(SWITCH_TEXT).textContent).toBe('Turning a feature off stops it at once. Turning it on reaches sessions started after this change.');
    expect(within(screen.getByRole('group', { name: 'Safety' })).getByText('Title safe-one')).toBeTruthy();
    const edu = screen.getByRole('group', { name: 'Education' });
    expect(within(edu).getAllByRole('checkbox')).toHaveLength(1);
    expect(within(edu).getByText('Title edu-a')).toBeTruthy();
    expect(within(edu).getByText('Title edu-b')).toBeTruthy();
    expect(screen.getByText(/Always on \(1\)/)).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Not loaded' })).getByText(/its migrate failed: disk full/)).toBeTruthy();
  });

  it('a feature that is part of another (needs) is listed only while that one is on: off, nothing of it shows', async () => {
    list = [...list, f('parent', { group: 'add' }), f('part', { group: 'none', switchable: false, on: false, needs: 'parent' })];
    setFeatures(list);
    render(createElement(Features));
    expect(screen.getByText(/Always on \(1\)/)).toBeTruthy();
    expect(screen.queryByText('Title part')).toBeNull();
    fireEvent.click(screen.getByLabelText(/Title parent/));
    await waitFor(() => expect((screen.getByLabelText(/Title parent/) as HTMLInputElement).checked).toBe(true));
    expect(screen.getByText(/Always on \(2\)/)).toBeTruthy();
  });

  it('a switch sends PUT /api/features and shows the new state', async () => {
    render(createElement(Features));
    const box = screen.getByLabelText(/Title eng-one/) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect((screen.getByLabelText(/Title eng-one/) as HTMLInputElement).checked).toBe(true));
    expect(calls).toContainEqual({ method: 'PUT', path: '/api/features', body: { id: 'eng-one', on: true } });
  });

  // The clean edition's list (server/test/cleanAddons.test.ts checks the package sends it) shows the
  // Add-ons group last, after Server, with Android tools, OpenClaw and Other boxes off, and each one's switch turns it on.
  it('shows the clean edition\'s Add-ons group after Server, the three add-ons off, and each switch turns its own on', async () => {
    list = [
      f('server-one', { group: 'serv', on: true }),
      f('android-tools', { group: 'add', title: 'Android tools' }), f('openclaw', { group: 'add', title: 'OpenClaw' }), f('remote-boxes', { group: 'add', title: 'Other boxes' }),
      f('android-flows', { group: 'none', switchable: false, needs: 'android-tools' }),
    ];
    setFeatures(list);
    render(createElement(Features));
    expect(Array.from(document.querySelectorAll('h4')).map((h) => h.textContent)).toEqual(['Server', 'Add-ons']);
    const add = screen.getByRole('group', { name: 'Add-ons' });
    const titles = ['Android tools', 'OpenClaw', 'Other boxes'];
    for (const t of titles) expect((within(add).getByLabelText(new RegExp(t)) as HTMLInputElement).checked, t).toBe(false);
    for (const [i, t] of titles.entries()) {
      fireEvent.click(within(add).getByLabelText(new RegExp(t)));
      await waitFor(() => expect((within(screen.getByRole('group', { name: 'Add-ons' })).getByLabelText(new RegExp(t)) as HTMLInputElement).checked, t).toBe(true));
      expect(calls).toContainEqual({ method: 'PUT', path: '/api/features', body: { id: ['android-tools', 'openclaw', 'remote-boxes'][i], on: true } });
    }
  });

  it('the Education switch sends the group', async () => {
    render(createElement(Features));
    fireEvent.click(within(screen.getByRole('group', { name: 'Education' })).getByRole('checkbox'));
    await waitFor(() => expect(calls).toContainEqual({ method: 'PUT', path: '/api/features', body: { group: 'edu', on: true } }));
  });

  it("shows the server's plain error when a switch is refused", async () => {
    putError = 'Education has one switch for all its features.';
    render(createElement(Features));
    fireEvent.click(screen.getByLabelText(/Title eng-one/));
    expect((await screen.findByRole('alert')).textContent).toBe(putError);
  });

  it('draws a feature\'s settings.card while it is on, saves the whole value, and survives a card that throws', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(createElement(Features));
    const card = await screen.findByTestId('ok-card');
    expect(card.textContent).toContain('Greeting: hi');
    expect(await screen.findByText("Title cards-bad couldn't draw its settings.")).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Say bye' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'PUT', path: '/api/features/cards-ok/settings', body: { greeting: 'bye' } }));
    await waitFor(() => expect(screen.getByTestId('ok-card').textContent).toContain('Greeting: bye'));
    quiet.mockRestore();
  });

  it("reads a card's value again when the feature list is refreshed", async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(createElement(Features));
    expect((await screen.findByTestId('ok-card')).textContent).toContain('Greeting: hi');
    serverGreeting = 'changed elsewhere';
    const { refreshFeatures } = await import('../../features/state');
    await refreshFeatures();
    await waitFor(() => expect(screen.getByTestId('ok-card').textContent).toContain('Greeting: changed elsewhere'));
    quiet.mockRestore();
  });

  it("says the card couldn't load its settings when the read fails, and reads again on the next { t: 'features' } message", async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    settingsFail = true;
    render(createElement(Features));
    expect((await screen.findAllByText("Title cards-ok couldn't load its settings.")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('ok-card')).toBeNull();
    settingsFail = false;
    const { useApp } = await import('../../store/app');
    useApp.getState().onMessage({ t: 'features' });
    expect((await screen.findByTestId('ok-card')).textContent).toContain('Greeting: hi');
    quiet.mockRestore();
  });

  it('says so when a feature is on but its background work did not start', () => {
    list = list.map((x) => (x.id === 'eng-one' ? { ...x, on: true, notRunning: 'no port' } : x));
    setFeatures(list);
    render(createElement(Features));
    expect(screen.getByRole('status').textContent).toContain("Switched on, but its background work didn't start: no port.");
  });

  it('says so for an Education feature and an always-on feature too, each with the way to try again that it has', () => {
    list = list.map((x) => (x.id === 'edu-a' ? { ...x, on: true, notRunning: 'no course folder' } : x.id === 'plain' ? { ...x, notRunning: 'took too long' } : x));
    setFeatures(list);
    render(createElement(Features));
    const texts = screen.getAllByRole('status').map((e) => e.textContent);
    expect(texts).toContainEqual(expect.stringContaining("Switched on, but its background work didn't start: no course folder. Turn Education off and on to try again."));
    expect(texts).toContainEqual(expect.stringContaining("Its background work didn't start: took too long. Restart CodeWorks to try again."));
    // The Always on list opens by itself so the red line is seen.
    expect((screen.getByText(/Always on/).closest('details') as HTMLDetailsElement).open).toBe(true);
    // The failure clears: the list the person now has open stays open (nothing closes it for them).
    act(() => setFeatures(list.map((x) => (x.id === 'plain' ? { ...x, notRunning: undefined } : x))));
    expect(screen.queryByText(/took too long/)).toBeNull();
    expect((screen.getByText(/Always on/).closest('details') as HTMLDetailsElement).open).toBe(true);
  });

  it('the features loader fell back to none: the three core parts show as the server runs them, their tick boxes greyed out', () => {
    list = [f('android-tools', { group: 'add', on: true, switchable: false }), f('openclaw', { group: 'add', on: true, switchable: false }), f('remote-boxes', { group: 'add', on: false, switchable: false })];
    setFeatures(list);
    render(createElement(Features));
    for (const id of ['android-tools', 'openclaw', 'remote-boxes']) {
      const box = document.getElementById(`feat-${id}`) as HTMLInputElement;
      expect(box.disabled, id).toBe(true);
      expect(box.checked, id).toBe(id !== 'remote-boxes');
    }
    expect(screen.queryByRole('group', { name: 'Not loaded' })).toBeNull();
  });

  it('draws no settings card while the feature is off', () => {
    list = list.map((x) => (x.id === 'cards-ok' ? { ...x, on: false } : x));
    setFeatures(list);
    render(createElement(Features));
    expect(screen.queryByTestId('ok-card')).toBeNull();
  });
});
