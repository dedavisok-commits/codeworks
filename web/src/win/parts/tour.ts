import { create } from 'zustand';
import { roleViewNow } from '../windowFilter';

/**
 * The first-run tour's logic (Tour.tsx draws it): the steps (six for any one role: seven are listed, the groups step and the
 * Preview step each belonging to one role), how each finds its element, where the card goes, and
 * when the tour shows by itself. Elements are found by CSS selectors (mostly `data-tour="…"` attributes); a step whose
 * element is missing or not visible is skipped.
 */

export interface TourStep {
  id: string; title: string; text: string;
  /** Tried in order; the first visible match is the step's element. */
  selectors: string[];
  /**
   * The roles (features/role-presets, win/windowFilter.ts) this step is for: absent means every role and no role. "Guide me" gets
   * a tour of the same length that points at Preview instead of window groups: the groups step and the original Add window step
   * carry `['all']`, and Preview and the Add window step with its extra sentence carry `['guide']`.
   * A role sees the steps that name it and those without `roles`; with no role chosen the tour is the one for 'all'.
   */
  roles?: readonly string[];
  /**
   * One outside link drawn under the text (Learning links): the browser opens it in a new tab on click, CodeWorks
   * fetches nothing. `href` must be an https address (safeLink); a step whose link is not is drawn without it.
   */
  link?: TourLink;
}

export interface TourLink { /** A few words before the link. */ lead: string; label: string; href: string }

/** The link as it may be drawn: https only, no sign-in part in the address, a plain host, a sane length; else null. */
export function safeLink(link: TourLink | undefined): TourLink | null {
  if (!link || typeof link.href !== 'string' || link.href.length > 300) return null;
  try {
    const u = new URL(link.href);
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname || /[\s<>"]/.test(link.href)) return null;
  } catch { return null; }
  return link;
}

export const TOUR_STEPS: readonly TourStep[] = [
  { id: 'sessions', title: 'Your sessions', text: 'One tab per Claude Code session sits along the bottom. Click a tab to move to that session. The × closes the tab only; the session itself keeps running.', selectors: ['footer[aria-label="Open sessions"]'] },
  { id: 'conversation', title: 'Talk to Claude', text: 'The Conversation window is where you write to Claude and read what it says and does.', selectors: ['[data-dock-id][data-view="conversation"]', '[data-view="conversation"]'] },
  { id: 'terminal', title: 'The live terminal', text: 'The Terminal window is the real Claude Code terminal for this session. Anything you can do in a terminal, you can do here.', selectors: ['[data-view="terminal"]'] },
  { id: 'preview', title: 'Preview', text: 'Preview shows the page or app Claude is making, live. When Claude says it is running, look here.', selectors: ['[data-view="preview"]'], roles: ['guide'] },
  { id: 'groups', title: 'Several windows in one spot', text: 'A spot can hold several windows as tabs. Click a tab to switch, drag a tab out to split it off, or drag a window onto another one\'s header to join them.', selectors: ['[data-tab-strip]', '[data-tour="add-window"]'], roles: ['all'] },
  { id: 'add', title: 'Add window and Layout', text: 'Add window puts a single window, or a ready-made group of windows, on your worksheet. Layout picks how the whole worksheet is arranged.', selectors: ['[data-tour="add-window"]'], roles: ['all'] },
  // The same step for "Guide me", whose Add window menu starts short: its own copy, so the words for everyone else are the old ones.
  { id: 'add-guide', title: 'Add window and Layout', text: 'Add window puts a single window, or a ready-made group of windows, on your worksheet. Layout picks how the whole worksheet is arranged. The menu starts short; Show all windows at its end lists every window.', selectors: ['[data-tour="add-window"]'], roles: ['guide'] },
  { id: 'help', title: 'Help', text: 'Help in the top menu bar explains every window and feature. You can replay this tour from Help any time.', selectors: ['[data-tour="help"]'],
    link: { lead: 'New to Claude Code? Anthropic has a free course:', label: 'Claude Code 101', href: 'https://academy.claude.com/courses/claude-code-101' } },
];

/** True when the element exists and takes up room on screen. */
export function isShown(el: Element | null): el is HTMLElement {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none';
}

/** A step's element in this document, or null. */
export function findTarget(step: TourStep, doc: ParentNode = document): HTMLElement | null {
  for (const sel of step.selectors) {
    for (const el of Array.from(doc.querySelectorAll(sel))) if (isShown(el)) return el as HTMLElement;
  }
  return null;
}

/** Is this step for the role? No `roles` is for everyone; with no role chosen a step naming 'all' counts too. */
export function stepFor(step: TourStep, role: string | null): boolean {
  if (!step.roles) return true;
  return step.roles.includes(role ?? 'all');
}

/** The steps that have an element on screen right now, with the element, for the chosen role (none chosen: the full tour). */
export function visibleSteps(doc: ParentNode = document, role: string | null = roleViewNow().role): Array<{ step: TourStep; el: HTMLElement }> {
  const out: Array<{ step: TourStep; el: HTMLElement }> = [];
  for (const step of TOUR_STEPS) {
    if (!stepFor(step, role)) continue;
    const el = findTarget(step, doc);
    if (el) out.push({ step, el });
  }
  return out;
}

export interface Box { left: number; top: number; width: number; height: number }

/** Where the card goes: beside the element (right, else left, else below, else above), always inside the viewport. */
export function placeCard(target: Box, card: { width: number; height: number }, view: { width: number; height: number }, gap = 14, margin = 8): { left: number; top: number } {
  const clampX = (x: number) => Math.max(margin, Math.min(x, view.width - card.width - margin));
  const clampY = (y: number) => Math.max(margin, Math.min(y, view.height - card.height - margin));
  const midY = target.top + target.height / 2 - card.height / 2;
  const midX = target.left + target.width / 2 - card.width / 2;
  if (target.left + target.width + gap + card.width + margin <= view.width) return { left: target.left + target.width + gap, top: clampY(midY) };
  if (target.left - gap - card.width >= margin) return { left: target.left - gap - card.width, top: clampY(midY) };
  if (target.top + target.height + gap + card.height + margin <= view.height) return { left: clampX(midX), top: target.top + target.height + gap };
  if (target.top - gap - card.height >= margin) return { left: clampX(midX), top: target.top - gap - card.height };
  // The element fills the screen: the card sits over its middle.
  return { left: clampX(midX), top: clampY(midY) };
}

/** True when the tour must not show by itself: the e2e flag, or a unit test that hasn't asked for it. */
export function tourSuppressed(): boolean {
  try {
    if (localStorage.getItem('cw-no-tour') === '1') return true;
    if (import.meta.env.MODE === 'test' && localStorage.getItem('cw-test-tour') !== '1') return true;
  } catch { /* storage blocked: nothing says no */ }
  return false;
}

/** Whether the tour should start by itself now. `done`: settings' tourDone (undefined until settings have loaded). */
export function shouldAutoStart(o: { screen: number; page: string; sheets: number; done: boolean | undefined; loaded: boolean; suppressed: boolean }): boolean {
  return o.screen === 1 && o.loaded && !o.done && !o.suppressed && o.page === 'sessions' && o.sheets > 0;
}

/** Replay (Help › Take the tour): each call starts the tour again; it never changes tourDone. */
export const useTour = create<{ replays: number; replay(): void }>((set, get) => ({ replays: 0, replay: () => set({ replays: get().replays + 1 }) }));
