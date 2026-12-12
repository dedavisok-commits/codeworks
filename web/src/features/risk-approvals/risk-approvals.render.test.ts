import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { HoldView, RiskList } from './types';

// Risk-tiered approvals' card and settings card, rendered with a fixture list and a recorded api.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/risk-approvals/risk-approvals.render.test.ts
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }>, answer: null as unknown, fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts?: { body?: unknown }) => {
      calls.list.push({ path, body: opts?.body });
      if (calls.fail && path.endsWith('/answer')) throw new real.ApiError(400, calls.fail);
      return calls.answer;
    }),
  };
});

const { ApprovalCard } = await import('./ApprovalCard');
const { SettingsCard, settingsOf } = await import('./SettingsCard');
const { feature } = await import('./index');

const hold = (over: Partial<HoldView> = {}): HoldView => ({
  id: 'h1', sessionId: 'S1', project: 'test', command: 'git push -f origin main', classes: [{ id: 'force-push', label: 'Force-pushing (rewriting or deleting what is on the remote)' }],
  hash: 'c'.repeat(64), shown: 'git push -f origin main', word: 'force-push', at: Date.now(), until: Date.now() + 20 * 60_000, state: 'waiting',
  point: { state: 'taken', id: '1', note: 'A restore point of the project was taken just now (Changes window, Restore points tab).' }, ...over,
});
const list = (holds: HoldView[]): RiskList => ({ holds, classes: [], waitMinutes: 20 });
const SESSION = { id: 'S1', project: 'test', cwd: '/srv/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  calls.list = []; calls.fail = ''; calls.answer = list([hold()]);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the card', () => {
  it('names the class, the command and the point; Approve stays off until the word is typed, then sends what was typed', async () => {
    render(wrap(createElement(ApprovalCard, { session: SESSION })));
    expect(await screen.findByTestId('risk-card')).toBeTruthy();
    expect(screen.getByTestId('risk-command').textContent).toBe('git push -f origin main');
    expect(screen.getByTestId('risk-point').textContent).toMatch(/restore point of the project was taken/);
    const approve = screen.getByTestId('risk-approve') as HTMLButtonElement;
    const box = screen.getByTestId('risk-typed') as HTMLInputElement;
    expect(box.value).toBe(''); // never filled in for the person
    expect(approve.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'yes' } });
    expect(approve.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'force-push' } });
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/risk-approvals/answer')).toBe(true));
    expect(calls.list.find((c) => c.path === '/api/risk-approvals/answer')?.body).toEqual({ id: 'h1', hash: 'c'.repeat(64), answer: 'approve', typed: 'force-push' });
  });

  it('shows the whole raw command; several classes need every word, in order', async () => {
    const long = Array.from({ length: 150 }, (_, i) => `echo line ${i}`).join('\n') + '\nexport API_TOKEN=$(rm -rf build)';
    calls.answer = list([hold({ shown: long, command: 'masked copy', word: 'delete unreadable', classes: [{ id: 'delete', label: 'Deleting' }, { id: 'unreadable', label: 'Unreadable' }] })]);
    render(wrap(createElement(ApprovalCard, { session: SESSION })));
    const shown = await screen.findByTestId('risk-command');
    expect(shown.textContent).toBe(long); // raw and whole: nothing masked or cut (the box scrolls)
    const box = screen.getByTestId('risk-typed') as HTMLInputElement;
    const approve = screen.getByTestId('risk-approve') as HTMLButtonElement;
    fireEvent.change(box, { target: { value: 'delete' } });
    expect(approve.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'unreadable delete' } });
    expect(approve.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'Delete  Unreadable' } });
    expect(approve.disabled).toBe(false);
  });

  it('counts the lines of the command itself, not of the folded text it shows', async () => {
    calls.answer = list([hold({ shown: 'echo a\necho b\n⟨40 blank lines⟩\necho c\necho d\nrm -rf build', lines: 45 })]);
    render(wrap(createElement(ApprovalCard, { session: SESSION })));
    expect((await screen.findByTestId('risk-card')).textContent).toContain('The whole command (45 lines)');
  });

  it('Approve stays off until the command box has been scrolled to its end', async () => {
    const sizes = { scrollHeight: 1000, clientHeight: 100 };
    const desc = (k: 'scrollHeight' | 'clientHeight') => Object.getOwnPropertyDescriptor(HTMLElement.prototype, k);
    const was = { scrollHeight: desc('scrollHeight'), clientHeight: desc('clientHeight') };
    for (const k of ['scrollHeight', 'clientHeight'] as const) {
      Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get(this: HTMLElement) { return this.dataset?.testid === 'risk-command' ? sizes[k] : 0; } });
    }
    try {
      render(wrap(createElement(ApprovalCard, { session: SESSION })));
      const pre = await screen.findByTestId('risk-command');
      fireEvent.change(screen.getByTestId('risk-typed'), { target: { value: 'force-push' } });
      const approve = screen.getByTestId('risk-approve') as HTMLButtonElement;
      expect(approve.disabled).toBe(true);
      expect(screen.getByTestId('risk-scroll').textContent).toMatch(/Scroll the command to its end/);
      pre.scrollTop = 400; fireEvent.scroll(pre);
      expect(approve.disabled).toBe(true);
      pre.scrollTop = 900; fireEvent.scroll(pre);
      expect(approve.disabled).toBe(false);
    } finally {
      for (const k of ['scrollHeight', 'clientHeight'] as const) { const d = was[k]; if (d) Object.defineProperty(HTMLElement.prototype, k, d); else Reflect.deleteProperty(HTMLElement.prototype, k); }
    }
  });

  it('Refuse sends a refusal; a refusal from the server shows its words', async () => {
    calls.fail = 'Type force-push exactly to let it run.';
    render(wrap(createElement(ApprovalCard, { session: SESSION })));
    fireEvent.click(await screen.findByTestId('risk-refuse'));
    await waitFor(() => expect(screen.getByRole('alert', { hidden: true }).textContent).toMatch(/Type force-push exactly/));
    expect(calls.list.find((c) => c.path === '/api/risk-approvals/answer')?.body).toEqual({ id: 'h1', hash: 'c'.repeat(64), answer: 'refuse', typed: '' });
  });

  it('draws nothing when no command of this session waits', async () => {
    calls.answer = list([hold({ state: 'allowed' }), hold({ id: 'h2', sessionId: 'S2' })]);
    const { container } = render(wrap(createElement(ApprovalCard, { session: SESSION })));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.querySelector('[data-testid="risk-card"]')).toBeNull();
  });
});

describe('the settings card', () => {
  it('reads what was saved with defaults, and saves a class switched off', async () => {
    expect(settingsOf(undefined).classes.deploy).toBe(true);
    expect(settingsOf({ classes: { deploy: false }, waitMinutes: 5 })).toMatchObject({ classes: { deploy: false, delete: true }, waitMinutes: 5 });
    const save = vi.fn(async () => null);
    render(wrap(createElement(SettingsCard, { value: {}, save })));
    const box = screen.getByTestId('risk-class-deploy').querySelector('input') ?? screen.getByTestId('risk-class-deploy');
    fireEvent.click(box);
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect((save.mock.calls[0] as unknown[])[0]).toMatchObject({ classes: { deploy: false, delete: true } });
  });

  it('plugs into the Conversation window and Settings', () => {
    expect(feature.slots?.map((s) => s.slot)).toEqual(['conversation.topCard', 'settings.card']);
  });
});
