import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { OUTCOME_TEXT, outcomeNote } from './types';

// The Mobile flows window drawn. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/android-flows/android-flows.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body?: unknown }>, list: null as unknown, result: null as unknown, fail: null as string | null, check: {} as unknown, resultFor: null as null | ((name: string) => Promise<unknown>) }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, o: { method?: string; body?: unknown } = {}) => {
    h.calls.push({ path, method: o.method, body: o.body });
    if (o.method === 'POST') { if (h.fail) throw new Error(h.fail); return path === '/api/android-flows/check' ? h.check : {}; }
    if (path.startsWith('/api/android-flows/result')) return { result: h.resultFor ? await h.resultFor(new URLSearchParams(path.split('?')[1]).get('name') ?? '') : h.result, running: false };
    return h.list;
  },
}));
const { default: MobileFlowsWindow } = await import('./MobileFlowsWindow');
const { useApp } = await import('../../store/app');

const flow = (over: Record<string, unknown> = {}) => ({ name: 'sign-in', file: 'flows/sign-in.mobile.json', bytes: 100, valid: true, problems: [], title: 'Sign in', app: 'com.example.app', steps: ['Open the app', 'See "Welcome"'], usesSecrets: ['LOGIN_PASSWORD'], running: false, last: null, ...over });
const session = { id: 'S1', project: 'shop', cwd: '/p/shop' } as never;
const wrap = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(MobileFlowsWindow, { session, scale: 1, winId: 'w1' })));
const phone = { serial: 'emulator-5554', state: 'device', model: 'Demo_Phone_9', wireless: false, testPhone: true };
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); h.calls.length = 0; h.fail = null; h.result = null; h.resultFor = null; h.check = { valid: true, problems: [] }; h.list = { project: '/p/shop', suffix: '.mobile.json', flows: [flow()] }; useApp.setState({ android: { devices: [phone], at: 1 } as never }); });
afterEach(() => cleanup());

describe('words', () => {
  it('a could-not-run result says it is not a verdict on the app', () => {
    expect(OUTCOME_TEXT['could-not-run']).toBe('Could not run');
    expect(outcomeNote('could-not-run')).toContain('no verdict');
    expect(outcomeNote('passed')).toContain('not proof');
  });
});

