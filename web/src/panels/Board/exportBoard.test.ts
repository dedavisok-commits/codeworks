import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import BoardBrowser, { type BoardBrowserProps } from './BoardBrowser';
import {
  BOARD_NAME_RE, BoardLoader, Lru, NO_SEARCH, darkModeColor, describeKinds, findTerms, fitBox, fitExportScale, foldText,
  formatBytes, highlight, liveElements, matchBoard, mergeRanges, nextCopyName, parseQuery, safeFileName, sceneBackground,
  sceneTexts, sortBoards, stampOf, summarizeScene, timeAgo, toBoardName,
  type BoardRow, type SceneSummary, type SearchText, type TextRange,
} from './exportBoard';

const el = (type: string, extra: Record<string, unknown> = {}) => ({ id: `${type}-${Math.random()}`, type, isDeleted: false, ...extra });
const scene = (...elements: unknown[]) => ({ type: 'excalidraw', version: 2, elements });
const texts = (...items: Array<[SearchText['kind'], string]>): SearchText[] => items.map(([kind, text]) => ({ kind, text, folded: foldText(text).s }));
const cut = (text: string, ranges: TextRange[]) => ranges.map(([a, b]) => text.slice(a, b));

describe('scene reading', () => {
  it('liveElements skips deleted elements and junk', () => {
    const s = scene(el('rectangle'), el('ellipse', { isDeleted: true }), null, 'x', 42, el('text', { text: 'a' }));
    expect(liveElements(s).map((e) => e.type)).toEqual(['rectangle', 'text']);
    expect(liveElements(null)).toEqual([]);
    expect(liveElements({ elements: 'nope' as unknown as unknown[] })).toEqual([]);
  });

  it('sceneTexts finds free text, bound labels, frame names and links', () => {
    const s = scene(
      el('text', { text: 'Wrapped\nline', originalText: 'Wrapped line', containerId: null }),
      el('text', { text: 'Save', originalText: 'Save', containerId: 'rect-1' }),
      el('text', { text: 'old', originalText: '' }), // older files: only text
      el('text', { text: '   ' }),
      el('text', { text: 'gone', isDeleted: true }),
      el('frame', { name: 'Checkout page' }),
      el('magicframe', { name: '' }),
      el('rectangle', { link: 'https://example.com/spec' }),
    );
    expect(sceneTexts(s)).toEqual([
      { kind: 'text', text: 'Wrapped line' },
      { kind: 'label', text: 'Save' },
      { kind: 'text', text: 'old' },
      { kind: 'frame', text: 'Checkout page' },
      { kind: 'link', text: 'https://example.com/spec' },
    ]);
  });

  it('summarizeScene counts kinds, folds texts and reads the background', () => {
    const s = { ...scene(el('rectangle'), el('diamond'), el('arrow'), el('text', { text: 'Café' }), el('image'), el('frame'), el('weird'), el('line', { isDeleted: true })), appState: { viewBackgroundColor: '#fffce8' } };
    const sum = summarizeScene(s);
    expect(sum.elements).toBe(7);
    expect(sum.kinds).toEqual({ shape: 2, arrow: 1, text: 1, image: 1, frame: 1, other: 1 });
    expect(sum.texts).toEqual([{ kind: 'text', text: 'Café', folded: 'cafe' }]);
    expect(sum.background).toBe('#fffce8');
    expect(summarizeScene(scene()).elements).toBe(0);
    expect(sceneBackground({})).toBe('#ffffff');
    expect(sceneBackground({ appState: { viewBackgroundColor: '  ' } })).toBe('#ffffff');
  });

  it('describeKinds reads naturally', () => {
    expect(describeKinds({ shape: 3, arrow: 1, text: 2 })).toBe('3 shapes, 1 arrow, 2 texts');
    expect(describeKinds({ other: 1, image: 2 })).toBe('2 images, 1 other element');
    expect(describeKinds({})).toBe('');
  });
});

describe('foldText', () => {
  it('drops accents and case, folds compatibility forms, collapses whitespace', () => {
    expect(foldText('Café  Ünïcode').s).toBe('cafe unicode');
    expect(foldText('ﬁle ＡＢＣ').s).toBe('file abc');
    expect(foldText('a\n\t b').s).toBe('a b');
    expect(foldText('').s).toBe('');
  });

  it('maps every folded unit back to its source character', () => {
    const t = 'Ré\n\nsumé ﬁ';
    const f = foldText(t);
    expect(f.s).toBe('re sume fi');
    expect(f.start).toHaveLength(f.s.length);
    expect(f.end).toHaveLength(f.s.length);
    // the folded 'e' of 'Ré' comes from 'é' at index 1
    expect([f.start[1], f.end[1]]).toEqual([1, 2]);
    // the one space stands for both line breaks
    expect([f.start[2], f.end[2]]).toEqual([2, 4]);
    // both letters of 'fi' come from the single ligature character
    expect(t.slice(f.start[8], f.end[9])).toBe('ﬁ');
  });

  it('handles combining marks and astral characters', () => {
    const t = 'été 🎨 ok'; // decomposed é, composed é, an emoji (2 UTF-16 units)
    const f = foldText(t);
    expect(f.s).toBe('ete 🎨 ok');
    const at = f.s.indexOf('ok');
    expect(t.slice(f.start[at], f.end[at + 1])).toBe('ok');
  });
});

