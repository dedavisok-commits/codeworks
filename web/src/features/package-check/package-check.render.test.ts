import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { HoldView } from '../risk-approvals/types';

// The New-package check's card and settings card, rendered with a fixture list and a recorded api.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/package-check/package-check.render.test.ts
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }>, answer: null as unknown }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts?: { body?: unknown }) => {
      calls.list.push({ path, body: opts?.body });
      if (path === '/api/package-check/approved') return { approved: 3 };
      return calls.answer;
    }),
  };
});

const { PackageCard } = await import('./PackageCard');
const { SettingsCard, settingsOf } = await import('./SettingsCard');
const { feature } = await import('./index');

const hold = (over: Partial<HoldView> = {}): HoldView => ({
  id: 'p1', sessionId: 'S1', project: 'test', command: 'npm install reqeusts-pdf', shown: 'npm install reqeusts-pdf', hash: 'a'.repeat(64),
  classes: [{ id: 'new-package', label: "Adding a package the registry check couldn't vouch for" }], reasons: ['reqeusts-pdf (npm): NOT FOUND: npm has no package by that name.'],
  word: 'new-package', at: Date.now(), until: Date.now() + 20 * 60_000, state: 'waiting', point: { state: 'none', note: 'Restore points are off for this project, so no point was taken.' }, ...over,
});
const SESSION = { id: 'S1', project: 'test', cwd: '/srv/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  calls.list = []; calls.answer = { holds: [hold()], classes: [], waitMinutes: 20 };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the card', () => {
  it('reads its own holds, shows what was found, and answers through its own route with the typed word and the hash', async () => {
    render(wrap(createElement(PackageCard, { session: SESSION })));
    expect((await screen.findByTestId('risk-reasons')).textContent).toMatch(/NOT FOUND/);
    expect(calls.list[0].path).toBe('/api/package-check?session=S1');
    fireEvent.change(screen.getByTestId('risk-typed'), { target: { value: 'new-package' } });
    fireEvent.click(screen.getByTestId('risk-approve'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/package-check/answer')).toBe(true));
    expect(calls.list.find((c) => c.path === '/api/package-check/answer')?.body).toEqual({ id: 'p1', hash: 'a'.repeat(64), answer: 'approve', typed: 'new-package' });
  });
  it('draws nothing when nothing of this session waits', async () => {
    calls.answer = { holds: [hold({ state: 'refused' })], classes: [], waitMinutes: 20 };
    const { container } = render(wrap(createElement(PackageCard, { session: SESSION })));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.querySelector('[data-testid="package-card"]')).toBeNull();
  });
});

describe('the settings card', () => {
  it('reads defaults, saves offline, shows and forgets approved packages', async () => {
    expect(settingsOf(undefined)).toEqual({ minAgeDays: 7, whenUnchecked: 'let-go', offline: false, waitMinutes: 20 });
    const save = vi.fn(async () => null);
    render(wrap(createElement(SettingsCard, { value: {}, save })));
    const offline = screen.getByTestId('package-offline').querySelector('input') ?? screen.getByTestId('package-offline');
    fireEvent.click(offline);
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect((save.mock.calls[0] as unknown[])[0]).toMatchObject({ offline: true, minAgeDays: 7 });
    // It counts approvals (one package can hold several: its age and an advisory), and never says approved names skip the lookup.
    const line = await screen.findByText(/3 approvals for their projects/);
    expect(line.textContent).not.toMatch(/packages? approved|without a lookup/);
    expect(line.textContent).toMatch(/still looked up/);
    fireEvent.click(screen.getByTestId('package-forget'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/package-check/forget')).toBe(true));
  });
  it('an empty or unreadable age box cannot be saved as 0 (which would switch the new-package hold off)', () => {
    const save = vi.fn(async () => null);
    render(wrap(createElement(SettingsCard, { value: { minAgeDays: 7, waitMinutes: 20 }, save })));
    const age = screen.getByTestId('package-age').querySelector('input') ?? screen.getByTestId('package-age');
    const btn = screen.getByTestId('package-age-save') as HTMLButtonElement;
    for (const v of ['', '  ']) {
      fireEvent.change(age, { target: { value: v } });
      expect(btn.disabled, JSON.stringify(v)).toBe(true);
    }
    fireEvent.click(btn);
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(age, { target: { value: '0' } });
    expect(btn.disabled).toBe(false); // 0 typed on purpose is still allowed
    const wait = screen.getByTestId('package-wait').querySelector('input') ?? screen.getByTestId('package-wait');
    fireEvent.change(wait, { target: { value: '' } });
    expect((screen.getByTestId('package-wait-save') as HTMLButtonElement).disabled).toBe(true);
  });
  it('plugs into the Conversation window and Settings', () => {
    expect(feature.slots?.map((s) => s.slot)).toEqual(['conversation.topCard', 'settings.card']);
  });
});
