import type { CDPSession } from 'playwright-core';
import { withoutSecrets } from '../../services/pageCapture.js';
import { redact } from '../../services/stepDetail.js';
import { MAX_STEPS, SECRET_NAME, checkPath, type FlowKey, type Step, type Target } from './format.js';

/**
 * Record: turns what the person does in a Browser window into flow steps. The Browser hub hands every click, key, paste and
 * address typed in a window to `tap` (BrowserHub.addInputTap) before it reaches Chromium; while a window is being recorded the steps
 * build up here, in memory only, and nothing is written to the project until the person has seen them and presses Save.
 *
 * Secrets are never kept: text typed or pasted into a password field (type password, a password or one-time-code autocomplete, or
 * a name, id, label or placeholder that says password, token, key, card number...) becomes `secret: NAME` and the text is dropped;
 * text that the secret masker (stepDetail redact) would change is treated the same way; addresses go through withoutSecrets
 * (token, key and password parts of a query removed) and keep only the path. Cookies and headers are never read at all.
 * The field typed into, and whether it or its page is secret, are read when the first character arrives (not later, when the focus
 * may have moved on), and again when the typing is turned into a step: either one being secret makes it a secret. Text still waiting
 * when the page changes is dropped (it can't be tied to a field any more). The masker runs on each piece, on the whole text a
 * step ends up with, and once more on every step before the steps are shown or saved.
 * Not recorded, and said so: scrolling, hovering, dragging, double clicks, the Back/Forward/Reload buttons, other keys.
 */

export const MAX_TYPED = 2000;

export interface Described extends Target { secret: boolean; field: string }
/** What the recorder needs from the page: which element is at a point, and which has the focus. */
export interface PageReader {
  at(x: number, y: number): Promise<Described | null>;
  active(): Promise<Described | null>;
}
export interface RecordingView { steps: Step[]; typing: boolean; truncated: boolean; skipped: Record<string, number> }

const PRESS = new Set<string>(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete']);

/** Runs in the page (as a string), in an isolated world. Describes the element at a point, or the focused one. */
export const DESCRIBE_SRC = `(function (arg) {
  var cut = function (s, n) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim().slice(0, n); };
  var SECRETY = /pass|pwd|secret|token|otp|one.?time|card|cvv|cvc|ssn|api.?key|private.?key|2fa|mfa|auth|credential|login.?code/i;
  var el = arg.active ? document.activeElement : document.elementFromPoint(arg.x, arg.y);
  if (!el || el === document.body || el === document.documentElement) return null;
  if (!arg.active) { var up = el.closest && el.closest('a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option]'); if (up) el = up; }
  var tag = el.tagName.toLowerCase();
  var attr = function (n) { return el.getAttribute && el.getAttribute(n); };
  var type = (attr('type') || '').toLowerCase();
  var labelText = '';
  try { if (el.labels && el.labels.length) labelText = cut(el.labels[0].innerText, 80); } catch (e) {}
  var aria = cut(attr('aria-label'), 80);
  var by = attr('aria-labelledby');
  if (!aria && by) { var r = document.getElementById(by.split(' ')[0]); if (r) aria = cut(r.innerText, 80); }
  var typed = tag === 'input' || tag === 'textarea' || tag === 'select';
  var inputRoles = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider' };
  var implicit = tag === 'a' ? (attr('href') != null ? 'link' : '') : tag === 'button' || tag === 'summary' ? 'button' : tag === 'select' ? 'combobox' : tag === 'textarea' ? 'textbox'
    : tag === 'input' ? (type === 'password' ? '' : inputRoles[type] || 'textbox') : '';
  var role = attr('role') || implicit || '';
  var own = cut(el.innerText || '', 80);
  var name = aria || labelText || (tag === 'input' && (type === 'submit' || type === 'button') ? cut(el.value, 80) : '') || (typed ? '' : own) || cut(attr('title') || attr('alt'), 80);
  var stable = function (v) { return v && v.length < 40 && !/[0-9]{3,}|[0-9a-f]{8}|^:|^css-|^_|^radix|^react/i.test(v); };
  var path = [], n = el, depth = 0;
  while (n && n.nodeType === 1 && n !== document.body && depth < 4) {
    var t = n.tagName.toLowerCase(), id = n.getAttribute('id'), part = t;
    if (stable(id)) { path.unshift(t + '#' + CSS.escape(id)); break; }
    var cls = (n.getAttribute('class') || '').split(/\\s+/).filter(function (c) { return /^[a-zA-Z][a-zA-Z-]{1,24}$/.test(c) && stable(c); }).slice(0, 2);
    if (cls.length) part += '.' + cls.map(function (c) { return CSS.escape(c); }).join('.');
    var p = n.parentElement;
    if (p) { var same = Array.prototype.filter.call(p.children, function (c) { return c.tagName === n.tagName; }); if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(n) + 1) + ')'; }
    path.unshift(part); n = p; depth++;
  }
  var field = cut(attr('name') || attr('id') || '', 40);
  var ac = (attr('autocomplete') || '').toLowerCase();
  var secret = type === 'password' || /password|one-time-code|cc-/.test(ac) || (typed && (SECRETY.test(field) || SECRETY.test(attr('placeholder') || '') || SECRETY.test(labelText) || SECRETY.test(aria)));
  var out = { secret: !!secret, field: field, css: cut(path.join(' > '), 300) };
  var testId = attr('data-testid') || attr('data-test') || attr('data-cy');
  if (testId) out.testId = cut(testId, 100);
  if (role) out.role = cut(role, 40);
  if (name && role && !secret) out.name = name;
  if (labelText) out.label = labelText; else if (aria && typed) out.label = aria;
  if (typed && attr('placeholder')) out.placeholder = cut(attr('placeholder'), 80);
  if (!typed && !role && own) out.text = own.slice(0, 60);
  out.desc = cut((role || tag) + (name ? ' "' + name.slice(0, 50) + '"' : (labelText ? ' "' + labelText.slice(0, 50) + '"' : '')), 120);
  return out;
})`;

/** The reader that asks the page in a script world of its own (the page can't change the function or its answer). */
export function cdpReader(cdp: CDPSession): PageReader {
  const ask = async (arg: Record<string, unknown>): Promise<Described | null> => {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'codeworks-flows' });
    const res = await cdp.send('Runtime.evaluate', { expression: `${DESCRIBE_SRC}(${JSON.stringify(arg)})`, contextId: executionContextId, returnByValue: true });
    if (res.exceptionDetails) return null;
    const v = res.result.value as unknown;
    return v && typeof v === 'object' ? (v as Described) : null;
  };
  return { at: (x, y) => ask({ x, y }), active: () => ask({ active: true }) };
}

