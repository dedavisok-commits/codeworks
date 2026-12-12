import { describe, it, expect } from 'vitest';
import { parseAsk, askMatches, parsePrompt, type AskQuestion } from './options';

// Real screens from Claude Code 2.1.296's AskUserQuestion picker (captured in a probe session; rules shortened).
const ASK1 = "  else.\n────────────────────\n←  ☐ Color  ☐ Sides  ✔ Submit  →\n\nWhich color do you prefer?\n\n❯ 1. Red\n     Red\n  2. Green\n     Green\n  3. Blue\n     Blue\n  4. Type something.\n────────────────────\n  5. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────── probe ask ─\n";
const ASK2 = "  else.\n────────────────────\n←  ☒ Color  ☐ Sides  ✔ Submit  →\n\nWhich sides do you want?\n\n❯ 1. [ ] Fries\n         Fries\n  2. [ ] Salad\n         Salad\n  3. [ ] Soup\n         Soup\n  4. [ ] Type something\n     Submit\n────────────────────\n  5. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────── probe ask ─\n";
const ASKSUBMIT = "  else.\n────────────────────\n←  ☒ Color  ☒ Sides  ✔ Submit  →\n\nWhich sides do you want?\n\n  1. [✔] Fries\n         Fries\n  2. [ ] Salad\n         Salad\n  3. [✔] Soup\n         Soup\n  4. [✔] garlic bread\n❯    Submit\n────────────────────\n  5. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · ctrl+g to edit in Vim · Esc to cancel\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────── probe ask ─\n";
const ASKREVIEW = "\n────────────────────\n←  ☒ Color  ☒ Sides  ✔ Submit  →\n\nReview your answers\n\n ● Which color do you prefer?\n   → Green\n ● Which sides do you want?\n   → Fries, Soup, garlic bread\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n──────────────────── probe ask ─\n";
const ASKONE = "❯ Use AskUserQuestion to ask me ONE question: which pet I prefer (cat, dog, fish), single choice. Do nothing else.\n────────────────────\n ☐ Pet\n\nWhich pet do you prefer?\n\n❯ 1. Cat\n     Cat\n  2. Dog\n     Dog\n  3. Fish\n     Fish\n  4. Type something.\n────────────────────\n  5. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel\n\n\n\n\n\n\n──────────────────── probe ask ─\n";
const ASKTWOQ2 = "❯ Use AskUserQuestion to ask me TWO single-choice questions in one call: 1) which drink (tea, coffee, water) 2) which size (small, large). Do nothing else.\n────────────────────\n←  ☒ Drink  ☐ Size  ✔ Submit  →\n\nWhich size do you want?\n\n❯ 1. Small\n     Small\n  2. Large\n     Large\n  3. Type something.\n────────────────────\n  4. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n\n\n──────────────────── probe ask ─\n";
const ASKMULTIONE = "❯ Use AskUserQuestion to ask me ONE question with multiSelect true: which toppings I want (cheese, olives, ham). Do nothing else.\n────────────────────\n←  ☐ Toppings  ✔ Submit  →\n\nWhich toppings do you want?\n\n❯ 1. [ ] Cheese\n         Cheese\n  2. [ ] Olives\n         Olives\n  3. [ ] Ham\n         Ham\n  4. [ ] Type something\n     Submit\n────────────────────\n  5. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel\n──────────────────── probe ask ─\n";
const ASKMULTIREVIEW = "\n────────────────────\n←  ☒ Toppings  ✔ Submit  →\n\nReview your answers\n\n ● Which toppings do you want?\n   → Cheese, Ham\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n\n\n\n\n──────────────────── probe ask ─\n";

