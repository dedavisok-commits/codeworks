import { create } from 'zustand';

/**
 * The alerts a feature raises for the top bar. One list for all of them, drawn by components/AlertButton.tsx: a feature
 * raises an alert while its condition holds and clears it when the condition ends, and the button shows itself only while
 * the list (or its feature's part of it) is not empty. Nothing is stored: an alert is raised again by whoever still sees
 * the condition, so a reload never leaves a stale one.
 */
export interface RaisedAlert {
  /** Unique across features: `<feature id>:<what>`. Raising the same key again replaces the alert. */
  key: string;
  /** The feature that raised it (its id). AlertButton can show one feature's alerts only. */
  source: string;
  /** The button's words, a few: "Memory is nearly full". */
  text: string;
  /** More, in a sentence or two, shown under the text in the alert's list. */
  detail?: string;
  /** 'error' flashes red; 'warn' is a steady amber. Default 'error'. */
  level?: 'error' | 'warn';
  /** Draws an Open button in the list that calls this (go to the window that explains it). */
  onOpen?: () => void;
  openLabel?: string;
  /** Draws a Dismiss button in the list: the alert is cleared there; whoever raised it may raise it again. */
  dismissible?: boolean;
}

interface AlertState {
  alerts: RaisedAlert[];
  raise: (a: RaisedAlert) => void;
  clear: (key: string) => void;
  clearSource: (source: string) => void;
}

export const useAlertStore = create<AlertState>((set) => ({
  alerts: [],
  raise: (a) => set((s) => {
    const i = s.alerts.findIndex((x) => x.key === a.key);
    if (i >= 0) {
      const same = s.alerts[i];
      const unchanged = same.source === a.source && same.text === a.text && same.detail === a.detail && same.level === a.level
        && same.dismissible === a.dismissible && same.openLabel === a.openLabel;
      if (unchanged) {
        // Nothing to redraw, but the newest onOpen is the one a click must call (it may close over newer state).
        same.onOpen = a.onOpen;
        return s;
      }
      const next = s.alerts.slice();
      next[i] = a;
      return { alerts: next };
    }
    return { alerts: [...s.alerts, a] };
  }),
  clear: (key) => set((s) => (s.alerts.some((x) => x.key === key) ? { alerts: s.alerts.filter((x) => x.key !== key) } : s)),
  clearSource: (source) => set((s) => (s.alerts.some((x) => x.source === source) ? { alerts: s.alerts.filter((x) => x.source !== source) } : s)),
}));

/** Raise (or update) an alert. */
export const raiseAlert = (a: RaisedAlert): void => useAlertStore.getState().raise(a);
/** Clear one alert by its key. */
export const clearAlert = (key: string): void => useAlertStore.getState().clear(key);
/** Clear all of one feature's alerts (it was switched off, its window closed). */
export const clearAlertsFrom = (source: string): void => useAlertStore.getState().clearSource(source);