/** The target's strings, each kept only when the secret masker leaves it exactly as it is (a field the masker would change is dropped). */
const clean = (d: Described): Target => {
  const t: Target = {};
  for (const k of ['testId', 'role', 'name', 'label', 'placeholder', 'text', 'css', 'desc'] as const) {
    const v = d[k];
    if (typeof v === 'string' && v && redact(v) === v) t[k] = v;
  }
  return t;
};
const hasWay = (t: Target) => !!(t.testId || t.role || t.label || t.placeholder || t.text || t.css);

export class FlowRecorder {
  steps: Step[] = [];
  truncated = false;
  skipped: Record<string, number> = {};
  private buf = '';
  /** The focused field and whether the typing is secret, read when the first character of `buf` arrived. */
  private bufAt: Described | null = null;
  private bufSecret = false;
  /** The page and target of the last step when it is a secret fill: more typing there joins that secret. */
  private secretAt: string | null = null;
  private secretNames = new Set<string>();
  /** The page (origin and path) the recorder was last told about, and the one on which a secret field was seen: while on that page everything typed is a secret. */
  private here = '';
  private marked: string | null = null;
  setWhere(url: string): void {
    let key: string;
    try { const u = new URL(url); key = u.origin + u.pathname; } catch { key = ''; }
    if (key === this.here) return;
    // Typing not yet turned into a step belongs to the page that is going: drop it rather than judge it by the new page's mark.
    if (this.buf) { this.dropTyping(); this.skip('typing still waiting when the page changed (dropped)'); }
    this.here = key;
    this.secretAt = null;
    if (this.marked !== key) this.marked = null;
  }
  private dropTyping() { this.buf = ''; this.bufAt = null; this.bufSecret = false; }
  /** Adds typed text; the first character reads the focused field right away. */
  private async typed(text: string): Promise<void> {
    if (!this.buf) {
      let d: Described | null;
      try { d = await this.reader.active(); } catch { d = null; }
      if (d?.secret) this.marked = this.here;
      this.bufAt = d;
      this.bufSecret = !!d?.secret || (this.marked !== null && this.marked === this.here);
    }
    this.buf = (this.buf + text).slice(0, MAX_TYPED);
  }
  /** A fill whose text the masker would change becomes a secret step (the text is dropped). */
  private scrub(): void {
    for (let i = 0; i < this.steps.length; i++) {
      const s = this.steps[i];
      if (s.do === 'fill' && 'value' in s && redact(s.value) !== s.value) {
        this.steps[i] = { do: 'fill', target: s.target, secret: this.secretName('') };
        if (i === this.steps.length - 1) this.secretAt = `${this.here}\n${JSON.stringify(s.target)}`;
      }
    }
  }

  constructor(public reader: PageReader) {}

  /** The page the recording starts on becomes the first step (unless the first thing done is typing an address). */
  async begin(url: string): Promise<void> { await this.onInput({ t: 'go', url }); }

