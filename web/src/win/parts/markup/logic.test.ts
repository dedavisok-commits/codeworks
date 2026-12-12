import { describe, it, expect } from 'vitest';
import { applyBlurs, blurBlock, drawMark, hasBlur, isEmptyMark, keptArea, normRect, picturePaths, pixelate, pointOnPicture, replacePath, strokeFor, type Draw, type Mark } from './logic';

// The feature "Mark up pictures before they go to Claude": the pure parts of the editor and the message box's thumbnails.

const U = '/srv/www/test/.codeworks/uploads';

describe('the pictures in a message', () => {
  it('finds picture files in an uploads folder, each once, in order, and nothing else', () => {
    const text = `look ${U}/phone-1.png and ${U}/b.JPG, then "${U}/my shot.webp". ` +
      `Not ${U}/notes.pdf, not /srv/www/test/src/logo.png, not ${U}/sub/deep.png, again ${U}/phone-1.png.`;
    expect(picturePaths(text)).toEqual([`${U}/phone-1.png`, `${U}/b.JPG`, `${U}/my shot.webp`]);
  });

  it("a folder session's uploads, and paths in brackets or ending a sentence", () => {
    const f = '/home/x/.local/state/codeworks/folder-sessions/abcd1234/uploads/paste-1.gif';
    expect(picturePaths(`(${f}) and ${U}/a.png.`)).toEqual([f, `${U}/a.png`]);
    expect(picturePaths(`http://host${U}/a.png`)).toEqual([]); // part of a web address, not a path on the box
    expect(picturePaths('')).toEqual([]);
  });

  it('swaps a picture for its marked copy everywhere in the message, as whole paths only', () => {
    const a = `${U}/a.png`;
    const b = `${U}/a-marked.png`;
    expect(replacePath(`${a} (screenshot) and again ${a}.`, a, b)).toBe(`${b} (screenshot) and again ${b}.`);
    expect(replacePath(`"${U}/my a.png" here`, `${U}/my a.png`, `${U}/my a-marked.png`)).toBe(`"${U}/my a-marked.png" here`);
    // A longer path that starts the same way is left alone.
    expect(replacePath(`${U}/a.png.bak ${U}/a.pngx x${a}`, a, b)).toBe(`${U}/a.png.bak ${U}/a.pngx x${a}`);
    expect(replacePath(`(${a})`, a, b)).toBe(`(${b})`);
    expect(replacePath('nothing here', a, b)).toBe('nothing here');
  });

  it('when the marked copy is in the message already, the old picture just goes (never the copy twice)', () => {
    const a = `${U}/a.png`, a1 = `${U}/a-marked.png`, a2 = `${U}/a-marked-1.png`;
    expect(replacePath(`${a2} and ${a1} here`, a1, a2)).toBe(`${a2} and here`);
    expect(replacePath(`${a1} first, then ${a2}.`, a1, a2)).toBe(`first, then ${a2}.`);
    expect(replacePath(`(${a1}) ${a2}`, a1, a2)).toBe(`() ${a2}`);
    expect(replacePath(`${a2} "${U}/my a.png" end`, `${U}/my a.png`, a2)).toBe(`${a2} end`);
    // Not there: nothing changes.
    expect(replacePath(`${a2} and ${a}`, a1, a2)).toBe(`${a2} and ${a}`);
  });
});