describe.skipIf(!reactDevBuild)('the window', () => {
  it('lists the flow, keeps Run off until the phone is confirmed idle, then sends the run with the phone', async () => {
    wrap();
    const run = await screen.findByRole('button', { name: 'Run Sign in' });
    expect((run as HTMLButtonElement).disabled).toBe(true);
    expect(h.calls[0].path).toBe('/api/android-flows?project=%2Fp%2Fshop');
    expect(screen.getByText(/LOGIN_PASSWORD/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Nothing else is using this phone now'));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Run Sign in' }) as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run Sign in' })); });
    const post = h.calls.find((c) => c.method === 'POST');
    expect(post).toMatchObject({ path: '/api/android-flows/run', body: { project: '/p/shop', name: 'sign-in', serial: 'emulator-5554', idle: true } });
    await waitFor(() => expect((screen.getByLabelText('Nothing else is using this phone now') as HTMLInputElement).checked).toBe(false));
  });
  it('shows each step\'s result and the failure picture', async () => {
    h.result = { flow: 'Sign in', app: 'com.example.app', serial: 's', startedAt: 1, endedAt: 2, outcome: 'failed', failedStep: 2, message: '"Welcome" is not on the screen', screenshots: ['failure'], steps: [{ n: 1, text: 'Open the app', status: 'passed' }, { n: 2, text: 'See "Welcome"', status: 'failed', message: '"Welcome" is not on the screen' }] };
    h.list = { project: '/p/shop', suffix: '.mobile.json', flows: [flow({ last: { outcome: 'failed', endedAt: Date.now(), failedStep: 2, message: 'x' } })] };
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Show steps of Sign in' }));
    expect((await screen.findAllByText('Failed')).length).toBeGreaterThan(0);
    expect(await screen.findByAltText('Screenshot failure')).toBeTruthy();
    expect(screen.getByText(/in the Error inbox/)).toBeTruthy();
  });
  it('a flow\'s card never shows another flow\'s result, even when that reply comes back late', async () => {
    const res = (flowTitle: string, shot: string) => ({ flow: flowTitle, app: 'com.example.app', serial: 's', startedAt: 1, endedAt: 2, outcome: 'passed', screenshots: [shot], steps: [{ n: 1, text: `${flowTitle} step`, status: 'passed' }] });
    const waiting: Record<string, (v: unknown) => void> = {};
    h.resultFor = (name) => new Promise((r) => { waiting[name] = r; });
    h.list = { project: '/p/shop', suffix: '.mobile.json', flows: [flow(), flow({ name: 'welcome', file: 'flows/welcome.mobile.json', title: 'Welcome', steps: ['Open welcome'] })] };
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Show steps of Sign in' }));
    await waitFor(() => expect(waiting['sign-in']).toBeTruthy());
    await act(async () => { waiting['sign-in']!(res('Sign in', 'a-shot')); });
    expect(await screen.findByAltText('Screenshot a-shot')).toBeTruthy();
    // Steps on Welcome: until its own reply comes, its card shows its own plain steps, not Sign in's result.
    delete waiting['sign-in'];
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Welcome' }));
    await waitFor(() => expect(waiting.welcome).toBeTruthy());
    expect(screen.queryByAltText('Screenshot a-shot')).toBeNull();
    expect(screen.queryByText('Sign in step')).toBeNull();
    expect(screen.getByText('Open welcome')).toBeTruthy();
    // Back to Sign in and on to Welcome again: a late Sign in reply landing after Welcome's is dropped.
    const welcomeFirst = waiting.welcome!;
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Sign in' }));
    await waitFor(() => expect(waiting['sign-in']).toBeTruthy());
    const lateSignIn = waiting['sign-in']!;
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Welcome' }));
    await waitFor(() => expect(waiting.welcome).not.toBe(welcomeFirst));
    await act(async () => { waiting.welcome!(res('Welcome', 'b-shot')); welcomeFirst(res('Welcome', 'b-shot')); });
    expect(await screen.findByAltText('Screenshot b-shot')).toBeTruthy();
    await act(async () => { lateSignIn(res('Sign in', 'a-shot')); await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByAltText('Screenshot a-shot')).toBeNull();
    expect(screen.getByAltText('Screenshot b-shot').getAttribute('src')).toContain('name=welcome');
  });
  it('says how long ago the last run was in whole units: a day, never "1 days" or rounded up', async () => {
    const H = 3_600_000;
    h.list = { project: '/p/shop', suffix: '.mobile.json', flows: [
      flow({ name: 'a', title: 'A', last: { outcome: 'passed', endedAt: Date.now() - 30 * H } }),
      flow({ name: 'b', title: 'B', last: { outcome: 'passed', endedAt: Date.now() - 36 * H } }),
      flow({ name: 'c', title: 'C', last: { outcome: 'passed', endedAt: Date.now() - (23 * H + 50 * 60_000) } }),
    ] };
    wrap();
    expect((await screen.findAllByText(/Passed, yesterday/)).length).toBe(2);
    expect(screen.getByText(/Passed, 23 hr ago/)).toBeTruthy();
    expect(screen.queryByText(/days ago|24 h/)).toBeNull();
  });
  it('says plainly when no test phone is connected and a flow has a problem', async () => {
    useApp.setState({ android: { devices: [{ ...phone, testPhone: false }], at: 2 } as never });
    h.list = { project: '/p/shop', suffix: '.mobile.json', flows: [flow({ valid: false, problems: ['Step 2 is bad.'], steps: [] })] };
    wrap();
    expect(await screen.findByText(/No test phone or marked emulator is connected/)).toBeTruthy();
    expect(screen.getByText('Step 2 is bad.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Run Sign in' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('warns when the secrets file would be committed, and shows Running instead of an old result', async () => {
    h.list = { project: '/p/shop', suffix: '.mobile.json', secretsWarning: '.secrets.env is tracked by git, so x.', flows: [flow({ running: true, last: null })] };
    wrap();
    expect(await screen.findByText(/tracked by git/)).toBeTruthy();
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Sign in' }));
    expect(await screen.findByText(/Running\. The result shows here/)).toBeTruthy();
  });
  it('saves a new flow through Check and Save', async () => {
    wrap();
    await screen.findByRole('button', { name: 'Run Sign in' });
    fireEvent.change(screen.getByLabelText('Flow name'), { target: { value: 'welcome' } });
    fireEvent.change(screen.getByLabelText('Flow file text'), { target: { value: '{"x":1}' } });
    h.check = { valid: false, problems: ['The flow has no steps.'] };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check' })); });
    expect(h.calls.find((c) => c.path === '/api/android-flows/check')).toMatchObject({ method: 'POST', body: { text: '{"x":1}' } });
    expect(await screen.findByText('The flow has no steps.')).toBeTruthy();
    expect(screen.queryByText('This flow is fine.')).toBeNull();
    h.check = { valid: true, problems: [] };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check' })); });
    expect(await screen.findByText('This flow is fine.')).toBeTruthy();
    expect(screen.queryByText('The flow has no steps.')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(h.calls.find((c) => c.path === '/api/android-flows/save')).toMatchObject({ method: 'POST', body: { project: '/p/shop', name: 'welcome', text: '{"x":1}', replace: false } });
  });
  it('the idle tick belongs to the phone it was given for: it clears when the phone changes, by choice or because the chosen one went away', async () => {
    const other = { ...phone, serial: 'emulator-5556', model: 'Demo_Phone_8' };
    useApp.setState({ android: { devices: [phone, other], at: 3 } as never });
    wrap();
    const tick = () => screen.getByLabelText('Nothing else is using this phone now') as HTMLInputElement;
    const runOff = () => (screen.getByRole('button', { name: 'Run Sign in' }) as HTMLButtonElement).disabled;
    await screen.findByRole('button', { name: 'Run Sign in' });
    // Picking another phone in the list.
    fireEvent.click(tick());
    await waitFor(() => expect(runOff()).toBe(false));
    fireEvent.click(screen.getByRole('combobox', { name: 'Phone to run on' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Demo Phone 8' }));
    await waitFor(() => expect(tick().checked).toBe(false));
    expect(runOff()).toBe(true);
    // The chosen phone goes away: the window falls back to the other one, unconfirmed, and says so.
    fireEvent.click(tick());
    await waitFor(() => expect(runOff()).toBe(false));
    act(() => { useApp.setState({ android: { devices: [phone], at: 4 } as never }); });
    await waitFor(() => expect(tick().checked).toBe(false));
    expect(runOff()).toBe(true);
    expect(screen.getByText(/phone you picked is no longer connected/)).toBeTruthy();
  });
  it('shows the server\'s refusal', async () => {
    h.fail = 'Only you can run a flow, from your browser; a Claude session can\'t';
    wrap();
    fireEvent.click(await screen.findByLabelText('Nothing else is using this phone now'));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Run Sign in' })); });
    expect(await screen.findByText(/Only you can run a flow/)).toBeTruthy();
  });
});
