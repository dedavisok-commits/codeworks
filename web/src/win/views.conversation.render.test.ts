import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { FluentProvider, webLightTheme, type Theme } from '@fluentui/react-components';
import type { SessionView } from '../lib/types';
import { darkTheme, lightTheme } from './theme';
import { NOT_OWNER } from './views/styles';

// The Conversation window's folded steps, message times and new-message pill: the window
// itself, then its rules on their own (the pure helpers in views.tsx).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.conversation.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

let handler: (path: string) => unknown = () => ({});
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => handler(p)) };
});
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const { ConversationView, foldSteps, foldLabel, isStepsOnly, msgTime, timeRange, countShown, countSince, newPillText, placeInTranscript } = await import('./views');
const { interleaveNotes } = await import('./parts/askClaude');
type ConvMsg = import('./views').ConvMsg;
type AskNote = import('./parts/askClaude').AskNote;
const { useApp } = await import('../store/app');

const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const fluent = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ConversationView, { session })));
// Today at the given time, in the browser's own time zone.
const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
type M = { role: 'user' | 'assistant'; text: string; ts: number; tools: Array<{ name: string; summary: string }> };
const user = (text: string, ts: number): M => ({ role: 'user', text, ts, tools: [] });
const said = (text: string, ts: number, ...tools: string[]): M => ({ role: 'assistant', text, ts, tools: tools.map((t) => ({ name: 'Bash', summary: t })) });
let messages: M[] = [];
let eventId = 0;
/** The server's /api/history/:id: only the newest `cap` messages (2000 there), and how many there are in all. */
const capped = (cap: number) => (p: string) => (p.startsWith('/api/history/') ? { messages: messages.slice(-cap), total: messages.length } : {});
/** New messages arrive the way they do live: the transcript changes and an event for the session comes in. */
const arrive = (more: M[]) => { messages = [...messages, ...more]; act(() => { useApp.setState({ events: [{ id: ++eventId, session_id: 'S1', kind: 'tool', ts: Date.now() }] as never }); }); };

/** jsdom lays nothing out: give the list a height, a content height and a scroll position it keeps. */
function fakeScroll(el: HTMLElement, height = 1000, view = 200) {
  let top = height - view;
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => view });
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, height - view); } });
  return { scrollTo: (v: number) => { top = v; fireEvent.scroll(el); }, top: () => top };
}

