import { useSyncExternalStore } from 'react';

/**
 * Accessibility choices (WCAG 2.1.4 and 2.2.2). They belong to the device in front of the person (a screen reader on
 * one laptop must not change the tablet), so they are kept in this browser's local storage, not in the server's settings.
 * `calmTabs`: steady, high-contrast worksheet tabs instead of the owner's flashing colours (opt-in; the owner's colours stay the
 * default). `rmTabs`: with the computer's reduce-motion setting on, the tabs stop blinking too (opt-in; the owner's tab colours are not changed
 * by a system setting on their own). `singleKeysOff`: the one-key shortcuts (?, N, T, G then a letter) do nothing, so a speech-input or screen-reader user
 * does not trigger them by typing.
 */
export const PREF_CALM = 'cw-calm-tabs';
export const PREF_KEYS_OFF = 'cw-single-keys-off';
/** Off by default: the owner's tab colours must not change because of the computer's reduce-motion setting unless this device opts in. */
export const PREF_RM_TABS = 'cw-tabs-reduce-motion';
export type Pref = typeof PREF_CALM | typeof PREF_KEYS_OFF | typeof PREF_RM_TABS;

const EVENT = 'cw-a11y-prefs';

export function readPref(key: Pref): boolean {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}
export const singleKeysOff = (): boolean => readPref(PREF_KEYS_OFF);

/** Put the tab choice on the page, where win.css reads it. */
export function applyPrefs(): void {
  if (typeof document === 'undefined') return;
  document.body?.classList.toggle('cw-calm', readPref(PREF_CALM));
  document.body?.classList.toggle('cw-rm', readPref(PREF_RM_TABS));
}

export function setPref(key: Pref, on: boolean): void {
  try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* storage blocked: the choice lasts until the page closes */ }
  applyPrefs();
  window.dispatchEvent(new Event(EVENT));
}

export function usePref(key: Pref): boolean {
  return useSyncExternalStore(
    (fn) => { window.addEventListener(EVENT, fn); window.addEventListener('storage', fn); return () => { window.removeEventListener(EVENT, fn); window.removeEventListener('storage', fn); }; },
    () => readPref(key),
    () => false,
  );
}

// A change made in another tab of this browser reaches this page too.
if (typeof window !== 'undefined') { window.addEventListener('storage', applyPrefs); applyPrefs(); }
