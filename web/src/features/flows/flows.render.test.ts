import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { FeatureInfo } from '../types';
import { scan } from '../../test/a11y/scan';
import FlowsButton from './FlowsButton';
import { feature } from './index';
import { describeStep, fileText } from './text';
import { pickEntries } from '../Slot';

// The Flows button and dialog. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/flows
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const session = { id: 'S1', cwd: '/srv/p/demo' } as unknown as SessionView;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const recorded = [
  { do: 'go', path: '/' },
  { do: 'fill', target: { label: 'Name', desc: 'textbox "Name"' }, value: 'Ann' },
  { do: 'fill', target: { label: 'Password' }, secret: 'PASSWORD' },
  { do: 'click', target: { role: 'button', name: 'Sign up', desc: 'button "Sign up"' } },
];
let calls: Array<{ url: string; body?: unknown }> = [];
let saveAnswer: () => Response;
let runAnswer: () => Response;
let listAnswer: () => unknown;
let stopAnswer: (() => Response | Promise<Response>) | null;

beforeEach(() => {
  calls = [];
  stopAnswer = null;
  saveAnswer = () => json({ saved: 'flows/sign-up.flow.json', steps: 5, checks: 1, sha: 'abc123' });
  runAnswer = () => json({ result: { name: 'sign-up', ok: true, at: 1, ms: 5, steps: 5, ran: 5, checks: ['Check the text "Welcome" is on the page'], warnings: [], retried: 0, finalUrl: '', shot: false }, summary: 'ok' });
  listAnswer = () => ({ project: '/srv/p/demo', flows: [{ name: 'sign-up', steps: 5, checks: 1 }, { name: 'bare', steps: 2, checks: 0 }], results: {}, ports: [{ port: 5173, title: '5173 · demo · Vite' }] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), body });
    const u = String(url);
    if (u.startsWith('/api/flows/file')) return json({ flow: { steps: recorded }, text: '{}', sha: 'abc123' });
    if (u.startsWith('/api/flows/record') && !body) return json({ on: false });
    if (u === '/api/flows/record' && !body.on && stopAnswer) return stopAnswer();
    if (u === '/api/flows/record') return body.on ? json({ on: true, steps: [], typing: false, truncated: false, skipped: {} }) : json({ on: false, steps: recorded, typing: false, truncated: false, skipped: { 'double clicks': 1 } });
    if (u.startsWith('/api/flows?')) return json(listAnswer());
    if (u === '/api/flows/save') return saveAnswer();
    if (u === '/api/flows/run') return runAnswer();
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slot and text', () => {
  it('is a browser.button entry, drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'flows', title: 'Flows', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'browser.button')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'browser.button')).toHaveLength(0);
  });
  it('describes steps without ever showing a secret value', () => {
    expect(describeStep(recorded[2] as never)).toContain('PASSWORD (a secret, not kept)');
    expect(fileText('x', '', recorded as never)).toContain('"secret": "PASSWORD"');
  });
});