beforeEach(() => {
  messages = [];
  handler = (p) => (p.startsWith('/api/history/') ? { messages } : {});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], sessions: [], events: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Conversation window: a short window, and what it keeps', { timeout: 20_000 }, () => {
  /** A height for the window, told to whoever measures it. */
  const sized = (height: number) => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
  };
  afterEach(() => vi.restoreAllMocks());
  const ASK = { id: 'toolu_1', questions: [{ question: 'Pick one?', options: [{ label: 'A' }, { label: 'B' }] }], source: 'log' };
  const asking = (p: string) => (p.endsWith('/open-ask') ? { ask: ASK, picker: true } : p.endsWith('/screen') ? { text: ['☐ X', '', 'Pick one?', '', '❯ 1. A', '  2. B', '  3. Type something.', '─'.repeat(40), '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n') } : p.startsWith('/api/history/') ? { messages } : {});

  it('tall: the meters and all the tools show', async () => {
    sized(900);
    fluent();
    expect(await screen.findByText('Current task')).toBeTruthy();
    expect(screen.queryByTestId('composer-tools-toggle')).toBeNull();
  });

  it('short: the meters go and the tools fold', async () => {
    sized(400);
    fluent();
    await screen.findByTestId('composer-tools-toggle');
    expect(screen.queryByText('Current task')).toBeNull();
  });

  it('a question counts as more room needed, by the window\'s own height', async () => {
    sized(600);
    handler = asking;
    fluent();
    await screen.findByTestId('question-card');
    await screen.findByTestId('composer-tools-toggle');
    expect(screen.queryByTestId('show-message-box')).toBeNull();
  });

  it('very short with a question: the message box steps aside until asked for, and never from under his fingers', async () => {
    sized(300);
    handler = asking;
    fluent();
    const show = await screen.findByTestId('show-message-box');
    fireEvent.click(show);
    expect(screen.queryByTestId('show-message-box')).toBeNull();
    expect((screen.getByTestId('composer-send-row').parentElement!.parentElement!.parentElement as HTMLElement).style.display).toBe('contents');
  });

  it('a failed step stays seen in a fold, and a message with a question never folds', async () => {
    messages = [
      user('Go', today(13, 30)),
      { role: 'assistant', text: '', ts: today(13, 31), tools: [{ name: 'Bash', summary: 'Running: a', failed: true } as never] },
      said('', today(13, 32), 'Reading b.ts'),
      { role: 'assistant', text: '', ts: today(13, 33), tools: [{ name: 'AskUserQuestion', summary: 'Using AskUserQuestion' }], asks: [{ question: 'Which?', answer: 'This' }] } as never,
    ];
    fluent();
    expect((await screen.findByTestId('step-fold-label')).textContent).toBe('2 steps (1 failed): Running: a, Reading b.ts');
    expect(screen.getByTestId('ask-answer').textContent).toBe('You answered: This');
  });

  it('notices sit in the list and don\'t count as new messages', async () => {
    messages = [user('Go', today(13, 30)), { role: 'notice', text: '', ts: today(13, 31), tools: [], notice: { kind: 'compact', title: 'Claude compacted the conversation here' } } as never];
    fluent();
    expect((await screen.findByTestId('notice-row')).textContent).toContain('compacted');
    expect(countShown(messages as never)).toEqual({ messages: 1, steps: 0 });
  });

  it('asks for the notices, which only this window shows', async () => {
    const asked: string[] = [];
    handler = (p) => { asked.push(p); return p.startsWith('/api/history/') ? { messages } : {}; };
    fluent();
    await waitFor(() => expect(asked).toContain('/api/history/S1?notices=1'));
  });
});

describe.skipIf(!reactDevBuild)('Conversation window: blue is what the owner sent, green what he didn\'t', { timeout: 20_000 }, () => {
  it('a message the server marks notOwner is green, every other one stays as it was', async () => {
    messages = [user('Run the made-up tests', today(13, 30)), { ...user('<agent-message from="tester">\nAll passed.\n</agent-message>', today(13, 31)), notOwner: true } as never];
    fluent();
    const rows = await screen.findAllByTestId('user-message');
    expect(rows.map((r) => r.dataset.from)).toEqual(['owner', 'other']);
    const [mine, other] = rows.map((r) => r.textContent!);
    expect(mine).toContain('Run the made-up tests');
    expect(other).toContain('All passed.');
    // Same parts in both, and the same counting: only the colours differ.
    expect(rows.map((r) => r.querySelectorAll('[title="Copy what you wrote"]').length)).toEqual([1, 1]);
    expect(rows.map((r) => r.querySelectorAll('[data-testid="msg-time"]').length)).toEqual([1, 1]);
    expect(countShown(messages as never)).toEqual({ messages: 2, steps: 0 });
    const colour = (r: HTMLElement) => (r.querySelector('[data-testid="msg-time"]') as HTMLElement).style.color;
    expect(colour(rows[0])).toBe('rgb(191, 219, 254)');
    expect(colour(rows[1])).toContain('--colorNeutralForegroundOnBrand');
    // The colours each part really gets: the bubble from its class, the avatar and Copy from their own style.
    const [blue, green] = rows.map((r) => r.children[1] as HTMLElement);
    // jsdom doesn't work out a background that is a theme variable, so read the one rule of each bubble that sets it.
    const set = (el: HTMLElement, prop: string) => [...document.styleSheets].flatMap((sh) => [...sh.cssRules]).filter((r): r is CSSStyleRule => r instanceof CSSStyleRule)
      .filter((r) => /^\.[\w-]+$/.test(r.selectorText) && el.classList.contains(r.selectorText.slice(1)) && r.style.getPropertyValue(prop)).map((r) => r.style.getPropertyValue(prop));
    expect(set(blue, 'background').map((v) => v.replace('#2563eb', 'rgb(37, 99, 235)'))).toEqual(['rgb(37, 99, 235)']);
    expect(set(green, 'background')).toEqual(['var(--colorPaletteGreenBackground3)']);
    expect(set(green, 'color')).toEqual(['var(--colorNeutralForegroundOnBrand)']);
    expect((rows[1].children[0] as HTMLElement).getAttribute('style')).toContain('--colorPaletteGreenBackground2');
    const copy = green.querySelector('[data-testid="copy-button"]') as HTMLElement;
    expect(copy.getAttribute('style')).toContain('--colorNeutralForegroundOnBrand');
    expect(copy.getAttribute('style')).toContain('transparent');
  });
});

