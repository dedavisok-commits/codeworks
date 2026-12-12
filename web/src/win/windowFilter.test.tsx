import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { FeatureInfo } from '../features/types';
import type { ViewKind } from './viewKinds';

// What a role does to the window menus and the starting layout, and that turning the feature off ends it.
// cd web && NODE_ENV=test npx vitest run src/win/windowFilter.test.tsx
const hoisted = vi.hoisted(() => ({ on: true }));
vi.mock('../features/state', () => ({
  useFeatures: () => [{ id: 'role-presets', title: 'Role', description: '', group: 'edu', edition: 'both', on: hoisted.on, switchable: false } as FeatureInfo],
  featureOnNow: (id: string) => id === 'role-presets' && hoisted.on,
  useFeatureOn: () => hoisted.on, refreshFeatures: async () => undefined,
}));
const { filterKinds, useWindowFilter, roleLayout } = await import('./windowFilter');
const { useOfferedKinds } = await import('./kindFeature');
const { TOUR_STEPS, stepFor } = await import('./parts/tour');
const { defaultLayout, presetLayout } = await import('./workbook');
const { ShowAllWindows } = await import('./ShowAllWindows');

const GUIDE = { role: 'guide', windows: ['conversation', 'terminal', 'preview', 'plan'], layout: 'guide' as const };
beforeEach(() => { hoisted.on = true; localStorage.clear(); useWindowFilter.setState({ view: { role: null, windows: null, layout: null }, showAll: false }); });
afterEach(() => cleanup());

describe('the window list', () => {
  const all = ['activity', 'conversation', 'files', 'plan', 'preview', 'terminal'] as ViewKind[];
  it('keeps only the role\'s windows, still A to Z, and everything with Show all windows; no role keeps everything', () => {
    expect(filterKinds(all, { role: null, windows: null, layout: null }, false)).toEqual(all);
    expect(filterKinds(all, GUIDE, false)).toEqual(['conversation', 'plan', 'preview', 'terminal']);
    expect(filterKinds(all, GUIDE, true)).toEqual(all);
    expect(filterKinds(all, { role: 'all', windows: null, layout: null }, false)).toEqual(all);
  });
  it('the menu row says how many are hidden, toggles the full list, and is not there when nothing is hidden', () => {
    useWindowFilter.getState().setView(GUIDE);
    const { rerender } = render(<ShowAllWindows kinds={all} />);
    expect(screen.getByTestId('show-all-windows').textContent).toBe('Show all windows (2 more)');
    fireEvent.click(screen.getByTestId('show-all-windows'));
    expect(useWindowFilter.getState().showAll).toBe(true);
    expect(localStorage.getItem('cw-role-show-all')).toBe('1');
    rerender(<ShowAllWindows kinds={all} />);
    expect(screen.getByTestId('show-all-windows').textContent).toBe('Show the short list');
    cleanup();
    useWindowFilter.getState().setShowAll(false);
    render(<ShowAllWindows kinds={['conversation', 'terminal'] as ViewKind[]} />);
    expect(screen.queryByTestId('show-all-windows')).toBeNull();
  });
  it('means nothing while the feature is off, whatever this browser remembered', () => {
    useWindowFilter.getState().setView(GUIDE);
    hoisted.on = false;
    render(<ShowAllWindows kinds={all} />);
    expect(screen.queryByTestId('show-all-windows')).toBeNull();
    expect(roleLayout()).toBeNull();
  });
  it('remembers the view in this browser, and forgets it when there is no role', () => {
    useWindowFilter.getState().setView(GUIDE);
    expect(JSON.parse(localStorage.getItem('cw-role-view')!)).toEqual(GUIDE);
    useWindowFilter.getState().setView({ role: null, windows: null, layout: null });
    expect(localStorage.getItem('cw-role-view')).toBeNull();
  });
});

