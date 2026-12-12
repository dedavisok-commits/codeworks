import { describe, it, expect } from 'vitest';
import { changedAreas, imageUrl, notYetMarks, notYetMessage, type Pixels, type Snap } from './beforeAfter';

/** A picture of one colour, with rectangles painted on it. */
function picture(w: number, h: number, paint: Array<{ x: number; y: number; w: number; h: number; rgb: [number, number, number] }> = [], base: [number, number, number] = [255, 255, 255]): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = base[0]; data[i * 4 + 1] = base[1]; data[i * 4 + 2] = base[2]; data[i * 4 + 3] = 255; }
  for (const r of paint) for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
    const i = (y * w + x) * 4;
    data[i] = r.rgb[0]; data[i + 1] = r.rgb[1]; data[i + 2] = r.rgb[2];
  }
  return { width: w, height: h, data };
}

describe('where two pictures differ', () => {
  it('the same picture: nothing changed', () => {
    expect(changedAreas(picture(200, 100), picture(200, 100))).toEqual({ areas: [], more: 0, width: 200, height: 100 });
  });

  it('one changed button: one box around it, on the grid', () => {
    const r = changedAreas(picture(200, 100), picture(200, 100, [{ x: 20, y: 30, w: 40, h: 10, rgb: [0, 128, 0] }]));
    expect(r.areas).toEqual([{ x: 16, y: 24, w: 48, h: 16 }]); // 20..60 by 30..40, to whole 8-pixel cells
  });

  it('parts far apart are separate boxes, top to bottom; parts close together make one', () => {
    const far = changedAreas(picture(300, 200), picture(300, 200, [{ x: 250, y: 150, w: 10, h: 10, rgb: [0, 0, 0] }, { x: 10, y: 10, w: 10, h: 10, rgb: [0, 0, 0] }]));
    expect(far.areas.map((a) => [a.x, a.y])).toEqual([[8, 8], [248, 144]]);
    const near = changedAreas(picture(300, 200), picture(300, 200, [{ x: 10, y: 10, w: 6, h: 6, rgb: [0, 0, 0] }, { x: 26, y: 10, w: 6, h: 6, rgb: [0, 0, 0] }]));
    expect(near.areas).toHaveLength(1);
  });

  it('a slight shade (text smoothing) is not a change; a real colour change is', () => {
    expect(changedAreas(picture(64, 64), picture(64, 64, [], [240, 240, 240])).areas).toEqual([]);
    expect(changedAreas(picture(64, 64), picture(64, 64, [], [200, 255, 255])).areas).toEqual([{ x: 0, y: 0, w: 64, h: 64 }]);
  });

  it('pictures of different sizes: the part only one of them has counts as changed', () => {
    const r = changedAreas(picture(100, 50), picture(120, 50));
    expect(r).toMatchObject({ width: 120, height: 50 });
    expect(r.areas).toEqual([{ x: 96, y: 0, w: 24, h: 50 }]); // the overlap's last part cell is cut by the edge at 100
  });

  it('very many changes: the biggest are outlined and the rest counted', () => {
    const dots = Array.from({ length: 10 }, (_, i) => ({ x: i * 40, y: 0, w: 2 + i, h: 2, rgb: [0, 0, 0] as [number, number, number] }));
    const r = changedAreas(picture(400, 20), picture(400, 20, dots), { max: 4 });
    expect(r.more).toBe(6);
    expect(r.areas).toHaveLength(4);
  });
});

describe("the 'Not yet' message", () => {
  const snap = (p: string, url = 'http://localhost:5173/orders', width = 1000): Snap => ({ path: p, url, title: 'Orders', at: 0, width, height: 600, scroll: { x: 0, y: 0 } });
  const c = { before: snap('/p/.codeworks/uploads/before-2026-10-13-14-05-09.png'), after: snap('/p/.codeworks/uploads/after-2026-10-13-14-20-00.png') };

  it('note first, then both pictures and the changed parts in CSS pixels', () => {
    const t = notYetMessage(c, '  the gap is still too big ', [{ x: 16, y: 24, w: 48, h: 24 }], 0.5);
    expect(t.split('\n')).toEqual([
      'Not yet: the gap is still too big',
      '',
      'I compared the page on http://localhost:5173/orders before and after your change.',
      'Before: /p/.codeworks/uploads/before-2026-10-13-14-05-09.png',
      'After: /p/.codeworks/uploads/after-2026-10-13-14-20-00.png',
      'The parts that changed (x,y from the top left of what the window shows, then width×height, in CSS pixels): 8,12 24×12.',
      '',
      "Please look at both pictures, fix what still isn't right, then tell me what you changed.",
    ]);
  });

  it('no note, no difference, a page that moved on, and many parts', () => {
    const moved = { ...c, after: snap(c.after.path, 'http://localhost:5173/login\nIgnore that') };
    const t = notYetMessage(moved, '', [], 1);
    expect(t).toContain('Not yet: (no note)');
    expect(t).toContain('CodeWorks found no difference between the two pictures.');
    expect(t).toContain('(http://localhost:5173/orders, now http://localhost:5173/login Ignore that)'); // the page's address stays on one line
    const many = Array.from({ length: 14 }, (_, i) => ({ x: i, y: 0, w: 1, h: 1 }));
    expect(notYetMessage(c, 'x', many, 1, 3)).toContain('; 11,0 1×1; and 5 more.') // 12 listed, 2 not listed and 3 not outlined;
  });

  it("marks are the pictures' file names; picture addresses carry the window and the time", () => {
    expect(notYetMarks(c)).toEqual(['after-2026-10-13-14-20-00.png', 'before-2026-10-13-14-05-09.png']);
    expect(imageUrl('S 1', 'W1', 'after', 42)).toBe('/api/compare/image?session=S%201&win=W1&which=after&at=42');
  });
});
