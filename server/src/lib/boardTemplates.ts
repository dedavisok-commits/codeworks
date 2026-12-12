// Excalidraw scene templates, generated as raw elements (ids, seeds, versionNonce, bound text) so they need no client library
// and are valid on disk for Claude to read and edit. Positions of bound text are computed here; Excalidraw re-lays them out on edit
// (and re-measures text once its fonts load). Every scene is deterministic: ids and seeds come from a PRNG seeded by the template
// id, so the same template always produces the same file.
//
// Colors are Excalidraw's own palette. Its dark mode inverts the canvas, so pastel fills with the default near-black stroke read
// as dark tints with light strokes there; avoid saturated fills behind dark text.

type El = Record<string, unknown> & { id: string; type: string };

export type BoardCategory = 'Basics' | 'Wireframes' | 'Diagrams' | 'Planning' | 'UI kit';
/** Display order for the template picker. */
export const BOARD_CATEGORIES: BoardCategory[] = ['Basics', 'Wireframes', 'Diagrams', 'Planning', 'UI kit'];

export interface BoardTemplate { id: string; name: string; description: string; category: BoardCategory; scene: () => Scene }
export interface Scene { type: 'excalidraw'; version: 2; source: string; elements: El[]; appState: Record<string, unknown>; files: Record<string, unknown> }

const FONT_SIZE = 20;
const FONT_FAMILY = 5; // Excalifont
const LINE_HEIGHT = 1.25;
/** Rough average glyph advance of Excalifont, in ems. Slightly generous so Excalidraw's own re-wrap rarely adds lines. */
export const CHAR_WIDTH = 0.6;
/** Excalidraw's BOUND_TEXT_PADDING. */
const PAD = 5;
/** Distance kept between an arrow tip and the shape it is bound to. */
const GAP = 4;

/** Room for bound text inside a container, mirroring Excalidraw's getBoundTextMaxWidth/MaxHeight. */
export function labelRoom(type: string, w: number, h: number): { w: number; h: number } {
  if (type === 'ellipse') return { w: Math.round((w / 2) * Math.SQRT2) - PAD * 2, h: Math.round((h / 2) * Math.SQRT2) - PAD * 2 };
  if (type === 'diamond') return { w: Math.round(w / 2) - PAD * 2, h: Math.round(h / 2) - PAD * 2 };
  return { w: w - PAD * 2, h: h - PAD * 2 };
}

/** Greedy word wrap of each line to at most `max` characters (a single longer word stays whole). */
function wrap(text: string, max: number): string {
  return text.split('\n').map((line) => {
    if (line.length <= max) return line;
    const out: string[] = [];
    let cur = '';
    for (const word of line.split(' ')) {
      if (cur && (cur + ' ' + word).length > max) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
    }
    if (cur) out.push(cur);
    return out.join('\n');
  }).join('\n');
}

