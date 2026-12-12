import path from 'node:path';
import type { CDPSession, Page, Response } from 'playwright-core';
import { isCodeWorksAddress, normalizeUrl } from './browser.js';
import { guardWebSockets, heldMessages } from '../lib/pageWebSockets.js';
import type { OurServer, VHost } from './localSites.js';
import { boxName } from '../lib/owner.js';

/**
 * Design board "Import page": open a live page in the server-side browser, read its visible layout and describe it
 * as boxes the board can draw as editable shapes (landmarks, cards, headings, text, controls, images, tables, lists),
 * each with its exact place on the page, a few basic styles and a CSS selector, plus a screenshot of the same area.
 *
 * Two halves. collectLayout() runs inside the page (sent there as source text, so it is self-contained) and only
 * measures. Everything that decides (what kind each box is, which boxes are worth keeping, selectors, colours, which
 * file serves the page) is plain Node code below, tested with fake inputs.
 *
 * A capture only reads: it opens the address with a GET, never clicks or types, holds back every request that would
 * send data (POST/PUT/PATCH/DELETE, beacons, messages on live connections), and never records what is in a form field
 * (password fields least of all): only the labels and placeholders the page gives them.
 */

export const MAX_NODES = 600;
export const MAX_FULL_PAGE_HEIGHT = 8000;
export const MAX_SCREENSHOT_BYTES = 12 * 1024 * 1024;
export const MAX_ELEMENTS = 15_000;
/** Elements looked at (bounds the time a huge page takes); only those that show, and their ancestors, are kept. */
export const MAX_VISITS = 60_000;
export const TEXT_MAX = 120;
export const LOAD_TIMEOUT_MS = 30_000;
const IDLE_WAIT_MS = 15_000;
const SETTLE_MS = 500;
const READ_TIMEOUT_MS = 15_000;
const SHOT_TIMEOUT_MS = 20_000;

export type NodeKind = 'header' | 'nav' | 'main' | 'aside' | 'footer' | 'section' | 'form' | 'card' | 'heading' | 'text' | 'button'
  | 'link' | 'input' | 'select' | 'textarea' | 'checkbox' | 'radio' | 'image' | 'icon' | 'table' | 'row' | 'cell' | 'list' | 'item' | 'container';

export interface Rect { x: number; y: number; w: number; h: number }

export interface NodeStyle {
  bg?: string; fg?: string; border?: string; radius?: number; fontSize?: number; fontWeight?: number; align?: 'left' | 'center' | 'right';
  /** extras */ borderWidth?: number; shadow?: boolean;
  /** bg stands for a gradient (the average of its colours) */ gradient?: boolean;
  /** CSS text-transform: `text` is as written in the source; the page shows it transformed */ textTransform?: 'uppercase' | 'lowercase' | 'capitalize';
}

export interface CaptureNode {
  id: string;
  parent?: string;
  kind: NodeKind;
  tag: string;
  /** CSS px, page coordinates, inside the captured area */
  rect: Rect;
  text?: string;
  placeholder?: string;
  level?: number;
  checked?: boolean;
  /** same-origin links only: path (+ query without secrets, + #fragment) */
  href?: string;
  style: NodeStyle;
  selector: string;
  /** Form controls: the text of their <label> (or aria-label/title). Never what is typed in them. */
  label?: string;
  /** input/select/textarea: the input type (text, password, email, select, textarea...) */
  inputType?: string;
  /** Where the words themselves sit (tighter than rect for blocks and buttons). */
  textRect?: Rect;
  /** A link/button inside running text: its words are also in the enclosing text node, so draw it without text. */
  inline?: boolean;
  /** Stays on screen while the page scrolls. */
  position?: 'fixed' | 'sticky';
}

export interface SourceInfo { file: string | null; project: string | null; projectName?: string; how: string }

export interface CaptureResult {
  url: string;
  finalUrl: string;
  title: string;
  /** ISO 8601 */
  capturedAt: string;
  viewport: { width: number; height: number };
  /** Size of the captured area (= the screenshot, in CSS px). Node rects are inside it. */
  page: { width: number; height: number };
  /** base64 PNG of exactly the captured area */
  screenshot?: string;
  nodes: CaptureNode[];
  truncated: boolean;
  source?: SourceInfo;
  /** extras */
  status?: number;
  /** the page's background colour (hex), for the frame */
  background?: string;
  /** the whole document; `page` is what was captured of it */
  docSize: { width: number; height: number };
  /** plain-language remarks for the owner: redirected, cut at 8000 px, requests held back... */
  notes: string[];
}

export class CaptureError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/* ------------------------------------------------------------------------------------------------------------------
 * In the page
 * ------------------------------------------------------------------------------------------------------------------ */

export type Box = [number, number, number, number];

/** One element as the page reports it. Every rendered element gets one (selectors need the whole chain); `v` marks those that show. */
export interface RawEl {
  /** the DOM parent's index (-1 for <body>) */ p: number;
  tag: string;
  /** 1-based :nth-of-type position, and how many siblings share the tag */ nth: number; nthOf: number;
  id?: string; idU?: boolean; cls?: string[];
  /** a landmark tag that occurs once in the document */ tagU?: boolean;
  /** shows: rendered, at least 1 px, visible, inside the captured area (and its scroll panels) */ v?: boolean;
  /** what shows of it, page coordinates */ r?: Box;
  display?: string; pos?: string; role?: string;
  /** its words: a label for headings, buttons, links, cells...; for other blocks the text it holds itself */ text?: string;
  /** where those words sit */ tr?: Box;
  /** when boxes (inputs, badges, blocks) split its words into separate pieces: each piece and where it sits */ runs?: Array<{ text: string; r: Box }>;
  /** its words also belong to an enclosing text (a link inside a sentence) */ absorbed?: boolean;
  /** aria-label / aria-labelledby / title */ name?: string;
  type?: string; placeholder?: string; label?: string; checked?: boolean; href?: string; level?: number; alt?: string;
  /** colours as rgb()/rgba() strings */ bg?: string; fg?: string; bd?: string; bdw?: number; bdAll?: boolean;
  rad?: number; shadow?: boolean; bgImg?: boolean; glyph?: boolean;
  /** the background is a gradient; bg is the average of its colours */ grad?: boolean;
  fs?: number; fw?: number; ta?: string; rtl?: boolean; tt?: 'uppercase' | 'lowercase' | 'capitalize';
  /** sets cursor:pointer itself */ ptr?: boolean; tab?: boolean; onclick?: boolean; editable?: boolean;
}

export interface RawCapture {
  els: RawEl[];
  /** stopped at maxEls */ truncated: boolean;
  /** html/body background */ bg?: string;
  /** the biggest panel that scrolls inside the page and hides content */ scrollPanel?: { w: number; h: number; hidden: number };
}

export interface CollectOptions { area: { x: number; y: number; w: number; h: number }; maxEls: number; maxVisits: number; textMax: number }

/**
 * Runs IN THE PAGE (sent as source text: no references to anything outside this function). Walks the rendered DOM
 * from <body> and measures every element: box, colours, fonts, words, form-control labels. Reads only; it never
 * reads what is typed into a field.
 */
