import { create } from 'zustand';
import { go } from '../win/nav';
import { SCREEN } from '../win/screens/protocol';
import type { HelpPlace } from './format';

/**
 * Opening Help. In the main window, Help is a page of the top menu bar (Help, after Settings). On Screen 2
 * or 3, which have no menu bar, it opens over that screen's windows instead (ScreenShell shows it while `place` is set).
 */
export const useHelpOverlay = create<{ place: HelpPlace | null }>(() => ({ place: null }));

/**
 * Help for this window on a window of a kind this build doesn't know (a newer CodeWorks added the kind; the window says
 * "This window needs a newer CodeWorks"): the windows topic, at its part about such windows, never a "no help for this"
 * page. format.test.ts checks that windows.md has this heading.
 */
export const NEWER_WINDOW_HELP: HelpPlace = { topic: 'windows', anchor: 'a-window-that-needs-a-newer-codeworks' };

/** Help for this window: the topic named after the window's kind (`known`: the kind is in this build's VIEWS). */
export function windowHelp(kind: string, known: boolean): HelpPlace {
  return known ? { topic: kind } : NEWER_WINDOW_HELP;
}

/** Where Help remembers the last topic opened (this browser only). */
export const LAST_TOPIC_KEY = 'cw-help-topic';

export function lastHelpTopic(): string | null {
  try { return localStorage.getItem(LAST_TOPIC_KEY) || null; } catch { return null; }
}
export function rememberHelpTopic(topic: string) {
  try { localStorage.setItem(LAST_TOPIC_KEY, topic); } catch { /* storage blocked */ }
}

/**
 * Open Help at a topic (a topic id, 'glossary' or 'index'; none: the last one opened). `fromWindow`: opened from a
 * window's menu (Help for this window), so the page offers the way back to the worksheet.
 */
export function openHelp(topic?: string, opts: { anchor?: string; fromWindow?: boolean } = {}) {
  if (SCREEN === 1) {
    go({ page: 'help', params: { ...(topic ? { topic } : {}), ...(opts.anchor ? { anchor: opts.anchor } : {}), ...(opts.fromWindow ? { from: 'sessions' } : {}) } });
    return;
  }
  useHelpOverlay.setState({ place: { topic: topic ?? lastHelpTopic() ?? 'start', ...(opts.anchor ? { anchor: opts.anchor } : {}) } });
}