/** mulberry32, seeded from an FNV-1a hash of the key. */
function prng(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  let s = h >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

interface BoxOpts {
  bg?: string; align?: 'left' | 'center'; valign?: 'top' | 'middle'; round?: boolean; type?: 'rectangle' | 'ellipse' | 'diamond';
  size?: number; stroke?: string; dashed?: boolean; strokeWidth?: number; color?: string;
}

class Builder {
  els: El[] = [];
  private n = 0;
  private rand: () => number;

  constructor(key: string) { this.rand = prng(key); }

  private int(): number { return 1 + Math.floor(this.rand() * (2 ** 31 - 2)); }
  private uid(prefix: string): string { return `${prefix}-${(++this.n).toString(36)}-${this.int().toString(16).padStart(8, '0').slice(0, 6)}`; }

  private base(type: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}): El {
    const el: El = {
      id: this.uid(type.slice(0, 3)), type, x: r2(x), y: r2(y), width: r2(w), height: r2(h), angle: 0,
      strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
      roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
      seed: this.int(), version: 1, versionNonce: this.int(),
      isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, ...extra,
    };
    this.els.push(el);
    return el;
  }

  private bind(el: El, ref: { type: string; id: string }) {
    el.boundElements = [...((el.boundElements as unknown[] | null) ?? []), ref];
  }

  private textEl(text: string, x: number, y: number, o: { size?: number; align?: string; valign?: string; container?: El; color?: string } = {}): El {
    const size = o.size ?? FONT_SIZE;
    const lines = text.split('\n');
    const w = Math.max(...lines.map((l) => l.length)) * size * CHAR_WIDTH;
    const h = lines.length * size * LINE_HEIGHT;
    return this.base('text', x, y, w, h, {
      strokeColor: o.color ?? '#1e1e1e', text, originalText: text, fontSize: size, fontFamily: FONT_FAMILY,
      textAlign: o.align ?? 'center', verticalAlign: o.container ? (o.valign ?? 'middle') : 'top', containerId: o.container?.id ?? null,
      autoResize: true, lineHeight: LINE_HEIGHT,
    });
  }

  /** Free-standing text. */
  text(text: string, x: number, y: number, size = FONT_SIZE, align = 'left', color?: string): El { return this.textEl(text, x, y, { size, align, color }); }

  /** Small grey explanatory text. */
  note(text: string, x: number, y: number, size = 16): El { return this.text(text, x, y, size, 'left', '#495057'); }

  /** Rectangle, ellipse or diamond with an optional bound label, word-wrapped to fit. */
  box(x: number, y: number, w: number, h: number, label?: string, o: BoxOpts = {}): El {
    const type = o.type ?? 'rectangle';
    const roundness = o.round === false || type === 'ellipse' ? null : { type: type === 'diamond' ? 2 : 3 };
    const r = this.base(type, x, y, w, h, {
      backgroundColor: o.bg ?? 'transparent', roundness, strokeColor: o.stroke ?? '#1e1e1e',
      strokeStyle: o.dashed ? 'dashed' : 'solid', strokeWidth: o.strokeWidth ?? 2,
    });
    if (label) {
      const size = o.size ?? FONT_SIZE;
      const align = o.align ?? 'center';
      const valign = o.valign ?? 'middle';
      const text = wrap(label, Math.max(1, Math.floor(labelRoom(type, w, h).w / (size * CHAR_WIDTH))));
      const t = this.textEl(text, 0, 0, { container: r, align, valign, size, color: o.color });
      t.x = r2(align === 'left' ? x + PAD * 2 : x + (w - (t.width as number)) / 2);
      t.y = r2(valign === 'top' ? y + PAD * 2 : y + (h - (t.height as number)) / 2);
      this.bind(r, { type: 'text', id: t.id });
    }
    return r;
  }

  /** Where the ray from el's center toward (px, py) leaves el's outline, pushed out by GAP. */
  private edge(el: El, px: number, py: number): [number, number] {
    const hw = (el.width as number) / 2, hh = (el.height as number) / 2;
    const cx = (el.x as number) + hw, cy = (el.y as number) + hh;
    const dx = px - cx, dy = py - cy;
    const len = Math.hypot(dx, dy) || 1;
    let t: number;
    if (el.type === 'ellipse') t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
    else if (el.type === 'diamond') t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    else t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
    t += GAP / len;
    return [cx + dx * t, cy + dy * t];
  }

  /**
   * Straight arrow along the line between the centers of `a` and `b`, from outline to outline, bound to both (focus 0 is exact
   * because the line passes through both centers), with an optional bound label.
   */
  arrow(a: El, b: El, label?: string, o: { dashed?: boolean; head?: boolean; size?: number; stroke?: string } = {}): El {
    const ac = [(a.x as number) + (a.width as number) / 2, (a.y as number) + (a.height as number) / 2];
    const bc = [(b.x as number) + (b.width as number) / 2, (b.y as number) + (b.height as number) / 2];
    const [sx, sy] = this.edge(a, bc[0], bc[1]).map(r2);
    const [ex, ey] = this.edge(b, ac[0], ac[1]).map(r2);
    const arr = this.base('arrow', sx, sy, Math.abs(ex - sx), Math.abs(ey - sy), {
      points: [[0, 0], [r2(ex - sx), r2(ey - sy)]], lastCommittedPoint: null,
      startBinding: { elementId: a.id, focus: 0, gap: GAP }, endBinding: { elementId: b.id, focus: 0, gap: GAP },
      startArrowhead: null, endArrowhead: o.head === false ? null : 'arrow', elbowed: false, roundness: { type: 2 },
      strokeStyle: o.dashed ? 'dashed' : 'solid', strokeColor: o.stroke ?? '#1e1e1e',
    });
    this.bind(a, { type: 'arrow', id: arr.id });
    this.bind(b, { type: 'arrow', id: arr.id });
    if (label) {
      const t = this.textEl(label, 0, 0, { container: arr, size: o.size });
      t.x = r2((sx + ex) / 2 - (t.width as number) / 2);
      t.y = r2((sy + ey) / 2 - (t.height as number) / 2);
      this.bind(arr, { type: 'text', id: t.id });
    }
    return arr;
  }

  /** Unbound polyline; points are relative to (x, y) and start at [0, 0]. */
  line(x: number, y: number, points: Array<[number, number]>, o: { dashed?: boolean; stroke?: string; strokeWidth?: number } = {}): El {
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    return this.base('line', x, y, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), {
      points, lastCommittedPoint: null, startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: null,
      strokeColor: o.stroke ?? '#1e1e1e', strokeStyle: o.dashed ? 'dashed' : 'solid', strokeWidth: o.strokeWidth ?? 2, polygon: false,
    });
  }

  /** Everything created inside `fn` becomes one Excalidraw group (selects, moves and copies as a unit). */
  group<T>(fn: () => T): T {
    const start = this.els.length;
    const out = fn();
    const gid = this.uid('grp');
    for (const el of this.els.slice(start)) el.groupIds = [...(el.groupIds as string[]), gid];
    return out;
  }

  scene(): Scene {
    return { type: 'excalidraw', version: 2, source: 'codeworks', elements: this.els, appState: { viewBackgroundColor: '#ffffff', gridSize: null }, files: {} };
  }
}

// Excalidraw palette: shade 1 fills for shapes, shade 0 for large background zones.
const BLUE = '#a5d8ff', GREEN = '#b2f2bb', YELLOW = '#ffec99', GREY = '#e9ecef', PINK = '#ffc9c9', VIOLET = '#d0bfff', ORANGE = '#ffd8a8', TEAL = '#96f2d7';
const BLUE0 = '#e7f5ff', GREEN0 = '#ebfbee', YELLOW0 = '#fff9db', VIOLET0 = '#f3f0ff', GREY0 = '#f8f9fa';
const WHITE = '#ffffff', RED = '#e03131', MUTED = '#868e96';