describe('marks', () => {
  it('a rectangle from two corners, inside the picture, in whole pixels', () => {
    expect(normRect({ x: 50.4, y: 80.6 }, { x: 10.2, y: 20.9 }, 100, 100)).toEqual({ x: 10, y: 20, w: 41, h: 61 });
    expect(normRect({ x: -20, y: -5 }, { x: 500, y: 40 }, 200, 100)).toEqual({ x: 0, y: 0, w: 200, h: 40 });
  });

  it('line width and blur squares scale with the picture', () => {
    expect(strokeFor(400, 300)).toBe(3);
    expect(strokeFor(3840, 2160)).toBe(12);
    expect(blurBlock({ x: 0, y: 0, w: 300, h: 20 })).toBe(24);
    expect(blurBlock({ x: 0, y: 0, w: 300, h: 300 })).toBe(100);
  });

  it('a click without a drag adds nothing; words with nothing typed add nothing', () => {
    expect(isEmptyMark({ kind: 'box', color: 'red', width: 3, a: { x: 5, y: 5 }, b: { x: 6, y: 5 } })).toBe(true);
    expect(isEmptyMark({ kind: 'arrow', color: 'red', width: 3, a: { x: 5, y: 5 }, b: { x: 60, y: 5 } })).toBe(false);
    expect(isEmptyMark({ kind: 'text', color: 'red', size: 16, at: { x: 0, y: 0 }, text: '  ' })).toBe(true);
    expect(isEmptyMark({ kind: 'pen', color: 'red', width: 3, pts: [{ x: 1, y: 1 }] })).toBe(false);
  });

  it('only a blur box means the original must go', () => {
    expect(hasBlur([{ kind: 'box', color: 'red', width: 3, a: { x: 0, y: 0 }, b: { x: 9, y: 9 } }])).toBe(false);
    expect(hasBlur([{ kind: 'blur', a: { x: 0, y: 0 }, b: { x: 9, y: 9 } }])).toBe(true);
  });

  it('the kept area is the crop, or the whole picture', () => {
    expect(keptArea(null, 800, 600)).toEqual({ x: 0, y: 0, w: 800, h: 600 });
    expect(keptArea({ x: 100, y: 50, w: 200, h: 100 }, 800, 600)).toEqual({ x: 100, y: 50, w: 200, h: 100 });
    expect(keptArea({ x: 700, y: 500, w: 400, h: 400 }, 800, 600)).toEqual({ x: 700, y: 500, w: 100, h: 100 });
  });

  it('draws each kind of mark in picture pixels (a blur is never drawn: it changes the picture)', () => {
    const calls: string[] = [];
    const g = new Proxy({} as Record<string, unknown>, {
      get: (_t, k: string) => (['save', 'restore', 'beginPath', 'stroke', 'fill', 'closePath'].includes(k) ? () => calls.push(k)
        : ['moveTo', 'lineTo', 'strokeRect', 'ellipse', 'fillText', 'strokeText'].includes(k) ? (...a: unknown[]) => calls.push(`${k}(${a.map((x) => (typeof x === 'number' ? Math.round(x) : x)).join(',')})`) : undefined),
      set: () => true,
    }) as unknown as Draw;
    const marks: Mark[] = [
      { kind: 'box', color: '#ef4444', width: 4, a: { x: 50, y: 40 }, b: { x: 10, y: 20 } },
      { kind: 'circle', color: '#ef4444', width: 4, a: { x: 0, y: 0 }, b: { x: 100, y: 50 } },
      { kind: 'arrow', color: '#ef4444', width: 4, a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
      { kind: 'text', color: '#ffffff', size: 20, at: { x: 5, y: 6 }, text: 'this one\nhere' },
      { kind: 'blur', a: { x: 0, y: 0 }, b: { x: 9, y: 9 } },
    ];
    for (const m of marks) drawMark(g, m);
    expect(calls).toContain('strokeRect(10,20,40,20)');
    expect(calls).toContain('ellipse(50,25,50,25,0,0,6)');
    expect(calls).toContain('lineTo(100,0)');
    expect(calls.filter((c) => c === 'fill')).toHaveLength(1); // the arrow's head
    expect(calls).toContain('fillText(this one,5,6)');
    expect(calls).toContain('fillText(here,5,30)');
    expect(calls.filter((c) => c === 'save').length).toBe(4); // nothing drawn for the blur
  });
});

describe('the blur', () => {
  /** A w×h RGBA picture where every pixel is different. */
  const picture = (w: number, h: number) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < d.length; i++) d[i] = (i * 37) % 251; return d; };

  it('turns every square inside the box into one flat colour and leaves the rest of the picture alone', () => {
    const w = 60, h = 40;
    const d = picture(w, h);
    const before = d.slice();
    const r = { x: 10, y: 5, w: 30, h: 24 };
    pixelate(d, w, r, 12, () => 0.5); // no noise
    const px = (x: number, y: number) => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 4));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const inside = x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
      if (!inside) expect(px(x, y), `${x},${y}`).toEqual(Array.from(before.slice((y * w + x) * 4, (y * w + x) * 4 + 4)));
    }
    // One square (12×12 from 10,5): every pixel the same, the average of what was there.
    const sq = px(10, 5);
    for (let y = 5; y < 17; y++) for (let x = 10; x < 22; x++) expect(px(x, y)).toEqual(sq);
    let sum = 0;
    for (let y = 5; y < 17; y++) for (let x = 10; x < 22; x++) sum += before[(y * w + x) * 4];
    expect(sq[0]).toBe(Math.round(sum / 144));
    // The last, narrower square of the row (34..39) is flat too.
    expect(px(39, 16)).toEqual(px(34, 5));
  });

  it('nudges each square by a little noise (never more than 6 levels), so its colours can\'t be matched exactly', () => {
    const w = 24, h = 24;
    const a = picture(w, h), b = picture(w, h);
    pixelate(a, w, { x: 0, y: 0, w, h }, 24, () => 0.5);
    pixelate(b, w, { x: 0, y: 0, w, h }, 24, () => 1);
    expect(b[0] - a[0]).toBe(6);
    expect(b[3]).toBe(a[3]); // see-through-ness unchanged
  });

  it('blurs every blur box into the picture, through the canvas', () => {
    const w = 40, h = 30;
    const d = picture(w, h);
    const puts: Array<{ x: number; y: number; w: number }> = [];
    const g = {
      getImageData: (x: number, y: number, rw: number, rh: number) => {
        const out = new Uint8ClampedArray(rw * rh * 4);
        for (let yy = 0; yy < rh; yy++) out.set(d.subarray(((y + yy) * w + x) * 4, ((y + yy) * w + x + rw) * 4), yy * rw * 4);
        return { data: out, width: rw };
      },
      putImageData: (img: { data: Uint8ClampedArray; width: number }, x: number, y: number) => { puts.push({ x, y, w: img.width }); },
    };
    const n = applyBlurs(g, [
      { kind: 'arrow', color: 'red', width: 3, a: { x: 0, y: 0 }, b: { x: 9, y: 9 } },
      { kind: 'blur', a: { x: 30, y: 25 }, b: { x: 5, y: 2 } },
      { kind: 'blur', a: { x: 39, y: 1 }, b: { x: 39, y: 1 } }, // empty: skipped
    ], w, h);
    expect(n).toBe(1);
    expect(puts).toEqual([{ x: 5, y: 2, w: 25 }]);
  });
});

describe('where the pointer is on the picture', () => {
  // A 1600 x 1000 picture shown 800 x 500 CSS px; at 120% text size it is 960 x 600 on screen (the box the browser gives).
  const box = { left: 100, top: 50, width: 960, height: 600 };
  it('is measured against the box on screen, so the text size zoom never moves a mark', () => {
    expect(pointOnPicture({ clientX: 100 + 960 * 0.7, clientY: 50 + 600 * 0.6 }, box, 1600, 1000)).toEqual({ x: 1120, y: 600 });
    expect(pointOnPicture({ clientX: 100, clientY: 50 }, box, 1600, 1000)).toEqual({ x: 0, y: 0 });
    expect(pointOnPicture({ clientX: 1060, clientY: 650 }, box, 1600, 1000)).toEqual({ x: 1600, y: 1000 });
  });
  it('stays on the picture when the pointer leaves it, and a box with no size gives no NaN', () => {
    expect(pointOnPicture({ clientX: 0, clientY: 2000 }, box, 1600, 1000)).toEqual({ x: 0, y: 1000 });
    const p = pointOnPicture({ clientX: 5, clientY: 5 }, { left: 0, top: 0, width: 0, height: 0 }, 1600, 1000);
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
});
