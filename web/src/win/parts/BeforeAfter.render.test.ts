import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import BeforeAfter from './BeforeAfter';
import type { Pixels, Snap } from './beforeAfter';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/BeforeAfter.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const blank = (w: number, h: number, dot?: { x: number; y: number }): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  if (dot) { const i = (dot.y * w + dot.x) * 4; data[i] = 0; data[i + 1] = 0; }
  return { width: w, height: h, data };
};
const snap = (p: string, at: number, w = 200, h = 100): Snap => ({ path: p, url: 'http://localhost:5173/', title: 'T', at, width: w, height: h, scroll: { x: 0, y: 0 } });
const compare = { sessionId: 'S1', kind: 'browser' as const, from: 'snap' as const, before: snap('/u/before-1.png', 1000), after: snap('/u/after-1.png', 2000) };

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const show = (o: { load?: (u: string) => Promise<Pixels>; onNotYet?: (t: string) => Promise<void>; after?: Snap } = {}) => {
  const cb = { onLooksRight: vi.fn(), onRetake: vi.fn(), onClose: vi.fn(), onNotYet: vi.fn(o.onNotYet ?? (async () => undefined)) };
  const urls: string[] = [];
  const load = o.load ?? (async (u: string) => { urls.push(u); return u.includes('which=after') ? blank(200, 100, { x: 50, y: 20 }) : blank(200, 100); });
  render(createElement(BeforeAfter, { sessionId: 'S1', win: 'W1', compare: { ...compare, after: o.after ?? compare.after }, load, ...cb }));
  return { cb, urls };
};

describe.skipIf(!reactDevBuild)('Before / after view', () => {
  it('reads both pictures of this window and outlines the part that changed on each, in percent of the picture', async () => {
    const { urls } = show();
    expect(screen.getByTestId('ba-status').textContent).toBe('Comparing the two pictures…');
    await waitFor(() => expect(screen.getByTestId('ba-status').textContent).toBe('1 changed part'));
    expect(urls).toEqual(['/api/compare/image?session=S1&win=W1&which=before&at=1000', '/api/compare/image?session=S1&win=W1&which=after&at=2000']);
    expect((screen.getByTestId('ba-before') as HTMLImageElement).getAttribute('src')).toBe(urls[0]);
    const box = screen.getByTestId('ba-area');
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['24%', '16%', '4%', '8%']); // the 8 px cell at 48,16
    expect(screen.getAllByTestId('ba-area-before')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('ba-outline'));
    expect(screen.queryByTestId('ba-area')).toBeNull();
  });

  it('is a panel that stays open and blocks nothing, so the Do Anything box\'s key (Ctrl+K) still works over it', async () => {
    show();
    const panel = screen.getByTestId('before-after');
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.hasAttribute('data-cw-nonblocking')).toBe(true);
  });

  it('the slider shows the after picture right of its line', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('ba-status').textContent).toBe('1 changed part'));
    fireEvent.click(screen.getByTestId('ba-slider'));
    expect(screen.getByTestId('ba-slider').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('ba-after-clip').style.clipPath).toBe('inset(0 0 0 50%)');
    fireEvent.change(screen.getByTestId('ba-range'), { target: { value: '20' } });
    expect(screen.getByTestId('ba-after-clip').style.clipPath).toBe('inset(0 0 0 20%)');
    expect(screen.getAllByTestId('ba-area')).toHaveLength(1);
  });

  it('the same pictures say so; pictures that are gone say that', async () => {
    show({ load: async () => blank(200, 100) });
    await waitFor(() => expect(screen.getByTestId('ba-status').textContent).toBe('No differences found: the two pictures are the same.'));
    cleanup();
    show({ load: async () => { throw new Error('That picture is gone.'); } });
    await waitFor(() => expect(screen.getByTestId('ba-status').textContent).toBe('That picture is gone.'));
  });

  it("Looks right, Take the after picture again and close; a window of another size says so", async () => {
    const { cb } = show({ after: snap('/u/after-2.png', 3000, 300, 100) });
    expect(screen.getByTestId('ba-sizes').textContent).toContain('200×100 before, 300×100 after');
    fireEvent.click(screen.getByTestId('ba-ok'));
    fireEvent.click(screen.getByTestId('ba-retake'));
    fireEvent.click(screen.getByTestId('ba-close'));
    expect([cb.onLooksRight.mock.calls.length, cb.onRetake.mock.calls.length, cb.onClose.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it("Not yet: the note, both pictures and the changed part in the page's pixels go to the message box; a refusal is shown", async () => {
    let refuse = true;
    const { cb } = show({ after: snap('/u/after-1.png', 2000, 100, 50), onNotYet: async () => { if (refuse) throw new Error('Claude is asking you something.'); } });
    await waitFor(() => expect(screen.getByTestId('ba-status').textContent).toBe('1 changed part'));
    fireEvent.click(screen.getByTestId('ba-notyet'));
    fireEvent.change(screen.getByTestId('ba-note'), { target: { value: 'still too far left' } });
    fireEvent.click(screen.getByTestId('ba-notyet-send'));
    await screen.findByText("It couldn't go in the message box: Claude is asking you something.");
    refuse = false;
    fireEvent.click(screen.getByTestId('ba-notyet-send'));
    await waitFor(() => expect(screen.queryByTestId('ba-notyet-box')).toBeNull());
    const text = cb.onNotYet.mock.calls[1][0] as string;
    expect(text).toMatch(/^Not yet: still too far left\n/);
    expect(text).toContain('Before: /u/before-1.png\nAfter: /u/after-1.png');
    expect(text).toContain('in CSS pixels): 24,8 4×4.'); // the 8 px cell at 48,16 of a 200 px picture of a 100 px window
  });
});