describe('Conversation window: the green', () => {
  const val = (theme: Theme, token: string) => (theme as unknown as Record<string, string>)[/^var\(--(.+)\)$/.exec(token)![1]];
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lum = (hex: string) => {
    const [r, g, b] = rgb(hex).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [name, theme] of [['light', lightTheme], ['dark', darkTheme]] as const) {
    it(`${name}: is green, with every colour on it at 4.5:1 or more`, () => {
      const [r, g, b] = rgb(val(theme, NOT_OWNER.background));
      expect(g).toBeGreaterThan(2 * Math.max(r, b));
      expect(contrast(val(theme, NOT_OWNER.text), val(theme, NOT_OWNER.background))).toBeGreaterThanOrEqual(4.5);
      expect(NOT_OWNER.button.color).toBe(NOT_OWNER.text);
      expect(contrast(val(theme, NOT_OWNER.avatar.color), val(theme, NOT_OWNER.avatar.background))).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe.skipIf(!reactDevBuild)('Conversation window: folded steps', { timeout: 20_000 }, () => {
  it('a run of steps with no words shows as one row that opens and folds on a click', async () => {
    messages = [
      user('Make the files', today(13, 30)),
      said('', today(13, 31), 'Writing one.txt'),
      said('', today(13, 32), 'Running: Sleep 2 seconds', 'Reading a.ts'),
      said('', today(13, 33), 'Reading b.ts'),
      said('All done.', today(13, 34)),
    ];
    fluent();
    const fold = await screen.findByTestId('step-fold');
    expect(screen.getAllByTestId('step-fold')).toHaveLength(1);
    expect(screen.getByTestId('step-fold-label').textContent).toBe('4 steps: Writing one.txt, Running: Sleep 2 seconds, …');
    expect(screen.getByTestId('step-fold-time').textContent).toBe('1:31 PM to 1:33 PM');
    // Folded: the steps' own chips aren't shown, the words around them are.
    expect(screen.queryByText('Reading b.ts')).toBeNull();
    expect(screen.getByText('Make the files')).toBeTruthy();
    expect(screen.getByText('All done.')).toBeTruthy();
    const toggle = screen.getByTestId('step-fold-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(fold.querySelector('[data-testid="step-fold-body"]')).toBeTruthy();
    expect(screen.getByText('Reading b.ts')).toBeTruthy();
    expect(screen.getByText('Writing one.txt')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByText('Reading b.ts')).toBeNull();
  });

  it('a run that grows while open stays open, and a single step-only reply is never folded', async () => {
    messages = [user('go', today(9, 0)), said('', today(9, 1), 'A step'), said('', today(9, 2), 'B step')];
    fluent();
    fireEvent.click(await screen.findByTestId('step-fold-toggle'));
    arrive([said('', today(9, 3), 'C step')]);
    await waitFor(() => expect(screen.getByText('C step')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('step-fold-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('step-fold-label').textContent).toBe('3 steps: A step, B step, …');
    cleanup();
    messages = [user('go', today(9, 0)), said('', today(9, 1), 'Only step'), said('Done', today(9, 2))];
    fluent();
    expect(await screen.findByText('Only step')).toBeTruthy();
    expect(screen.queryByTestId('step-fold')).toBeNull();
  });

  it('on a long session, where the server sends only the newest messages, an opened run stays open as new ones push old ones out', async () => {
    handler = capped(5);
    messages = [user('go', today(9, 0)), said('Looking', today(9, 1)), said('', today(9, 2), 'A step'), said('', today(9, 3), 'B step'), said('Done', today(9, 4))];
    fluent();
    fireEvent.click(await screen.findByTestId('step-fold-toggle'));
    expect(screen.getByText('B step')).toBeTruthy();
    arrive([user('next', today(9, 5))]); // 'go' drops off the top: every message moves up one in the list
    await waitFor(() => expect(screen.getByText('next')).toBeTruthy(), { timeout: 5000 });
    expect(screen.queryByText('go')).toBeNull();
    expect(screen.getByTestId('step-fold-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('B step')).toBeTruthy();
    arrive([said('More', today(9, 6))]);
    await waitFor(() => expect(screen.getByText('More')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('step-fold-toggle').getAttribute('aria-expanded')).toBe('true');
  });
});

describe.skipIf(!reactDevBuild)('Conversation window: times', { timeout: 20_000 }, () => {
  it('your messages and Claude\'s replies show a small time', async () => {
    messages = [user('Hello', today(13, 31)), said('Hi there', today(13, 32)), said('', today(13, 33), 'One step')];
    fluent();
    await screen.findByText('Hi there');
    expect(screen.getAllByTestId('msg-time').map((t) => t.textContent)).toEqual(['1:31 PM', '1:32 PM', '1:33 PM']);
  });
  it('a message with no time in the transcript shows none', async () => {
    messages = [user('Hello', 0)];
    fluent();
    await screen.findByText('Hello');
    expect(screen.queryByTestId('msg-time')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Conversation window: new-message pill', { timeout: 20_000 }, () => {
  it('scrolled up, new messages show a pill; clicking it jumps to the latest and the pill goes', async () => {
    messages = [user('One', today(10, 0)), said('Two', today(10, 1))];
    fluent();
    await screen.findByText('Two');
    const list = screen.getByTestId('conversation-list');
    const sc = fakeScroll(list);
    sc.scrollTo(100); // The owner scrolls up to read
    expect(screen.queryByTestId('new-messages-pill')).toBeNull(); // nothing new yet
    arrive([said('Three', today(10, 2)), user('Four', today(10, 3)), said('', today(10, 4), 'S1', 'S2'), said('Five', today(10, 5))]);
    const pill = await screen.findByTestId('new-messages-pill', {}, { timeout: 5000 });
    expect(pill.textContent).toBe('3 new messages and 2 steps, jump to latest');
    expect(sc.top()).toBe(100); // the list stayed where he was reading
    fireEvent.click(pill);
    expect(sc.top()).toBe(800);
    expect(screen.queryByTestId('new-messages-pill')).toBeNull();
  });

  it('scrolling back down to the end takes the pill away', async () => {
    messages = [user('One', today(10, 0))];
    fluent();
    await screen.findByText('One');
    const sc = fakeScroll(screen.getByTestId('conversation-list'));
    sc.scrollTo(0);
    arrive([said('Two', today(10, 1))]);
    expect((await screen.findByTestId('new-messages-pill', {}, { timeout: 5000 })).textContent).toBe('1 new message, jump to latest');
    sc.scrollTo(800);
    expect(screen.queryByTestId('new-messages-pill')).toBeNull();
  });

  it('on a long session, where the server sends only the newest messages, the pill still counts what came in', async () => {
    handler = capped(4);
    messages = [user('One', today(10, 0)), said('Two', today(10, 1)), user('Three', today(10, 2)), said('Four', today(10, 3)), user('Five', today(10, 4))];
    fluent();
    await screen.findByText('Five');
    const sc = fakeScroll(screen.getByTestId('conversation-list'));
    sc.scrollTo(100);
    // The list stays 4 long: each new message pushes the oldest one out.
    arrive([said('Six', today(10, 5)), said('', today(10, 6), 'S1', 'S2')]);
    const pill = await screen.findByTestId('new-messages-pill', {}, { timeout: 5000 });
    expect(pill.textContent).toBe('1 new message and 2 steps, jump to latest');
    arrive([user('Seven', today(10, 7))]);
    await waitFor(() => expect(screen.getByTestId('new-messages-pill').textContent).toBe('2 new messages and 2 steps, jump to latest'), { timeout: 5000 });
  });

  it('at the bottom, new messages show no pill', async () => {
    messages = [user('One', today(10, 0))];
    fluent();
    await screen.findByText('One');
    const sc = fakeScroll(screen.getByTestId('conversation-list'));
    sc.scrollTo(800);
    arrive([said('Two', today(10, 1))]);
    await screen.findByText('Two', {}, { timeout: 5000 });
    expect(screen.queryByTestId('new-messages-pill')).toBeNull();
  });
});

/* ---------------- the rules on their own ---------------- */

// Times in the browser's own time zone, as the window shows them.
const at = (h: number, m: number, dayOffset = 0) => new Date(2026, 9, 15 + dayOffset, h, m).getTime();
const NOW = at(23, 0);
const userMsg = (text: string, ts = at(13, 30)): ConvMsg => ({ role: 'user', text, ts, tools: [] });
const saidMsg = (text: string, ts = at(13, 30), tools: string[] = []): ConvMsg => ({ role: 'assistant', text, ts, tools: tools.map((t) => ({ name: 'Bash', summary: t })) });
const steps = (ts: number, ...tools: string[]): ConvMsg => saidMsg('', ts, tools);

describe('which replies are steps only', () => {
  it('a reply of Claude with tools and no words or files', () => {
    expect(isStepsOnly(steps(1, 'Writing one.txt'))).toBe(true);
    expect(isStepsOnly(saidMsg('Done', 1, ['Writing one.txt']))).toBe(false); // has words
    expect(isStepsOnly({ ...steps(1, 'Sending a file'), files: [{}] })).toBe(false); // sent the owner a file
    expect(isStepsOnly(saidMsg('', 1))).toBe(false); // nothing at all
    expect(isStepsOnly(userMsg('hi'))).toBe(false);
  });
});

describe('folding runs of steps', () => {
  it('folds two or more step-only replies in a row into one row, with the step count and the first and last time', () => {
    const msgs = [userMsg('go'), steps(at(13, 31), 'Writing one.txt'), steps(at(13, 32), 'Running: Sleep 2 seconds', 'Reading a.ts'), steps(at(13, 33), 'Reading b.ts'), saidMsg('All done', at(13, 34))];
    const rows = foldSteps(interleaveNotes(msgs, []));
    expect(rows.map((r) => r.kind)).toEqual(['msg', 'fold', 'msg']);
    const f = rows[1];
    if (f.kind !== 'fold') throw new Error('not folded');
    expect(f.steps).toBe(4);
    expect(f.rows.map((r) => r.i)).toEqual([1, 2, 3]);
    expect([f.from, f.to]).toEqual([at(13, 31), at(13, 33)]);
    expect(f.key).toBe('fold-1');
    expect(foldLabel(f)).toBe('4 steps: Writing one.txt, Running: Sleep 2 seconds, …');
  });

  it('a single step-only reply stays as it is, and a reply with words is never folded', () => {
    const msgs = [steps(1, 'A', 'B'), saidMsg('Here', 2, ['C']), steps(3, 'D')];
    expect(foldSteps(interleaveNotes(msgs, [])).map((r) => r.kind)).toEqual(['msg', 'msg', 'msg']);
  });

  it('an Ask AI note between steps splits the run (the note keeps its place in time)', () => {
    const msgs = [steps(10, 'A'), steps(20, 'B'), steps(30, 'C')];
    const note: AskNote = { key: 'q1:1', ts: 25, qid: 'q1', question: 'Why?', helper: false };
    expect(foldSteps(interleaveNotes(msgs, [note])).map((r) => r.kind)).toEqual(['fold', 'note', 'msg']);
  });

  it('a run that grows keeps its key, so an opened run stays open', () => {
    const a = [userMsg('go'), steps(1, 'A'), steps(2, 'B')];
    const b = [...a, steps(3, 'C')];
    const keyOf = (m: ConvMsg[]) => foldSteps(interleaveNotes(m, [])).find((r) => r.kind === 'fold')!;
    expect((keyOf(a) as { key: string }).key).toBe((keyOf(b) as { key: string }).key);
  });

  it('the label names two steps; with exactly two there is no …', () => {
    expect(foldLabel({ steps: 2, names: ['Writing one.txt', 'Reading two.txt'] })).toBe('2 steps: Writing one.txt, Reading two.txt');
  });
});

describe('times', () => {
  it('a message shows its time today, and the day on another day; nothing without a time', () => {
    expect(msgTime(at(13, 31), NOW)).toBe('1:31 PM');
    expect(msgTime(at(9, 5, -1), NOW)).toBe('Oct 14, 9:05 AM');
    expect(msgTime(0, NOW)).toBe('');
  });
  it('a run shows from and to, once when they fall in the same minute, the day once on one day and both days across midnight', () => {
    expect(timeRange(at(13, 31), at(13, 33), NOW)).toBe('1:31 PM to 1:33 PM');
    expect(timeRange(at(13, 31), at(13, 31), NOW)).toBe('1:31 PM');
    expect(timeRange(at(13, 31, -1), at(13, 40, -1), NOW)).toBe('Oct 14, 1:31 PM to 1:40 PM');
    expect(timeRange(at(23, 58, -1), at(0, 2), NOW)).toBe('Oct 14, 11:58 PM to Oct 15, 12:02 AM');
    expect(timeRange(at(23, 58, -2), at(0, 2, -1), NOW)).toBe('Oct 13, 11:58 PM to Oct 14, 12:02 AM');
    expect(timeRange(0, at(13, 33), NOW)).toBe('1:33 PM');
  });
});

describe('places in the whole transcript', () => {
  it('a capped list starts at total minus what was sent; without a total it is the whole transcript', () => {
    expect(placeInTranscript([userMsg('a'), userMsg('b')], 2002).map((m) => m.n)).toEqual([2000, 2001]);
    expect(placeInTranscript([userMsg('a'), userMsg('b')]).map((m) => m.n)).toEqual([0, 1]);
    expect(placeInTranscript([userMsg('a'), userMsg('b')], 2).map((m) => m.n)).toEqual([0, 1]);
  });
  it('a fold is keyed by its first message\'s place, so it keeps its key when the list slides', () => {
    const all = [userMsg('go'), saidMsg('ok'), steps(1, 'A'), steps(2, 'B'), saidMsg('done')];
    const keyOf = (sent: ConvMsg[], total: number) => (foldSteps(interleaveNotes(placeInTranscript(sent, total), [])).find((r) => r.kind === 'fold') as { key: string }).key;
    expect(keyOf(all, 5)).toBe('fold-2');
    expect(keyOf(all.slice(1), 5)).toBe('fold-2');
    expect(keyOf([...all.slice(2), userMsg('next')], 6)).toBe('fold-2');
  });
  it('counts what came in from a place on', () => {
    const sent = placeInTranscript([userMsg('a'), saidMsg('b'), steps(1, 'A', 'B'), userMsg('c')], 2004);
    expect(countSince(sent, 2002)).toEqual({ messages: 1, steps: 2 });
    expect(countSince(sent, 2004)).toEqual({ messages: 0, steps: 0 });
    expect(countSince(sent, 0)).toEqual({ messages: 3, steps: 2 });
  });
});

describe('the new-message pill', () => {
  it('counts messages and steps that came without words', () => {
    expect(countShown([userMsg('go'), saidMsg('ok'), steps(1, 'A', 'B'), saidMsg('done', 2, ['C'])])).toEqual({ messages: 3, steps: 2 });
  });
  it('says how many came in since the owner scrolled up', () => {
    const seen = { messages: 4, steps: 10 };
    expect(newPillText({ messages: 7, steps: 10 }, seen)).toBe('3 new messages, jump to latest');
    expect(newPillText({ messages: 5, steps: 10 }, seen)).toBe('1 new message, jump to latest');
    expect(newPillText({ messages: 4, steps: 15 }, seen)).toBe('5 new steps, jump to latest');
    expect(newPillText({ messages: 4, steps: 11 }, seen)).toBe('1 new step, jump to latest');
    expect(newPillText({ messages: 6, steps: 12 }, seen)).toBe('2 new messages and 2 steps, jump to latest');
    expect(newPillText(seen, seen)).toBeNull();
    expect(newPillText({ messages: 1, steps: 0 }, seen)).toBeNull(); // the list got shorter (/clear)
  });
});

describe.skipIf(!reactDevBuild)('Conversation window: the catch-up card', { timeout: 20_000 }, () => {
  it('shows above the messages once the owner comes back to the tab after a while away, and not before', async () => {
    const { useCatchState, reloadCatchUp } = await import('./parts/catchUp');
    const catchUp = { since: 0, until: 1, steps: [], files: [{ path: 'a.ts', edits: 1, at: 1 }], fileCount: 1, commits: [], helpers: [], answers: [], errors: [] };
    handler = (p) => (p.startsWith('/api/sessions/S1/catchup?') ? { now: Date.now(), catchUp } : p.startsWith('/api/history/') ? { messages } : {});
    reloadCatchUp();
    fluent();
    await screen.findByTestId('conversation-list');
    expect(screen.queryByTestId('catchup-card')).toBeNull();
    act(() => useCatchState.setState({ looked: { S1: today(16, 35) }, cards: { S1: { from: today(14, 10), back: today(16, 35) } } }, true));
    const c = await screen.findByTestId('catchup-card');
    // Above the list of messages, below the meters.
    expect(c.compareDocumentPosition(screen.getByTestId('conversation-list')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => useCatchState.setState({ looked: {}, cards: {} }, true));
    reloadCatchUp();
  });
});

// Handoff in one flow: the Conversation window shows "Handoff written · Start the new session" above its message box.
describe.skipIf(!reactDevBuild)('Conversation window: handoff written', { timeout: 20_000 }, () => {
  it('shows the handoff line above the message box once the file is written, and nothing before Handoff', async () => {
    const { unmount } = fluent();
    await screen.findByText(/No messages yet/);
    expect(screen.queryByTestId('handoff-banner')).toBeNull();
    unmount();
    const written = { ...session, handoff: { file: '/srv/www/test/.codeworks/handoff-2026-10-13-0912.md', askedAt: Date.now() - 60_000, writtenAt: Date.now() } } as SessionView;
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ConversationView, { session: written })));
    const banner = await screen.findByTestId('handoff-banner');
    expect(banner.textContent).toContain('Handoff written');
    // Between the conversation and the message box.
    expect(banner.compareDocumentPosition(screen.getByTestId('conversation-list')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(banner.compareDocumentPosition(screen.getByTestId('composer-handoff')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