function blank(): Scene { return new Builder('blank').scene(); }

// ---------------------------------------------------------------------------------------------------------------- Wireframes

function wireframe(): Scene {
  const b = new Builder('wireframe');
  b.box(0, 0, 900, 650, undefined, { round: false });
  b.box(20, 12, 14, 14, undefined, { type: 'ellipse', bg: PINK }); b.box(42, 12, 14, 14, undefined, { type: 'ellipse', bg: YELLOW }); b.box(64, 12, 14, 14, undefined, { type: 'ellipse', bg: GREEN });
  b.box(100, 4, 520, 32, 'https://app.example.com/page', { bg: GREY, size: 16 });
  b.box(0, 44, 900, 70, 'Header: logo, page title, user menu', { bg: BLUE, round: false });
  b.box(0, 114, 200, 536, 'Navigation\n\nHome\nItems\nReports\nSettings', { bg: GREY, round: false });
  b.box(230, 140, 300, 170, 'Content block A\nSummary / key numbers', { bg: YELLOW });
  b.box(560, 140, 310, 170, 'Content block B\nChart', { bg: YELLOW });
  b.box(230, 340, 640, 200, 'Content block C\nList / table of records', { bg: YELLOW });
  b.box(680, 574, 190, 52, 'Primary button', { bg: GREEN });
  return b.scene();
}

function phone(): Scene {
  const b = new Builder('phone');
  b.text('Android phone (412 x 915 dp)', 0, -60, 28);
  b.group(() => {
    b.box(0, 0, 436, 939, undefined, { bg: GREY, strokeWidth: 4 });
    b.box(12, 12, 412, 915, undefined, { bg: WHITE, round: false });
    // Status bar
    b.box(12, 12, 412, 32, '9:41', { align: 'left', size: 14, round: false });
    b.text('LTE  100%', 340, 20, 14);
    // Top app bar
    b.box(12, 44, 412, 64, undefined, { bg: BLUE, round: false });
    b.box(24, 58, 36, 36, '=', { size: 18 });
    b.text('Screen title', 74, 62, 22);
    b.box(324, 58, 36, 36, 'Q', { size: 18 });
    b.box(372, 58, 36, 36, ':', { size: 18 });
    // Content
    b.box(28, 124, 380, 48, 'Search...', { align: 'left', size: 16, color: MUTED });
    b.text('Section title', 28, 190, 18);
    for (const [i, y] of [222, 408].entries()) {
      b.group(() => {
        b.box(28, y, 380, 170, undefined, { bg: WHITE });
        b.box(40, y + 12, 120, 146, 'Image', { bg: GREY, size: 16 });
        b.text(`Card title ${i + 1}`, 172, y + 18, 20);
        b.text('Two lines of\nsupporting text.', 172, y + 52, 16);
        b.box(172, y + 114, 110, 40, 'Action', { bg: VIOLET, size: 16 });
      });
    }
    b.box(28, 594, 380, 120, 'Full-width card\nA short status or summary line', { align: 'left', size: 16, bg: YELLOW0 });
    // Floating action button
    b.box(340, 745, 64, 56, '+', { bg: VIOLET, size: 24 });
    // Bottom navigation
    b.box(12, 815, 412, 88, undefined, { bg: GREY0, round: false });
    ['Home', 'Search', 'Saved', 'Profile'].forEach((t, i) => b.box(22 + i * 100, 827, 92, 64, t, { bg: i === 0 ? BLUE : undefined, size: 16 }));
    b.line(178, 915, [[0, 0], [80, 0]], { strokeWidth: 4 });
  });
  b.note('Status bar (system)', 470, 18);
  b.note('Top app bar: menu, screen title, search, more', 470, 66);
  b.note('Search field', 470, 138);
  b.note('Scrolling content: cards with image,\ntitle, supporting text and an action', 470, 290);
  b.note('Summary card', 470, 640);
  b.note('Floating action button:\nthe one main action on this screen', 470, 752);
  b.note('Bottom navigation: 3 to 5\ntop-level destinations', 470, 836);
  return b.scene();
}

function tablet(): Scene {
  const b = new Builder('tablet');
  b.text('Tablet, landscape (1280 x 800): navigation drawer + list + detail', 0, -60, 28);
  b.group(() => {
    b.box(0, 0, 1280, 800, undefined, { bg: GREY, strokeWidth: 4 });
    b.box(20, 20, 1240, 760, undefined, { bg: WHITE, round: false });
    b.box(20, 20, 1240, 28, '9:41', { align: 'left', size: 14, round: false });
    // Navigation drawer
    b.group(() => {
      b.box(20, 48, 260, 732, 'App name', { bg: GREY0, align: 'left', valign: 'top', size: 22, round: false });
      ['Inbox', 'Projects', 'Calendar', 'Reports', 'Settings'].forEach((t, i) => b.box(32, 100 + i * 56, 236, 46, t, { align: 'left', size: 18, bg: i === 0 ? BLUE : undefined }));
      b.box(32, 712, 236, 52, 'Account / sign out', { align: 'left', size: 16 });
    });
    // Content app bar
    b.box(280, 48, 980, 64, undefined, { bg: BLUE, round: false });
    b.text('Inbox', 300, 64, 24);
    b.box(900, 58, 340, 44, 'Search', { align: 'left', size: 16, color: MUTED, bg: WHITE });
    // List pane
    b.group(() => {
      b.box(296, 128, 400, 636, undefined, { round: false });
      for (let i = 0; i < 6; i++) b.box(308, 140 + i * 102, 376, 90, `Item title ${i + 1}\nOne-line preview of the item`, { align: 'left', size: 16, bg: i === 0 ? BLUE0 : undefined });
    });
    // Detail pane
    b.group(() => {
      b.box(712, 128, 532, 636, undefined, { round: false });
      b.box(728, 144, 500, 220, 'Image / media', { bg: GREY });
      b.text('Selected item title', 728, 384, 26);
      b.text('Full content of the selected item.\nThe list stays visible on the left,\nso people can switch items quickly.', 728, 428, 16);
      b.box(728, 700, 160, 48, 'Secondary', { size: 16 });
      b.box(1068, 700, 160, 48, 'Primary action', { bg: BLUE, size: 16 });
    });
  });
  return b.scene();
}

