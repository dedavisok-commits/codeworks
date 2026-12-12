import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import BlameTab, { type Answer } from './BlameTab';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Changes window's "Which session?" tab. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/session-blame/BlameTab.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const H = 'a'.repeat(40);
const EXACT: Answer = {
  match: 'exact', commit: { hash: H, subject: 'Bill monthly' }, note: 'Made by this session: its own step printed this commit.',
  moment: { session: 'S1', name: 'cw-demo-1', at: Date.now() - 3_600_000, savedHash: H, branch: 'main', prompt: 'Bill monthly', steps: ['Editing billing.js'] },
  transcript: { exists: true, fromNewest: 5, message: 3, of: 7 },
};
let calls: Array<{ url: string; method: string }> = [];
let answer: Answer = EXACT;
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
const session = { id: 'S1', cwd: '/srv/p/demo' } as unknown as SessionView;

beforeEach(() => {
  calls = [];
  answer = EXACT;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.startsWith('/api/git/log')) return json({ commits: [{ hash: H, short: 'aaaaaaa', subject: 'Bill monthly', ts: Date.now() }] });
    if (url.startsWith('/api/session-blame/commit') || url.startsWith('/api/session-blame/line')) return json(answer);
    if (url.startsWith('/api/session-blame?')) return json({ forgotten: 2 });
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slot', () => {
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'session-blame', title: 'Session blame', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'changes.tab')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'changes.tab')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('BlameTab', () => {
  const show = () => render(createElement(BlameTab, { cwd: '/srv/p/demo', session }));

  it('asks about a commit and says which session, how sure, the prompt and steps, and where it is in the log', async () => {
    show();
    await waitFor(() => screen.getByTestId('blame-commit-aaaaaaa'));
    fireEvent.click(screen.getByTestId('blame-commit-aaaaaaa'));
    await waitFor(() => screen.getByTestId('blame-answer'));
    expect(screen.getByTestId('blame-answer').textContent).toMatch(/^Made by this session · commit aaaaaaaaaa Bill monthly/);
    expect(screen.getByTestId('blame-prompt').textContent).toBe('Bill monthly');
    expect(screen.getByTestId('blame-where').textContent).toMatch(/your message 3 of 7/);
    expect(calls.some((c) => c.url === `/api/session-blame/commit?project=%2Fsrv%2Fp%2Fdemo&hash=${H}`)).toBe(true);
    expect(await scan(document.body)).toEqual([]);
  });

  it('asks about a line, and says plainly when no session is known', async () => {
    answer = { match: 'none', commit: { hash: H, subject: 'by hand' }, note: 'No session known for this commit.', line: 4, path: 'a.js' };
    show();
    fireEvent.change(screen.getByTestId('blame-file'), { target: { value: 'a.js' } });
    fireEvent.change(screen.getByTestId('blame-line'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('blame-line-go'));
    await waitFor(() => screen.getByTestId('blame-answer'));
    expect(screen.getByTestId('blame-answer').textContent).toMatch(/^No session known/);
    expect(calls.some((c) => c.url === '/api/session-blame/line?project=%2Fsrv%2Fp%2Fdemo&path=a.js&line=4')).toBe(true);
  });

  describe('a late answer after the project changed is dropped', () => {
    const B = 'b'.repeat(40);
    const held = () => { let open!: (r: Response) => void; const p = new Promise<Response>((r) => { open = r; }); return { p, open }; };
    it("the answer to a question about project A is not shown under project B", async () => {
      const slow = held();
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.startsWith('/api/git/log')) return json({ commits: [{ hash: url.includes('demo2') ? B : H, short: url.includes('demo2') ? 'bbbbbbb' : 'aaaaaaa', subject: 'x', ts: Date.now() }] });
        if (url.startsWith('/api/session-blame/commit')) return slow.p;
        return json({});
      }));
      const r = render(createElement(BlameTab, { cwd: '/srv/p/demo', session }));
      await waitFor(() => screen.getByTestId('blame-commit-aaaaaaa'));
      fireEvent.click(screen.getByTestId('blame-commit-aaaaaaa'));
      r.rerender(createElement(BlameTab, { cwd: '/srv/p/demo2', session }));
      await waitFor(() => screen.getByTestId('blame-commit-bbbbbbb'));
      slow.open(json(EXACT));
      await new Promise((res) => setTimeout(res, 20));
      expect(screen.queryByTestId('blame-answer')).toBeNull();
      expect((screen.getByTestId('blame-commit-bbbbbbb') as HTMLButtonElement).disabled).toBe(false);
    });
    it("project A's commit list arriving late does not replace project B's", async () => {
      const slow = held();
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.startsWith('/api/git/log') && url.includes('demo2')) return json({ commits: [{ hash: B, short: 'bbbbbbb', subject: 'B', ts: Date.now() }] });
        if (url.startsWith('/api/git/log')) return slow.p;
        return json({});
      }));
      const r = render(createElement(BlameTab, { cwd: '/srv/p/demo', session }));
      r.rerender(createElement(BlameTab, { cwd: '/srv/p/demo2', session }));
      await waitFor(() => screen.getByTestId('blame-commit-bbbbbbb'));
      slow.open(json({ commits: [{ hash: H, short: 'aaaaaaa', subject: 'A', ts: Date.now() }] }));
      await new Promise((res) => setTimeout(res, 20));
      expect(screen.queryByTestId('blame-commit-aaaaaaa')).toBeNull();
      expect(screen.getByTestId('blame-commit-bbbbbbb')).toBeTruthy();
    });
  });

  it('counts from the newest when only part of the log was read', async () => {
    answer = { ...EXACT, transcript: { exists: true, fromNewest: 2 } };
    show();
    await waitFor(() => screen.getByTestId('blame-commit-aaaaaaa'));
    fireEvent.click(screen.getByTestId('blame-commit-aaaaaaa'));
    await waitFor(() => screen.getByTestId('blame-where'));
    expect(screen.getByTestId('blame-where').textContent).toMatch(/the 2nd of your messages counted from the newest/);
  });

  it("a log that is still there but can't place the moment is never called gone", async () => {
    answer = { ...EXACT, transcript: { exists: true } };
    show();
    await waitFor(() => screen.getByTestId('blame-commit-aaaaaaa'));
    fireEvent.click(screen.getByTestId('blame-commit-aaaaaaa'));
    await waitFor(() => screen.getByTestId('blame-where'));
    const t = screen.getByTestId('blame-where').textContent ?? '';
    expect(t).not.toMatch(/is gone/);
    expect(t).not.toMatch(/undefined/);
    expect(t).toMatch(/still has that session's log/);
  });

  it('asks before forgetting, then forgets', async () => {
    show();
    fireEvent.click(screen.getByTestId('blame-forget'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByTestId('blame-forget-yes'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/session-blame?project=%2Fsrv%2Fp%2Fdemo')).toBe(true));
    await waitFor(() => screen.getByText(/Forgot 2 saved moments/));
  });
});
