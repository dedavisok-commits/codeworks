import { describe, it, expect, afterEach, vi } from 'vitest';
import { blurredBase, exportPicture } from './render';
import type { Mark } from './logic';

// Mark up: the saved copy holds the blurs, then the marks, and only the kept (cropped) part of the picture, as a PNG at
// the picture's own size. jsdom has no canvas, so each canvas's drawing calls are recorded instead.

interface Log { canvas: HTMLCanvasElement; calls: string[] }
function fakeCanvases() {
  const logs: Log[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let log = logs.find((l) => l.canvas === this);
    if (!log) { log = { canvas: this, calls: [] }; logs.push(log); }
    const calls = log.calls;
    const rec = (name: string) => (...a: unknown[]) => { calls.push(`${name}(${a.map((x) => (typeof x === 'number' ? x : typeof x === 'object' ? 'obj' : x)).join(',')})`); };
    return new Proxy({}, {
      get: (_t, k: string) => (k === 'getImageData' ? (x: number, y: number, w: number, h: number) => { calls.push(`getImageData(${x},${y},${w},${h})`); return { data: new Uint8ClampedArray(w * h * 4), width: w }; }
        : rec(k)),
      set: () => true,
    }) as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, type?: string) { cb(new Blob([`${this.width}x${this.height}`], { type })); });
  return logs;
}
const img = { naturalWidth: 800, naturalHeight: 600 } as HTMLImageElement;

afterEach(() => vi.restoreAllMocks());

describe('the marked copy', () => {
  it('blurs into the picture at its full size', () => {
    const logs = fakeCanvases();
    const c = blurredBase(img, [{ kind: 'blur', a: { x: 10, y: 20 }, b: { x: 110, y: 50 } }]);
    expect([c.width, c.height]).toEqual([800, 600]);
    expect(logs[0].calls).toEqual(['drawImage(obj,0,0)', 'getImageData(10,20,100,30)', 'putImageData(obj,10,20)']);
  });

  it('draws the marks over the blurred picture, then keeps only the crop, as a PNG', async () => {
    const logs = fakeCanvases();
    const marks: Mark[] = [{ kind: 'blur', a: { x: 0, y: 0 }, b: { x: 50, y: 50 } }, { kind: 'box', color: '#ef4444', width: 3, a: { x: 5, y: 5 }, b: { x: 40, y: 40 } }];
    const blob = await exportPicture(img, marks, { x: 100, y: 50, w: 300, h: 200 });
    expect(blob.type).toBe('image/png');
    expect(await blob.text()).toBe('300x200');
    const [full, out] = logs;
    expect(full.calls.indexOf('putImageData(obj,0,0)')).toBeLessThan(full.calls.indexOf('strokeRect(5,5,35,35)'));
    expect(out.calls).toEqual(['drawImage(obj,100,50,300,200,0,0,300,200)']);
  });

  it('no crop: the whole picture', async () => {
    fakeCanvases();
    expect(await (await exportPicture(img, [], null)).text()).toBe('800x600');
  });
});
