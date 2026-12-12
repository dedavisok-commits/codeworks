import { describe, it, expect, afterEach, vi } from 'vitest';
import { PICTURE_MODE_KEY, loadPictureMode, pictureSize, savePictureMode } from './livePicture';

// The Dev Console's live picture (fit + zoom, scroll the copy): how big the picture is drawn.
describe('pictureSize', () => {
  const page = { w: 1440, h: 900 };
  it('fit: a box wider than the page shape fills its height and leaves equal room left and right', () => {
    expect(pictureSize({ w: 1400, h: 363 }, page, 'fit')).toEqual({ w: 580, h: 363 });
  });
  it('fit: a box taller than the page shape fills its width', () => {
    expect(pictureSize({ w: 536, h: 563 }, page, 'fit')).toEqual({ w: 536, h: 335 });
  });
  it('fit: the picture never spills over its box, whatever the shapes', () => {
    for (const box of [{ w: 1, h: 1 }, { w: 333, h: 777 }, { w: 1439, h: 899 }, { w: 2880.5, h: 1799.5 }, { w: 5000, h: 100 }]) {
      for (const pic of [page, { w: 500, h: 600 }, { w: 1440, h: 797 }, { w: 3, h: 2000 }]) {
        const s = pictureSize(box, pic, 'fit');
        expect(s.w).toBeLessThanOrEqual(box.w);
        expect(s.h).toBeLessThanOrEqual(box.h);
        // One side meets the box and the shape is kept (both within a pixel of rounding).
        const k = Math.min(box.w / pic.w, box.h / pic.h);
        expect(Math.min(box.w - s.w, box.h - s.h)).toBeLessThan(1);
        expect(Math.abs(s.w - pic.w * k)).toBeLessThanOrEqual(1);
        expect(Math.abs(s.h - pic.h * k)).toBeLessThanOrEqual(1);
      }
    }
  });
  it('fit: a frame of another size (a pop-up before its page size is set) is fitted too, not cut off', () => {
    expect(pictureSize({ w: 536, h: 539 }, { w: 500, h: 600 }, 'fit')).toEqual({ w: 449, h: 539 });
    expect(pictureSize({ w: 536, h: 539 }, { w: 1440, h: 797 }, 'fit')).toEqual({ w: 536, h: 296 });
  });
  it('fit: grows a small page to fill a big box', () => {
    expect(pictureSize({ w: 2880, h: 1800 }, page, 'fit')).toEqual({ w: 2880, h: 1800 });
  });
  it('Zoom 100%: the page at its own size, whatever the box', () => {
    expect(pictureSize({ w: 300, h: 200 }, page, 'full')).toEqual({ w: 1440, h: 900 });
    expect(pictureSize({ w: 4000, h: 2000 }, page, 'full')).toEqual({ w: 1440, h: 900 });
    expect(pictureSize({ w: 0, h: 0 }, page, 'full')).toEqual({ w: 1440, h: 900 });
  });
  it("Zoom 100%: the window's text size is undone, so the page still shows at its real size", () => {
    expect(pictureSize({ w: 300, h: 200 }, page, 'full', 1.25)).toEqual({ w: 1152, h: 720 });
    expect(pictureSize({ w: 300, h: 200 }, page, 'full', 0.8)).toEqual({ w: 1800, h: 1125 });
    expect(pictureSize({ w: 300, h: 200 }, page, 'full', 0)).toEqual({ w: 1440, h: 900 });
    expect(pictureSize({ w: 300, h: 200 }, page, 'full', Number.NaN)).toEqual({ w: 1440, h: 900 });
  });
  it('no frame yet, or a box with no size yet: nothing is drawn', () => {
    expect(pictureSize({ w: 800, h: 600 }, { w: 0, h: 0 }, 'fit')).toEqual({ w: 0, h: 0 });
    expect(pictureSize({ w: 800, h: 600 }, { w: 0, h: 0 }, 'full')).toEqual({ w: 0, h: 0 });
    expect(pictureSize({ w: 0, h: 600 }, page, 'fit')).toEqual({ w: 0, h: 0 });
  });
});

describe('the remembered choice', () => {
  afterEach(() => { vi.restoreAllMocks(); try { localStorage.clear(); } catch { /* none */ } });
  it('is Fit until Zoom 100% was picked, and is kept in this browser', () => {
    localStorage.clear();
    expect(loadPictureMode()).toBe('fit');
    savePictureMode('full');
    expect(localStorage.getItem(PICTURE_MODE_KEY)).toBe('full');
    expect(loadPictureMode()).toBe('full');
    savePictureMode('fit');
    expect(loadPictureMode()).toBe('fit');
    localStorage.setItem(PICTURE_MODE_KEY, 'something else');
    expect(loadPictureMode()).toBe('fit');
  });
  it('blocked storage: Fit, and saving does not throw', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadPictureMode()).toBe('fit');
    expect(() => savePictureMode('full')).not.toThrow();
  });
});