function desktop(): Scene {
  const b = new Builder('desktop');
  b.text('Desktop web page (1200 wide): header, hero, features, footer', 0, -60, 28);
  b.box(0, 0, 1200, 1180, undefined, { round: false });
  // Browser chrome
  b.box(20, 15, 14, 14, undefined, { type: 'ellipse', bg: PINK }); b.box(42, 15, 14, 14, undefined, { type: 'ellipse', bg: YELLOW }); b.box(64, 15, 14, 14, undefined, { type: 'ellipse', bg: GREEN });
  b.box(100, 6, 600, 32, 'https://www.example.com', { bg: GREY, size: 16 });
  // Header
  b.group(() => {
    b.box(0, 44, 1200, 72, undefined, { round: false });
    b.box(24, 58, 120, 44, 'Logo', { bg: GREY });
    b.text('Product     Pricing     Docs     Blog', 480, 68, 18);
    b.text('Log in', 940, 68, 18);
    b.box(1040, 58, 136, 44, 'Sign up', { bg: BLUE, size: 18 });
  });
  // Hero
  b.group(() => {
    b.box(0, 116, 1200, 420, undefined, { bg: BLUE0, round: false });
    b.text('Headline that says\nwhat this does', 60, 166, 40);
    b.text('One or two sentences on who it is\nfor and why it matters to them.', 60, 286, 20);
    b.box(60, 390, 180, 52, 'Get started', { bg: BLUE });
    b.box(260, 390, 180, 52, 'Learn more', { bg: WHITE });
    b.box(700, 156, 440, 340, 'Hero image or\nproduct screenshot', { bg: GREY });
  });
  // Features
  b.text('Features: three reasons to care', 60, 576, 28);
  [BLUE, GREEN, ORANGE].forEach((bg, i) => {
    const x = 60 + i * 370;
    b.group(() => {
      b.box(x, 636, 340, 270, undefined, { bg: WHITE });
      b.box(x + 24, 660, 56, 56, String(i + 1), { type: 'ellipse', bg });
      b.text(`Feature ${['one', 'two', 'three'][i]}`, x + 24, 736, 22);
      b.text('Short description of the\nbenefit, not the feature.\nTwo or three lines.', x + 24, 776, 16);
      b.text('Learn more ->', x + 24, 860, 16, 'left', '#1971c2');
    });
  });
  // Footer
  b.group(() => {
    b.box(0, 960, 1200, 220, undefined, { bg: GREY, round: false });
    b.text('Company\nAbout\nCareers\nContact', 60, 990, 16);
    b.text('Product\nFeatures\nPricing\nChangelog', 300, 990, 16);
    b.text('Resources\nDocs\nBlog\nSupport', 540, 990, 16);
    b.box(840, 990, 300, 44, 'Email address', { align: 'left', size: 16, color: MUTED, bg: WHITE });
    b.box(840, 1044, 140, 40, 'Subscribe', { bg: BLUE, size: 16 });
    b.text('(c) 2026 Company name. All rights reserved.', 60, 1130, 14, 'left', '#495057');
  });
  return b.scene();
}

// ------------------------------------------------------------------------------------------------------------------ Diagrams

function flowchart(): Scene {
  const b = new Builder('flowchart');
  b.text('Flowchart: handling an order form', 0, -60, 28);
  const start = b.box(200, 0, 200, 70, 'Start', { type: 'ellipse', bg: GREEN });
  const receive = b.box(180, 130, 240, 80, 'Receive order form', { bg: BLUE });
  const valid = b.box(180, 270, 240, 140, 'Input valid?', { type: 'diamond', bg: YELLOW });
  const save = b.box(180, 480, 240, 80, 'Save order to database', { bg: BLUE });
  const email = b.box(180, 620, 240, 80, 'Send confirmation email', { bg: BLUE });
  const end = b.box(200, 760, 200, 70, 'End', { type: 'ellipse', bg: PINK });
  const errors = b.box(560, 300, 240, 80, 'Show errors to the user', { bg: ORANGE });
  b.arrow(start, receive);
  b.arrow(receive, valid);
  b.arrow(valid, save, 'Yes', { size: 16 });
  b.arrow(valid, errors, 'No', { size: 16 });
  b.arrow(errors, receive, 'resubmit', { size: 16, dashed: true });
  b.arrow(save, email);
  b.arrow(email, end);
  b.note('Ovals start and end the flow, boxes are steps,\ndiamonds are yes/no decisions. Label every\narrow that leaves a diamond.', 560, 620);
  return b.scene();
}