// Claude Code 2.1.296, 156 columns, 2026-10-10: a question over ~80 characters gets a dim "│ " gutter on every line,
// in the picker and in the review (a question like the one CodeWorks once failed to recognise).
const ASKGUTTER = "────────────────────────────────────────\n←  ☒ Auto-clear  ☒ Thumbnails  ☒ Menu alerts  ☐ Offline sync  ✔ Submit  →\n\n│ Build a local offline copy of the menu database (works if the cloud host is down)?\n\n❯ 1. No, skip it (Recommended)\n     The cloud copy works; the local one needs upkeep.\n  2. Yes, build it\n     Runs on this server as a fallback.\n  3. Type something.\n────────────────────────────────────────\n  4. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n";
const ASKGUTTERWRAP = "────────────────────────────────────────\n←  ☐ Long  ☐ Wrap  ☐ Short  ✔ Submit  →\n\n│ This one is a very long plain question meant to wrap across more than one line of the terminal so we can see how the picker draws the wrapped text and\n│ whether every line gets the same gutter mark?\n\n❯ 1. Yes\n     y\n  2. No\n     n\n  3. Type something.\n────────────────────────────────────────\n  4. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n";
const ASKGUTTERREVIEW = "────────────────────────────────────────\n←  ☒ Auto-clear  ☒ Thumbnails  ☒ Menu alerts  ☒ Offline sync  ✔ Submit  →\n\nReview your answers\n\n ● Alert you when a cook changes the shared menu files?\n   → Yes but only for edits to MENU.md and PRICES.md, not for the daily specials notes, and send it as one email per day with the diff attached so I can read it\n   later\n │ ● Build a local offline copy of the menu database (works if the cloud host is down)?\n   → No, skip it (Recommended)\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n\n────────────────────────────────────────\n";

const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
const COLOR: AskQuestion = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue'), multiSelect: false };
const SIDES: AskQuestion = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };

describe('parseAsk', () => {
  it('reads a single-choice question with its tabs, options and the free-text row', () => {
    const a = parseAsk(ASK1)!;
    expect(a.kind).toBe('question');
    expect(a.tabs).toEqual([{ header: 'Color', answered: false }, { header: 'Sides', answered: false }]);
    expect(a.question).toBe('Which color do you prefer?');
    expect(a.options.map((o) => [o.n, o.label, o.checked])).toEqual([[1, 'Red', null], [2, 'Green', null], [3, 'Blue', null]]);
    expect(a.other).toEqual({ n: 4, label: '', checked: null });
    expect(a.multi).toBe(false);
    expect(a.cursor).toBe(1);
  });
  it('reads a multi-select question: checkboxes, typed free text, cursor on Submit', () => {
    const a = parseAsk(ASK2)!;
    expect(a.multi).toBe(true);
    expect(a.tabs.map((t) => t.answered)).toEqual([true, false]);
    expect(a.options.map((o) => o.checked)).toEqual([false, false, false]);
    expect(a.other).toEqual({ n: 4, label: '', checked: false });
    const b = parseAsk(ASKSUBMIT)!;
    expect(b.options.map((o) => o.checked)).toEqual([true, false, true]);
    expect(b.other).toEqual({ n: 4, label: 'garlic bread', checked: true });
    expect(b.cursor).toBe('submit');
  });
  it('reads one question without the arrows, and a later tab', () => {
    const a = parseAsk(ASKONE)!;
    expect(a.tabs).toEqual([{ header: 'Pet', answered: false }]);
    expect(a.options.map((o) => o.label)).toEqual(['Cat', 'Dog', 'Fish']);
    const b = parseAsk(ASKTWOQ2)!;
    expect(b.question).toBe('Which size do you want?');
    expect(b.options.map((o) => o.label)).toEqual(['Small', 'Large']);
    expect(b.other?.n).toBe(3);
    expect(parseAsk(ASKMULTIONE)!.tabs).toEqual([{ header: 'Toppings', answered: false }]);
  });
  it('reads the review screen', () => {
    const r = parseAsk(ASKREVIEW)!;
    expect(r.kind).toBe('review');
    expect(r.review).toEqual([{ question: 'Which color do you prefer?', answer: 'Green' }, { question: 'Which sides do you want?', answer: 'Fries, Soup, garlic bread' }]);
    expect(parseAsk(ASKMULTIREVIEW)!.review).toEqual([{ question: 'Which toppings do you want?', answer: 'Cheese, Ham' }]);
  });
  it('returns null for an ordinary screen or a permission prompt', () => {
    expect(parseAsk('❯ \n──────────\n  ⏸ manual mode on')).toBeNull();
    expect(parseAsk(' Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n')).toBeNull();
  });
  it('ignores a picker that has scrolled far up (an old, answered one)', () => {
    expect(parseAsk(ASK1 + 'more\n'.repeat(10))).toBeNull();
  });
  it('the permission-prompt parser does NOT see a question (only "Chat about this" is below the rule), but sees the review', () => {
    expect(parsePrompt(ASK1).choices).toEqual([]);
    expect(parsePrompt(ASKREVIEW).choices.map((c) => c.label)).toEqual(['Submit answers', 'Cancel']);
  });
});