export function collectLayout(o: CollectOptions): RawCapture {
  const AREA: Box = [o.area.x, o.area.y, o.area.w, o.area.h];
  const sx = window.scrollX;
  const sy = window.scrollY;
  const els: RawEl[] = [];
  let visits = 0;
  let truncated = false;
  let scrollPanel: RawCapture['scrollPanel'];
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'base', 'datalist', 'br', 'wbr']);
  const LEAF = new Set(['svg', 'img', 'picture', 'video', 'audio', 'canvas', 'iframe', 'frame', 'object', 'embed', 'select', 'textarea', 'input', 'progress', 'meter', 'math']);
  const LANDMARK = new Set(['header', 'nav', 'main', 'aside', 'footer', 'form']);
  const ABSORB = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'button', 'summary', 'legend', 'caption', 'label']);
  const CLICKY = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'checkbox', 'radio', 'treeitem']);
  const CELLISH = new Set(['td', 'th', 'li', 'dt', 'dd']);
  const CELL_ROLES = new Set(['cell', 'gridcell', 'columnheader', 'rowheader', 'listitem']);
  const STRUCT = 'h1,h2,h3,h4,h5,h6,p,ul,ol,dl,table,section,article,blockquote,pre,form,fieldset,header,footer,nav,aside,main';
  const INTERACTIVE = 'a[href],button,input,select,textarea,[role=button],[role=link],[contenteditable=""],[contenteditable=true]';

  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const cut = (s: string) => (s.length > o.textMax ? s.slice(0, o.textMax - 1) + '…' : s);
  const inter = (a: Box, b: Box): Box | null => {
    const x = Math.max(a[0], b[0]);
    const y = Math.max(a[1], b[1]);
    const r = Math.min(a[0] + a[2], b[0] + b[2]);
    const btm = Math.min(a[1] + a[3], b[1] + b[3]);
    return r - x >= 1 && btm - y >= 1 ? [x, y, r - x, btm - y] : null;
  };
  const union = (a: Box, b: Box): Box => {
    const x = Math.min(a[0], b[0]);
    const y = Math.min(a[1], b[1]);
    return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
  };
  const onPage = (b: DOMRect): Box => [b.left + sx, b.top + sy, b.width, b.height];
  const rnd = (r: Box): Box => [Math.round(r[0]), Math.round(r[1]), Math.round(r[2]), Math.round(r[3])];

  const idCount = new Map<string, number>();
  for (const e of Array.from(document.querySelectorAll('[id]'))) idCount.set(e.id, (idCount.get(e.id) ?? 0) + 1);

  /** Text of an element, skipping what form controls hold (option lists, textarea contents). */
  const textOf = (root: Element): string => {
    let s = '';
    const walk = (n: Node) => {
      for (const c of Array.from(n.childNodes)) {
        if (s.length > 400) return;
        if (c.nodeType === 3) s += c.nodeValue ?? '';
        else if (c.nodeType === 1) {
          const t = (c as Element).tagName;
          if (t === 'SELECT' || t === 'TEXTAREA' || t === 'OPTION' || t === 'DATALIST' || t === 'SCRIPT' || t === 'STYLE' || t === 'TEMPLATE') continue;
          if (t === 'BR') s += ' ';
          walk(c);
        }
      }
    };
    walk(root);
    return squash(s);
  };
  const labelFor = new Map<string, string>();
  for (const l of Array.from(document.querySelectorAll('label[for]'))) {
    const f = l.getAttribute('for');
    if (f && !labelFor.has(f)) labelFor.set(f, textOf(l));
  }
  const named = (el: Element): string => {
    const a = squash(el.getAttribute('aria-label') ?? '');
    if (a) return a;
    const ids = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
    const by = squash(ids.map((id) => { const t = document.getElementById(id); return t ? textOf(t) : ''; }).join(' '));
    return by || squash(el.getAttribute('title') ?? '');
  };

  // Any CSS colour (oklch(), color-mix(), lab()...) to rgba(), by painting one pixel on a canvas that is never attached.
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const colorCache = new Map<string, string>();
  const color = (c: string | null | undefined): string | undefined => {
    if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return undefined;
    if (c.startsWith('rgb')) return c;
    let v = colorCache.get(c);
    if (v === undefined) {
      v = '';
      if (g) {
        g.clearRect(0, 0, 1, 1);
        g.fillStyle = '#000';
        g.fillStyle = c;
        g.fillRect(0, 0, 1, 1);
        const d = g.getImageData(0, 0, 1, 1).data;
        v = d[3] === 0 ? '' : `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${Math.round((d[3] / 255) * 1000) / 1000})`;
      }
      colorCache.set(c, v);
    }
    return v || undefined;
  };
  /** A gradient background as one colour: the average of its colour stops. */
  const gradientColor = (img: string | null | undefined): string | undefined => {
    if (!img || !img.includes('gradient(')) return undefined;
    const sum = [0, 0, 0, 0];
    let n = 0;
    for (const f of (img.match(/(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi) ?? []).slice(0, 16)) {
      const m = /rgba?\(([^)]+)\)/.exec(color(f) ?? '');
      if (!m) continue;
      const v = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      if (v.length < 3 || v.some((x) => !Number.isFinite(x))) continue;
      sum[0] += v[0]; sum[1] += v[1]; sum[2] += v[2]; sum[3] += v.length > 3 ? v[3] : 1;
      n++;
    }
    return n ? `rgba(${Math.round(sum[0] / n)}, ${Math.round(sum[1] / n)}, ${Math.round(sum[2] / n)}, ${Math.round((sum[3] / n) * 1000) / 1000})` : undefined;
  };

  // Words belong to the nearest block around them ("owner"); headings, buttons, simple links and cells take all the
  // words inside them ("absorber"), so a label is one piece of text, not one per <span>. Boxes in between (inputs,
  // badges, blocks) split an owner's words into separate runs.
  const own = new Map<number, { runs: Array<{ s: string; r: Box | null }>; open: boolean }>();
  const breakRun = (owner: number) => { const a = own.get(owner); if (a) a.open = false; };
  const range = document.createRange();
  const textBox = (n: Node, clip: Box): Box | null => {
    range.selectNodeContents(n);
    const b = range.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) return null;
    return inter(onPage(b), clip);
  };
  const addText = (owner: number, n: Node, clip: Box) => {
    const t = n.nodeValue ?? '';
    let acc = own.get(owner);
    if (!t.trim()) { if (acc && acc.open && t) acc.runs[acc.runs.length - 1].s += ' '; return; }
    const r = textBox(n, clip);
    if (!r) return;
    if (!acc) own.set(owner, (acc = { runs: [], open: false }));
    if (!acc.open) { acc.runs.push({ s: '', r: null }); acc.open = true; }
    const run = acc.runs[acc.runs.length - 1];
    run.s += t;
    run.r = run.r ? union(run.r, r) : r;
  };

  /** Measures `el` and its subtree. Returns true when it is a box in the flow (not inline), which splits the words around it. */
  const visit = (el: Element, p: number, nth: number, nthOf: number, clip: Box, owner: number, absorber: number, parentPtr: boolean): boolean => {
    if (els.length >= o.maxEls || visits >= o.maxVisits) { truncated = true; return false; }
    visits++;
    const tag = el.tagName.toLowerCase();
    if (SKIP.has(tag)) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return false;
    if (tag === 'input' && (el as HTMLInputElement).type === 'hidden') return false;
    const contents = cs.display === 'contents';
    const inline = contents || cs.display === 'inline';
    if (!inline && owner >= 0) breakRun(owner);
    const i = els.length;
    const rec: RawEl = { p, tag, nth, nthOf };
    els.push(rec);
    if (el.id) { rec.id = el.id; if (idCount.get(el.id) === 1) rec.idU = true; }
    if (el.classList && el.classList.length) rec.cls = Array.from(el.classList).slice(0, 8);
    if (LANDMARK.has(tag) && document.getElementsByTagName(tag).length === 1) rec.tagU = true;
    if (Number(cs.opacity) === 0) { els.pop(); return !inline; } // nothing inside it can show
    const myClip: Box = cs.position === 'fixed' ? AREA : clip;
    const b = contents ? null : el.getBoundingClientRect();
    const vis = b && b.width >= 1 && b.height >= 1 && cs.visibility === 'visible' ? inter(onPage(b), myClip) : null;
    const role = (el.getAttribute('role') ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '';
    const he = el as HTMLElement;
    const editable = !!he.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable);
    let ownerHere = owner;
    let absorberHere = absorber;
    if (absorber < 0 && !inline && vis) {
      ownerHere = i;
      if (ABSORB.has(tag) || role === 'heading') absorberHere = i;
      else if ((tag === 'a' || CLICKY.has(role)) && !el.querySelector(STRUCT)) absorberHere = i;
      else if ((CELLISH.has(tag) || CELL_ROLES.has(role)) && !el.querySelector(STRUCT) && !el.querySelector(INTERACTIVE)) absorberHere = i;
    }
    const ptr = cs.cursor === 'pointer';
    if (vis && b) {
      rec.v = true;
      rec.r = rnd(vis);
      if (absorber >= 0 || (inline && owner >= 0)) rec.absorbed = true;
      rec.display = cs.display;
      if (cs.position === 'fixed' || cs.position === 'sticky') rec.pos = cs.position;
      if (role) rec.role = role;
      const bg = color(cs.backgroundColor);
      const grad = bg ? undefined : gradientColor(cs.backgroundImage);
      if (bg || grad) rec.bg = bg ?? grad;
      if (grad) rec.grad = true;
      if (cs.backgroundImage && cs.backgroundImage.includes('url(')) rec.bgImg = true;
      let bw = 0;
      let bc: string | undefined;
      let all = true;
      for (const s of ['top', 'right', 'bottom', 'left']) {
        const w = parseFloat(cs.getPropertyValue(`border-${s}-width`)) || 0;
        const st = cs.getPropertyValue(`border-${s}-style`);
        const col = w > 0 && st !== 'none' && st !== 'hidden' ? color(cs.getPropertyValue(`border-${s}-color`)) : undefined;
        if (!col) { all = false; continue; }
        if (w > bw) { bw = w; bc = col; }
      }
      if (bc) { rec.bd = bc; rec.bdw = Math.round(bw * 10) / 10; if (all) rec.bdAll = true; }
      const radRaw = cs.borderTopLeftRadius || '0';
      let rad = parseFloat(radRaw) || 0;
      if (radRaw.includes('%')) rad = (Math.min(b.width, b.height) * rad) / 100;
      if (rad > 0) rec.rad = Math.round(Math.min(rad, Math.min(b.width, b.height) / 2));
      if (cs.boxShadow && cs.boxShadow !== 'none') rec.shadow = true;
      const fg = color(cs.color);
      if (fg) rec.fg = fg;
      const fs = Math.round((parseFloat(cs.fontSize) || 0) * 10) / 10;
      if (fs) rec.fs = fs;
      const fw = parseInt(cs.fontWeight, 10);
      if (fw) rec.fw = fw;
      rec.ta = cs.textAlign;
      if (cs.textTransform === 'uppercase' || cs.textTransform === 'lowercase' || cs.textTransform === 'capitalize') rec.tt = cs.textTransform;
      if (cs.direction === 'rtl') rec.rtl = true;
      if (ptr && !parentPtr) rec.ptr = true;
      if (el.hasAttribute('tabindex') && he.tabIndex >= 0) rec.tab = true;
      if (el.hasAttribute('onclick')) rec.onclick = true;
      if (editable) rec.editable = true;
      const name = named(el);
      if (name) rec.name = cut(name);
      const lvl = /^h([1-6])$/.exec(tag);
      if (lvl) rec.level = Number(lvl[1]);
      const al = Number(el.getAttribute('aria-level'));
      if (role === 'heading' && al >= 1 && al <= 6) rec.level = al;
      if (tag === 'a' && el.hasAttribute('href')) rec.href = (el as HTMLAnchorElement).href;
      if (tag === 'img' || tag === 'area') { const a = squash(el.getAttribute('alt') ?? ''); if (a) rec.alt = cut(a); }
      if (tag === 'svg') { const t = el.querySelector('title'); const a = t ? squash(t.textContent ?? '') : ''; if (a) rec.alt = cut(a); }
      if (tag === 'input' || tag === 'select' || tag === 'textarea') {
        const inp = el as HTMLInputElement;
        const type = tag === 'input' ? (inp.type || 'text').toLowerCase() : tag;
        rec.type = type;
        const ph = squash(el.getAttribute('placeholder') ?? '');
        if (ph) rec.placeholder = cut(ph);
        const wrap = el.closest('label');
        const lab = (el.id ? labelFor.get(el.id) : '') || (wrap ? textOf(wrap) : '') || name;
        if (lab) rec.label = cut(lab);
        if (type === 'checkbox' || type === 'radio') rec.checked = inp.checked;
        else if (type === 'submit' || type === 'reset' || type === 'button') {
          const t = squash(el.getAttribute('value') ?? (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : ''));
          if (t) rec.text = cut(t);
        } else if (type === 'image') { const a = squash(el.getAttribute('alt') ?? ''); if (a) rec.alt = cut(a); }
        else if (tag === 'select') {
          const s = el as unknown as HTMLSelectElement;
          const opt = s.multiple ? null : s.selectedOptions[0];
          const t = opt ? squash(opt.text) : '';
          if (t) rec.text = cut(t);
        }
        // Never the value of a text field, a textarea or a password field: only what the page labels them with.
      }
      if (role === 'checkbox' || role === 'switch' || role === 'radio' || role === 'menuitemcheckbox' || role === 'menuitemradio') rec.checked = el.getAttribute('aria-checked') === 'true';
      if (b.width <= 64 && b.height <= 64 && !el.children.length && !squash(el.textContent ?? '')) {
        const glyph = (pe: string) => { const c = getComputedStyle(el, pe).content; return !!c && c !== 'none' && c !== 'normal' && c !== '""' && c !== "''"; };
        if (glyph('::before') || glyph('::after')) rec.glyph = true;
      }
    }
    if (!LEAF.has(tag) && !editable) {
      let kidClip = myClip;
      if (b && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) {
        kidClip = inter(onPage(b), myClip) ?? [0, 0, 0, 0];
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40 && vis && vis[2] * vis[3] > AREA[2] * AREA[3] * 0.2) {
          const hidden = el.scrollHeight - el.clientHeight;
          if (!scrollPanel || hidden > scrollPanel.hidden) scrollPanel = { w: Math.round(vis[2]), h: Math.round(vis[3]), hidden };
        }
      }
      const counts = new Map<string, number>();
      for (const k of Array.from(el.children)) counts.set(k.tagName, (counts.get(k.tagName) ?? 0) + 1);
      const seen = new Map<string, number>();
      const textShows = cs.visibility === 'visible';
      for (const n of Array.from(el.childNodes)) {
        if (n.nodeType === 3) { if (textShows && ownerHere >= 0) addText(ownerHere, n, kidClip); continue; }
        if (n.nodeType !== 1) continue;
        const k = n as Element;
        const c = (seen.get(k.tagName) ?? 0) + 1;
        seen.set(k.tagName, c);
        if (k.tagName === 'BR') { const a = own.get(ownerHere); if (a && a.open) a.runs[a.runs.length - 1].s += ' '; continue; }
        if (visit(k, i, c, counts.get(k.tagName) ?? 1, kidClip, ownerHere, absorberHere, ptr) && ownerHere >= 0) breakRun(ownerHere);
      }
    }
    if (rec.v && rec.text === undefined && !editable) {
      const a = own.get(i);
      const runs: Array<{ text: string; r: Box }> = [];
      for (const x of a ? a.runs : []) { const t = cut(squash(x.s)); if (t && x.r) runs.push({ text: t, r: rnd(x.r) }); }
      const all = runs.reduce<Box | null>((u, x) => (u ? union(u, x.r) : x.r), null);
      // The words as written in the page's source (not as text-transform shows them: easier to find).
      if (absorberHere === i && absorber < 0) {
        const t = runs.length ? cut(runs.map((x) => x.text).join(' ')) : cut(squash(he.innerText ?? textOf(el)));
        if (t) rec.text = t;
        if (all) rec.tr = rnd(all);
      } else if (ownerHere === i && runs.length && all) {
        rec.text = cut(runs.map((x) => x.text).join(' '));
        rec.tr = rnd(all);
        if (runs.length > 1) rec.runs = runs.slice(0, 20);
      }
      if (!rec.text && (tag === 'a' || tag === 'button' || tag === 'summary' || CLICKY.has(role))) {
        const img = el.querySelector('img[alt]');
        const t = squash(he.innerText ?? '') || rec.name || squash(img ? img.getAttribute('alt') ?? '' : '');
        if (t) rec.text = cut(t);
      }
    }
    // Keep only what shows and the ancestors of what shows (selectors need the chain).
    if (!rec.v && els.length === i + 1) { els.pop(); own.delete(i); }
    return !inline;
  };

  const root = document.body ?? document.documentElement;
  if (root) visit(root, -1, 1, 1, AREA, -1, -1, false);
  const pageBg = (el: Element | null) => { if (!el) return undefined; const c = getComputedStyle(el); return color(c.backgroundColor) ?? gradientColor(c.backgroundImage); };
  const bg = pageBg(document.documentElement) ?? pageBg(document.body);
  return { els, truncated, bg, scrollPanel };
}