function sequence(): Scene {
  const b = new Builder('sequence');
  b.text('Sequence diagram: loading the orders page', 0, -60, 28);
  const names = ['Browser', 'Apache\n(reverse proxy)', 'App server', 'Database'];
  const cx = names.map((name, i) => {
    b.box(i * 300, 0, 200, 64, name, { bg: [BLUE, VIOLET, GREEN, ORANGE][i], size: 18 });
    b.line(i * 300 + 100, 64, [[0, 0], [0, 496]], { dashed: true, stroke: MUTED });
    return i * 300 + 100;
  });
  const msgs: Array<[number, number, string, boolean]> = [
    [0, 1, '1. GET /orders', false],
    [1, 2, '2. proxy to :3000', false],
    [2, 3, '3. SELECT orders', false],
    [3, 2, '4. rows', true],
    [2, 1, '5. 200 JSON', true],
    [1, 0, '6. 200 page', true],
  ];
  msgs.forEach(([from, to, label, dashed], i) => {
    const y = 130 + i * 72;
    // Short activation bars give each message end something to bind to (lines are not bindable in Excalidraw).
    const a = b.box(cx[from] - 7, y - 16, 14, 32, undefined, { bg: YELLOW, round: false });
    const z = b.box(cx[to] - 7, y - 16, 14, 32, undefined, { bg: YELLOW, round: false });
    b.arrow(a, z, label, { dashed, size: 16 });
  });
  b.note('Solid arrows are requests, dashed arrows are responses.\nNumber every message in the order it happens.', 0, 590);
  return b.scene();
}

function architecture(): Scene {
  const b = new Builder('architecture');
  b.text('System architecture', 0, -60, 28);
  b.box(0, 0, 260, 460, 'Clients', { bg: BLUE0, dashed: true, valign: 'top', align: 'left', size: 18 });
  b.box(340, 0, 560, 460, 'Server (LAN only)', { bg: GREEN0, dashed: true, valign: 'top', align: 'left', size: 18 });
  b.box(980, 0, 300, 460, 'Data', { bg: YELLOW0, dashed: true, valign: 'top', align: 'left', size: 18 });
  b.box(340, 540, 940, 170, 'Third-party services', { bg: VIOLET0, dashed: true, valign: 'top', align: 'left', size: 18 });
  const browser = b.box(30, 80, 200, 100, 'Web browser', { bg: BLUE });
  const phone = b.box(30, 300, 200, 100, 'Phone app', { bg: BLUE });
  const apache = b.box(370, 100, 200, 100, 'Apache\nTLS, static files', { bg: GREEN, size: 18 });
  const app = b.box(660, 100, 210, 100, 'App server\nAPI + business logic', { bg: GREEN, size: 18 });
  const worker = b.box(660, 300, 210, 100, 'Worker\nbackground jobs', { bg: GREEN, size: 18 });
  const db = b.box(1020, 100, 220, 100, 'Database\nMariaDB', { bg: YELLOW, size: 18 });
  const queue = b.box(1020, 300, 220, 100, 'Job queue', { bg: YELLOW, size: 18 });
  const ext = b.box(660, 590, 210, 90, 'External API\nemail, payments', { bg: VIOLET, size: 18 });
  b.arrow(browser, apache, 'HTTPS', { size: 14 });
  b.arrow(phone, apache, 'HTTPS', { size: 14 });
  b.arrow(apache, app, 'proxy', { size: 14 });
  b.arrow(app, db, 'SQL', { size: 14 });
  b.arrow(app, queue, 'enqueue', { size: 14 });
  b.arrow(queue, worker, 'jobs', { size: 14 });
  b.arrow(worker, ext, 'HTTPS', { size: 14 });
  b.note('Dashed zones group what runs where. Arrows point in the direction requests travel.', 0, 740);
  return b.scene();
}

function dataflow(): Scene {
  const b = new Builder('dataflow');
  b.text('Data flow: source to process to store', 0, -60, 28);
  const src = b.box(0, 0, 220, 110, 'Source\nUser input / external API', { bg: BLUE });
  const proc = b.box(360, 0, 220, 110, 'Process\nValidate and transform', { bg: YELLOW });
  const store = b.box(720, 0, 220, 110, 'Store\nDatabase', { bg: GREEN, type: 'rectangle' });
  b.arrow(src, proc, 'raw data', { size: 16 });
  b.arrow(proc, store, 'valid records', { size: 16 });
  return b.scene();
}

function erd(): Scene {
  const b = new Builder('erd');
  b.text('Entity relationship diagram', 0, -60, 28);
  const table = (x: number, y: number, name: string, cols: string) => {
    b.box(x, y, 260, 44, name, { bg: BLUE, round: false });
    return b.box(x, y + 44, 260, 150, cols, { align: 'left', round: false, bg: WHITE, size: 16 });
  };
  const users = table(0, 0, 'users', 'id          PK\nemail       unique\nname\ncreated_at');
  const orders = table(400, 0, 'orders', 'id          PK\nuser_id     FK users.id\nstatus\ntotal');
  const items = table(800, 0, 'order_items', 'id          PK\norder_id    FK orders.id\nsku\nquantity');
  b.arrow(users, orders, '1 : N');
  b.arrow(orders, items, '1 : N');
  return b.scene();
}

