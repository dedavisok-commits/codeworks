import { useEffect, useState } from 'react';

/**
 * The on-screen keyboard, as far as a page can tell. index.html asks Chrome to shrink the page for it
 * (interactive-widget=resizes-content), so a keyboard shows up as a page suddenly shorter at the same width. A floating or
 * split keyboard doesn't shrink the page at all, and then nothing here sees it (nothing needs to: it takes no room).
 */

/** A screen worked by touch: no mouse to hover with. */
export function touchScreen(): boolean {
  try {
    return window.matchMedia('(pointer: coarse)').matches || ((navigator.maxTouchPoints ?? 0) > 0 && window.matchMedia('(hover: none)').matches);
  } catch { return false; }
}

/** The layout's height: a keyboard shrinks it (interactive-widget), a pinch zoom doesn't, where the visual viewport shrinks for both. */
const pageHeight = () => window.innerHeight;

/** The tallest the page has been at each width (a rotation changes the width, so it has its own). */
const tallest = new Map<number, number>();
const note = () => { const w = window.innerWidth, h = pageHeight(); if (h > (tallest.get(w) ?? 0)) tallest.set(w, h); };
if (typeof window !== 'undefined') { note(); window.addEventListener('resize', note); window.visualViewport?.addEventListener('resize', note); }

/** Is something that takes typing in focus? A keyboard opens for nothing else. inputmode none: one that asked for no keyboard. */
function typingHere(): boolean {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.isContentEditable) && a.getAttribute('inputmode') !== 'none';
}

/**
 * Is a keyboard taking the bottom of the page? On a touch screen only (a desktop window dragged shorter is just shorter), and
 * only with something to type in: the tablet's split screen also makes the page shorter at the same width, and that must
 * never read as a keyboard, or the page's bars would stay away for as long as it lasts.
 */
export function keyboardUp(): boolean {
  if (!touchScreen()) return false;
  note();
  if (!typingHere()) return false;
  const top = tallest.get(window.innerWidth) ?? 0;
  return top - pageHeight() > Math.max(120, top * 0.18);
}

/**
 * keyboardUp as a value that follows the page: read when the page changes size, and only a moment after the focus moves. A
 * tap on a button takes the focus first and clicks after, so bars coming back at that very moment would move the button from
 * under the finger and the tap would land on something else.
 */
export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(keyboardUp);
  useEffect(() => {
    const h = () => setUp(keyboardUp());
    let later: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(later); later = setTimeout(h, 500); };
    window.addEventListener('resize', h);
    window.visualViewport?.addEventListener('resize', h);
    document.addEventListener('focusin', soon);
    document.addEventListener('focusout', soon);
    return () => {
      clearTimeout(later);
      window.removeEventListener('resize', h);
      window.visualViewport?.removeEventListener('resize', h);
      document.removeEventListener('focusin', soon);
      document.removeEventListener('focusout', soon);
    };
  }, []);
  return up;
}

/** Forget the heights seen (tests). */
export const forgetPageHeights = () => tallest.clear();