describe('parseQuery', () => {
  it('splits words, keeps quoted phrases, folds, dedupes', () => {
    expect(parseQuery('  Login  "Sign Up" page login ')).toEqual(['login', 'sign up', 'page']);
    expect(parseQuery('“smart quotes” café')).toEqual(['smart quotes', 'cafe']);
    expect(parseQuery('"unclosed phrase')).toEqual(['unclosed phrase']);
    expect(parseQuery('a"b')).toEqual(['a"b']);
    expect(parseQuery('   ')).toEqual([]);
    expect(parseQuery('""')).toEqual([]);
  });
});

describe('ranges', () => {
  it('mergeRanges sorts and joins overlapping or touching ranges', () => {
    expect(mergeRanges([[5, 8], [0, 2], [1, 3], [8, 9], [12, 14]])).toEqual([[0, 3], [5, 9], [12, 14]]);
    expect(mergeRanges([])).toEqual([]);
  });

  it('findTerms returns original-string ranges for folded matches', () => {
    const t = 'Café menu — CAFÉ prices';
    const r = findTerms(t, ['cafe', 'price', 'nope']);
    expect(r.found).toEqual([true, true, false]);
    expect(cut(t, r.ranges)).toEqual(['Café', 'CAFÉ', 'price']);
  });

  it('findTerms merges overlapping hits of different terms', () => {
    const t = 'checkout';
    expect(cut(t, findTerms(t, ['check', 'heck', 'out']).ranges)).toEqual(['checkout']);
  });

  it('findTerms matches phrases across line breaks', () => {
    const t = 'Sign\nup now';
    expect(cut(t, findTerms(t, ['sign up']).ranges)).toEqual(['Sign\nup']);
  });
});

describe('matchBoard', () => {
  const board = texts(['text', 'Login screen'], ['label', 'Forgot password?'], ['label', 'error'], ['frame', 'Auth flow'], ['link', 'https://x.test/login']);

  it('matches everything when there are no terms', () => {
    expect(matchBoard('anything', board, [])).toBe(NO_SEARCH);
  });

  it('requires every term somewhere in the name or the texts', () => {
    expect(matchBoard('auth', board, parseQuery('login error'))).not.toBeNull(); // spread over two texts
    expect(matchBoard('auth', board, parseQuery('login missing'))).toBeNull();
    expect(matchBoard('payments', [], parseQuery('pay'))).not.toBeNull(); // name only
    expect(matchBoard('payments', [], parseQuery('pay refunds'))).toBeNull();
  });

  it('highlights the name and returns the best texts first', () => {
    const m = matchBoard('Login redesign', board, parseQuery('login'))!;
    expect(cut('Login redesign', m.nameRanges)).toEqual(['Login']);
    expect(m.hitCount).toBe(2);
    expect(m.hits.map((h) => h.kind)).toEqual(['text', 'link']); // text outranks a link
    expect(cut(m.hits[0].text, m.hits[0].ranges)).toEqual(['Login']);
  });

  it('ranks texts holding more of the terms first and honours the limit', () => {
    const t = texts(['label', 'password'], ['text', 'reset password link'], ['label', 'reset']);
    const m = matchBoard('x', t, parseQuery('reset password'), 1)!;
    expect(m.hits).toHaveLength(1);
    expect(m.hits[0].text).toBe('reset password link');
    expect(m.hitCount).toBe(3);
  });

  it('counts the same text on several shapes once', () => {
    const t = texts(['label', 'orders'], ['label', 'orders'], ['label', 'order_items'], ['text', 'orders']);
    const m = matchBoard('erd', t, parseQuery('order'))!;
    expect(m.hits.map((h) => `${h.kind}:${h.text}`)).toEqual(['text:orders', 'label:order_items']);
    expect(m.hitCount).toBe(2);
  });

  it('scores name matches above text matches, exact and word-start names highest', () => {
    const terms = parseQuery('flow');
    const exact = matchBoard('flow', [], terms)!.score;
    const start = matchBoard('flow chart', [], terms)!.score;
    const inside = matchBoard('dataflow', [], terms)!.score;
    const textOnly = matchBoard('board', texts(['text', 'flow']), terms)!.score;
    expect(exact).toBeGreaterThan(start);
    expect(start).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(textOnly);
    expect(textOnly).toBeGreaterThan(0);
  });
});

describe('highlight', () => {
  it('splits into plain and highlighted segments', () => {
    const t = 'Reset your password now';
    expect(highlight(t, findTerms(t, ['password']).ranges)).toEqual([
      { text: 'Reset your ', hit: false }, { text: 'password', hit: true }, { text: ' now', hit: false },
    ]);
    expect(highlight('plain', [])).toEqual([{ text: 'plain', hit: false }]);
    expect(highlight('', [])).toEqual([]);
  });

  it('collapses whitespace and line breaks', () => {
    expect(highlight('a\n\n  b', [])).toEqual([{ text: 'a b', hit: false }]);
  });

  it('keeps an excerpt around the first hit with ellipses', () => {
    const t = `${'lorem ipsum dolor sit amet '.repeat(6)}the checkout button is here ${'and more words follow '.repeat(6)}`;
    const segs = highlight(t, findTerms(t, ['checkout']).ranges, 60);
    const joined = segs.map((s) => s.text).join('');
    expect(joined.startsWith('…')).toBe(true);
    expect(joined.endsWith('…')).toBe(true);
    expect(joined.length).toBeLessThanOrEqual(64);
    expect(segs.filter((s) => s.hit).map((s) => s.text)).toEqual(['checkout']);
    expect(joined).toContain('the checkout button');
  });

  it('never cuts a hit in half and starts at the beginning when the hit is early', () => {
    const t = 'checkout ' + 'x'.repeat(200);
    const segs = highlight(t, findTerms(t, ['checkout']).ranges, 20);
    expect(segs[0]).toEqual({ text: 'checkout', hit: true });
    const long = 'aaa ' + 'b'.repeat(50) + ' tail';
    const segs2 = highlight(long, [[4, 54]], 20);
    expect(segs2.find((s) => s.hit)?.text).toBe('b'.repeat(50));
  });

  it('does not split surrogate pairs at the cut', () => {
    const t = '🎨'.repeat(40) + ' target ' + '🎨'.repeat(40);
    const segs = highlight(t, findTerms(t, ['target']).ranges, 30);
    const joined = segs.map((s) => s.text).join('');
    expect(joined).toContain('target');
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(joined)).toBe(false);
  });
});