// ------------------------------------------------------------------------------------------------------------------ Planning

function sitemap(): Scene {
  const b = new Builder('sitemap');
  b.text('Sitemap: every page and where it lives', 0, -80, 28);
  const page = (x: number, y: number, w: number, h: number, label: string, bg: string, size: number, dashed = false) =>
    b.box(x, y, w, h, label, { bg, size, dashed });
  const home = page(770, 0, 200, 64, 'Home\n/', BLUE, 18);
  const l2 = (x: number, label: string, dashed = false) => page(x, 160, 180, 60, label, GREEN, 16, dashed);
  const l3 = (x: number, label: string, y = 320) => page(x, y, 160, 56, label, YELLOW, 14);
  const about = l2(0, 'About\n/about');
  const products = l2(390, 'Products\n/products');
  const blog = l2(780, 'Blog\n/blog');
  const account = l2(1170, 'Account\n/account');
  const contact = l2(1560, 'Contact\n/contact', true);
  for (const p of [about, products, blog, account, contact]) b.arrow(home, p);
  const kids = (parent: El, list: El[]) => { for (const k of list) b.arrow(parent, k); };
  const cart = l3(580, 'Cart\n/cart');
  kids(products, [l3(220, 'Category list\n/products?cat='), l3(400, 'Product page\n/products/:slug'), cart]);
  kids(blog, [l3(790, 'Blog post\n/blog/:slug')]);
  const orders = l3(1180, 'Order history\n/account/orders');
  kids(account, [l3(1000, 'Sign in\n/login'), orders, l3(1360, 'Settings\n/settings')]);
  kids(cart, [l3(580, 'Checkout\n/checkout', 480)]);
  kids(orders, [l3(1180, 'Order detail\n/orders/:id', 480)]);
  b.note('One box per page with its URL. Arrows go from parent to child. Dashed box = planned, not built yet.', 0, 590);
  return b.scene();
}

function journey(): Scene {
  const b = new Builder('journey');
  b.text('User journey: first-time customer places an order', 0, -90, 28);
  b.note('Persona: Sam, orders supplies about once a month, mostly on a phone. Goal: reorder in under 2 minutes.', 0, -44);
  const stages = ['1. Discover', '2. Sign up', '3. Browse', '4. Check out', '5. Come back'];
  const rows: Array<[string, string, string[]]> = [
    ['Actions\nwhat they do', WHITE, ['Searches for supplies, finds us on Google', 'Creates an account with email', 'Browses the catalog, adds 3 items to cart', 'Checks out and pays by card', 'Gets an email, reorders next month']],
    ['Thinking\nwhat they feel', VIOLET0, ['"Is this cheaper than the store?"', '"Why do they need my phone number?"', '"Where is the item I bought last time?"', '"Did my payment go through?"', '"That was easy. I will be back."']],
    ['Pain points', PINK, ['Prices hidden until sign-up', 'Form asks for too much', 'Search misses part numbers', 'No order confirmation page', 'No reorder button']],
    ['Opportunities', GREEN, ['Show prices to guests', 'Email-only sign-up', 'Search by part number', 'Clear confirmation and receipt', 'One-tap reorder']],
  ];
  const cw = 230, hw = 170, rh = 130;
  b.box(0, 0, hw, 60, 'Stage', { bg: GREY, round: false, size: 18 });
  stages.forEach((s, i) => b.box(hw + i * cw, 0, cw, 60, s, { bg: BLUE, round: false, size: 18 }));
  rows.forEach(([head, bg, cells], r) => {
    const y = 60 + r * rh;
    b.box(0, y, hw, rh, head, { bg: GREY, round: false, size: 18 });
    cells.forEach((c, i) => b.box(hw + i * cw, y, cw, rh, c, { bg, round: false, size: 16, align: 'left' }));
  });
  return b.scene();
}

function mindmap(): Scene {
  const b = new Builder('mindmap');
  b.text('Mind map', -680, -260, 28);
  const center = b.box(-10, 0, 280, 120, 'Project idea\n(one-line goal)', { type: 'ellipse', bg: YELLOW, size: 20 });
  const branches: Array<[string, string, [string, string]]> = [
    ['Goals', GREEN, ['What success means', 'Metrics to watch']],
    ['Users', BLUE, ['Who they are', 'What they need']],
    ['Features', VIOLET, ['Must have', 'Nice to have']],
    ['Risks', PINK, ['Technical risks', 'Time and budget']],
    ['Tech stack', TEAL, ['Front end', 'Back end and data']],
    ['Timeline', ORANGE, ['Milestones', 'Deadline']],
  ];
  branches.forEach(([name, bg, subs], i) => {
    const right = i < 3;
    const cy = 60 + ((i % 3) - 1) * 170;
    const node = b.box(right ? 420 : -340, cy - 30, 180, 60, name, { bg, size: 20 });
    b.arrow(center, node, undefined, { head: false });
    subs.forEach((s, j) => {
      const leaf = b.box(right ? 720 : -680, cy + (j === 0 ? -55 : 5), 220, 50, s, { size: 16, stroke: '#495057' });
      b.arrow(node, leaf, undefined, { head: false, stroke: '#495057' });
    });
  });
  return b.scene();
}