describe('the starting layout', () => {
  const kinds = (l: ReturnType<typeof defaultLayout>) => l.cols.flatMap((c) => c.windows.flatMap((w) => [w.view, ...((w as { members?: Array<{ view: string }> }).members ?? []).map((m) => m.view)]));
  it('is the standard one with no role or "Show me everything", and the simple one for "Guide me": Conversation over Terminal, Preview, the Plan', () => {
    const standard = kinds(defaultLayout());
    useWindowFilter.getState().setView({ role: 'all', windows: null, layout: null });
    expect(kinds(defaultLayout()).length).toBe(standard.length);
    useWindowFilter.getState().setView(GUIDE);
    const guide = defaultLayout();
    expect(guide.cols).toHaveLength(3);
    expect(guide.cols[0].windows.map((w) => w.view)).toEqual(['conversation', 'terminal']); // the Terminal stays for every role
    const k = kinds(guide);
    expect(k).toEqual(expect.arrayContaining(['preview', 'plan']));
    expect(k.length).toBeLessThan(standard.length);
    expect(guide.cols.reduce((a, c) => a + c.size, 0)).toBeCloseTo(100);
    expect(presetLayout('guide').cols).toHaveLength(3);
  });
  it('is the standard layout again when the feature is off', () => {
    useWindowFilter.getState().setView(GUIDE);
    hoisted.on = false;
    expect(defaultLayout().cols.length).toBe(3);
    expect(defaultLayout().cols[0].windows.length).toBe(2); // Conversation over the Inbox group, as before
    expect(kinds(defaultLayout())).toContain('activity');
  });
});

describe('the menus, the count and the tour', () => {
  const Offered = ({ kinds, role }: { kinds: ViewKind[]; role?: boolean }) => <span data-testid="offered">{useOfferedKinds(kinds, role === undefined ? {} : { role }).join(',')}</span>;
  it('Show all windows counts after the feature switches and before the role: a window of a feature that is off is not hidden by the role', () => {
    useWindowFilter.getState().setView({ role: 'guide', windows: ['conversation', 'terminal'], layout: 'guide' });
    // "database" belongs to a feature that is off here (only role-presets is in the list), "files" is cut by the role alone.
    render(<ShowAllWindows kinds={['conversation', 'database', 'files', 'terminal'] as ViewKind[]} />);
    expect(screen.getByTestId('show-all-windows').textContent).toBe('Show all windows (1 more)');
  });
  it('a search of everything (role: false) keeps all the kinds a role would hide', () => {
    useWindowFilter.getState().setView(GUIDE);
    const kinds = ['conversation', 'files', 'terminal'] as ViewKind[];
    const a = render(<Offered kinds={kinds} />);
    expect(screen.getByTestId('offered').textContent).toBe('conversation,terminal');
    a.unmount();
    render(<Offered kinds={kinds} role={false} />);
    expect(screen.getByTestId('offered').textContent).toBe('conversation,files,terminal');
  });
  it('with the feature off the menus keep every kind, whatever this browser remembered', () => {
    useWindowFilter.getState().setView(GUIDE);
    hoisted.on = false;
    render(<Offered kinds={['conversation', 'files', 'terminal'] as ViewKind[]} />);
    expect(screen.getByTestId('offered').textContent).toBe('conversation,files,terminal');
  });
  it('the Add window step of the tour says what it always said, for no role and for "Show me everything"; the extra sentence is a copy for "Guide me"', () => {
    const OLD = 'Add window puts a single window, or a ready-made group of windows, on your worksheet. Layout picks how the whole worksheet is arranged.';
    const textFor = (role: string | null) => TOUR_STEPS.filter((x) => stepFor(x, role) && x.title === 'Add window and Layout').map((x) => x.text);
    expect(textFor(null)).toEqual([OLD]);
    expect(textFor('all')).toEqual([OLD]);
    const guide = textFor('guide');
    expect(guide).toHaveLength(1);
    expect(guide[0].startsWith(OLD)).toBe(true);
    expect(guide[0]).toMatch(/Show all windows/);
  });
});
