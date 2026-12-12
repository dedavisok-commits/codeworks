import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import { heldLine } from './text';

// The cold-start check's strip: what it found, Ask Claude to fix it (the ordinary Send) and Clear anyway.
//   cd web && NODE_ENV=test npx vitest run src/features/handoff-check
configure({ defaultHidden: true });
const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }> }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, opts?: { body?: unknown }) => { calls.list.push({ path, body: opts?.body }); return { ok: true }; }) };
});
const { default: CheckStrip } = await import('./CheckStrip');
const { feature } = await import('./index');
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const session = (h: Record<string, unknown>) => ({ id: 'S1', tmux: 'cw-x-1', project: 'x', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], handoff: { file: '/p/.codeworks/handoff-1.md', askedAt: Date.now() - 60_000, writtenAt: Date.now() - 30_000, mode: 'fresh', ...h } }) as unknown as SessionView;
const check = (o: Record<string, unknown> = {}) => ({ mtime: 1, size: 5, at: 1, blocks: ['no next steps found'], warns: ['it names `a.ts`, which is not in the folder'], ...o });
beforeEach(() => { calls.list = []; });
afterEach(cleanup);

describe('the strip', () => {
  it('a held fresh clear says why and offers the two choices; Ask Claude sends an ordinary message, Clear anyway goes to the person-only route', async () => {
    render(wrap(createElement(CheckStrip, { session: session({ check: check() }) })));
    expect(screen.getByTestId('handoff-check-held').textContent).toBe('Handoff written, but not cleared yet: no next steps found.');
    expect(screen.getByTestId('handoff-check-warns').textContent).toMatch(/not in the folder/);
    expect(screen.getByText(/not that what it says is true/)).toBeTruthy();
    expect(calls.list).toEqual([]);
    fireEvent.click(screen.getByTestId('handoff-check-fix'));
    await waitFor(() => expect(calls.list[0]).toMatchObject({ path: '/api/handoff-check/fix', body: { session: 'S1', mtime: 1, size: 5 } }));
    fireEvent.click(screen.getByTestId('handoff-check-anyway'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/handoff-check/override' && JSON.stringify(c.body) === JSON.stringify({ session: 'S1', mtime: 1, size: 5 }))).toBe(true));
  });

  it('warnings alone hold nothing and show no buttons; the new-session mode gets a notice only', () => {
    render(wrap(createElement(CheckStrip, { session: session({ check: check({ blocks: [] }) }) })));
    expect(screen.queryByTestId('handoff-check-held')).toBeNull();
    expect(screen.queryByTestId('handoff-check-fix')).toBeNull();
    cleanup();
    render(wrap(createElement(CheckStrip, { session: session({ mode: 'new', check: check() }) })));
    expect(screen.getByText(/notice only/)).toBeTruthy();
    expect(screen.queryByTestId('handoff-check-fix')).toBeNull();
  });

  it('after the clear failed, was done, or the day is over, there are no buttons that would do nothing', () => {
    for (const extra of [{ fresh: { state: 'failed', at: 1, why: 'x' } }, { askedAt: Date.now() - 25 * 3_600_000 }]) {
      const { container } = render(wrap(createElement(CheckStrip, { session: session({ check: check(), ...extra }) })));
      expect(container.textContent).toMatch(/no longer waiting/);
      expect(screen.queryByTestId('handoff-check-fix')).toBeNull();
      expect(screen.queryByTestId('handoff-check-anyway')).toBeNull();
      cleanup();
    }
  });

  it('a rewritten file is a new look: the "asked" mark goes', async () => {
    const view = (mtime: number) => createElement(CheckStrip, { session: session({ check: check({ mtime }) }) });
    const r = render(wrap(view(1)));
    fireEvent.click(screen.getByTestId('handoff-check-fix'));
    await waitFor(() => expect(screen.getByTestId('handoff-check-fix').textContent).toBe('Asked Claude to fix it'));
    r.rerender(wrap(view(2)));
    await waitFor(() => expect(screen.getByTestId('handoff-check-fix').textContent).toBe('Ask Claude to fix it'));
  });

  it('after Clear anyway it says so; nothing once carried on, done or clearing; a partial record never throws', () => {
    const a = render(wrap(createElement(CheckStrip, { session: session({ check: check({ override: true }) }) })));
    expect(a.getByTestId('handoff-check-held').textContent).toMatch(/You chose to clear anyway/);
    expect(screen.queryByTestId('handoff-check-fix')).toBeNull();
    cleanup();
    for (const extra of [{ next: 'N' }, { fresh: { state: 'done', at: 1 } }, { fresh: { state: 'clearing', at: 1 } }, { check: undefined }, { check: { mtime: 1 } }]) {
      const { container } = render(wrap(createElement(CheckStrip, { session: session({ check: check(), ...extra }) })));
      expect(container.textContent).toBe('');
      cleanup();
    }
  });
});

describe('words and the declaration', () => {
  it('says things in plain words', () => {
    expect(heldLine(['a', 'b'])).toBe('Handoff written, but not cleared yet: a; b.');
  });
  it('plugs into the Conversation strip', () => { expect(feature.slots?.map((s) => s.slot)).toEqual(['conversation.strip']); });
});