export interface PreparedPage { moved: boolean; title: string; doc: { w: number; h: number }; view: { w: number; h: number }; scroll?: { x: number; y: number } }

/**
 * Runs IN THE PAGE: back to the top (a page may have jumped to an anchor), web fonts loaded, then the sizes.
 * keepScroll: leave it where it is (a Browser window's live tab), and report where that is.
 */
export async function preparePage(o: { fontWaitMs: number; keepScroll?: boolean }): Promise<PreparedPage> {
  const scroll = { x: window.scrollX, y: window.scrollY };
  const moved = !o.keepScroll && (scroll.x !== 0 || scroll.y !== 0);
  if (moved) window.scrollTo({ left: 0, top: 0, behavior: 'instant' as ScrollBehavior });
  try { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, o.fontWaitMs))]); } catch { /* no font loading API */ }
  await new Promise((r) => setTimeout(r, 50));
  const de = document.documentElement;
  const b = document.body;
  return {
    moved, title: document.title,
    doc: { w: Math.max(de.scrollWidth, b ? b.scrollWidth : 0), h: Math.max(de.scrollHeight, b ? b.scrollHeight : 0) },
    view: { w: window.innerWidth, h: window.innerHeight },
    ...(o.keepScroll ? { scroll } : {}),
  };
}

/**
 * Source text for the page. Dev and test builds (esbuild) may insert calls to a `__name` helper inside functions;
 * the wrapper defines it so the same source runs either way.
 */
const pageScript = (fn: (o: never) => unknown) => `function (o) { var __name = function (f) { return f; }; return (${fn.toString()})(o); }`;
export const COLLECT_SRC = pageScript(collectLayout);
export const PREPARE_SRC = pageScript(preparePage);

/* ------------------------------------------------------------------------------------------------------------------
 * Pure helpers (Node)
 * ------------------------------------------------------------------------------------------------------------------ */

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];
const WHITE: RGB = [255, 255, 255];
const clamp255 = (v: number) => Math.max(0, Math.min(255, v));

