import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The out-of-usage banner above the message box and "Resume on <other account>" on an ended session.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/AccountBanner.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let signedIn = true;
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/accounts')) return { accounts: [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: signedIn }] };
      if (p.endsWith('/move-account')) return { tmux: 'cw-p-2', sessionId: 'S1', cwd: '/p' };
      if (p === '/api/sessions') return { tmux: 'cw-p-9', sessionId: 'S9' };
      return {};
    }),
  };
});
const opened: unknown[] = [];
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openSheet: vi.fn(async (p: unknown) => { opened.push(p); }) }));

const { AccountBanner, ResumeOnOther, stateOf, backAt, roomLine } = await import('./AccountBanner');
const { loadAccounts } = await import('./AccountTag');
const { useApp } = await import('../../store/app');

const session = (extra: Partial<SessionView> = {}) => ({ id: 'S1', tmux: 'cw-p-1', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra }) as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const future = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const past = () => new Date(Date.now() - 3600_000).toISOString();
const win = (percent: number, resetsAt = future(2)) => ({ percent, resetsAt });
const setLimits = (by: Record<string, unknown>) => useApp.setState({ limitsByAccount: by, limits: (by['1'] as never) ?? null } as never);

beforeEach(async () => {
  calls.length = 0; opened.length = 0; signedIn = true;
  useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never });
  setLimits({});
  await loadAccounts(true);
});
afterEach(() => { cleanup(); });

describe('limit states', () => {
  it('out only when at 100% with a reset still ahead; nearly out from 90%', () => {
    expect(stateOf({ fiveHour: win(100), week: win(10) }).out?.kind).toBe('five');
    expect(stateOf({ fiveHour: win(100, past()), week: null }).out).toBeNull();
    expect(stateOf({ fiveHour: win(100, ''), week: null }).out).toBeNull();
    expect(stateOf({ fiveHour: win(93), week: win(50) }).near).toEqual([{ kind: 'five', percent: 93 }]);
    expect(stateOf({ fiveHour: win(89), week: win(50) })).toEqual({ out: null, near: [] });
    expect(stateOf(null)).toEqual({ out: null, near: [] });
  });
  it('says the time, and the day too for a later day or the weekly limit', () => {
    const now = new Date(2026, 9, 18, 12, 0).getTime();
    expect(backAt(new Date(2026, 9, 18, 18, 20).toISOString(), now)).toBe('6:20pm');
    expect(backAt(new Date(2026, 9, 18, 18, 20).toISOString(), now, true)).toMatch(/^Sun, Oct 18, 6:20pm$|Oct 18, 6:20pm/);
    expect(backAt(new Date(2026, 9, 21, 9, 5).toISOString(), now)).toMatch(/Oct 21, 9:05am/);
    expect(roomLine('claude2', { fiveHour: win(0), week: win(0) })).toBe('claude2: 5-hour 0% · week 0%');
    expect(roomLine('claude2', { fiveHour: null, week: win(12) })).toBe('claude2: week 12%'); // no 5-hour window on this plan
  });
});