function kanban(): Scene {
  const b = new Builder('kanban');
  b.text('Kanban board', 0, -90, 28);
  b.note('Yellow = feature, pink = bug, grey = chore. Move cards right as work progresses; keep Doing under its WIP limit.', 0, -44);
  type Card = [string, string, string];
  const F = YELLOW, B = PINK, C = GREY;
  const cols: Array<[string, Card[], string?]> = [
    ['Backlog', [['Export board as PDF', '#web', F], ['Keyboard shortcut help', '#web', F], ['Search across boards', '#server', F], ['Flaky upload test', '#test', B]]],
    ['To do', [['Write API tests for boards', '#server', C], ['Template picker by category', '#web', F], ['Scroll jumps on resize', '#web', B]]],
    ['Doing', [['Phone wireframe template', '#server', F], ['Rate-limit login endpoint', '#server', F]], ' / WIP 3'],
    ['Review', [['Snapshot cleanup script', '#ops', C]]],
    ['Done', [['Board autosave', '#web', F], ['Rename boards', '#web', F], ['Upgrade Excalidraw', '#deps', C]]],
  ];
  cols.forEach(([title, cards, limit = ''], i) => {
    const x = i * 264;
    b.box(x, 0, 240, 640, `${title}  (${cards.length}${limit})`, { bg: GREY0, valign: 'top', size: 20, round: false });
    cards.forEach(([t, tag, bg], j) => b.box(x + 12, 56 + j * 104, 216, 92, `${t}\n${tag}  @owner`, { bg, align: 'left', size: 16 }));
    b.note('+ Add a card', x + 16, 604);
  });
  return b.scene();
}

// ------------------------------------------------------------------------------------------------------------------- UI kit

function uikit(): Scene {
  const b = new Builder('uikit');
  b.text('UI kit: copy any piece (each one is grouped)', 0, -70, 28);
  const heading = (t: string, x: number, y: number) => b.text(t, x, y, 24);
  const caption = (t: string, x: number, y: number) => b.text(t, x, y, 14, 'left', MUTED);

  heading('Buttons', 0, 0);
  ([['Primary', '#4dabf7', undefined], ['Secondary', undefined, undefined], ['Danger', '#ff8787', undefined], ['Disabled', GREY, '#adb5bd']] as const)
    .forEach(([t, bg, color], i) => b.group(() => {
      b.box(i * 190, 40, 160, 48, t, { bg, color, stroke: color });
      caption(`Button / ${t.toLowerCase()}`, i * 190, 96);
    }));

  heading('Text inputs', 0, 150);
  b.group(() => { b.text('Email', 0, 190, 16); b.box(0, 214, 300, 44, 'you@example.com', { align: 'left', size: 16, color: MUTED }); caption('Text input', 0, 266); });
  b.group(() => {
    b.text('Password', 340, 190, 16);
    b.box(340, 214, 300, 44, '********', { align: 'left', size: 16, stroke: RED });
    b.text('At least 8 characters', 340, 266, 14, 'left', RED);
  });
  b.group(() => {
    b.text('Country', 0, 310, 16);
    b.box(0, 334, 300, 44, 'United States', { align: 'left', size: 16 });
    b.text('v', 274, 344, 18);
    caption('Select / dropdown', 0, 386);
  });
  b.group(() => { b.text('Notes', 340, 310, 16); b.box(340, 334, 300, 100, 'Multi-line text...', { align: 'left', valign: 'top', size: 16, color: MUTED }); caption('Text area', 340, 442); });

  heading('Selection controls', 0, 490);
  const check = (y: number, on: boolean, label: string) => b.group(() => {
    b.box(0, y, 22, 22, undefined, { bg: on ? '#4dabf7' : undefined, round: false });
    if (on) b.line(5, y + 11, [[0, 0], [4, 5], [12, -5]]);
    b.text(label, 34, y, 18);
  });
  check(532, true, 'Checkbox, checked');
  check(572, false, 'Checkbox, unchecked');
  const radio = (y: number, on: boolean, label: string) => b.group(() => {
    b.box(0, y, 22, 22, undefined, { type: 'ellipse' });
    if (on) b.box(6, y + 6, 10, 10, undefined, { type: 'ellipse', bg: '#1e1e1e' });
    b.text(label, 34, y, 18);
  });
  radio(612, true, 'Radio, selected');
  radio(652, false, 'Radio, not selected');
  const toggle = (y: number, on: boolean, label: string) => b.group(() => {
    b.box(340, y, 52, 28, undefined, { bg: on ? '#4dabf7' : GREY });
    b.box(on ? 367 : 343, y + 3, 22, 22, undefined, { type: 'ellipse', bg: WHITE });
    b.text(label, 404, y + 2, 18);
  });
  toggle(532, true, 'Toggle, on');
  toggle(582, false, 'Toggle, off');

  heading('Tabs', 0, 710);
  b.group(() => {
    ['Overview', 'Activity', 'Settings'].forEach((t, i) => b.box(i * 140, 750, 140, 44, t, { bg: i === 0 ? BLUE : undefined, size: 18, round: false }));
    b.box(0, 794, 420, 120, 'Tab panel: content for the selected tab', { size: 16, round: false });
    caption('Tabs / first tab selected', 0, 922);
  });

  heading('Card', 800, 0);
  b.group(() => {
    b.box(800, 40, 300, 300, undefined, { bg: WHITE });
    b.box(812, 52, 276, 140, 'Image 16:9', { bg: GREY, size: 16 });
    b.text('Card title', 816, 204, 20);
    b.text('Short supporting text,\nup to two lines.', 816, 234, 16);
    b.box(816, 284, 110, 40, 'Open', { bg: BLUE, size: 16 });
    caption('Card', 800, 348);
  });

  heading('Toasts', 1140, 0);
  ([['Saved. Your changes are live.', GREEN, 'success'], ['Could not save. Try again.', PINK, 'error'], ['Board copied to clipboard.', BLUE, 'info']] as const)
    .forEach(([t, bg, kind], i) => b.group(() => {
      b.box(1140, 40 + i * 100, 340, 56, t, { bg, align: 'left', size: 16 });
      caption(`Toast / ${kind}`, 1140, 100 + i * 100);
    }));

  heading('Table', 800, 390);
  b.group(() => {
    const widths = [200, 140, 160];
    const rows = [['Name', 'Status', 'Updated'], ['Homepage redesign', 'In review', 'Oct 9'], ['API rate limits', 'Done', 'Oct 8'], ['Board templates', 'In progress', 'Oct 10']];
    rows.forEach((row, r) => {
      let x = 800;
      row.forEach((cell, c) => { b.box(x, 430 + r * 44, widths[c], 44, cell, { bg: r === 0 ? GREY : undefined, align: 'left', size: 16, round: false }); x += widths[c]; });
    });
    caption('Table / header + rows', 800, 614);
  });

  heading('Modal', 800, 650);
  b.group(() => {
    b.box(800, 690, 480, 250, undefined, { bg: WHITE });
    b.text('Delete this board?', 824, 710, 22);
    b.box(1236, 704, 32, 32, 'x', { size: 16 });
    b.text('This removes the board file for everyone.\nYou cannot undo this.', 824, 756, 16);
    b.box(1004, 872, 120, 44, 'Cancel', { size: 16 });
    b.box(1140, 872, 120, 44, 'Delete', { bg: '#ff8787', size: 16 });
    caption('Modal / confirm', 800, 948);
  });

  heading('Navigation bar', 0, 1000);
  b.group(() => {
    b.box(0, 1040, 1480, 64, undefined, { bg: WHITE, round: false });
    b.box(16, 1050, 110, 44, 'Logo', { bg: GREY, size: 18 });
    b.text('Home      Boards      Sessions      Settings', 160, 1060, 18);
    b.box(1040, 1050, 300, 44, 'Search', { align: 'left', size: 16, color: MUTED });
    b.box(1410, 1050, 44, 44, 'Me', { type: 'ellipse', bg: VIOLET, size: 14 });
    caption('Navigation bar', 0, 1112);
  });
  return b.scene();
}

