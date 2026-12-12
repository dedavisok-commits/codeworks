import { describe, it, expect, afterEach } from 'vitest';
import { TOUR_STEPS, findTarget, placeCard, safeLink, shouldAutoStart, stepFor, tourSuppressed, visibleSteps } from './tour';

afterEach(() => { document.body.innerHTML = ''; localStorage.clear(); });

// jsdom lays nothing out, so a test gives the element a size.
const add = (html: string) => {
  document.body.insertAdjacentHTML('beforeend', html);
  const el = document.body.lastElementChild as HTMLElement;
  el.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 40, right: 110, bottom: 50, x: 10, y: 10, toJSON() {} });
  return el;
};

describe('tour steps', () => {
  it('lists eight steps (six for any one role); one with no element on screen is skipped', () => {
    expect(TOUR_STEPS).toHaveLength(8);
    expect(visibleSteps()).toEqual([]);
    add('<button data-tour="help">Help</button>');
    add('<button data-tour="add-window">Add</button>');
    expect(visibleSteps().map((v) => v.step.id)).toEqual(['groups', 'add', 'help']);
  });
  it('a group strip beats the Add window button for step 4; a hidden element does not count', () => {
    add('<button data-tour="add-window">Add</button>');
    const strip = add('<div data-tab-strip></div>');
    const groups = TOUR_STEPS.find((x) => x.id === 'groups')!;
    expect(findTarget(groups)).toBe(strip);
    strip.style.display = 'none';
    expect(findTarget(groups)?.getAttribute('data-tour')).toBe('add-window');
  });
  it('a step can name the roles it is for: "Guide me" gets a tour of the same length with Preview in place of window groups, "Show me everything" and no choice the tour as before', () => {
    const id = (role: string | null) => TOUR_STEPS.filter((x) => stepFor(x, role)).map((x) => x.id);
    expect(id(null)).toEqual(['sessions', 'conversation', 'terminal', 'groups', 'add', 'help']);
    expect(id('all')).toEqual(id(null));
    expect(id('guide')).toEqual(['sessions', 'conversation', 'terminal', 'preview', 'add-guide', 'help']);
    expect(id('guide')).toHaveLength(id(null).length);
    add('<button data-tour="help">Help</button>');
    add('<button data-tour="add-window">Add</button>');
    add('<div data-view="preview"></div>');
    expect(visibleSteps(document, 'guide').map((v) => v.step.id)).toEqual(['preview', 'add-guide', 'help']);
    expect(visibleSteps(document, 'all').map((v) => v.step.id)).toEqual(['groups', 'add', 'help']);
  });
});

describe('placeCard', () => {
  const view = { width: 1000, height: 600 };
  const card = { width: 300, height: 150 };
  it('goes beside the element, and stays on screen', () => {
    expect(placeCard({ left: 10, top: 10, width: 100, height: 40 }, card, view).left).toBe(124);
    const far = placeCard({ left: 900, top: 580, width: 90, height: 40 }, card, view);
    expect(far.left + card.width).toBeLessThanOrEqual(1000);
    expect(far.top).toBeGreaterThanOrEqual(8);
    expect(far.top + card.height).toBeLessThanOrEqual(600);
  });
  it('goes below when there is no room at either side', () => {
    const p = placeCard({ left: 0, top: 0, width: 1000, height: 50 }, card, view);
    expect(p.top).toBe(64);
  });
});

describe('when it shows by itself', () => {
  const ok = { screen: 1, page: 'sessions', sheets: 1, done: false as boolean | undefined, loaded: true, suppressed: false };
  it('only on the main window\'s Sessions page with a worksheet, settings loaded, not done', () => {
    expect(shouldAutoStart(ok)).toBe(true);
    for (const o of [{ screen: 2 }, { page: 'home' }, { sheets: 0 }, { done: true }, { loaded: false }, { suppressed: true }]) expect(shouldAutoStart({ ...ok, ...o })).toBe(false);
  });
  it('never under vitest by default, nor with cw-no-tour=1', () => {
    expect(tourSuppressed()).toBe(true);
    localStorage.setItem('cw-test-tour', '1');
    expect(tourSuppressed()).toBe(false);
    localStorage.setItem('cw-no-tour', '1');
    expect(tourSuppressed()).toBe(true);
  });
});

describe('the tour\'s outside link', () => {
  it('is on the Help step only, in the same eight steps; the step\'s own words are what they were', () => {
    expect(TOUR_STEPS.map((x) => x.id)).toEqual(['sessions', 'conversation', 'terminal', 'preview', 'groups', 'add', 'add-guide', 'help']);
    expect(TOUR_STEPS.filter((x) => x.link).map((x) => x.id)).toEqual(['help']);
    const help = TOUR_STEPS.find((x) => x.id === 'help')!;
    expect(help.text).toBe('Help in the top menu bar explains every window and feature. You can replay this tour from Help any time.');
    expect(help.link).toEqual({ lead: 'New to Claude Code? Anthropic has a free course:', label: 'Claude Code 101', href: 'https://academy.claude.com/courses/claude-code-101' });
    expect(stepFor(help, null) && stepFor(help, 'all') && stepFor(help, 'guide')).toBe(true);
  });
  it('is drawn only when it is an https address with no sign-in part and a sane length', () => {
    const ok = { lead: 'x', label: 'y', href: 'https://academy.claude.com/courses/claude-code-101' };
    expect(safeLink(ok)).toBe(ok);
    for (const bad of ['http://academy.claude.com/x', 'https://u:p@academy.claude.com/', 'javascript:alert(1)', 'https://', 'not a url', 'https://a.com/<b>', `https://a.com/${'x'.repeat(400)}`, 'https://a b.com/']) expect(safeLink({ ...ok, href: bad }), bad).toBeNull();
    expect(safeLink(undefined)).toBeNull();
    expect(safeLink({ ...ok, href: 5 as unknown as string })).toBeNull();
    for (const x of TOUR_STEPS) if (x.link) expect(safeLink(x.link), x.id).not.toBeNull();
  });
});