describe.skipIf(!reactDevBuild)('FlowsButton', () => {
  const show = (s = session) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(FlowsButton, { session: s, win: 'w1' })));
  const open = async () => { show(); fireEvent.click(screen.getByTestId('flows-open')); await waitFor(() => screen.getByText('Saved flows in this project'), { timeout: 3000 }); await waitFor(() => screen.getByText(/5173 · demo/), { timeout: 3000 }); };

  it('is not drawn for a session on another box', () => {
    show({ ...session, host: 'other' } as unknown as SessionView);
    expect(screen.queryByTestId('flows-open')).toBeNull();
  });
  it('records, shows the steps and the file first, warns when there is no check, saves on the press', async () => {
    await open();
    fireEvent.click(screen.getByTestId('flow-record'));
    // The dialog closes so the page can be used, and the button says a recording is on, with a Stop beside it.
    await waitFor(() => expect(screen.getByTestId('flows-open').textContent).toBe('Recording (0)'), { timeout: 3000 });
    expect(screen.queryByTestId('flow-record')).toBeNull();
    expect(calls.find((c) => c.url === '/api/flows/record' && (c.body as { on?: boolean })?.on)?.body).toEqual({ session: 'S1', win: 'w1', on: true });
    fireEvent.click(screen.getByTestId('flows-stop'));
    await waitFor(() => screen.getByTestId('flow-draft'), { timeout: 3000 });
    expect(screen.getByText(/Read every step before you save/)).toBeTruthy();
    expect(screen.getAllByTestId('flow-step')).toHaveLength(4);
    expect(screen.getByText(/no check/i, { selector: '[role=status]' })).toBeTruthy();
    expect(screen.getByText(/Left out: 1 double clicks/)).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/flows/save')).toBe(false); // nothing written yet
    expect((screen.getByTestId('flow-save') as HTMLButtonElement).disabled).toBe(true); // no name yet
    fireEvent.change(screen.getByLabelText(/Name \(lower-case/), { target: { value: 'sign-up' } });
    fireEvent.change(screen.getByLabelText(/this text is on the page/), { target: { value: 'Welcome Ann' } });
    fireEvent.click(screen.getAllByText('Add')[0]);
    await waitFor(() => expect(screen.getAllByTestId('flow-step')).toHaveLength(5));
    expect(screen.queryByText(/This flow has no check/)).toBeNull();
    expect(screen.getByTestId('flow-file').textContent).toContain('"name": "sign-up"');
    expect(screen.getByTestId('flow-file').textContent).not.toMatch(/hunter/);
    expect(await scan(document.body)).toEqual([]);
    fireEvent.click(screen.getByTestId('flow-save'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/flows/save')).toBe(true), { timeout: 3000 });
    const body = calls.find((c) => c.url === '/api/flows/save')!.body as { name: string; steps: unknown[]; project: string };
    expect(body).toMatchObject({ project: '/srv/p/demo', name: 'sign-up', overwrite: false });
    expect(body.steps).toHaveLength(5);
    await waitFor(() => screen.getByText(/Saved flows\/sign-up\.flow\.json/), { timeout: 3000 });
  });
  it('offers to replace only after the server says the name is taken', async () => {
    saveAnswer = () => json({ error: 'There is already a flow called sign-up. Choose another name, or replace it on purpose.' }, 409);
    await open();
    fireEvent.click(screen.getByTestId('flow-record'));
    await waitFor(() => screen.getByTestId('flows-stop'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('flows-stop'));
    await waitFor(() => screen.getByTestId('flow-draft'), { timeout: 3000 });
    fireEvent.change(screen.getByLabelText(/Name \(lower-case/), { target: { value: 'sign-up' } });
    fireEvent.click(screen.getByTestId('flow-save'));
    await waitFor(() => expect(screen.getByTestId('flow-save').textContent).toBe('Replace the saved flow'), { timeout: 3000 });
  });
  it('replays against a port of the project (not under 1024) and shows pass, the checks, and the not-proof wording', async () => {
    await open();
    expect(screen.getByText(/No check: a pass would prove little/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('flow-replay-sign-up'));
    // The steps are shown first; nothing runs until they are confirmed.
    await waitFor(() => screen.getByTestId('flow-reading'), { timeout: 3000 });
    expect(calls.some((c) => c.url === '/api/flows/run')).toBe(false);
    fireEvent.click(screen.getByTestId('flow-replay-confirm'));
    await waitFor(() => screen.getByTestId('flow-result'), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/flows/run')?.body).toEqual({ project: '/srv/p/demo', name: 'sign-up', port: 5173, session: 'S1', sha: 'abc123' });
    expect(screen.getByText(/That is not proof the work is right/)).toBeTruthy();
    expect(screen.getByText('Check the text "Welcome" is on the page')).toBeTruthy();
  });
  it('a failed Stop recording in the toolbar shows its error in the dialog', async () => {
    await open();
    fireEvent.click(screen.getByTestId('flow-record'));
    await waitFor(() => screen.getByTestId('flows-stop'), { timeout: 3000 });
    stopAnswer = () => json({ error: "That session isn't running here." }, 404);
    fireEvent.click(screen.getByTestId('flows-stop'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("That session isn't running here."), { timeout: 3000 });
  });
  it('a failed Stop recording that answers while the dialog is already open shows its error there', async () => {
    await open();
    fireEvent.click(screen.getByTestId('flow-record'));
    await waitFor(() => screen.getByTestId('flows-stop'), { timeout: 3000 });
    let answer: () => void = () => undefined;
    stopAnswer = () => new Promise<Response>((ok) => { answer = () => ok(json({ error: 'The person check failed.' }, 403)); });
    fireEvent.click(screen.getByTestId('flows-stop'));
    fireEvent.click(screen.getByTestId('flows-open'));
    await waitFor(() => screen.getByRole('dialog'), { timeout: 3000 });
    answer();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The person check failed.'), { timeout: 3000 });
  });
  it('says "1 step" in the list and the pass line for a one-step flow', async () => {
    listAnswer = () => ({ project: '/srv/p/demo', flows: [{ name: 'sign-up', steps: 1, checks: 1 }], results: {}, ports: [{ port: 5173, title: '5173 · demo · Vite' }] });
    runAnswer = () => json({ result: { name: 'sign-up', ok: true, at: 1, ms: 5, steps: 1, ran: 1, checks: ['Check the text "Welcome" is on the page'], warnings: [], retried: 0, finalUrl: '', shot: false }, summary: 'ok' });
    await open();
    await waitFor(() => screen.getByText(/\(1 step, 1 check\)/), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('flow-replay-sign-up'));
    await waitFor(() => screen.getByTestId('flow-replay-confirm'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('flow-replay-confirm'));
    await waitFor(() => screen.getByTestId('flow-result'), { timeout: 3000 });
    expect(screen.getByTestId('flow-result').textContent).toContain('1 step ran and 1 check held');
  });
  it('shows a failure with the step and "the page changed or the app broke"', async () => {
    runAnswer = () => json({ result: { name: 'sign-up', ok: false, at: 1, ms: 5, steps: 5, ran: 3, checks: [], warnings: [], retried: 1, finalUrl: '', shot: true, failed: { index: 3, step: 'Click button "Sign up"', message: "Couldn't find button" } }, summary: 'x' });
    await open();
    fireEvent.click(screen.getByTestId('flow-replay-sign-up'));
    await waitFor(() => screen.getByTestId('flow-replay-confirm'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('flow-replay-confirm'));
    await waitFor(() => screen.getByTestId('flow-result'), { timeout: 3000 });
    expect(screen.getByText(/step 4 \(Click button "Sign up"\)/)).toBeTruthy();
    expect(screen.getByText(/the page changed or the app broke/i)).toBeTruthy();
    expect(screen.getByAltText('The page when the flow failed').getAttribute('src')).toContain('/api/flows/shot?project=');
  });
});
