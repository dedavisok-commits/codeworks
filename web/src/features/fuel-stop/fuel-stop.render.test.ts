import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Hard fuel stop's web side (server/src/features/fuel-stop/): the top-bar pill, the New session row, the Up next section,
// the Settings card, and the plain-word helpers. Invented stand-ins only. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/fuel-stop/fuel-stop.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let status: Record<string, unknown> = {};
let refuse = '';
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown }) => {
      calls.push({ path: p, body: opts?.body });
      if (p.startsWith('/api/fuel-stop/raise') || p.startsWith('/api/fuel-stop/ceiling')) {
        if (refuse) throw new real.ApiError(403, refuse);
        return { ...status, said: 'Raised the ceiling from 90% to 100%.' };
      }
      if (p.startsWith('/api/fuel-stop')) return status;
      return {};
    }),
  };
});

const { default: FuelPill } = await import('./FuelPill');
const { default: SessionRow } = await import('./SessionRow');
const { default: SettingsCard } = await import('./SettingsCard');
const { default: UpNextSection } = await import('./UpNextSection');
const { feature } = await import('./index');
const { pillOf, standingLine, parseCeiling, NOT_ACTING, HONEST } = await import('./text');
const { useApp } = await import('../../store/app');

const standing = (o: Record<string, unknown>) => ({ state: 'ok', kind: 'account', account: '1', ceiling: 90, used: 40, resetsAt: Date.now() + 3_600_000, readingAt: Date.now(), windowEnded: false, noBaseline: false, ...o });
const account = (o: Record<string, unknown> = {}, st: Record<string, unknown> | null = {}) => ({ id: '1', name: 'Main', ceiling: 90, liftedUntil: null, standing: st === null ? null : standing(st), text: 'x', ...o });
const base = (accounts: unknown[], extra: Record<string, unknown> = {}) => ({ accounts, session: null, paused: [], defaultCeiling: 90, ...extra });
const SESSION = { id: 'sess-1', project: 'demo', cwd: '/srv/projects/demo', account: '1' } as never;

beforeEach(() => { calls.length = 0; refuse = ''; status = base([account()]); useApp.setState({ sessions: [], limits: null, limitsByAccount: {} } as never); });
afterEach(() => cleanup());

describe('the words', () => {
  it('shows nothing while clear, a calm pill at 80% of a ceiling, and the paused pill at it', () => {
    expect(pillOf(null)).toBeNull();
    expect(pillOf(base([account()]) as never)).toBeNull();
    expect(pillOf(base([account({}, { state: 'warn', used: 75 })]) as never)).toEqual({ level: 'warn', text: 'Fuel: 5h 75% of 90% ceiling' });
    expect(pillOf(base([account({}, { state: 'over', used: 91 })]) as never)).toEqual({ level: 'over', text: 'Paused: over budget · 5h 91% of 90%' });
    expect(pillOf(base([account({}, { state: 'ok' })], { paused: [{ sessionId: 's' }] }) as never)?.text).toBe('Paused: over budget');
    // two accounts say which one
    expect(pillOf(base([account({}, { state: 'ok' }), account({ id: '2', name: 'claude2' }, { state: 'over', used: 95, account: '2' })]) as never)?.text).toBe('Paused: over budget · claude2 5h 95% of 90%');
  });
  it('says plainly when there is no reading, and what a lifted ceiling is', () => {
    expect(standingLine(null)).toBe('No ceiling.');
    expect(standingLine(standing({ state: 'no-reading', used: null }) as never)).toBe(NOT_ACTING);
    expect(standingLine(standing({ state: 'warn', used: 75 }) as never)).toBe('75% of the 5-hour limit, ceiling 90%');
    expect(standingLine(standing({ state: 'lifted', used: 95 }) as never)).toMatch(/lifted until the window resets/);
    expect(standingLine(standing({ kind: 'session', ceiling: 10, used: 4 }) as never)).toBe('4 points used, ceiling 10 points');
  });
  it('reads a ceiling box as a whole number from 1 to 100', () => {
    expect([parseCeiling('90'), parseCeiling(' 5 '), parseCeiling(''), parseCeiling('0'), parseCeiling('101'), parseCeiling('9.5'), parseCeiling('abc')]).toEqual([90, 5, null, null, null, null, null]);
  });
  it('plugs into four spots', () => {
    expect(feature.slots?.map((s) => s.slot).sort()).toEqual(['newSession.row', 'settings.card', 'topbar.item', 'upnext.section']);
  });
});