describe.skipIf(!reactDevBuild)('the out-of-usage banner', () => {
  it('names the 5-hour limit and offers the move with the other account\'s room; the move asks first', async () => {
    setLimits({ '1': { fiveHour: win(100), week: win(40) }, '2': { fiveHour: win(0), week: win(5) } });
    wrap(createElement(AccountBanner, { session: session() }));
    const text = await screen.findByTestId('account-banner-text');
    expect(text.textContent).toMatch(/^Main has used up its 5-hour limit \(back at .+\)\. Claude keeps going only on paid usage credits, if you have them turned on\.$/);
    expect(screen.getByTestId('account-banner-room').textContent).toBe('claude2: 5-hour 0% · week 5%');
    fireEvent.click(screen.getByTestId('account-banner-move'));
    expect(calls.some((c) => c.path.endsWith('/move-account'))).toBe(false);
    fireEvent.click(await screen.findByTestId('account-banner-confirm'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-p-1/move-account')).toBe(true));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S1', tmux: 'cw-p-2', cwd: '/p' }]));
  });

  it('weekly limit, on a claude2 session, offers Main', async () => {
    setLimits({ '1': { fiveHour: win(1), week: win(1) }, '2': { fiveHour: win(20), week: win(100, future(50)) } });
    wrap(createElement(AccountBanner, { session: session({ account: '2' }) }));
    expect((await screen.findByTestId('account-banner-text')).textContent).toContain('claude2 has used up its weekly limit');
    expect(screen.getByTestId('account-banner-move').textContent).toBe('Move to Main');
  });

  it('is a quiet heads-up at 90%, nothing below, and nothing for a box session or one account', async () => {
    setLimits({ '1': { fiveHour: win(93), week: win(10) } });
    wrap(createElement(AccountBanner, { session: session() }));
    const b = await screen.findByTestId('account-banner');
    expect(b.getAttribute('data-level')).toBe('near');
    expect(b.textContent).toBe('Main is nearly out: 5-hour 93%');
    cleanup();
    setLimits({ '1': { fiveHour: win(50), week: win(10) } });
    wrap(createElement(AccountBanner, { session: session() }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('account-banner')).toBeNull();
    cleanup();
    setLimits({ '1': { fiveHour: win(100), week: win(10) } });
    wrap(createElement(AccountBanner, { session: session({ host: 'box1' }) }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('account-banner')).toBeNull();
  });

  it('when both accounts are out, says so and who is back first, with no move button', async () => {
    setLimits({ '1': { fiveHour: win(100, future(3)), week: win(10) }, '2': { fiveHour: win(100, future(1)), week: win(10) } });
    wrap(createElement(AccountBanner, { session: session() }));
    const both = await screen.findByTestId('account-banner-both');
    expect(both.textContent).toContain('claude2 is out too');
    expect(both.textContent).toContain('The first one back is claude2');
    expect(screen.queryByTestId('account-banner-move')).toBeNull();
  });

  it("no move button while the other account isn't signed in", async () => {
    signedIn = false; await loadAccounts(true);
    setLimits({ '1': { fiveHour: win(100), week: win(10) } });
    wrap(createElement(AccountBanner, { session: session() }));
    await screen.findByTestId('account-banner');
    expect(screen.queryByTestId('account-banner-move')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Resume on the other account', () => {
  it('starts the same conversation on the other account, then opens it', async () => {
    wrap(createElement(ResumeOnOther, { session: session({ status: 'done', tmux: undefined, model: 'claude-sonnet-5-5', permissionMode: 'default' } as never) }));
    const btn = await screen.findByTestId('resume-on-other');
    expect(btn.textContent).toBe('Resume on claude2');
    fireEvent.click(btn);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions')).toBe(true));
    const body = calls.find((c) => c.path === '/api/sessions')!.body!;
    expect(body).toMatchObject({ project: '/p', resume: 'S1', account: '2', model: 'sonnet', permissionMode: 'manual' });
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S9', tmux: 'cw-p-9', cwd: '/p' }]));
  });

  it('a Coordinator session comes back as one', async () => {
    wrap(createElement(ResumeOnOther, { session: session({ status: 'done', tmux: undefined, model: 'claude-opus-4-7', launch: { remoteControl: false, coordinator: true } } as never) }));
    fireEvent.click(await screen.findByTestId('resume-on-other'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions')).toBe(true));
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ resume: 'S1', account: '2', coordinator: true });
  });

  it("its feature launch parts' values go with it", async () => {
    wrap(createElement(ResumeOnOther, { session: session({ status: 'done', tmux: undefined, model: 'claude-opus-4-7', launch: { remoteControl: false, parts: { walls: { options: { level: 'standard' }, carry: 1 } } } } as never) }));
    fireEvent.click(await screen.findByTestId('resume-on-other'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions')).toBe(true));
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ resume: 'S1', account: '2', parts: { walls: { level: 'standard' } } });
  });

  it('a claude2 session offers Main; nothing when the other is signed out or on another box', async () => {
    wrap(createElement(ResumeOnOther, { session: session({ account: '2', status: 'done' }) }));
    expect((await screen.findByTestId('resume-on-other')).textContent).toBe('Resume on Main');
    cleanup();
    signedIn = false; await loadAccounts(true);
    wrap(createElement(ResumeOnOther, { session: session({ status: 'done' }) }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('resume-on-other')).toBeNull();
    cleanup();
    signedIn = true; await loadAccounts(true);
    wrap(createElement(ResumeOnOther, { session: session({ status: 'done', host: 'box1' }) }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('resume-on-other')).toBeNull();
  });
});