/** rgb()/rgba() (comma or space syntax, % channels), #rgb[a]/#rrggbb[aa], color(srgb r g b / a), transparent → RGBA. */
export function parseColor(css: string | null | undefined): RGBA | null {
  if (!css) return null;
  const s = css.trim().toLowerCase();
  if (s === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (k: number) => parseInt(h.slice(k, k + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const alpha = (v: string | undefined) => (v === undefined ? 1 : v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v));
  m = /^rgba?\(\s*([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const ch = (v: string) => (v.endsWith('%') ? (parseFloat(v) * 255) / 100 : parseFloat(v));
    const out: RGBA = [ch(parts[0]), ch(parts[1]), ch(parts[2]), alpha(parts[3])];
    return out.every(Number.isFinite) ? [clamp255(out[0]), clamp255(out[1]), clamp255(out[2]), Math.max(0, Math.min(1, out[3]))] : null;
  }
  m = /^color\(\s*srgb\s+([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const ch = (v: string) => (v.endsWith('%') ? (parseFloat(v) * 255) / 100 : parseFloat(v) * 255);
    const out: RGBA = [ch(parts[0]), ch(parts[1]), ch(parts[2]), alpha(parts[3])];
    return out.every(Number.isFinite) ? [clamp255(out[0]), clamp255(out[1]), clamp255(out[2]), Math.max(0, Math.min(1, out[3]))] : null;
  }
  return null;
}

/** A colour painted over an opaque one. */
export function blendOver(c: RGBA, under: RGB): RGB {
  const a = c[3];
  return [c[0] * a + under[0] * (1 - a), c[1] * a + under[1] * (1 - a), c[2] * a + under[2] * (1 - a)];
}

export function toHex(c: RGB): string {
  return '#' + c.map((v) => Math.round(clamp255(v)).toString(16).padStart(2, '0')).join('');
}

/** A CSS colour as the opaque hex it shows as over `under`; undefined for transparent (or unreadable) colours. */
export function colorHex(css: string | null | undefined, under: RGB = WHITE): string | undefined {
  const c = parseColor(css);
  if (!c || c[3] <= 0.02) return undefined;
  return toHex(blendOver(c, under));
}

const colorDistance = (a: RGB, b: RGB) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/** CSS.escape for identifiers (CSSOM spec), for ids and class names in selectors. */
export function cssEscape(s: string): string {
  let out = '';
  for (let k = 0; k < s.length; k++) {
    const ch = s.charAt(k);
    const code = s.charCodeAt(k);
    if (code === 0) { out += '�'; continue; }
    if ((code >= 0x01 && code <= 0x1f) || code === 0x7f || (k === 0 && code >= 0x30 && code <= 0x39) || (k === 1 && code >= 0x30 && code <= 0x39 && s.charCodeAt(0) === 0x2d)) {
      out += `\\${code.toString(16)} `;
      continue;
    }
    if (k === 0 && s.length === 1 && code === 0x2d) { out += `\\${ch}`; continue; }
    if (code >= 0x80 || code === 0x2d || code === 0x5f || (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) { out += ch; continue; }
    out += `\\${ch}`;
  }
  return out;
}

/** Ids that frameworks generate (React useId, Ember, Radix...) or that carry record numbers: not used as anchors. */
export function stableId(id: string): boolean {
  if (!id || id.length > 60) return false;
  if (/[:\s]/.test(id)) return false;
  if (/^(ember|ext-gen|yui_|ui-id-|radix-|headlessui-|mui-|react-|downshift-|rc[-_]|__|fui-|aria-|cdk-|mat-)/i.test(id)) return false;
  if (/\d{4,}/.test(id) || /[0-9a-f]{8}-?[0-9a-f]{4}/i.test(id)) return false;
  return true;
}

const STATE_CLASS = /^(is-|has-)?(active|current|selected|open|opened|show|shown|hidden|visible|disabled|focus|focused|hover|hovered|expanded|collapsed|loading|loaded|checked|in|fade|ng-[\w-]+)$/i;
/** Class names worth putting in a selector: not generated hashes (CSS modules, styled-components, Griffel...) or states. */
export function stableClass(c: string): boolean {
  if (!c || c.length > 40 || !/^-?[A-Za-z_][\w-]*$/.test(c)) return false;
  if (c.startsWith('_') || STATE_CLASS.test(c)) return false;
  if (/^(css|sc|jsx|emotion|svelte|astro)-/i.test(c)) return false; // CSS-in-JS / scoped-style hashes
  if (/^[A-Za-z0-9-]+_[A-Za-z0-9-]+__[A-Za-z0-9_-]{5}$/.test(c) || /\d{3,}/.test(c)) return false; // CSS modules: Home_main__nLjiQ
  if (/^[a-z]{1,3}\d[a-z\d]{3,}$/i.test(c) && !c.includes('-')) return false; // atomic CSS hashes: r1alrhcs, f22iagw, x1n2onr6
  return true;
}

export type SelectorStep = Pick<RawEl, 'p' | 'tag' | 'id' | 'idU' | 'cls' | 'nth' | 'nthOf' | 'tagU'>;

/** One step: tag + up to 2 stable classes + :nth-of-type when siblings share the tag. */
export function selectorStep(e: SelectorStep): string {
  const cls = (e.cls ?? []).filter(stableClass).slice(0, 2).map((c) => '.' + cssEscape(c)).join('');
  return `${e.tag}${cls}${e.nthOf > 1 ? `:nth-of-type(${e.nth})` : ''}`;
}

/**
 * A CSS selector that matches exactly element i: its id when unique and stable; otherwise a child chain of steps
 * from the nearest element with one (or a landmark that occurs once, or <body>). Unique by construction.
 */
export function selectorFor(els: ReadonlyArray<SelectorStep>, i: number): string {
  const parts: string[] = [];
  for (let j = i, guard = 0; j >= 0 && j < els.length && guard < 500; j = els[j].p, guard++) {
    const e = els[j];
    if (e.id && e.idU && stableId(e.id)) { parts.unshift(`#${cssEscape(e.id)}`); break; }
    if (e.tag === 'body' || e.tag === 'html' || e.tagU) { parts.unshift(e.tag); break; }
    parts.unshift(selectorStep(e));
  }
  return parts.join(' > ');
}

const ROLE_KIND: Record<string, NodeKind> = {
  banner: 'header', navigation: 'nav', main: 'main', complementary: 'aside', contentinfo: 'footer', region: 'section', form: 'form', search: 'form',
  heading: 'heading', button: 'button', link: 'link', tab: 'button', menuitem: 'button',
  textbox: 'input', searchbox: 'input', spinbutton: 'input', slider: 'input', combobox: 'select', listbox: 'select',
  checkbox: 'checkbox', switch: 'checkbox', menuitemcheckbox: 'checkbox', radio: 'radio', menuitemradio: 'radio',
  img: 'image', image: 'image',
  table: 'table', grid: 'table', treegrid: 'table', row: 'row', cell: 'cell', gridcell: 'cell', columnheader: 'cell', rowheader: 'cell',
  list: 'list', menu: 'list', menubar: 'list', tablist: 'list', tree: 'list', radiogroup: 'list', listitem: 'item', treeitem: 'item', option: 'item',
  dialog: 'card', alertdialog: 'card', tabpanel: 'section', article: 'section',
};
const TAG_KIND: Record<string, NodeKind> = {
  header: 'header', nav: 'nav', main: 'main', aside: 'aside', footer: 'footer', form: 'form', search: 'form',
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  button: 'button', summary: 'button', select: 'select', textarea: 'textarea',
  table: 'table', tr: 'row', td: 'cell', th: 'cell', ul: 'list', ol: 'list', dl: 'list', menu: 'list', li: 'item', dt: 'item', dd: 'item',
  p: 'text', label: 'text', blockquote: 'text', pre: 'text', figcaption: 'text', caption: 'text', legend: 'text',
};
const MEDIA = new Set(['img', 'svg', 'picture', 'canvas', 'video', 'object', 'embed']);

const inputKind = (type = 'text'): NodeKind =>
  type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : ['submit', 'button', 'reset', 'image'].includes(type) ? 'button' : 'input';

/** Does the box show as a box of its own: a shadow, a full border, or a background that differs from what is under it? */
export function hasVisualBox(e: Pick<RawEl, 'shadow' | 'bd' | 'bdAll' | 'bdw' | 'bg'>, under: RGB): boolean {
  if (e.shadow) return true;
  if (e.bd && e.bdAll && (e.bdw ?? 0) >= 1) return true;
  const c = parseColor(e.bg);
  return !!c && c[3] >= 0.05 && colorDistance(blendOver(c, under), under) > 12;
}

/** What a shown element is on the board. null: not drawn (body). */
export function classify(e: RawEl, o: { visual: boolean; areaW: number }): NodeKind | null {
  if (e.tag === 'body' || e.tag === 'html') return null;
  const w = e.r?.[2] ?? 0;
  const h = e.r?.[3] ?? 0;
  const small = w <= 40 && h <= 40;
  const boxy = (wide: NodeKind, narrow: NodeKind) => (o.visual && w < o.areaW * 0.97 ? narrow : wide);
  if (e.editable) return 'textarea';
  if (e.tag === 'input') return inputKind(e.type);
  if (e.tag === 'select' || e.tag === 'textarea') return e.tag;
  const role = e.role && e.role !== 'presentation' && e.role !== 'none' ? e.role : '';
  const byRole = role ? ROLE_KIND[role] : undefined;
  if (byRole === 'image') return small ? 'icon' : 'image';
  if (byRole === 'section') return boxy('section', 'card');
  if (byRole) return byRole;
  if (e.tag === 'a' && e.href !== undefined) return 'link';
  if (MEDIA.has(e.tag)) return small ? 'icon' : 'image';
  if (e.tag === 'iframe' || e.tag === 'frame') return 'container';
  if (e.tag === 'section' || e.tag === 'article') return boxy('section', 'card');
  if (e.tag === 'dialog') return 'card';
  if (e.tag === 'fieldset') return o.visual ? 'card' : 'container';
  const byTag = TAG_KIND[e.tag];
  if (byTag) return byTag;
  // A plain box (div, span, i...)
  if (e.glyph && w <= 64 && h <= 64) return 'icon';
  if (e.bgImg && !e.text) return small ? 'icon' : 'image';
  const shortText = !!e.text && e.text.length <= 60;
  if ((e.ptr && (e.tab || e.onclick || (shortText && w <= 480 && h <= 120))) || (e.onclick && shortText)) return 'button';
  if (o.visual && w >= 48 && h >= 28) return w >= o.areaW * 0.97 ? 'section' : 'card';
  return 'container';
}

/** Which survives when two boxes are one (a wrapper and its only child): the more telling kind; on a tie, the outer one. */
const RANK: Record<NodeKind, number> = {
  button: 0, link: 0, input: 0, select: 0, textarea: 0, checkbox: 0, radio: 0,
  heading: 1, header: 2, nav: 2, main: 2, aside: 2, footer: 2, form: 2, section: 3,
  card: 4, table: 4, list: 4, image: 4, icon: 4, row: 5, item: 5, cell: 5, text: 6, container: 7,
};
/** Keep-first order when there are too many: controls, headings and landmarks; then boxes; then text; then plain groups. */
const TIER: Record<NodeKind, number> = {
  button: 0, link: 0, input: 0, select: 0, textarea: 0, checkbox: 0, radio: 0, heading: 0, header: 0, nav: 0, main: 0, aside: 0, footer: 0, form: 0, section: 0,
  card: 1, table: 1, list: 1, image: 1, row: 1, item: 1, container: 1, text: 2, cell: 2, icon: 2,
};
const CONTAINERISH = new Set<NodeKind>(['container', 'card', 'section', 'form', 'header', 'nav', 'main', 'aside', 'footer', 'list', 'table', 'row']);
const NO_TEXT = new Set<NodeKind>(['input', 'textarea']); // never their contents

const toRect = (b: Box): Rect => ({ x: b[0], y: b[1], w: b[2], h: b[3] });
const sameBox = (a: Rect, b: Rect) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.x + a.w - b.x - b.w) <= 1 && Math.abs(a.y + a.h - b.y - b.h) <= 1;

export function textAlign(ta: string | undefined, rtl = false): 'left' | 'center' | 'right' | undefined {
  if (!ta) return undefined;
  if (/center/.test(ta)) return 'center';
  if (/right/.test(ta)) return 'right';
  if (ta === 'end') return rtl ? 'left' : 'right';
  if (ta === 'start') return rtl ? 'right' : 'left';
  return 'left';
}

const SECRET_WORDS = new Set(['token', 'csrf', 'xsrf', 'nonce', 'secret', 'password', 'passwd', 'pwd', 'pass', 'auth', 'session', 'sessid', 'sid', 'sig', 'signature', 'key', 'apikey', 'code', 'otp', 'jwt', 'hash', 'ticket', 'credential', 'credentials']);
/** Query parameters that may carry a secret (access_token, csrf, PHPSESSID, sig...). */
export function secretParam(k: string): boolean {
  const l = k.toLowerCase();
  if (/sess(ion)?id$|token$|^x?csrf/.test(l)) return true;
  return l.split(/[_\-.[\]]+/).some((w) => SECRET_WORDS.has(w));
}

/** A link's address for the board: same-origin only, as path + query (secrets dropped) + #fragment. */
export function safeHref(href: string | undefined, pageUrl: string): string | undefined {
  if (!href) return undefined;
  let u: URL;
  let base: URL;
  try { base = new URL(pageUrl); u = new URL(href, base); } catch { return undefined; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin !== base.origin) return undefined;
  const kept = [...u.searchParams].filter(([k]) => !secretParam(k));
  const q = kept.length ? '?' + new URLSearchParams(kept).toString() : '';
  const hash = u.hash && u.hash.length <= 64 && !/[=&]/.test(u.hash) ? u.hash : '';
  return (u.pathname + q + hash).slice(0, 300);
}

/** A full address with secret-looking query parameters (and token-carrying fragments) removed. */
export function withoutSecrets(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  for (const k of [...new Set([...u.searchParams.keys()])]) if (secretParam(k)) u.searchParams.delete(k);
  if (/[=&]/.test(u.hash)) u.hash = '';
  return u.href;
}

interface Cand {
  i: number;
  id: string;
  kind: NodeKind;
  rect: Rect;
  text?: string;
  textRect?: Rect;
  style: NodeStyle;
  visual: boolean;
  /** nearest live ancestor candidate's element index (-1: none) */
  parent: number;
  kids: Set<number>;
  alive: boolean;
  order: number;
  /** separate pieces of its words (boxes in between split them) */
  runs?: Array<{ text: string; rect: Rect }>;
  /** a text piece split off its element (not in the element tree) */
  split?: boolean;
}

/**
 * Raw elements → board nodes: classify, drop what doesn't show as anything (empty plain boxes, slivers), fold a
 * wrapper into its only child when they are the same box, give text its own node where a box holds other boxes too,
 * keep the most important `maxNodes`, and link each node to its nearest kept ancestor.
 */
export function buildNodes(raw: RawCapture, o: { areaW: number; pageUrl: string; maxNodes?: number }): { nodes: CaptureNode[]; truncated: boolean; background: string } {
  const els = raw.els;
  const max = o.maxNodes ?? MAX_NODES;
  const pageC = parseColor(raw.bg);
  const pageBg: RGB = pageC ? blendOver(pageC, WHITE) : WHITE;
  // What shows behind each element (its own background over its parent's).
  const eff: RGB[] = new Array(els.length);
  for (let i = 0; i < els.length; i++) {
    const e = els[i];
    const under = e.p >= 0 && e.p < i ? eff[e.p] : pageBg;
    const c = e.v ? parseColor(e.bg) : null;
    eff[i] = c && c[3] > 0 ? blendOver(c, under) : under;
  }
  const underOf = (i: number) => (els[i].p >= 0 ? eff[els[i].p] : pageBg);

  const styleOf = (i: number, kind: NodeKind, hasText: boolean): NodeStyle => {
    const e = els[i];
    const s: NodeStyle = {};
    const under = underOf(i);
    const bg = colorHex(e.bg, under);
    if (bg) { s.bg = bg; if (e.grad) s.gradient = true; }
    const bd = colorHex(e.bd, under);
    if (bd) { s.border = bd; if (e.bdw) s.borderWidth = e.bdw; }
    if (e.rad) s.radius = e.rad;
    if (e.shadow) s.shadow = true;
    if (hasText || ['text', 'heading', 'button', 'link', 'input', 'select', 'textarea', 'icon', 'cell', 'item'].includes(kind)) {
      const fg = colorHex(e.fg, eff[i]);
      if (fg) s.fg = fg;
      if (e.fs) s.fontSize = e.fs;
      if (e.fw) s.fontWeight = e.fw;
      const a = textAlign(e.ta, e.rtl);
      if (a) s.align = a;
      if (e.tt) s.textTransform = e.tt;
    }
    return s;
  };

  /** Just the lettering (a text piece split off a box does not repeat the box's background or border). */
  const textStyleOf = (i: number): NodeStyle => {
    const s = styleOf(i, 'text', true);
    for (const k of ['bg', 'border', 'borderWidth', 'radius', 'shadow'] as const) delete s[k];
    return s;
  };
  /** Text nodes for element i's words: one, or one per run. */
  const pieces = (i: number, text: string, rect: Rect, runs: Cand['runs'], parent: number): Cand[] =>
    (runs ?? [{ text, rect }]).map((pc, k) => ({
      i, id: k ? `n${i}t${k}` : `n${i}t`, kind: 'text' as NodeKind, rect: pc.rect, text: pc.text, style: textStyleOf(i),
      visual: false, parent, kids: new Set<number>(), alive: true, order: i + 0.5 + k / 1000, split: true,
    }));
  const cands = new Map<number, Cand>();
  const loose: Cand[] = []; // text of elements that are not boxes themselves (e.g. words straight inside <body>)
  for (let i = 0; i < els.length; i++) {
    const e = els[i];
    if (!e.v || !e.r) continue;
    const visual = hasVisualBox(e, underOf(i));
    let kind = classify(e, { visual, areaW: o.areaW });
    let text = e.text;
    if (kind === 'image' || kind === 'icon') text = e.alt || e.name || text;
    if (kind && NO_TEXT.has(kind)) text = undefined;
    if (kind === 'text' && !text) kind = 'container'; // e.g. an inline <label> whose words went to the block around it
    const runs = e.runs && e.runs.length > 1 ? e.runs.map((x) => ({ text: x.text, rect: toRect(x.r) })) : undefined;
    if (!kind) {
      if (text && e.tr) loose.push(...pieces(i, text, toRect(e.tr), runs, -1));
      continue;
    }
    cands.set(i, { i, id: `n${i}`, kind, rect: toRect(e.r), text, textRect: e.tr ? toRect(e.tr) : undefined, runs, style: styleOf(i, kind, !!text), visual, parent: -1, kids: new Set(), alive: true, order: i });
  }
  // Tree: nearest candidate ancestor.
  const up = new Int32Array(els.length).fill(-1);
  for (let i = 0; i < els.length; i++) {
    const p = els[i].p;
    up[i] = p < 0 || p >= i ? -1 : cands.has(p) ? p : up[p];
  }
  for (const c of cands.values()) {
    c.parent = up[c.i];
    if (c.parent >= 0) cands.get(c.parent)!.kids.add(c.i);
  }
  for (const t of loose) t.parent = up[t.i] >= 0 ? up[t.i] : -1;
  const drop = (c: Cand) => {
    c.alive = false;
    const parent = c.parent >= 0 ? cands.get(c.parent) : undefined;
    parent?.kids.delete(c.i);
    for (const k of c.kids) {
      const kid = cands.get(k)!;
      kid.parent = c.parent;
      parent?.kids.add(k);
    }
    c.kids.clear();
  };
  // Bottom-up (children come after parents in document order).
  for (const i of [...cands.keys()].sort((a, b) => b - a)) {
    const c = cands.get(i)!;
    if (!c.alive) continue;
    if ((c.rect.w < 3 || c.rect.h < 3) && !c.text) { drop(c); continue; }
    if (c.kind === 'container' && !c.visual && !c.text && c.kids.size === 0) { drop(c); continue; }
    if (c.kids.size === 1) {
      const k = cands.get([...c.kids][0])!;
      if (sameBox(c.rect, k.rect)) {
        const [win, lose] = RANK[c.kind] <= RANK[k.kind] ? [c, k] : [k, c];
        win.style = { ...lose.style, ...win.style };
        win.visual = win.visual || lose.visual;
        if (!win.text && lose.text && !NO_TEXT.has(win.kind)) { win.text = lose.text; win.textRect = lose.textRect; win.runs = lose.runs; }
        drop(lose);
      }
    }
  }
  // Text: its own node where a box also holds other boxes; a plain box holding only words is just text.
  const alive = [...cands.values()].filter((c) => c.alive);
  const extra: Cand[] = [...loose];
  for (const c of alive) {
    if (!c.text) continue;
    if (CONTAINERISH.has(c.kind) && (c.kids.size > 0 || c.runs)) {
      extra.push(...pieces(c.i, c.text, c.textRect ?? c.rect, c.runs, c.i));
      c.text = undefined;
      c.textRect = undefined;
      c.runs = undefined;
      for (const k of ['fg', 'fontSize', 'fontWeight', 'align'] as const) delete c.style[k];
    } else if (c.kind === 'container' && !c.visual) c.kind = 'text';
    // A text node's box is where its words are (a <p> is page-wide; its words may not be).
    if (c.kind === 'text' && c.textRect) { c.rect = c.textRect; c.textRect = undefined; }
  }
  // The most important first, at most `max`.
  const area = (c: Cand) => c.rect.w * c.rect.h;
  const tier = (c: Cand) => (c.kind === 'container' && !c.visual ? 3 : TIER[c.kind]);
  const all = [...alive, ...extra].sort((a, b) => {
    const ta = tier(a);
    const tb = tier(b);
    if (ta !== tb) return ta - tb;
    if (ta === 1 || ta === 3) { const d = area(b) - area(a); if (d) return d; }
    return a.order - b.order;
  });
  const keep = all.slice(0, max);
  const kept = new Set(keep.filter((c) => !c.split).map((c) => c.i));
  const keptParent = (start: number): number => {
    let j = start;
    while (j >= 0 && !kept.has(j)) j = cands.get(j)?.parent ?? -1;
    return j;
  };
  const selectors = new Map<number, string>();
  const sel = (i: number) => { let s = selectors.get(i); if (s === undefined) { s = selectorFor(els, i); selectors.set(i, s); } return s; };
  const nodes: CaptureNode[] = keep.map((c) => {
    const e = els[c.i];
    const n: CaptureNode = { id: c.id, kind: c.kind, tag: e.tag, rect: c.rect, style: c.style, selector: sel(c.i) };
    const parent = keptParent(c.parent);
    if (parent >= 0) n.parent = `n${parent}`;
    if (c.text) n.text = c.text;
    if (c.split) return n;
    if (c.textRect && c.text && c.kind !== 'text') n.textRect = c.textRect;
    if (e.placeholder) n.placeholder = e.placeholder;
    if (c.kind === 'heading' && e.level) n.level = e.level;
    if ((c.kind === 'checkbox' || c.kind === 'radio') && e.checked !== undefined) n.checked = e.checked;
    if (c.kind === 'link') { const h = safeHref(e.href, o.pageUrl); if (h) n.href = h; }
    if (['input', 'select', 'textarea', 'checkbox', 'radio'].includes(c.kind) || e.tag === 'input') {
      if (e.label) n.label = e.label;
      if (e.type) n.inputType = e.type;
    }
    if (e.absorbed && (c.kind === 'link' || c.kind === 'button')) n.inline = true;
    if (e.pos === 'fixed' || e.pos === 'sticky') n.position = e.pos;
    return n;
  });
  return { nodes, truncated: raw.truncated || all.length > max, background: toHex(pageBg) };
}

/** The part of the page that is captured: the viewport, or the whole page up to 8000 px. Page coordinates. */
export function captureArea(doc: { w: number; h: number }, view: { w: number; h: number }, fullPage: boolean, maxH = MAX_FULL_PAGE_HEIGHT): { x: number; y: number; w: number; h: number } {
  const w = Math.max(1, Math.round(view.w));
  const vh = Math.max(1, Math.round(view.h));
  const h = fullPage ? Math.min(maxH, Math.max(vh, Math.round(doc.h))) : vh;
  return { x: 0, y: 0, w, h };
}

/* ---------- Request checks ---------- */

export interface CaptureRequest { project: string; url: string; viewport: { width: number; height: number }; fullPage: boolean; reach: 'ours' | 'world'; screenshot: boolean }

/** What was typed → an http(s) address (bare hosts get a scheme like the Browser window's address bar). */
export function captureUrl(input: string): string {
  const s = input.trim();
  if (!s || s.length > 2048) throw new CaptureError(400, 'url must be a web address');
  const href = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : normalizeUrl(s);
  if (!href || (href.startsWith('https://www.google.com/search?q=') && !/^https?:\/\/www\.google\.com\//i.test(s))) throw new CaptureError(400, `"${s.slice(0, 80)}" is not a web address`);
  let u: URL;
  try { u = new URL(href); } catch { throw new CaptureError(400, `"${s.slice(0, 80)}" is not a web address`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new CaptureError(400, 'Only http and https pages can be imported');
  if (u.username || u.password) throw new CaptureError(400, 'Addresses with a user name or password in them are not allowed; log in through a Browser window instead');
  return u.href;
}

export function parseCaptureRequest(body: unknown): CaptureRequest {
  const b = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) throw new CaptureError(400, 'project must be an absolute folder path');
  if (typeof b.url !== 'string') throw new CaptureError(400, 'url (the page to import) is required');
  const url = captureUrl(b.url);
  const vp = (b.viewport && typeof b.viewport === 'object' ? b.viewport : {}) as { width?: unknown; height?: unknown };
  const width = typeof vp.width === 'number' ? vp.width : NaN;
  const height = vp.height === undefined ? 900 : typeof vp.height === 'number' ? vp.height : NaN;
  if (!Number.isFinite(width) || width < 320 || width > 2560) throw new CaptureError(400, 'viewport.width must be a number from 320 to 2560');
  if (!Number.isFinite(height) || height < 200 || height > 4000) throw new CaptureError(400, 'viewport.height must be a number from 200 to 4000');
  for (const k of ['fullPage', 'screenshot'] as const) if (b[k] !== undefined && typeof b[k] !== 'boolean') throw new CaptureError(400, `${k} must be true or false`);
  if (b.reach !== undefined && b.reach !== 'ours' && b.reach !== 'world') throw new CaptureError(400, "reach must be 'ours' or 'world'");
  return { project: b.project, url, viewport: { width: Math.round(width), height: Math.round(height) }, fullPage: b.fullPage === true, reach: b.reach === 'world' ? 'world' : 'ours', screenshot: b.screenshot !== false };
}

const ACTION_KEYS = /^(action|act|do|op|cmd|command|task|method|func|fn)$/i;
const ACTION_WORDS = /^(log_?out|logout|sign_?out|log_?off|delete|del|remove|rm|destroy|drop|purge|truncate|wipe|reset|clear|approve|reject|deny|void|cancel|close|archive|unarchive|restore|send|resend|submit|post|save|update|insert|set|pay|refund|charge|import|sync|run|exec|execute|start|stop|restart|reboot|kill|deploy|install|uninstall|enable|disable|toggle|mark\w*|assign|unassign|move|merge|split|upload|block|unblock|ban|unban|lock|unlock|confirm|complete|finish|clock_?in|clock_?out|punch\w*)$/i;
/**
 * Addresses that DO something when opened (GET links that log out, delete, approve...). A capture opens the page in
 * the shared, logged-in browser, so opening one of these would really do it (e.g. a live shop's
 * /api/api_auth.php?action=logout would log the Browser window out of production). Returns why, or null.
 */
export function looksLikeAction(u: URL): string | null {
  const segs = u.pathname.toLowerCase().split('/').filter(Boolean).map((s) => s.replace(/\.(php\d?|aspx?|jsp|cgi|pl|py|html?)$/, ''));
  const out = segs.find((s) => /^(log_?out|log-out|sign_?out|sign-out|log_?off|log-off)$/.test(s));
  if (out) return `it would log out (${out})`;
  for (const [k, v] of u.searchParams) {
    if (ACTION_KEYS.test(k) && ACTION_WORDS.test(v.trim())) return `${k}=${v.slice(0, 40)}`;
    if (/^(logout|signout|delete|remove|destroy)$/i.test(k)) return k;
  }
  return null;
}

/* ---------- Which file serves the page ---------- */

export const DIRECTORY_INDEX = ['index.html', 'index.cgi', 'index.pl', 'index.php', 'index.xhtml', 'index.htm'];
export type PathKind = 'file' | 'dir' | null;

export interface SourceDeps {
  vhosts: VHost[];
  projects: Array<{ path: string; name: string }>;
  /** Does this host name point at this server? */
  isLocal(host: string): Promise<boolean>;
  /** Is it one of our servers (a live shop's server...)? */
  ourServer(host: string): Promise<OurServer | undefined>;
  /** What is at this path on disk. */
  kind(p: string): PathKind;
  /** The dev server (Vite, php -S...) listening on this this server port. */
  devServer?(port: number): Promise<{ label: string; cwd?: string; detail?: string } | null>;
}

const within = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith('/') ? parent : parent + '/');

type Via = 'file' | 'index' | 'pathinfo' | 'front';
const VIA: Record<Via, string> = {
  file: '',
  index: " (the folder's index page)",
  pathinfo: ' (the rest of the address is passed to that script)',
  front: ' (probably: no file has that name, and sites like this send such addresses to their index.php)',
};

/** The file Apache would serve for `urlPath` (decoded) under `root`: the file, a folder's index page, a script with PATH_INFO, or (guess) a front controller. */
export function resolveUnder(root: string, urlPath: string, kind: (p: string) => PathKind, guessFront = false): { file: string; via: Via } | null {
  if (urlPath.includes('\0')) return null;
  const target = path.join(root, urlPath).replace(/(.)\/+$/, '$1');
  if (!within(target, root)) return null;
  const k = kind(target);
  if (k === 'file') return { file: target, via: 'file' };
  if (k === 'dir') {
    for (const f of DIRECTORY_INDEX) if (kind(path.join(target, f)) === 'file') return { file: path.join(target, f), via: 'index' };
    return null;
  }
  const segs = path.relative(root, target).split(path.sep).filter(Boolean);
  for (let n = segs.length - 1; n >= 1; n--) {
    const f = path.join(root, ...segs.slice(0, n));
    if (/\.php$/i.test(f) && kind(f) === 'file') return { file: f, via: 'pathinfo' };
  }
  if (guessFront) {
    for (let n = segs.length - 1; n >= 0; n--) {
      const f = path.join(root, ...segs.slice(0, n), 'index.php');
      if (kind(f) === 'file') return { file: f, via: 'front' };
    }
  }
  return null;
}

/** The Apache vhost that answers this URL on this server: by port, then name; else that port's first (default) vhost. */
export function vhostFor(u: URL, vhosts: VHost[]): VHost | undefined {
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const host = u.hostname.toLowerCase();
  const on = vhosts.filter((v) => v.port === port);
  return on.find((v) => v.serverName === host || v.aliases.includes(host)) ?? on[0];
}

function rootFor(v: VHost, urlPath: string): { root: string; rest: string } | null {
  const a = [...v.dirAliases].sort((x, y) => y.urlPath.length - x.urlPath.length).find((x) => urlPath === x.urlPath || urlPath.startsWith(x.urlPath + '/'));
  if (a) return { root: a.dir, rest: urlPath.slice(a.urlPath.length) || '/' };
  return v.docRoot ? { root: v.docRoot, rest: urlPath } : null;
}

/** Where a project's pages live on this server: the folders Apache serves from it (deepest first), the project, the usual web-root names. */
function webRoots(projectDir: string, d: SourceDeps): Array<{ dir: string; why: string }> {
  const out: Array<{ dir: string; why: string }> = [];
  const add = (dir: string, why: string) => { if (!out.some((x) => x.dir === dir)) out.push({ dir, why }); };
  const apache: Array<{ dir: string; why: string }> = [];
  for (const v of d.vhosts) {
    if (v.docRoot && within(v.docRoot, projectDir)) apache.push({ dir: v.docRoot, why: `, as Apache serves it here in ${v.file}` });
    for (const a of v.dirAliases) if (within(a.dir, projectDir)) apache.push({ dir: a.dir, why: `, as Apache serves it here in ${v.file}` });
  }
  apache.sort((a, b) => b.dir.length - a.dir.length).forEach((r) => add(r.dir, r.why));
  add(projectDir, '');
  for (const sub of ['public', 'public_html', 'htdocs', 'www', 'web', 'app', 'dist', 'build', 'site']) {
    const dir = path.join(projectDir, sub);
    if (d.kind(dir) === 'dir') add(dir, '');
  }
  return out;
}

/**
 * The file on this server that serves (or, for our other servers, corresponds to) a page. Local addresses go through
 * Apache's vhosts (DocumentRoot/Alias, index pages, PATH_INFO) or the dev server on that port; addresses on our
 * servers (e.g. a shop's production site on its own server) map onto the same project's files here.
 */
export async function sourceFor(pageUrl: string, d: SourceDeps): Promise<SourceInfo> {
  let u: URL;
  try { u = new URL(pageUrl); } catch { return { file: null, project: null, how: 'Not a web address' }; }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let urlPath = u.pathname;
  try { urlPath = decodeURIComponent(urlPath); } catch { /* keep it encoded */ }
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const projectOf = (file: string | null | undefined): { project: string | null; projectName?: string } => {
    const p = file ? d.projects.filter((x) => within(file, x.path)).sort((a, b) => b.path.length - a.path.length)[0] : undefined;
    return p ? { project: p.path, projectName: p.name } : { project: null };
  };
  if (await d.isLocal(host)) {
    const v = vhostFor(u, d.vhosts);
    if (v) {
      const site = `Apache (${v.file}${v.serverName ? `, ${v.serverName}` : ''}, port ${v.port})`;
      const r = rootFor(v, urlPath);
      if (!r) return { file: null, project: null, how: `${site} passes this site on to another program; no file on disk serves it` };
      const hit = resolveUnder(r.root, r.rest, d.kind, true);
      if (hit) return { file: hit.file, ...projectOf(hit.file), how: `${site} serves ${urlPath} from ${hit.file}${VIA[hit.via]}` };
      return { file: null, ...projectOf(r.root), how: `${site} serves this site from ${r.root}, but no file there matches ${urlPath}` };
    }
    const dev = d.devServer ? await d.devServer(port).catch(() => null) : null;
    if (dev) {
      if (dev.cwd && /\bphp\b.*\s-S\s|http\.server|SimpleHTTPServer|http-server/.test(dev.detail ?? '')) {
        const t = /\s-t\s+(\S+)/.exec(dev.detail ?? '')?.[1];
        const root = t ? path.resolve(dev.cwd, t) : dev.cwd;
        const hit = resolveUnder(root, urlPath, d.kind);
        if (hit) return { file: hit.file, ...projectOf(hit.file), how: `${dev.label} (port ${port}) serves ${urlPath} from ${hit.file}${VIA[hit.via]}` };
      }
      return { file: null, ...projectOf(dev.cwd), how: `${dev.label} (port ${port}${dev.cwd ? `, in ${dev.cwd}` : ''}) builds this page; its addresses are app routes rather than files, so start from that project's source` };
    }
    return { file: null, project: null, how: `${boxName()} answers on port ${port}, but no Apache site or known dev server is behind it` };
  }
  const s = await d.ourServer(host);
  if (!s) return { file: null, project: null, how: `${host} is not ${boxName()} or one of our servers, so its source files are not here` };
  const who = `${s.name}${s.production ? ' (production)' : ''}`;
  if (!s.project) return { file: null, project: null, how: `${who} is one of our servers, but no project is tied to it, so its files can't be matched here` };
  const p = d.projects.find((x) => x.name === s.project);
  if (!p) return { file: null, project: null, how: `${who} belongs to the ${s.project} project, which is not on ${boxName()}` };
  const roots = webRoots(p.path, d);
  for (const root of roots) {
    const hit = resolveUnder(root.dir, urlPath, d.kind);
    if (hit) {
      return {
        file: hit.file, project: p.path, projectName: p.name,
        how: `${who} serves ${urlPath}; the ${p.name} project's copy on ${boxName()} is ${hit.file}${VIA[hit.via]} (web root ${root.dir}${root.why}). Change it here; ${s.production ? 'production' : s.name} gets it only through a normal deploy`,
      };
    }
  }
  return { file: null, project: p.path, projectName: p.name, how: `${who} serves ${urlPath}, but no file in the ${p.name} project matches it (looked in ${roots.map((r) => r.dir).join(', ')})` };
}

/* ------------------------------------------------------------------------------------------------------------------
 * The capture
 * ------------------------------------------------------------------------------------------------------------------ */

export interface CaptureOptions {
  url: string;
  viewport: { width: number; height: number };
  fullPage: boolean;
  screenshot: boolean;
  reach: 'ours' | 'world';
  /** This server or one of our servers? (BrowserHub.isOurs) */
  isOurs(host: string): Promise<boolean>;
  /** loading budget, default 30 s */
  timeoutMs?: number;
}

const firstLine = (err: unknown) => String((err as Error)?.message ?? err).split('\n')[0].replace(/^[\w.]+: /, '').trim();

function withTimeout<T>(p: Promise<T>, ms: number, err: () => Error): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => { t = setTimeout(() => reject(err()), ms); })]).finally(() => clearTimeout(t));
}

/** Run page source in an isolated world (the page's own scripts can neither see nor tamper with it); main world as a fallback. */
async function inPage<T>(page: Page, cdp: CDPSession | null, src: string, arg: unknown, timeoutMs: number, what: string): Promise<T> {
  const expression = `(${src})(${JSON.stringify(arg)})`;
  const run = async (): Promise<T> => {
    if (cdp) {
      let contextId: number | undefined;
      try {
        const { frameTree } = await cdp.send('Page.getFrameTree');
        contextId = (await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'codeworks-capture' })).executionContextId;
      } catch { contextId = undefined; }
      if (contextId !== undefined) {
        const res = await cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
        if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description?.split('\n')[0] ?? res.exceptionDetails.text);
        return res.result.value as T;
      }
    }
    return (await page.evaluate(expression)) as T;
  };
  return withTimeout(run(), timeoutMs, () => new CaptureError(504, `The page was too busy to ${what} within ${Math.round(timeoutMs / 1000)} s.`));
}

function navFailure(err: unknown, url: string, blockedNav: string | null, budget: number): CaptureError {
  const msg = firstLine(err);
  let host = url;
  try { host = new URL(url).host; } catch { /* keep the text */ }
  if ((err as Error)?.name === 'TimeoutError' || /Timeout \d+ms exceeded/i.test(msg)) return new CaptureError(504, `${host} did not finish answering within ${Math.round(budget / 1000)} s.`);
  if (/ERR_BLOCKED_BY_CLIENT/.test(msg)) {
    let b: URL | null;
    try { b = blockedNav ? new URL(blockedNav) : null; } catch { b = null; }
    if (b && isCodeWorksAddress(b)) return new CaptureError(403, `The page sent the browser to CodeWorks itself (${b.host}), which its own browser may not open.`);
    if (b) return new CaptureError(403, `"Our sites" is on, and the page went to ${b.hostname} (not ${boxName()} or one of our servers). Switch to "Open to the world" to import it.`);
    return new CaptureError(403, 'The browser refused to open that page (blocked by CodeWorks).');
  }
  if (/Download is starting/i.test(msg)) return new CaptureError(502, 'That address downloads a file instead of showing a page.');
  const known: Array<[RegExp, string]> = [
    [/ERR_ABORTED/, `${host} answered without a page to show (an empty answer or a file).`],
    [/ERR_NAME_NOT_RESOLVED/, `Couldn't find ${host} (the name does not resolve).`],
    [/ERR_CONNECTION_REFUSED/, `${host} refused the connection (nothing is listening there?).`],
    [/ERR_CONNECTION_(RESET|CLOSED)|ERR_EMPTY_RESPONSE/, `${host} closed the connection without answering.`],
    [/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT/, `${host} did not answer (the connection timed out).`],
    [/ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_/, `${host} can't be reached from ${boxName()}.`],
    [/ERR_CERT_|ERR_SSL_/, `${host}'s HTTPS certificate was not accepted (${/(ERR_[A-Z_]+)/.exec(msg)?.[1] ?? 'certificate error'}).`],
    [/ERR_TOO_MANY_REDIRECTS/, `${host} redirects in a loop.`],
    [/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_/, `The browser was not allowed to connect to ${host} (CodeWorks keeps its own ports closed to it).`],
  ];
  for (const [re, text] of known) if (re.test(msg)) return new CaptureError(502, text);
  return new CaptureError(502, `Couldn't open ${url.slice(0, 200)}: ${msg.slice(0, 200)}`);
}

/**
 * Open `o.url` in `page` (a fresh page from BrowserHub.withPage), let it settle, read its layout and take a
 * screenshot. Read-only; throws CaptureError (403 blocked, 502 failed to load, 504 too slow).
 */
export async function capturePage(page: Page, o: CaptureOptions): Promise<CaptureResult> {
  const t0 = Date.now();
  const budget = o.timeoutMs ?? LOAD_TIMEOUT_MS;
  const notes: string[] = [];
  let held = 0;
  let blockedNav: string | null = null;
  page.on('dialog', (d) => void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined));
  page.on('requestfailed', (r) => {
    try {
      if (r.isNavigationRequest() && r.frame() === page.mainFrame() && /BLOCKED_BY_CLIENT/i.test(r.failure()?.errorText ?? '')) blockedNav = r.url();
    } catch { /* frame gone */ }
  });
  // Nothing hidden opens from here (a popup would otherwise be re-opened in a Browser window), and nothing is sent:
  // requests that carry data are refused, and live connections may listen but not speak.
  await page.addInitScript({ content: 'window.open = function () { return null; };' });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const m = req.method();
    // GETs only, and not even those when they look like actions (logout, delete...): a page's own scripts and
    // images can fire those while it loads, and a capture must never change anything.
    let action: string | null = null;
    try { action = looksLikeAction(new URL(req.url())); } catch { /* not an address */ }
    if ((m === 'GET' || m === 'HEAD' || m === 'OPTIONS') && !action) return route.fallback();
    held++;
    return route.abort('accessdenied');
  });
  // Live connections listen but don't speak (lib/pageWebSockets.ts says why not page.routeWebSocket).
  await guardWebSockets(page, { allow: 'listen' });
  let cdp: CDPSession | null = null;
  try { cdp = await page.context().newCDPSession(page); } catch { cdp = null; }
  // A service worker could otherwise send the page's requests itself, out of reach of the guard above.
  if (cdp) { try { await cdp.send('Network.enable'); await cdp.send('Network.setBypassServiceWorker', { bypass: true }); } catch { /* best effort */ } }
  try {
    // Where it really ended up: redirects (which request routing never sees) and scripts that move on (to a login page...).
    const checkWhere = async (): Promise<URL> => {
      let fu: URL;
      try { fu = new URL(page.url()); } catch { throw new CaptureError(502, 'The page did not open.'); }
      if (fu.protocol !== 'http:' && fu.protocol !== 'https:') throw new CaptureError(502, 'The page did not open (the browser showed an error page instead).');
      if (isCodeWorksAddress(fu)) throw new CaptureError(403, 'The page went on to CodeWorks itself, which its own browser may not open.');
      if (o.reach === 'ours' && !(await o.isOurs(fu.hostname))) throw new CaptureError(403, `"Our sites" is on, and the page went on to ${fu.hostname} (not ${boxName()} or one of our servers). Switch to "Open to the world" to import it.`);
      return fu;
    };
    let resp: Response | null = null;
    try { resp = await page.goto(o.url, { waitUntil: 'domcontentloaded', timeout: budget }); } catch (err) { throw navFailure(err, o.url, blockedNav, budget); }
    await checkWhere();
    const status = resp?.status();
    if (status !== undefined && status >= 400) throw new CaptureError(502, `The page answered ${status}${resp?.statusText() ? ` ${resp.statusText()}` : ''}.`);
    // Let it finish: quiet network (up to 15 s from the start), then the load event (up to the 30 s budget).
    const left = (ms: number) => Math.max(0, t0 + ms - Date.now());
    if (left(IDLE_WAIT_MS) > 0) await page.waitForLoadState('networkidle', { timeout: left(IDLE_WAIT_MS) }).catch(() => undefined);
    const loaded = await page.waitForLoadState('load', { timeout: Math.max(1, left(budget)) }).then(() => true, () => false);
    if (!loaded) notes.push(`The page was still loading after ${Math.round(budget / 1000)} s; this is what had loaded by then.`);
    await page.waitForTimeout(SETTLE_MS);
    await checkWhere();
    const read = async () => {
      const prep = await inPage<PreparedPage>(page, cdp, PREPARE_SRC, { fontWaitMs: 2000 }, READ_TIMEOUT_MS, 'settle');
      const area = captureArea(prep.doc, prep.view, o.fullPage);
      const raw = await inPage<RawCapture>(page, cdp, COLLECT_SRC, { area, maxEls: MAX_ELEMENTS, maxVisits: MAX_VISITS, textMax: TEXT_MAX } satisfies CollectOptions, READ_TIMEOUT_MS, 'be read');
      return { prep, area, raw };
    };
    let got: Awaited<ReturnType<typeof read>>;
    try { got = await read(); } catch (err) {
      if (err instanceof CaptureError) throw err;
      if (/crash|Target .*closed/i.test(firstLine(err))) throw new CaptureError(502, 'The page crashed while it was being read.');
      if (!/destroyed|navigat|detached|Cannot find context/i.test(firstLine(err))) throw err;
      // It moved on while being read (a script redirect): read the page it landed on.
      await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => undefined);
      got = await read();
    }
    const where = await checkWhere();
    const finalUrl = withoutSecrets(where.href);
    const asked = new URL(o.url);
    const bare = (u: URL) => u.origin + u.pathname.replace(/\/+$/, ''); // Apache's added slash is not news
    if (bare(where) !== bare(asked)) {
      const to = where.origin === asked.origin ? (safeHref(where.href, where.href) ?? where.pathname) : `${where.origin}${where.pathname}`;
      const login = /log[-_]?in|sign[-_]?in|auth/i.test(where.pathname);
      notes.push(`The address went on to ${to}${login ? ' (a login page: log in through a Browser window first; imports use its logins)' : ''}.`);
    }
    const { prep, area, raw } = got;
    const built = buildNodes(raw, { areaW: area.w, pageUrl: where.href, maxNodes: MAX_NODES });
    if (prep.moved) notes.push('The page had scrolled itself down; it was put back at the top first.');
    if (o.fullPage && prep.doc.h > MAX_FULL_PAGE_HEIGHT) notes.push(`The page is ${prep.doc.h} px tall; the import stops at ${MAX_FULL_PAGE_HEIGHT} px.`);
    if (!o.fullPage && prep.doc.h > area.h + 1) notes.push(`Only the first screen was imported (${area.h} of ${prep.doc.h} px); import the whole page to get the rest.`);
    if (prep.doc.w > area.w + 1) notes.push(`The page is ${prep.doc.w} px wide, wider than the ${area.w} px viewport; only the left ${area.w} px were imported.`);
    if (raw.scrollPanel) notes.push(`Part of the page scrolls inside a panel (${raw.scrollPanel.hidden} px more below what shows); only what shows was imported.`);
    if (raw.truncated) notes.push('The page is very large; reading stopped partway down, so its lower part is missing.');
    else if (built.truncated) notes.push(`Kept the ${MAX_NODES} most important boxes (buttons, links, fields, headings and page sections first).`);
    let screenshot: string | undefined;
    if (o.screenshot) {
      try {
        const png = await page.screenshot({ type: 'png', fullPage: o.fullPage, clip: { x: 0, y: 0, width: area.w, height: area.h }, scale: 'css', timeout: SHOT_TIMEOUT_MS });
        if (png.length > MAX_SCREENSHOT_BYTES) notes.push(`The screenshot came to ${(png.length / 1048576).toFixed(1)} MB, over the 12 MB limit, so it was left out.`);
        else screenshot = png.toString('base64');
      } catch (err) { notes.push(`No screenshot: ${firstLine(err).slice(0, 160)}`); }
    }
    if (held) notes.push(`Held back ${held} request${held === 1 ? '' : 's'} that would have sent data or done something (POST, logout, delete and the like); a capture only reads.`);
    const heldWs = await heldMessages(page);
    if (heldWs) notes.push(`Held back ${heldWs} message${heldWs === 1 ? '' : 's'} the page tried to send over a live connection.`);
    return {
      url: o.url, finalUrl, title: prep.title.slice(0, 300), capturedAt: new Date().toISOString(),
      viewport: { width: o.viewport.width, height: o.viewport.height }, page: { width: area.w, height: area.h },
      ...(screenshot ? { screenshot } : {}),
      nodes: built.nodes, truncated: built.truncated || raw.truncated,
      ...(status !== undefined ? { status } : {}), background: built.background,
      docSize: { width: prep.doc.w, height: prep.doc.h }, notes,
    };
  } finally {
    // Let the page's leave handlers (analytics beacons on pagehide...) run while the guards are still on.
    await page.goto('about:blank', { timeout: 5000 }).catch(() => undefined);
    await cdp?.detach().catch(() => undefined);
  }
}