describe('board names', () => {
  it('toBoardName turns any text into a valid name', () => {
    expect(toBoardName('My board: v2!')).toBe('My board- v2');
    expect(toBoardName('  Ünïcode  café ')).toBe('Unicode cafe');
    expect(toBoardName('日本語')).toBe('board');
    expect(toBoardName('---x')).toBe('x');
    expect(toBoardName('a'.repeat(80))).toHaveLength(61);
    for (const s of ['My board: v2!', '  x  ', '_lead', 'a'.repeat(80), '😀 smile']) expect(BOARD_NAME_RE.test(toBoardName(s))).toBe(true);
  });

  it('nextCopyName counts up past taken names, case-insensitively', () => {
    expect(nextCopyName('Plan', ['Plan'])).toBe('Plan copy');
    expect(nextCopyName('Plan', ['Plan', 'plan COPY'])).toBe('Plan copy 2');
    expect(nextCopyName('Plan', ['Plan', 'Plan copy', 'Plan copy 2', 'Plan copy 3'])).toBe('Plan copy 4');
    expect(nextCopyName('Plan', new Set(['Plan copy 2']))).toBe('Plan copy');
  });

  it('nextCopyName continues an existing copy series instead of "copy copy"', () => {
    expect(nextCopyName('Plan copy', ['Plan', 'Plan copy'])).toBe('Plan copy 2');
    expect(nextCopyName('Plan copy 2', ['Plan', 'Plan copy', 'Plan copy 2'])).toBe('Plan copy 3');
    expect(nextCopyName('copy', ['copy'])).toBe('copy copy');
  });

  it('nextCopyName keeps long names valid', () => {
    const long = 'x'.repeat(61);
    const taken = [long];
    for (let i = 0; i < 12; i++) {
      const next = nextCopyName(long, taken);
      expect(BOARD_NAME_RE.test(next)).toBe(true);
      expect(next.length).toBeLessThanOrEqual(61);
      expect(taken.map((t) => t.toLowerCase())).not.toContain(next.toLowerCase());
      taken.push(next);
    }
    expect(taken.at(-1)).toMatch(/ copy 12$/);
    expect(nextCopyName('ab' + ' '.repeat(10) + 'c'.repeat(49), [])).toMatch(/^ab c+ copy$/);
  });
});

describe('safeFileName', () => {
  it('adds the extension and an optional variant', () => {
    expect(safeFileName('Checkout flow', 'png')).toBe('Checkout flow.png');
    expect(safeFileName('Checkout flow', '.svg', 'dark')).toBe('Checkout flow (dark).svg');
    expect(safeFileName('Checkout flow')).toBe('Checkout flow');
  });

  it('removes characters Windows and other systems refuse', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j', 'png')).toBe('a-b-c-d-e-f-g-h-i-j.png');
    expect(safeFileName('tab\there\u0000', 'png')).toBe('tab here-.png');
    expect(safeFileName('line\nbreak', 'png')).toBe('line break.png');
    expect(safeFileName('  trailing dots... ', 'png')).toBe('trailing dots.png');
    expect(safeFileName('...', 'png')).toBe('board.png');
    expect(safeFileName('', 'png', 'dark')).toBe('board (dark).png');
  });

  it('avoids reserved device names and keeps names short', () => {
    expect(safeFileName('CON', 'png')).toBe('CON_.png');
    expect(safeFileName('lpt1', 'svg')).toBe('lpt1_.svg');
    expect(safeFileName('console', 'png')).toBe('console.png');
    const long = safeFileName('n'.repeat(300), 'excalidraw', 'dark');
    expect(long).toBe(`${'n'.repeat(113)} (dark).excalidraw`);
    expect(safeFileName('😀'.repeat(100), 'png').endsWith('😀.png')).toBe(true);
    expect(safeFileName('x', 'p/n g')).toBe('x.png');
  });
});

describe('sortBoards', () => {
  const rows: BoardRow[] = [
    { name: 'board 10', mtime: 300, size: 10 },
    { name: 'Board 2', mtime: 100, size: 30 },
    { name: 'alpha', mtime: 200, size: 20 },
    { name: 'zeta', mtime: 200, size: 5 },
  ];
  const counts: Record<string, number> = { 'board 10': 5, alpha: 50, zeta: 7 };
  const names = (by: Parameters<typeof sortBoards>[1]) => sortBoards(rows, by, (n) => counts[n]).map((r) => r.name);

  it('sorts by each key', () => {
    expect(names('recent')).toEqual(['board 10', 'alpha', 'zeta', 'Board 2']);
    expect(names('oldest')).toEqual(['Board 2', 'alpha', 'zeta', 'board 10']);
    expect(names('name')).toEqual(['alpha', 'Board 2', 'board 10', 'zeta']); // natural, case-insensitive
    expect(names('name-desc')).toEqual(['zeta', 'board 10', 'Board 2', 'alpha']);
    expect(names('elements')).toEqual(['alpha', 'zeta', 'board 10', 'Board 2']); // unknown count last
    expect(names('size')).toEqual(['Board 2', 'alpha', 'board 10', 'zeta']);
  });

  it('returns a copy', () => {
    const before = rows.map((r) => r.name);
    sortBoards(rows, 'name');
    expect(rows.map((r) => r.name)).toEqual(before);
  });
});