  /** Counts something left out (also used by the route code for pages and steps it skipped). */
  skipNote(what: string): void { this.skip(what); }
  private skip(what: string) { this.skipped[what] = (this.skipped[what] ?? 0) + 1; }
  private push(s: Step) {
    if (this.steps.length >= MAX_STEPS) { this.truncated = true; return; }
    this.steps.push(s);
  }
  private secretName(field: string): string {
    let base = field.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[0-9]+/, '');
    if (!base || !SECRET_NAME.test(base)) base = 'PASSWORD';
    base = base.slice(0, 36);
    let n = base, i = 2;
    while (this.secretNames.has(n)) n = `${base}_${i++}`;
    this.secretNames.add(n);
    return n;
  }

  /** Turns the typed text so far into one fill step on the focused element (or drops it, said so, when it can't be told). */
  async flush(): Promise<void> {
    const text = this.buf, at = this.bufAt, wasSecret = this.bufSecret;
    this.dropTyping();
    if (!text) return;
    let now: Described | null;
    try { now = await this.reader.active(); } catch { now = null; }
    // The field the typing went into (read when it started); the one focused now only as a fallback.
    const d = at ?? now;
    if (!d) { this.skip('typing that could not be tied to a field (dropped)'); return; }
    const target = clean(d);
    if (!hasWay(target)) { this.skip('typing into an element with no way to find it (dropped)'); return; }
    // Anything a secret masker would change is treated as a secret, whatever the field is called.
    const secret = wasSecret || d.secret || !!now?.secret;
    if (secret) this.marked = this.here;
    if (secret || this.marked === this.here || redact(text) !== text) {
      this.push({ do: 'fill', target, secret: this.secretName(d.field || d.label || d.name || '') });
      this.secretAt = `${this.here}\n${JSON.stringify(target)}`;
      return;
    }
    const prev = this.steps[this.steps.length - 1];
    // More typing into a field whose last step is already a secret is part of that secret (a key split into pieces by
    // clicks must not leave its tail as plain text): nothing of it is kept, until the target changes.
    const at2 = `${this.here}\n${JSON.stringify(target)}`;
    if (prev && prev.do === 'fill' && 'secret' in prev && this.secretAt === at2) return;
    if (prev && prev.do === 'fill' && 'value' in prev && JSON.stringify(prev.target) === JSON.stringify(target)) {
      // The whole text, not only the new piece: two plain pieces can make a secret together.
      const merged = (prev.value + text).slice(0, MAX_TYPED);
      if (redact(merged) !== merged) { this.steps[this.steps.length - 1] = { do: 'fill', target, secret: this.secretName(d.field || d.label || d.name || '') }; this.secretAt = at2; }
      else prev.value = merged;
      return;
    }
    this.push({ do: 'fill', target, value: text.slice(0, MAX_TYPED) });
  }

  /** One message a Browser window sent (before it reached the page). Never throws. */
  async onInput(m: Record<string, unknown>): Promise<void> {
    try { await this.handle(m); } catch { /* a recorder never stops the person's input */ }
  }

  private async handle(m: Record<string, unknown>): Promise<void> {
    const mods = typeof m.mods === 'number' ? m.mods : 0;
    switch (m.t) {
      case 'go': {
        await this.flush();
        if (typeof m.url !== 'string' || m.url.length > 2048) return;
        let u: URL;
        try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(m.url) ? m.url : `http://${m.url}`); } catch { return; }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
        const kept = new URL(withoutSecrets(u.href));
        try {
          const p = checkPath(kept.pathname + kept.search);
          if (redact(p) !== p) this.skip('addresses the secret masker would change (dropped)');
          else this.push({ do: 'go', path: p });
        } catch { this.skip('addresses that are not a plain page path'); }
        return;
      }
      case 'mouse': {
        if (m.type !== 'down') return;
        await this.flush();
        if (m.button !== undefined && m.button !== 'left') { this.skip('clicks with another mouse button'); return; }
        if (typeof m.clicks === 'number' && m.clicks > 1) { this.skip('double clicks'); return; }
        const x = typeof m.x === 'number' ? m.x : NaN, y = typeof m.y === 'number' ? m.y : NaN;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const d = await this.reader.at(x, y);
        if (!d) { this.skip('clicks on nothing the recorder could name'); return; }
        if (d.secret) this.marked = this.here;
        const target = clean(d);
        if (!hasWay(target)) { this.skip('clicks on an element with no way to find it'); return; }
        this.push({ do: 'click', target });
        return;
      }
      case 'key': {
        if (m.type !== 'down') return;
        const key = typeof m.key === 'string' ? m.key : '';
        if (mods & 6 || mods & 1) { this.skip('shortcut keys'); return; } // alt, ctrl, meta (shift is 8: capitals)
        if (key === 'Backspace') { this.buf = this.buf.slice(0, -1); if (!this.buf) this.dropTyping(); return; }
        if (PRESS.has(key)) { await this.flush(); this.push({ do: 'press', key: key as FlowKey }); return; }
        const text = typeof m.text === 'string' ? m.text : '';
        if (text && text.length <= 4) { await this.typed(text); return; }
        if (key.length > 1) this.skip('other keys');
        return;
      }
      case 'text':
        if (typeof m.text === 'string' && m.text) await this.typed(m.text);
        return;
    }
  }

  view(): RecordingView { this.scrub(); return { steps: this.steps.map((s) => JSON.parse(JSON.stringify(s)) as Step), typing: !!this.buf, truncated: this.truncated, skipped: { ...this.skipped } }; }
}