describe.skipIf(!reactDevBuild)('the top-bar pill', () => {
  it('draws nothing while every ceiling is clear', async () => {
    const { container } = render(createElement(FuelPill));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/fuel-stop')).toBe(true));
    expect(container.textContent).toBe('');
  });

  it('over the ceiling: the flashing pill, and a card with Raise that tells the server, then shows what it said', async () => {
    status = base([account({}, { state: 'over', used: 92 })]);
    render(createElement(FuelPill));
    const pill = await screen.findByTestId('fuel-pill');
    expect(pill.textContent).toMatch(/Paused: over budget · 5h 92% of 90%/);
    expect(pill.className).toMatch(/cw-flash-red/);
    expect(pill.getAttribute('aria-label')).toMatch(/Hard fuel stop/);
    fireEvent.click(pill);
    const step = await screen.findByTestId('fuel-raise-step');
    expect(screen.getByTestId('fuel-card').textContent).toContain('not a limit set by Claude');
    fireEvent.click(step);
    await waitFor(() => expect(calls.find((c) => c.path === '/api/fuel-stop/raise')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/fuel-stop/raise')!.body).toEqual({ scope: 'account', account: '1', mode: 'step' });
    await screen.findByText('Raised the ceiling from 90% to 100%.');
  });

  it("the server's refusal (not from the person's browser) shows as it is", async () => {
    status = base([account({}, { state: 'over', used: 92 })]);
    refuse = 'Only you can raise a ceiling, in CodeWorks. The call came from a Claude session.';
    render(createElement(FuelPill));
    fireEvent.click(await screen.findByTestId('fuel-pill'));
    fireEvent.click(await screen.findByTestId('fuel-raise-lift'));
    await screen.findByText(/Only you can raise a ceiling/);
  });
});

describe.skipIf(!reactDevBuild)('a session ceiling that is over (no account ceiling reached)', () => {
  it('still shows the pill and a button to the session\'s Up next window', async () => {
    useApp.setState({ sessions: [{ id: 'sess-1', project: 'demo', tmux: 'cw-demo-1', cwd: '/srv/projects/demo' }] } as never);
    status = base([account({}, { state: 'ok', used: 20 })], { paused: [{ sessionId: 'sess-1', at: 1, how: 'turn', kind: 'session', account: '1', text: 'x' }] });
    render(createElement(FuelPill));
    const pill = await screen.findByTestId('fuel-pill');
    expect(pill.textContent).toBe('⛔ Paused: over budget');
    fireEvent.click(pill);
    const open = await screen.findByTestId('fuel-open-upnext');
    expect(open.getAttribute('aria-label')).toMatch(/Open the Up next window of demo/);
    expect(screen.getByTestId('fuel-paused').textContent).toContain("the session's own ceiling");
  });
});

describe.skipIf(!reactDevBuild)('the New session row', () => {
  it('sets { rise } for a whole number, clears on blank, and flags nonsense', () => {
    const values: unknown[] = [];
    const show = (value: unknown) => render(createElement(SessionRow, { project: '/p', folder: null, value, setValue: (v: unknown) => values.push(v) }));
    show(undefined);
    const box = screen.getByTestId('fuel-session-rise') as HTMLInputElement;
    fireEvent.change(box, { target: { value: '15' } });
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.change(box, { target: { value: '500' } });
    expect(values).toEqual([{ rise: 15 }, undefined, undefined]);
    cleanup();
    show({ rise: 12 });
    expect((screen.getByTestId('fuel-session-rise') as HTMLInputElement).value).toBe('12');
  });
});

describe.skipIf(!reactDevBuild)('the Up next section', () => {
  it('shows the account and this session, and sets and removes the session ceiling', async () => {
    status = base([account({}, { state: 'ok', used: 50 })], { session: { rise: 10, liftedUntil: null, standing: standing({ kind: 'session', ceiling: 10, used: 4 }), text: 'x' } });
    render(createElement(UpNextSection, { session: SESSION, project: '/srv/projects/demo' }));
    await screen.findByText(/Account: 50% of the 5-hour limit, ceiling 90%/);
    expect(screen.getByTestId('fuel-session-line').textContent).toMatch(/4 points used, ceiling 10 points/);
    expect((screen.getByTestId('fuel-session-set') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('fuel-session-box'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('fuel-session-set'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/fuel-stop/ceiling')?.body).toEqual({ scope: 'session', sessionId: 'sess-1', value: 20 }));
    fireEvent.click(screen.getByTestId('fuel-session-clear'));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/fuel-stop/ceiling').length).toBe(2));
    expect(calls.filter((c) => c.path === '/api/fuel-stop/ceiling')[1].body).toEqual({ scope: 'session', sessionId: 'sess-1', value: null });
    expect(calls[0].path).toBe('/api/fuel-stop?session=sess-1');
  });
  it('a reached account ceiling offers Raise right there', async () => {
    status = base([account({}, { state: 'over', used: 95 })]);
    render(createElement(UpNextSection, { session: SESSION, project: '/srv/projects/demo' }));
    expect(await screen.findByTestId('fuel-raise-step')).toBeTruthy();
  });
  it('says when there is no reading, never a false zero', async () => {
    status = base([account({}, { state: 'no-reading', used: null })]);
    render(createElement(UpNextSection, { session: SESSION, project: '/srv/projects/demo' }));
    await screen.findByText(/No reading of your 5-hour limit yet, so this ceiling can't act/);
  });
});

describe.skipIf(!reactDevBuild)('the Settings card', () => {
  it('shows each account, saves a new percent and removes the ceiling', async () => {
    status = base([account({}, { state: 'warn', used: 75 }), account({ id: '2', name: 'claude2', ceiling: null }, null)]);
    render(createElement(SettingsCard));
    const box = (await screen.findByTestId('fuel-ceiling-1')) as HTMLInputElement;
    expect(box.value).toBe('90');
    expect((screen.getByTestId('fuel-ceiling-2') as HTMLInputElement).value).toBe('');
    expect((screen.getByTestId('fuel-ceiling-save-1') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: '80' } });
    fireEvent.click(screen.getByTestId('fuel-ceiling-save-1'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/fuel-stop/ceiling')?.body).toEqual({ scope: 'account', account: '1', value: 80 }));
    fireEvent.click(screen.getByTestId('fuel-ceiling-none-1'));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/fuel-stop/ceiling')[1].body).toEqual({ scope: 'account', account: '1', value: null }));
    expect(screen.getByTestId('fuel-settings').textContent).toContain(HONEST.slice(0, 40));
    expect(screen.getByTestId('fuel-settings').textContent).toContain('the ceiling is 90%');
  });
});
