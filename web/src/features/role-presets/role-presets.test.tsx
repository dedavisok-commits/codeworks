import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { firstProjectName, NOT_SIGNED_IN, ROLE_QUESTION } from './text';

// The Home card, the New project row and the Settings choice.
// cd web && NODE_ENV=test npx vitest run src/features/role-presets
const ROLES = [
  { id: 'guide', label: 'Guide me', summary: 'A short window list.', windows: ['conversation'], layout: 'guide' },
  { id: 'all', label: 'Show me everything', summary: 'Every window.', windows: null, layout: null },
];
const hoisted = vi.hoisted(() => ({
  state: { role: null as string | null, firstProject: false, roles: [] as unknown[] }, signedIn: true, calls: [] as Array<[string, unknown]>, loadedSettings: 0, chooseError: '', newErrors: [] as string[], opened: [] as unknown[],
}));
vi.mock('../../lib/api', () => ({
  api: async (p: string, o?: { body?: unknown }) => {
    hoisted.calls.push([p, o?.body]);
    if (p === '/api/role-presets') return hoisted.state;
    if (p === '/api/role-presets/choose') { if (hoisted.chooseError) throw new Error(hoisted.chooseError); hoisted.state = { ...hoisted.state, role: (o!.body as { role: string }).role }; return hoisted.state; }
    if (p === '/api/claude-login/status') return { signedIn: hoisted.signedIn };
    if (p === '/api/projects/template') return { roots: ['/projects'] };
    if (p === '/api/projects/new') { const e = hoisted.newErrors.shift(); if (e) throw new Error(e); return { dir: '/projects/my-first-page', sessionId: 'sid', tmux: 'cw-x-1' }; }
    return {};
  },
}));
vi.mock('../state', () => ({ useFeatures: () => [], featureOnNow: () => true, useFeatureOn: () => true, refreshFeatures: async () => undefined }));
vi.mock('../../store/app', () => ({
  useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ settings: { defaultModel: 'sonnet', defaultMode: 'acceptEdits' }, loadProjects: async () => undefined }), { getState: () => ({ loadSettings: async () => { hoisted.loadedSettings++; } }) }),
}));
vi.mock('../../win/parts/actions', () => ({ openSheet: async (x: unknown) => { hoisted.opened.push(x); } }));
// jsdom has no ResizeObserver, which Fluent's message bar uses.
(window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
const { RoleCard } = await import('./RoleCard');
const { RoleSettingsCard } = await import('./RoleSettingsCard');
const { FirstProjectRow } = await import('./FirstProjectRow');

beforeEach(() => { hoisted.state = { role: null, firstProject: false, roles: ROLES }; hoisted.signedIn = true; hoisted.calls = []; hoisted.chooseError = ''; hoisted.newErrors = []; hoisted.opened = []; hoisted.loadedSettings = 0; localStorage.clear(); });
afterEach(() => cleanup());

describe('words', () => { it('numbers the folder names', () => { expect([1, 2, 3].map(firstProjectName)).toEqual(['my-first-page', 'my-first-page-2', 'my-first-page-3']); }); });

describe('the Home card', () => {
  it('asks how to start on first arrival, with both choices explained, and sends the choice', async () => {
    render(<RoleCard />);
    expect((await screen.findByText(ROLE_QUESTION))).toBeTruthy();
    expect(screen.getByText('A short window list.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('role-guide'));
    await waitFor(() => expect(hoisted.calls.some(([p, b]) => p === '/api/role-presets/choose' && (b as { role: string }).role === 'guide')).toBe(true));
  });
  it('reads the settings again after a choice, so the project it starts next uses the defaults the choice wrote', async () => {
    render(<RoleCard />);
    fireEvent.click(await screen.findByTestId('role-guide'));
    await waitFor(() => expect(hoisted.loadedSettings).toBe(1));
  });
  it('shows the server\'s own words when the choice is refused', async () => {
    hoisted.chooseError = 'Only you can choose a starting role, from the Home card or Settings.';
    render(<RoleCard />);
    fireEvent.click(await screen.findByTestId('role-all'));
    expect((await screen.findByText(/Only you can choose a starting role/))).toBeTruthy();
    expect(hoisted.loadedSettings).toBe(0); // nothing changed, nothing to read again
  });
  it('draws nothing once "Show me everything" is chosen, or the first project is made, or it was hidden', async () => {
    hoisted.state = { role: 'all', firstProject: false, roles: ROLES };
    const a = render(<RoleCard />);
    await waitFor(() => expect(hoisted.calls.length).toBeGreaterThan(0));
    expect(a.container.textContent).toBe('');
    cleanup();
    hoisted.state = { role: 'guide', firstProject: true, roles: ROLES };
    const b = render(<RoleCard />);
    await waitFor(() => expect(hoisted.calls.length).toBeGreaterThan(1));
    expect(b.container.textContent).toBe('');
  });
  it('after "Guide me" offers the first project and starts it: a new project with the guided part, then its session', async () => {
    hoisted.state = { role: 'guide', firstProject: false, roles: ROLES };
    render(<RoleCard />);
    fireEvent.click(await screen.findByTestId('first-project-start'));
    await waitFor(() => expect(hoisted.opened).toHaveLength(1));
    const made = hoisted.calls.find(([p]) => p === '/api/projects/new')![1] as { root: string; name: string; parts: unknown; session: { model: string; permissionMode: string; allowBypass: boolean } };
    expect(made).toMatchObject({ root: '/projects', name: 'my-first-page', parts: { 'role-presets': { first: true } }, session: { model: 'sonnet', permissionMode: 'acceptEdits', allowBypass: false } });
    expect(hoisted.opened[0]).toMatchObject({ sessionId: 'sid', cwd: '/projects/my-first-page' });
  });
  it('tries the next folder name when the first is taken', async () => {
    hoisted.state = { role: 'guide', firstProject: false, roles: ROLES };
    hoisted.newErrors = ['/projects/my-first-page already exists'];
    render(<RoleCard />);
    fireEvent.click(await screen.findByTestId('first-project-start'));
    await waitFor(() => expect(hoisted.opened).toHaveLength(1));
    expect(hoisted.calls.filter(([p]) => p === '/api/projects/new').map(([, b]) => (b as { name: string }).name)).toEqual(['my-first-page', 'my-first-page-2']);
  });
  it('says so, and cannot start, when Claude is not signed in on this server', async () => {
    hoisted.state = { role: 'guide', firstProject: false, roles: ROLES };
    hoisted.signedIn = false;
    render(<RoleCard />);
    expect((await screen.findByTestId('first-project-signin')).textContent).toBe(NOT_SIGNED_IN);
    expect((screen.getByTestId('first-project-start') as HTMLButtonElement).disabled).toBe(true);
  });
  it('"Not now" hides the offer in this browser', async () => {
    hoisted.state = { role: 'guide', firstProject: false, roles: ROLES };
    const { container } = render(<RoleCard />);
    fireEvent.click(await screen.findByLabelText('Hide the first project offer'));
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(localStorage.getItem('cw-first-project-hidden')).toBe('1');
  });
});

describe('Settings and the New project row', () => {
  it('Settings shows the choice and changes it through the same call', async () => {
    hoisted.state = { role: 'guide', firstProject: false, roles: ROLES };
    render(<RoleSettingsCard />);
    const all = await screen.findByLabelText(/Show me everything/);
    expect((screen.getByLabelText(/Guide me/) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(all);
    await waitFor(() => expect(hoisted.calls.some(([p, b]) => p === '/api/role-presets/choose' && (b as { role: string }).role === 'all')).toBe(true));
  });
  it('the row is off to begin with and sends { first: true } when ticked', () => {
    const set = vi.fn();
    const { rerender } = render(<FirstProjectRow root="/r" name="x" value={undefined} setValue={set} />);
    expect(screen.queryByText(/Needs Python 3/)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(set).toHaveBeenCalledWith({ first: true });
    rerender(<FirstProjectRow root="/r" name="x" value={{ first: true }} setValue={set} />);
    expect(screen.getByText(/Needs Python 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(set).toHaveBeenLastCalledWith(undefined);
  });
});