/**
 * The Browser window's "To Design board": the page exactly as the owner has it in a Browser window (logged in, scrolled,
 * dialogs open). It is his live tab, so nothing here loads, scrolls, blocks or blanks anything: the page is only read
 * (in the isolated world) and screenshotted. Whole page from the top, or just what is visible where he has scrolled.
 */
export async function captureShownPage(page: Page, o: { fullPage: boolean; screenshot: boolean }): Promise<CaptureResult> {
  const notes: string[] = [];
  const where = new URL(page.url());
  if (where.protocol !== 'http:' && where.protocol !== 'https:') throw new CaptureError(409, 'This Browser window is not showing a web page.');
  let cdp: CDPSession | null;
  try { cdp = await page.context().newCDPSession(page); } catch { cdp = null; }
  try {
    const prep = await inPage<PreparedPage>(page, cdp, PREPARE_SRC, { fontWaitMs: 0, keepScroll: true }, READ_TIMEOUT_MS, 'be measured');
    const whole = captureArea(prep.doc, prep.view, o.fullPage);
    const sx = o.fullPage ? 0 : Math.max(0, Math.round(prep.scroll?.x ?? 0));
    const sy = o.fullPage ? 0 : Math.max(0, Math.round(prep.scroll?.y ?? 0));
    const area = { x: sx, y: sy, w: whole.w, h: whole.h };
    const raw = await inPage<RawCapture>(page, cdp, COLLECT_SRC, { area, maxEls: MAX_ELEMENTS, maxVisits: MAX_VISITS, textMax: TEXT_MAX } satisfies CollectOptions, READ_TIMEOUT_MS, 'be read');
    const built = buildNodes(raw, { areaW: area.w, pageUrl: where.href, maxNodes: MAX_NODES });
    // Just what is visible: measured where it sits on the page, drawn from the top-left corner of the window.
    if (sx || sy) for (const n of built.nodes) {
      n.rect = { ...n.rect, x: n.rect.x - sx, y: n.rect.y - sy };
      if (n.textRect) n.textRect = { ...n.textRect, x: n.textRect.x - sx, y: n.textRect.y - sy };
    }
    if (o.fullPage && prep.doc.h > MAX_FULL_PAGE_HEIGHT) notes.push(`The page is ${prep.doc.h} px tall; the import stops at ${MAX_FULL_PAGE_HEIGHT} px.`);
    if (prep.doc.w > area.w + 1) notes.push(`The page is ${prep.doc.w} px wide, wider than the ${area.w} px window; only the left ${area.w} px were imported.`);
    if (raw.scrollPanel) notes.push(`Part of the page scrolls inside a panel (${raw.scrollPanel.hidden} px more below what shows); only what shows was imported.`);
    if (raw.truncated) notes.push('The page is very large; reading stopped partway down, so its lower part is missing.');
    else if (built.truncated) notes.push(`Kept the ${MAX_NODES} most important boxes (buttons, links, fields, headings and page sections first).`);
    let screenshot: string | undefined;
    if (o.screenshot) {
      try {
        const png = o.fullPage
          ? await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: area.w, height: area.h }, scale: 'css', timeout: SHOT_TIMEOUT_MS })
          : await page.screenshot({ type: 'png', scale: 'css', timeout: SHOT_TIMEOUT_MS });
        if (png.length > MAX_SCREENSHOT_BYTES) notes.push(`The screenshot came to ${(png.length / 1048576).toFixed(1)} MB, over the 12 MB limit, so it was left out.`);
        else screenshot = png.toString('base64');
      } catch (err) { notes.push(`No screenshot: ${firstLine(err).slice(0, 160)}`); }
    }
    const url = withoutSecrets(where.href);
    return {
      url, finalUrl: url, title: prep.title.slice(0, 300), capturedAt: new Date().toISOString(),
      viewport: { width: Math.round(prep.view.w), height: Math.round(prep.view.h) }, page: { width: area.w, height: area.h },
      ...(screenshot ? { screenshot } : {}),
      nodes: built.nodes, truncated: built.truncated || raw.truncated, background: built.background,
      docSize: { width: prep.doc.w, height: prep.doc.h }, notes,
    };
  } finally {
    await cdp?.detach().catch(() => undefined);
  }
}