describe('askMatches', () => {
  it('matches the question Claude asked, and nothing else', () => {
    expect(askMatches(parseAsk(ASK1), COLOR)).toBe(true);
    expect(askMatches(parseAsk(ASK2), SIDES)).toBe(true);
    expect(askMatches(parseAsk(ASK1), SIDES)).toBe(false);
    expect(askMatches(parseAsk(ASK1), { ...COLOR, multiSelect: true })).toBe(false);
    expect(askMatches(parseAsk(ASK1), { ...COLOR, options: opts('Red', 'Blue', 'Green') })).toBe(false);
    expect(askMatches(parseAsk(ASK1), { ...COLOR, options: opts('Red', 'Green') })).toBe(false);
    expect(askMatches(parseAsk(ASKREVIEW), COLOR)).toBe(false);
  });
  it('accepts a wrapped long label (the screen shows its first line)', () => {
    const long = ASK1.replace('❯ 1. Red', '❯ 1. Red, the colour of the big barn that stands by the').replace('     Red\n  2.', '     road\n     Red\n  2.');
    expect(askMatches(parseAsk(long), { ...COLOR, options: opts('Red, the colour of the big barn that stands by the road', 'Green', 'Blue') })).toBe(true);
  });
});

describe('parseAsk: long questions drawn with a gutter', () => {
  it('reads the question without the "│" gutter, joining wrapped lines', () => {
    const a = parseAsk(ASKGUTTER)!;
    expect(a.question).toBe('Build a local offline copy of the menu database (works if the cloud host is down)?');
    expect(askMatches(a, { question: a.question, header: 'Offline sync', options: opts('No, skip it (Recommended)', 'Yes, build it') })).toBe(true);
    expect(a.tabs.map((t) => t.answered)).toEqual([true, true, true, false]);
    expect(parseAsk(ASKGUTTERWRAP)!.question).toBe('This one is a very long plain question meant to wrap across more than one line of the terminal so we can see how the picker draws the wrapped text and whether every line gets the same gutter mark?');
  });
  it('reads the review with a gutter question and a wrapped typed answer', () => {
    expect(parseAsk(ASKGUTTERREVIEW)!.review).toEqual([
      { question: 'Alert you when a cook changes the shared menu files?', answer: 'Yes but only for edits to MENU.md and PRICES.md, not for the daily specials notes, and send it as one email per day with the diff attached so I can read it later' },
      { question: 'Build a local offline copy of the menu database (works if the cloud host is down)?', answer: 'No, skip it (Recommended)' },
    ]);
  });
});

describe('parseAsk: a question with sketches (previews)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const SCREEN = fs.readFileSync(path.join(import.meta.dirname, '../../../../server/test/fixtures/ask-preview-screen.txt'), 'utf8');
  it('reads its options without the sketch, and no own-words row (the same as the server)', () => {
    const a = parseAsk(SCREEN)!;
    expect(a.options.map((o) => o.label)).toEqual(['Left', 'Right']);
    expect(a.other).toBeNull();
    expect(askMatches(a, { question: 'Which layout?', options: [{ label: 'Left' }, { label: 'Right' }] } as AskQuestion)).toBe(true);
  });
});