export const TEMPLATES: BoardTemplate[] = [
  { id: 'blank', category: 'Basics', name: 'Blank board', description: 'An empty canvas.', scene: blank },
  { id: 'phone', category: 'Wireframes', name: 'Phone screen', description: 'Android phone frame with status bar, app bar, search, cards, floating action button and bottom navigation.', scene: phone },
  { id: 'tablet', category: 'Wireframes', name: 'Tablet screen', description: 'Landscape tablet with a navigation drawer, a list pane and a detail pane.', scene: tablet },
  { id: 'desktop', category: 'Wireframes', name: 'Desktop web page', description: 'Full marketing-style page: header and nav, hero, three feature cards and a footer.', scene: desktop },
  { id: 'wireframe', category: 'Wireframes', name: 'Web app wireframe', description: 'Browser frame with header, side navigation, content blocks and a button.', scene: wireframe },
  { id: 'flowchart', category: 'Diagrams', name: 'Flowchart', description: 'Start and end ovals, process steps and a yes/no decision with a loop back.', scene: flowchart },
  { id: 'sequence', category: 'Diagrams', name: 'Sequence diagram', description: 'Four participants with lifelines and numbered requests and responses.', scene: sequence },
  { id: 'architecture', category: 'Diagrams', name: 'System architecture', description: 'Clients, Apache, app server, worker, database, queue and an external API in grouped zones.', scene: architecture },
  { id: 'dataflow', category: 'Diagrams', name: 'Data flow diagram', description: 'Source, process and store boxes joined by labelled arrows.', scene: dataflow },
  { id: 'erd', category: 'Diagrams', name: 'Database ERD', description: 'Three tables with columns and one-to-many relationships.', scene: erd },
  { id: 'sitemap', category: 'Planning', name: 'Sitemap', description: 'Tree of pages with their URLs, from the home page down.', scene: sitemap },
  { id: 'journey', category: 'Planning', name: 'User journey map', description: 'Five stages across; actions, thoughts, pain points and opportunities down.', scene: journey },
  { id: 'mindmap', category: 'Planning', name: 'Mind map', description: 'Central idea with six branches and two sub-points each.', scene: mindmap },
  { id: 'kanban', category: 'Planning', name: 'Kanban board', description: 'Backlog, To do, Doing, Review and Done columns with example cards.', scene: kanban },
  { id: 'uikit', category: 'UI kit', name: 'UI kit', description: 'Grouped, labelled pieces to copy: buttons, inputs, select, checkbox, radio, toggle, tabs, card, table, modal, toasts, nav bar.', scene: uikit },
];