describe('formatting', () => {
  it('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('2 KB');
    expect(formatBytes(5.25 * 1024 * 1024)).toBe('5.3 MB');
    expect(formatBytes(-1)).toBe('');
  });

  it('timeAgo', () => {
    const now = new Date(2026, 9, 10, 15, 0).getTime(); // Sat Oct 10 2026, 3:00 PM local
    expect(timeAgo(now - 20_000, now)).toBe('just now');
    expect(timeAgo(now + 5_000, now)).toBe('just now');
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(timeAgo(now - 60 * 60_000, now)).toBe('1 hour ago');
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(timeAgo(new Date(2026, 9, 10, 8, 5).getTime(), now, 'en-US')).toBe('today 8:05 AM');
    expect(timeAgo(new Date(2026, 9, 9, 21, 30).getTime(), now, 'en-US')).toBe('yesterday 9:30 PM');
    expect(timeAgo(new Date(2026, 9, 6, 9, 0).getTime(), now, 'en-US')).toBe('Tue 9:00 AM');
    expect(timeAgo(new Date(2026, 8, 3, 9, 0).getTime(), now, 'en-US')).toBe('Sep 3');
    expect(timeAgo(new Date(2025, 8, 3, 9, 0).getTime(), now, 'en-US')).toBe('Sep 3, 2025');
  });

  it('darkModeColor matches Excalidraw dark mode', () => {
    expect(darkModeColor('#ffffff')).toBe('#121212');
    expect(darkModeColor('#FFF')).toBe('#121212');
    expect(darkModeColor('#000000')).toBe('#ededed');
    expect(darkModeColor('transparent')).toBe('#121212');
    expect(darkModeColor('rebeccapurple')).toBe('#121212');
    expect(darkModeColor('#fffce8ff')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('fitExportScale keeps exports inside canvas limits', () => {
    expect(fitExportScale(1000, 800, 2)).toBe(2);
    expect(fitExportScale(20000, 100, 2)).toBeCloseTo(16384 / 20000);
    const s = fitExportScale(9000, 9000, 4);
    expect(9000 * s * 9000 * s).toBeLessThanOrEqual(100_000_000 + 1);
    expect(fitExportScale(0, 10, 2)).toBe(2);
    expect(fitExportScale(100, 100, NaN)).toBe(1);
  });

  it('fitBox fits a scene inside a box without blowing up tiny boards', () => {
    expect(fitBox(1280, 800, 640, 400)).toEqual({ width: 640, height: 400, scale: 0.5 });
    expect(fitBox(2000, 200, 640, 400)).toEqual({ width: 640, height: 64, scale: 0.32 });
    expect(fitBox(100, 50, 640, 400)).toEqual({ width: 200, height: 100, scale: 2 });
    expect(fitBox(0, 50, 640, 400)).toEqual({ width: 1, height: 1, scale: 1 });
  });
});

describe('Lru', () => {
  it('evicts the least recently used entry', () => {
    const l = new Lru<number | null>(2);
    l.set('a', 1); l.set('b', null);
    expect(l.get('a')).toBe(1); // a is now most recent
    l.set('c', 3);
    expect(l.has('b')).toBe(false);
    expect(l.get('b')).toBeUndefined();
    expect(l.get('a')).toBe(1);
    expect(l.size).toBe(2);
    l.set('c', 4);
    expect(l.get('c')).toBe(4);
  });
});

// -------------------------------------------------------------------------------------------------------------------
// BoardLoader with a fake server and renderer

type FakeScene = { elements: unknown[]; v: string };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup(opts: { concurrency?: number; maxAutoElements?: number; manual?: boolean } = {}) {
  const disk = new Map<string, FakeScene>();
  const reads: string[] = [];
  const draws: string[] = [];
  const pending = new Map<string, Array<ReturnType<typeof deferred<{ scene: FakeScene; hash: string }>>>>();
  const failRead = new Set<string>();
  const failDraw = new Set<string>();
  const gate: Record<string, Promise<void> | undefined> = {};
  const changes = vi.fn();
  const io = {
    read: async (name: string) => {
      reads.push(name);
      if (opts.manual) {
        const d = deferred<{ scene: FakeScene; hash: string }>();
        pending.set(name, [...(pending.get(name) ?? []), d]);
        return d.promise;
      }
      await tick();
      if (failRead.has(name)) throw new Error(`cannot read ${name}`);
      const s = disk.get(name);
      if (!s) throw new Error('No such board');
      return { scene: s, hash: `h-${name}-${s.v}` };
    },
    summarize: (s: FakeScene): SceneSummary => ({ elements: s.elements.length, kinds: {}, texts: [], background: '#ffffff' }),
    thumbnail: async (s: FakeScene, variant: string) => {
      draws.push(`${s.v}:${variant}`);
      await tick();
      if (gate[s.v]) await gate[s.v];
      if (failDraw.has(s.v)) throw new Error('draw failed');
      return `data:${s.v}:${variant}`;
    },
  };
  const caches = { content: new Map(), thumbs: new Lru<string | null>(100) };
  const loader = new BoardLoader<FakeScene>(io, caches, changes, { concurrency: opts.concurrency ?? 2, maxAutoElements: opts.maxAutoElements, schedule: (fn) => fn() });
  const put = (name: string, v: string, n = 1) => disk.set(name, { elements: Array.from({ length: n }, () => ({})), v });
  const rowsOf = (...names: string[]): BoardRow[] => names.map((name) => ({ name, mtime: Number(disk.get(name)?.v.replace(/\D/g, '') || 0), size: disk.get(name)?.elements.length ?? 0 }));
  return { loader, caches, disk, reads, draws, pending, failRead, failDraw, gate, changes, put, rowsOf };
}

describe('BoardLoader', () => {
  it('reads only boards on screen, in display order, and draws their previews', async () => {
    const t = setup();
    for (const n of ['a', 'b', 'c', 'd']) t.put(n, `${n}1`);
    t.loader.setRows(t.rowsOf('a', 'b', 'c', 'd'));
    t.loader.setVariant('light');
    t.loader.setOrder(['d', 'c', 'b', 'a']);
    expect(t.reads).toEqual([]); // nothing on screen yet
    expect(t.loader.thumb('a')).toEqual({ state: 'idle' });
    t.loader.setVisible('a', true);
    t.loader.setVisible('c', true);
    await settle();
    expect(t.reads).toEqual(['c', 'a']); // display order d, c, b, a
    expect(t.loader.thumb('c')).toEqual({ state: 'ready', url: 'data:c1:light' });
    expect(t.loader.thumb('b')).toEqual({ state: 'idle' });
    expect(t.loader.content('a')?.hash).toBe('h-a-a1');
    expect(t.loader.pending()).toBe(2);
    expect(t.changes).toHaveBeenCalled();
  });

  it('plans a burst of changes once, in display order, within the concurrency limit', async () => {
    const t = setup({ concurrency: 2, manual: true });
    for (const n of ['a', 'b', 'c']) t.put(n, `${n}1`);
    t.loader.setRows(t.rowsOf('a', 'b', 'c'));
    t.loader.setOrder(['c', 'b', 'a']);
    t.loader.setVisible('a', true); // one IntersectionObserver batch
    t.loader.setVisible('b', true);
    t.loader.setVisible('c', true);
    expect(t.reads).toEqual([]); // planned in a microtask
    await Promise.resolve();
    expect(t.reads).toEqual(['c', 'b']); // display order, two at a time
    expect(t.loader.busy()).toBe(true);
    t.pending.get('c')![0].resolve({ scene: t.disk.get('c')!, hash: 'hc' });
    await settle();
    expect(t.reads).toEqual(['c', 'b', 'a']);
  });

  it('reads every board while a search needs their text, visible ones first', async () => {
    const t = setup({ concurrency: 1 });
    for (const n of ['a', 'b', 'c']) t.put(n, `${n}1`);
    t.loader.setRows(t.rowsOf('a', 'b', 'c'));
    t.loader.setOrder(['a']); // the search shows only a so far
    t.loader.setVisible('b', true);
    t.loader.setReadAll(true);
    await settle();
    expect(t.reads[0]).toBe('b');
    expect(new Set(t.reads)).toEqual(new Set(['a', 'b', 'c']));
    expect(t.loader.pending()).toBe(0);
    expect(t.draws).toEqual(['b1:']); // previews only for what is on screen
  });

  it('reuses content until the board changes, showing the old preview until the new one is ready', async () => {
    const t = setup();
    t.put('a', 'a1');
    t.loader.setRows(t.rowsOf('a'));
    t.loader.setVisible('a', true);
    await settle();
    expect(t.loader.thumb('a')).toEqual({ state: 'ready', url: 'data:a1:' });
    t.loader.setRows(t.rowsOf('a')); // same mtime/size: nothing to do
    await settle();
    expect(t.reads).toEqual(['a']);
    t.put('a', 'a2', 3); // edited on disk
    t.loader.setRows(t.rowsOf('a'));
    expect(t.loader.thumb('a')).toEqual({ state: 'ready', url: 'data:a1:' }); // still the old one while reading
    await settle();
    expect(t.reads).toEqual(['a', 'a']);
    expect(t.loader.thumb('a')).toEqual({ state: 'ready', url: 'data:a2:' });
    expect(t.loader.content('a')?.summary?.elements).toBe(3);
  });

  it('shares previews by content hash and draws again for another theme', async () => {
    const t = setup();
    t.put('a', 'a1');
    t.loader.setRows(t.rowsOf('a'));
    t.loader.setVariant('light');
    t.loader.setVisible('a', true);
    await settle();
    t.loader.setVariant('dark');
    expect(t.loader.thumb('a')).toEqual({ state: 'loading' });
    await settle();
    expect(t.draws).toEqual(['a1:light', 'a1:dark']);
    expect(t.loader.thumb('a')).toEqual({ state: 'ready', url: 'data:a1:dark' });
    t.loader.setVariant('light');
    await settle();
    expect(t.draws).toHaveLength(2); // cached
    expect(t.loader.thumb('a')).toEqual({ state: 'ready', url: 'data:a1:light' });
  });

  it('reports empty boards without drawing', async () => {
    const t = setup();
    t.put('e', 'e1', 0);
    t.loader.setRows(t.rowsOf('e'));
    t.loader.setVisible('e', true);
    await settle();
    expect(t.loader.thumb('e')).toEqual({ state: 'empty' });
    expect(t.draws).toEqual([]);
  });

  it('reports read and draw failures once, and retry tries again', async () => {
    const t = setup();
    t.put('a', 'a1');
    t.put('b', 'b1');
    t.failRead.add('a');
    t.failDraw.add('b1');
    t.loader.setRows(t.rowsOf('a', 'b'));
    t.loader.setVisible('a', true);
    t.loader.setVisible('b', true);
    await settle();
    expect(t.loader.thumb('a')).toEqual({ state: 'error', error: 'cannot read a' });
    expect(t.loader.thumb('b')).toEqual({ state: 'error', error: 'draw failed' });
    expect(t.loader.pending()).toBe(0); // a failure counts as read: no endless retries
    await settle();
    expect(t.reads.filter((n) => n === 'a')).toHaveLength(1);
    t.failRead.clear();
    t.failDraw.clear();
    t.loader.retry();
    await settle();
    expect(t.loader.thumb('a')).toEqual({ state: 'ready', url: 'data:a1:' });
    expect(t.loader.thumb('b')).toEqual({ state: 'ready', url: 'data:b1:' });
  });

  it('holds very large boards until asked', async () => {
    const t = setup({ maxAutoElements: 5 });
    t.put('big', 'big1', 9);
    t.loader.setRows(t.rowsOf('big'));
    t.loader.setVisible('big', true);
    await settle();
    expect(t.loader.thumb('big')).toEqual({ state: 'large', elements: 9 });
    expect(t.draws).toEqual([]);
    t.loader.drawLarge('big');
    await settle();
    expect(t.loader.thumb('big')).toEqual({ state: 'ready', url: 'data:big1:' });
  });

  it('skips previews of boards scrolled away before their turn', async () => {
    const t = setup({ concurrency: 4 });
    const gate = deferred<void>();
    t.gate.a1 = gate.promise; // a's preview takes a while
    for (const n of ['a', 'b']) t.put(n, `${n}1`);
    t.loader.setRows(t.rowsOf('a', 'b'));
    t.loader.setOrder(['a', 'b']);
    t.loader.setVisible('a', true);
    t.loader.setVisible('b', true);
    await settle(); // both read; a drawing, b waiting its turn
    expect(t.draws).toEqual(['a1:']);
    t.loader.setVisible('b', false);
    gate.resolve();
    await settle();
    expect(t.draws).toEqual(['a1:']);
    expect(t.loader.thumb('b')).toEqual({ state: 'idle' });
    t.loader.setVisible('b', true); // back on screen: read again and draw
    await settle();
    expect(t.loader.thumb('b')).toEqual({ state: 'ready', url: 'data:b1:' });
  });

  it('forgets removed boards and ignores late results for them', async () => {
    const t = setup({ manual: true });
    t.put('a', 'a1');
    t.loader.setRows(t.rowsOf('a'));
    t.loader.setVisible('a', true);
    await Promise.resolve();
    expect(t.reads).toEqual(['a']);
    t.loader.setRows([]); // deleted while reading
    t.pending.get('a')![0].resolve({ scene: t.disk.get('a')!, hash: 'ha' });
    await settle();
    expect(t.caches.content.has('a')).toBe(false);
    expect(t.draws).toEqual([]);
  });

  it('stops working after dispose', async () => {
    const t = setup();
    t.put('a', 'a1');
    t.loader.setRows(t.rowsOf('a'));
    t.loader.dispose();
    t.loader.setVisible('a', true);
    await settle();
    expect(t.reads).toEqual([]);
  });

  it('stampOf ties content to mtime and size', () => {
    expect(stampOf({ name: 'x', mtime: 12.5, size: 3 })).toBe('12.5:3');
  });
});

// -------------------------------------------------------------------------------------------------------------------
// BoardBrowser, rendered in jsdom against a fake boards API (Excalidraw itself is stubbed: jsdom has no canvas).

vi.mock('@excalidraw/excalidraw', () => ({
  restoreElements: vi.fn((els: unknown[]) => els),
  exportToBlob: vi.fn(async () => new Blob(['img'], { type: 'image/png' })),
  exportToSvg: vi.fn(async () => document.createElementNS('http://www.w3.org/2000/svg', 'svg')),
  serializeAsJSON: vi.fn(() => JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'live', type: 'rectangle' }], appState: {}, files: {} })),
}));

