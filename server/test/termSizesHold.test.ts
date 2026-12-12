import { describe, expect, it } from 'vitest';
import { TermSizes, type Cells, type Viewer } from '../src/services/termBridge.js';
import { ASK_MIN_SIZE, driveAsk, settleScreen } from '../src/routes/v2.js';
import type { AskQuestion } from '../src/lib/prompt.js';
import { FakeAskPicker } from './helpers/fakeAskPicker.js';

// The question card's driver holds a session at least 100 x 40 while it works (a narrow terminal wraps Claude Code's hint,
// a short one scrolls its option list), and gives the size back. Only grows; a browser terminal's refit can't shrink it
// mid-drive; afterwards the session goes back to what the terminal in charge wants, or to the size it had.

/** A TermSizes over a fake tmux window: it remembers the size and logs every resize-window. */
function rig(start: Cells) {
  const calls: string[] = [];
  const win = { ...start };
  const t = new TermSizes(async (_s, cols, rows) => { calls.push(`${cols}x${rows}`); win.cols = cols; win.rows = rows; }, async () => ({ ...win }));
  return { t, calls, win };
}
const viewer = (): Viewer & { mine: boolean[] } => { const mine: boolean[] = []; return { mine, charge: (m: boolean) => { mine.push(m); } }; };

describe('TermSizes hold', () => {
  it('grows a small session to the floor and gives the old size back', async () => {
    const { t, calls, win } = rig({ cols: 72, rows: 24 });
    const h = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    expect(h.resized).toBe(true);
    expect(win).toEqual({ cols: 100, rows: 40 });
    await h.release();
    expect(win).toEqual({ cols: 72, rows: 24 });
    expect(calls).toEqual(['100x40', '72x24']);
  });

  it('only grows: a dimension already bigger stays as it is', async () => {
    const { t, win } = rig({ cols: 165, rows: 30 });
    const h = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    expect(win).toEqual({ cols: 165, rows: 40 });
    await h.release();
    expect(win).toEqual({ cols: 165, rows: 30 });
  });

  it('a session already big enough is not touched at all', async () => {
    const { t, calls } = rig({ cols: 165, rows: 60 });
    const h = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    expect(h.resized).toBe(false);
    await h.release();
    expect(calls).toEqual([]);
  });

  it("a browser terminal's refit during the hold can't shrink it, and is applied afterwards", async () => {
    const { t, calls, win } = rig({ cols: 120, rows: 30 });
    const v = viewer();
    await t.join('cw-x-1', v, { size: { cols: 120, rows: 30 } });
    calls.length = 0;
    const h = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    expect(win).toEqual({ cols: 120, rows: 40 });
    t.fit('cw-x-1', v, { cols: 70, rows: 20 }); // the window got smaller mid-drive
    await new Promise((r) => setTimeout(r, 20));
    expect(win.cols).toBeGreaterThanOrEqual(100);
    expect(win.rows).toBeGreaterThanOrEqual(40);
    await h.release();
    expect(win).toEqual({ cols: 70, rows: 20 }); // what the terminal in charge wants
    t.leave('cw-x-1', v);
  });

  it('two holds at once: the session is given back only when the last one ends; release twice is harmless', async () => {
    const { t, win } = rig({ cols: 80, rows: 24 });
    const a = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    const b = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    await a.release();
    await a.release();
    expect(win).toEqual({ cols: 100, rows: 40 });
    await b.release();
    expect(win).toEqual({ cols: 80, rows: 24 });
  });

  it('a tmux that cannot answer the size still gets the floor', async () => {
    const calls: string[] = [];
    const t = new TermSizes(async (_s, c, r) => { calls.push(`${c}x${r}`); }, async () => { throw new Error('gone'); });
    const h = await t.hold('cw-x-1', { cols: 100, rows: 40 });
    expect(calls).toEqual(['100x40']);
    await h.release();
  });
});

describe('the route flow: hold, wait for the redraw, drive, release', () => {
  const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
  const QS: AskQuestion[] = [
    { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') },
    { question: 'Which web address should the shop buy?', header: 'Domain', options: opts('one.org', 'two.org', 'three.org', 'four.org') },
  ];
  it('a 72 x 24 terminal (hint wraps, list scrolls) is answered, and ends at 72 x 24 again', async () => {
    const picker = new FakeAskPicker(QS, { cols: 72, rows: 24 });
    const sizes = new TermSizes(async (_s, c, r) => picker.resize(c, r), async () => ({ ...picker.size }));
    const h = await sizes.hold('cw-x-1', ASK_MIN_SIZE);
    await settleScreen(picker);
    const r = await driveAsk(picker, QS, [{ picks: [], other: 'teal green' }, { picks: [3] }]);
    await h.release();
    expect(r).toEqual({ ok: true });
    expect(picker.answers).toEqual(['teal green', 'four.org']);
    expect(picker.size).toEqual({ cols: 72, rows: 24 });
  });
});
