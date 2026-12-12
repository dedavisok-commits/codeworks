import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { forgetPageHeights, keyboardUp, touchScreen } from './keyboard';

const page = (w: number, h: number) => { vi.stubGlobal('innerWidth', w); vi.stubGlobal('innerHeight', h); };
const media = (coarse: boolean) => { window.matchMedia = ((q: string) => ({ matches: coarse && /coarse|none/.test(q) })) as unknown as typeof window.matchMedia; };

let box: HTMLTextAreaElement;
beforeEach(() => { forgetPageHeights(); box = document.createElement('textarea'); document.body.appendChild(box); box.focus(); });
afterEach(() => { vi.unstubAllGlobals(); box.remove(); });

describe('the on-screen keyboard', () => {
  it('a touch screen whose page got much shorter at the same width has one up', () => {
    media(true);
    page(1480, 924);
    expect(keyboardUp()).toBe(false);
    page(1480, 540);
    expect(touchScreen()).toBe(true);
    expect(keyboardUp()).toBe(true);
    page(1480, 924);
    expect(keyboardUp()).toBe(false);
  });

  it('a page shorter with nothing to type in is no keyboard: a split screen never reads as one', () => {
    media(true);
    page(1480, 924);
    keyboardUp();
    box.blur();
    page(1480, 460);
    expect(keyboardUp()).toBe(false);
    box.focus();
    expect(keyboardUp()).toBe(true);
    box.setAttribute('inputmode', 'none'); // the terminal's text box, which asked for no keyboard
    expect(keyboardUp()).toBe(false);
  });

  it('a rotation is no keyboard: each width has its own height', () => {
    media(true);
    page(1480, 924);
    keyboardUp();
    page(924, 1480);
    expect(keyboardUp()).toBe(false);
    page(1480, 924);
    expect(keyboardUp()).toBe(false);
  });

  it('a small change is no keyboard (a bar coming and going)', () => {
    media(true);
    page(1480, 924);
    keyboardUp();
    page(1480, 880);
    expect(keyboardUp()).toBe(false);
  });

  it('with a mouse, a window dragged shorter is just shorter', () => {
    media(false);
    page(1480, 924);
    keyboardUp();
    page(1480, 300);
    expect(keyboardUp()).toBe(false);
  });
});