type FakeBoard = { scene: { elements: unknown[]; appState?: Record<string, unknown> }; mtime: number };
interface Call { method: string; path: string; params: URLSearchParams; body?: Record<string, unknown> }

function fakeApi(boards: Record<string, FakeBoard>) {
  const calls: Call[] = [];
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const sizeOf = (b: FakeBoard) => JSON.stringify(b.scene).length;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), 'https://cw.test');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ method, path: u.pathname, params: u.searchParams, body });
    const name = String(body?.name ?? u.searchParams.get('name') ?? '');
    if (method === 'GET' && u.pathname === '/api/boards') {
      return json(200, { boards: Object.entries(boards).map(([n, b]) => ({ name: n, mtime: b.mtime, size: sizeOf(b), hasPng: false })).sort((a, b) => b.mtime - a.mtime) });
    }
    if (method === 'GET' && u.pathname === '/api/boards/read') {
      const b = boards[name];
      return b ? json(200, { scene: b.scene, hash: `h-${name}-${b.mtime}`, mtime: b.mtime, size: sizeOf(b) }) : json(404, { error: 'No such board' });
    }
    if (method === 'POST' && u.pathname === '/api/boards/create') {
      if (boards[name]) return json(409, { error: 'A board with that name already exists' });
      boards[name] = { scene: { elements: [] }, mtime: Date.now() };
      return json(200, { ok: true, name, hash: `blank-${name}`, scene: boards[name].scene });
    }
    if (method === 'PUT' && u.pathname === '/api/boards/write') {
      boards[name] = { scene: body!.scene as FakeBoard['scene'], mtime: Date.now() + 1 };
      return json(200, { ok: true, hash: 'written', mtime: boards[name].mtime });
    }
    if (method === 'POST' && u.pathname === '/api/boards/rename') {
      const to = String(body!.to);
      boards[to] = boards[name];
      delete boards[name];
      return json(200, { ok: true, name: to });
    }
    if (method === 'DELETE' && u.pathname === '/api/boards') {
      if (!boards[name]) return json(404, { error: 'No such board' });
      delete boards[name];
      return json(200, { ok: true });
    }
    return json(404, { error: `unexpected ${method} ${u.pathname}` });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, boards };
}

