import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import LayoutPicker from './LayoutPicker';
import { useWorkbook, type Layout, type ViewKind } from '../workbook';
import { setFeatures } from '../../features/state';
import { useWindowFilter } from '../windowFilter';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/LayoutPicker.render.test.ts

// jsdom lays nothing out: each element keeps its own scroll position, and scrollTo moves it there at once and says so with a
// scroll event, as the browser's smooth scroll ends.
const tops = new WeakMap<Element, number>();
const saved = { top: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'), to: (Element.prototype as { scrollTo?: unknown }).scrollTo };
beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get(this: Element) { return tops.get(this) ?? 0; }, set(this: Element, v: number) { tops.set(this, v); } });
  (Element.prototype as unknown as { scrollTo: (o: ScrollToOptions) => void }).scrollTo = function (this: Element, o: ScrollToOptions) {
    tops.set(this, o.top ?? 0);
    this.dispatchEvent(new Event('scroll'));
  };
});
afterEach(() => {
  cleanup();
  if (saved.top) Object.defineProperty(Element.prototype, 'scrollTop', saved.top); else delete (Element.prototype as { scrollTop?: number }).scrollTop;
  (Element.prototype as { scrollTo?: unknown }).scrollTo = saved.to;
  useWorkbook.setState({ sheets: [], active: null } as never);
});

let n = 0;
const win = (view: ViewKind) => ({ id: `w${n++}`, view, size: 50, scale: 1 });
/** The worksheet the e2e spec has here: 4 columns, Timeline docked under Status, so 3 rows. */
const fourByThree: Layout = { cols: [
  { id: 'a', size: 25, windows: [win('conversation'), win('changes')] },
  { id: 'b', size: 25, windows: [win('terminal'), win('activity')] },
  { id: 'c', size: 25, windows: [win('status'), win('timeline'), win('todo')] },
  { id: 'd', size: 25, windows: [win('preview'), win('files')] },
] };

const wait = (ms: number) => act(() => new Promise<void>((r) => { setTimeout(r, ms); }));

function open(layout: Layout) {
  useWorkbook.setState({ sheets: [{ sessionId: 's1', tmux: 'cw-test-1', cwd: '/srv/www/test', layout }], active: 's1' } as never);
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(LayoutPicker, { sessionId: 's1' })));
  fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
}
const wheel = (name: 'columns' | 'rows') => screen.getByTestId(`wheel-${name}`);
const option = (name: 'columns' | 'rows', label: string) => within(wheel(name)).getByRole('option', { name: label });

describe('Layout picker number wheels', () => {
  it('open on the worksheet\'s shape', async () => {
    open(fourByThree);
    await wait(200);
    expect(screen.getByText('4 × 3 = 12 windows')).toBeTruthy();
  });

  it('a click picks its number even right after a scroll left the wheel on another one, including the number already chosen', async () => {
    open(fourByThree);
    await wait(200);
    fireEvent.click(option('columns', '3'));
    // Something turns the Rows wheel to 1 (Playwright scrolls an option into view before it clicks it; a hand on the
    // mouse wheel does the same), and the click on 3, already the choice, comes before that scroll settles.
    tops.set(wheel('rows'), 0);
    fireEvent.scroll(wheel('rows'));
    fireEvent.click(option('rows', '3'));
    await wait(400);
    expect(screen.getByText('3 × 3 = 9 windows')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply 3 × 3' })).toBeTruthy();
    // The wheel is turned back to the clicked number.
    expect(wheel('rows').scrollTop).toBe(80);
  });

  it('scrolling a wheel still picks the number it comes to rest on', async () => {
    open(fourByThree);
    await wait(200);
    tops.set(wheel('rows'), 5 * 40);
    fireEvent.scroll(wheel('rows'));
    await wait(400);
    expect(screen.getByText('4 × 6 = 24 windows')).toBeTruthy();
  });

  it('a click on another number picks it', async () => {
    open(fourByThree);
    await wait(200);
    fireEvent.click(option('columns', '2'));
    fireEvent.click(option('rows', '5'));
    await wait(400);
    expect(screen.getByText('2 × 5 = 10 windows')).toBeTruthy();
  });
});

describe('Layout picker resets', () => {
  const kinds = (l: Layout) => l.cols.map((c) => c.windows.map((w) => w.view));
  it('Reset to standard layout puts the grouped standard layout in; Classic 4 × 2 the layout from before groups', async () => {
    open(fourByThree);
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to standard layout' }));
    const std = useWorkbook.getState().sheets[0].layout;
    expect(std.cols.map((c) => c.windows.length)).toEqual([2, 2, 3]);
    expect(std.cols.flatMap((c) => c.windows).some((w) => (w.tabs?.length ?? 0) > 0)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Classic 4 × 2' }));
    const classic = useWorkbook.getState().sheets[0].layout;
    expect(kinds(classic)).toEqual([['conversation', 'changes'], ['terminal', 'activity'], ['status', 'todo'], ['preview', 'files']]);
    expect(JSON.stringify(classic)).not.toMatch(/"tabs"|"front"/);
  });

  it('with the "Guide me" role the reset says so and gives that layout, whose groups bring in only windows the role offers; with the feature off it is the standard one again', async () => {
    const role = { id: 'role-presets', title: 'Role presets', description: '', group: 'edu', edition: 'both', on: true, switchable: false } as const;
    setFeatures([role]);
    const GUIDE = ['conversation', 'terminal', 'preview', 'plan', 'todo'];
    useWindowFilter.getState().setView({ role: 'guide', windows: GUIDE, layout: 'guide' });
    try {
      open(fourByThree);
      fireEvent.click(await screen.findByRole('button', { name: 'Reset to the Guide me layout' }));
      const lay = useWorkbook.getState().sheets[0].layout;
      expect(lay.cols).toHaveLength(3);
      const all = lay.cols.flatMap((c) => c.windows.flatMap((w) => [w.view, ...(w.tabs ?? []).map((t) => t.view)]));
      expect(all.length).toBeGreaterThan(2);
      for (const k of all) expect(GUIDE, k).toContain(k);
      cleanup();
      setFeatures([{ ...role, on: false }]);
      open(fourByThree);
      expect(await screen.findByRole('button', { name: 'Reset to standard layout' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Reset to standard layout' }));
      expect(useWorkbook.getState().sheets[0].layout.cols.map((c) => c.windows.length)).toEqual([2, 2, 3]);
    } finally { useWindowFilter.getState().setView({ role: null, windows: null, layout: null }); setFeatures([]); }
  });
});