const rect = (label?: string) => [el('rectangle', { id: `r-${label}` }), ...(label ? [el('text', { text: label, originalText: label, containerId: `r-${label}` })] : [])];
let projectSeq = 0;

function renderBrowser(boards: Record<string, FakeBoard>, props: Partial<BoardBrowserProps> = {}) {
  const server = fakeApi(boards);
  const onOpen = vi.fn();
  const onClose = vi.fn();
  const notify = vi.fn();
  const onBoardsChanged = vi.fn();
  const project = `/srv/www/demo-${++projectSeq}`; // fresh caches per test
  render(createElement(FluentProvider, { theme: webDarkTheme },
    createElement(BoardBrowser, { project, theme: 'dark', onOpen, onClose, notify, onBoardsChanged, ...props })));
  return { ...server, onOpen, onClose, notify, onBoardsChanged, project };
}
const card = (name: string) => document.querySelector<HTMLElement>(`[data-board="${name}"]`);
const cardNames = () => Array.from(document.querySelectorAll<HTMLElement>('[data-board]')).map((e) => e.dataset.board);

// React's production build (NODE_ENV=production, as in this server's shell) cannot run act(), so these need
// NODE_ENV=test:  cd web && NODE_ENV=test npx vitest run src/panels/Board/exportBoard.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

describe.skipIf(!reactDevBuild)('BoardBrowser (jsdom)', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const demo = (): Record<string, FakeBoard> => ({
    alpha: { scene: { elements: [...rect('Login screen'), el('arrow')], appState: { viewBackgroundColor: '#ffffff' } }, mtime: 3000 },
    beta: { scene: { elements: rect('Checkout') }, mtime: 2000 },
    empty: { scene: { elements: [] }, mtime: 1000 },
  });

  it('lists every board, newest first, with counts, previews and the open one marked', async () => {
    renderBrowser(demo(), { current: 'beta' });
    await screen.findByText('alpha');
    expect(cardNames()).toEqual(['alpha', 'beta', 'empty']);
    await waitFor(() => expect(within(card('alpha')!).getByText('3 elements')).toBeTruthy());
    await waitFor(() => expect(card('alpha')!.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/));
    await waitFor(() => expect(within(card('empty')!).getByText('Empty board')).toBeTruthy());
    expect(within(card('beta')!).getByText('Open now')).toBeTruthy();
    expect(within(card('beta')!).getByRole('button', { name: /Back to it/ })).toBeTruthy();
    expect(screen.getByText('3', { selector: '.fui-Badge' })).toBeTruthy(); // count in the header
    expect(screen.getByRole('region', { name: /^Boards in demo-\d+$/ })).toBeTruthy();
  });

  it('searches names and the text inside boards', async () => {
    renderBrowser(demo());
    await screen.findByText('alpha');
    const box = screen.getByRole('searchbox', { name: 'Search boards' });
    fireEvent.change(box, { target: { value: 'checkout' } });
    await waitFor(() => expect(cardNames()).toEqual(['beta']));
    expect(within(card('beta')!).getByText('Checkout', { selector: 'mark' })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'alp' } });
    await waitFor(() => expect(cardNames()).toEqual(['alpha']));
    fireEvent.change(box, { target: { value: 'nothing-like-this' } });
    await screen.findByText(/No boards match/);
    fireEvent.keyDown(box, { key: 'Escape' }); // clears the search first
    await waitFor(() => expect(cardNames()).toHaveLength(3));
  });

  it('Enter in the search opens the best match; Esc with an empty search closes', async () => {
    const t = renderBrowser(demo());
    await screen.findByText('alpha');
    const box = screen.getByRole('searchbox', { name: 'Search boards' });
    fireEvent.change(box, { target: { value: 'login' } });
    await waitFor(() => expect(cardNames()).toEqual(['alpha']));
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(t.onOpen).toHaveBeenCalledWith('alpha');
    expect(t.onClose).toHaveBeenCalledTimes(1);
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(t.onClose).toHaveBeenCalledTimes(2);
  });

  it('opens a board from its card', async () => {
    const t = renderBrowser(demo());
    await screen.findByText('beta');
    fireEvent.click(within(card('beta')!).getByRole('button', { name: /^Open$/ }));
    expect(t.onOpen).toHaveBeenCalledWith('beta');
    expect(t.onClose).toHaveBeenCalled();
    fireEvent.keyDown(card('alpha')!, { key: 'Enter' });
    expect(t.onOpen).toHaveBeenLastCalledWith('alpha');
  });

  it('duplicates into the next free copy name, writing the scene over the blank board', async () => {
    const boards = { ...demo(), 'alpha copy': { scene: { elements: [] }, mtime: 10 } };
    const t = renderBrowser(boards);
    await screen.findByText('beta');
    fireEvent.click(within(card('alpha')!).getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(t.notify).toHaveBeenCalledWith('Duplicated “alpha” as “alpha copy 2”', 'success'));
    const create = t.calls.find((c) => c.path === '/api/boards/create')!;
    expect(create.body).toMatchObject({ name: 'alpha copy 2', template: 'blank' });
    const write = t.calls.find((c) => c.method === 'PUT')!;
    expect(write.body).toMatchObject({ name: 'alpha copy 2', baseHash: 'blank-alpha copy 2' });
    expect((write.body!.scene as FakeBoard['scene']).elements).toHaveLength(3);
    expect(t.onBoardsChanged).toHaveBeenCalledWith({ type: 'created', name: 'alpha copy 2' });
    await waitFor(() => expect(card('alpha copy 2')).not.toBeNull());
  });

  it('duplicates the open board from the live editor when getApi is given', async () => {
    const editor = { getSceneElementsIncludingDeleted: () => [], getAppState: () => ({}), getFiles: () => ({}) };
    const t = renderBrowser(demo(), { current: 'beta', getApi: () => editor as never });
    await screen.findByText('beta');
    await waitFor(() => expect(card('beta')!.querySelector('img')).not.toBeNull()); // previews done
    const readsOfBeta = () => t.calls.filter((c) => c.path === '/api/boards/read' && c.params.get('name') === 'beta').length;
    const before = readsOfBeta();
    fireEvent.click(within(card('beta')!).getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(t.calls.some((c) => c.method === 'PUT')).toBe(true));
    const write = t.calls.find((c) => c.method === 'PUT')!;
    expect((write.body!.scene as FakeBoard['scene']).elements).toEqual([{ id: 'live', type: 'rectangle' }]); // from serializeAsJSON
    expect(readsOfBeta()).toBe(before); // the open board's copy came from the editor, not the disk
  });

  it('deletes after confirming', async () => {
    const t = renderBrowser(demo());
    await screen.findByText('beta');
    fireEvent.click(within(card('beta')!).getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: /Delete “beta”/ });
    expect(t.calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(t.onBoardsChanged).toHaveBeenCalledWith({ type: 'deleted', name: 'beta' }));
    expect(t.calls.find((c) => c.method === 'DELETE')!.params.get('name')).toBe('beta');
    await waitFor(() => expect(cardNames()).toEqual(['alpha', 'empty']));
    expect(t.notify).toHaveBeenCalledWith('Deleted “beta”. Its version history is kept.', 'success');
  });

  it('renames with validation (F2 on a card)', async () => {
    const t = renderBrowser(demo());
    await screen.findByText('beta');
    fireEvent.keyDown(card('beta')!, { key: 'F2' });
    const dialog = await screen.findByRole('dialog', { name: /Rename “beta”/ });
    const input = within(dialog).getByRole('textbox');
    fireEvent.change(input, { target: { value: 'alpha' } });
    expect(within(dialog).getByText('A board with that name already exists.')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'bad/name' } });
    expect(within(dialog).getByText(/Use letters, digits/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'gamma' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(t.onBoardsChanged).toHaveBeenCalledWith({ type: 'renamed', name: 'beta', to: 'gamma' }));
    expect(t.calls.find((c) => c.path === '/api/boards/rename')!.body).toMatchObject({ name: 'beta', to: 'gamma' });
    await waitFor(() => expect(cardNames()).toContain('gamma'));
  });

  it('exports a PNG download', async () => {
    const created: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { created.push(b); return 'blob:x'; }, revokeObjectURL: () => undefined }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const t = renderBrowser(demo());
    await screen.findByText('alpha');
    fireEvent.click(within(card('alpha')!).getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PNG image' }));
    await waitFor(() => expect(t.notify).toHaveBeenCalledWith('Downloaded alpha.png', 'success'));
    expect(click).toHaveBeenCalled();
    expect(created[0]?.type).toBe('image/png');
    click.mockRestore();
  });

  it('reports a failed list and retries', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'project must be an absolute folder path' }), { status: 400, headers: { 'content-type': 'application/json' } })));
    render(createElement(FluentProvider, { theme: webDarkTheme },
      createElement(BoardBrowser, { project: `/x-${++projectSeq}`, theme: 'light', onOpen: vi.fn(), onClose: vi.fn(), notify: vi.fn() })));
    expect(await screen.findByText(/Could not list the boards: project must be an absolute folder path/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows an empty state for a project without boards', async () => {
    renderBrowser({});
    expect(await screen.findByText(/No boards in demo-\d+ yet/)).toBeTruthy();
  });

  it('moves focus between cards with the arrow keys and types into the search', async () => {
    renderBrowser(demo());
    await screen.findByText('alpha');
    card('alpha')!.focus();
    fireEvent.keyDown(card('alpha')!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(card('beta'));
    fireEvent.keyDown(card('beta')!, { key: 'End' });
    expect(document.activeElement).toBe(card('empty'));
    fireEvent.keyDown(card('empty')!, { key: 'q' });
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search boards' }));
  });
});
