import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { WebSocketServer } from 'ws';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { boardCapturePlugin } from '../src/routes/boardCapture.js';
import { parseApache, type OurServer } from '../src/services/localSites.js';
import {
  CaptureError, buildNodes, captureArea, capturePage, captureShownPage, captureUrl, classify, colorHex, cssEscape, hasVisualBox, looksLikeAction,
  parseCaptureRequest, parseColor, resolveUnder, safeHref, secretParam, selectorFor, sourceFor, stableClass, stableId, textAlign,
  withoutSecrets, type CaptureNode, type CaptureOptions, type CaptureResult, type PathKind, type RawCapture, type RawEl, type SelectorStep, type SourceDeps,
} from '../src/services/pageCapture.js';
import { makeCtx, type TestCtx } from './testctx.js';

/* ---------------------------------------------------------------- pure helpers, fake inputs ---------------------- */

describe('colours', () => {
  it('parses the forms getComputedStyle and the page canvas produce', () => {
    expect(parseColor('rgb(255, 0, 0)')).toEqual([255, 0, 0, 1]);
    expect(parseColor('rgba(0, 0, 0, 0.5)')).toEqual([0, 0, 0, 0.5]);
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30, 0.5]);
    expect(parseColor('#abc')).toEqual([170, 187, 204, 1]);
    expect(parseColor('#11223380')).toEqual([17, 34, 51, 128 / 255]);
    expect(parseColor('color(srgb 1 0 0.5 / 0.25)')).toEqual([255, 0, 127.5, 0.25]);
    expect(parseColor('transparent')).toEqual([0, 0, 0, 0]);
    expect(parseColor('oklch(0.6 0.2 25)')).toBeNull(); // the page converts those before they get here
    expect(parseColor('rgb(1, 2)')).toBeNull();
    expect(parseColor('')).toBeNull();
  });
  it('gives the opaque hex a colour shows as, nothing for transparent', () => {
    expect(colorHex('rgb(30, 58, 95)')).toBe('#1e3a5f');
    expect(colorHex('rgba(0, 0, 0, 0)')).toBeUndefined();
    expect(colorHex('transparent')).toBeUndefined();
    expect(colorHex('rgba(0, 0, 0, 0.5)')).toBe('#808080');
    expect(colorHex('rgba(255, 0, 0, 0.5)', [0, 0, 255])).toBe('#800080');
    expect(colorHex('nonsense')).toBeUndefined();
  });
  it('tells a box of its own from its surroundings', () => {
    const W: [number, number, number] = [255, 255, 255];
    expect(hasVisualBox({ shadow: true }, W)).toBe(true);
    expect(hasVisualBox({ bd: 'rgb(0, 0, 0)', bdAll: true, bdw: 1 }, W)).toBe(true);
    expect(hasVisualBox({ bd: 'rgb(0, 0, 0)', bdw: 1 }, W)).toBe(false); // a divider line is not a box
    expect(hasVisualBox({ bg: 'rgb(255, 255, 255)' }, W)).toBe(false);
    expect(hasVisualBox({ bg: 'rgb(255, 255, 255)' }, [244, 244, 244])).toBe(true);
    expect(hasVisualBox({ bg: 'rgba(0, 0, 0, 0.02)' }, W)).toBe(false);
  });
  it('maps text-align, honouring right-to-left', () => {
    expect(textAlign('start')).toBe('left');
    expect(textAlign('start', true)).toBe('right');
    expect(textAlign('end')).toBe('right');
    expect(textAlign('center')).toBe('center');
    expect(textAlign('-webkit-center')).toBe('center');
    expect(textAlign('justify')).toBe('left');
    expect(textAlign(undefined)).toBeUndefined();
  });
});

describe('selectors', () => {
  it('escapes identifiers like CSS.escape', () => {
    expect(cssEscape('main')).toBe('main');
    expect(cssEscape('1abc')).toBe('\\31 abc');
    expect(cssEscape('-1x')).toBe('-\\31 x');
    expect(cssEscape('-')).toBe('\\-');
    expect(cssEscape('a:b.c')).toBe('a\\:b\\.c');
    expect(cssEscape('héllo_w-1')).toBe('héllo_w-1');
  });
  it('skips generated ids and hashed or state classes', () => {
    for (const id of ['main', 'workorders', 'cust-form', 'nav_top']) expect(stableId(id), id).toBe(true);
    for (const id of [':r1:', 'ember123', 'radix-4', 'row-123456', 'a1b2c3d4-e5f6', 'react-select-2-input', 'has space', '']) expect(stableId(id), id).toBe(false);
    for (const c of ['card', 'btn-primary', 'nav__item', 'card__title', 'fui-Button', 'col-md-6', 'mt-4']) expect(stableClass(c), c).toBe(true);
    for (const c of ['css-1x2y3z', 'sc-bdfBwQ', 'Home_main__nLjiQ', 'r1alrhcs', 'f22iagw', '___1qmlm5i', 'active', 'is-open', 'item-12345', 'svelte-xyz123']) expect(stableClass(c), c).toBe(false);
  });
  it('builds a child chain from the nearest stable unique id, a landmark that occurs once, or body', () => {
    const els: SelectorStep[] = [
      { p: -1, tag: 'body', nth: 1, nthOf: 1 }, // 0
      { p: 0, tag: 'div', id: 'root', idU: true, nth: 1, nthOf: 2 }, // 1
      { p: 1, tag: 'main', nth: 1, nthOf: 1 }, // 2
      { p: 2, tag: 'div', cls: ['card', 'shadow', 'active', 'extra'], nth: 3, nthOf: 4 }, // 3
      { p: 3, tag: 'h3', nth: 1, nthOf: 1 }, // 4
      { p: 0, tag: 'div', id: ':r1:', idU: true, nth: 2, nthOf: 2 }, // 5: unstable id
      { p: 5, tag: 'span', cls: ['css-1abc', 'label'], nth: 1, nthOf: 1 }, // 6
      { p: 0, tag: 'nav', tagU: true, nth: 1, nthOf: 1 }, // 7
      { p: 7, tag: 'a', nth: 2, nthOf: 3 }, // 8
      { p: 3, tag: 'p', id: 'dup', idU: false, nth: 1, nthOf: 1 }, // 9: id used twice in the page
    ];
    expect(selectorFor(els, 4)).toBe('#root > main > div.card.shadow:nth-of-type(3) > h3');
    expect(selectorFor(els, 1)).toBe('#root');
    expect(selectorFor(els, 6)).toBe('body > div:nth-of-type(2) > span.label');
    expect(selectorFor(els, 8)).toBe('nav > a:nth-of-type(2)');
    expect(selectorFor(els, 7)).toBe('nav');
    expect(selectorFor(els, 9)).toBe('#root > main > div.card.shadow:nth-of-type(3) > p');
    expect(selectorFor(els, 0)).toBe('body');
  });
});

const E = (o: Partial<RawEl>): RawEl => ({ p: 0, tag: 'div', nth: 1, nthOf: 1, v: true, r: [0, 0, 200, 100], ...o });

describe('classify', () => {
  const k = (o: Partial<RawEl>, visual = false) => classify(E(o), { visual, areaW: 1280 });
  it('landmarks by tag or role; sections become cards when they look like one', () => {
    expect(k({ tag: 'body' })).toBeNull();
    expect(k({ tag: 'header' })).toBe('header');
    expect(k({ tag: 'div', role: 'navigation' })).toBe('nav');
    expect(k({ tag: 'div', role: 'banner' })).toBe('header');
    expect(k({ tag: 'div', role: 'contentinfo' })).toBe('footer');
    expect(k({ tag: 'main' })).toBe('main');
    expect(k({ tag: 'aside' })).toBe('aside');
    expect(k({ tag: 'form' })).toBe('form');
    expect(k({ tag: 'section' })).toBe('section');
    expect(k({ tag: 'article' }, true)).toBe('card');
    expect(k({ tag: 'section', r: [0, 0, 1280, 300] }, true)).toBe('section');
    expect(k({ tag: 'div', role: 'dialog' })).toBe('card');
  });
  it('controls: native tags first, then ARIA roles', () => {
    expect(k({ tag: 'h2' })).toBe('heading');
    expect(k({ tag: 'div', role: 'heading' })).toBe('heading');
    expect(k({ tag: 'a', href: 'https://x/' })).toBe('link');
    expect(k({ tag: 'a' })).toBe('container'); // no href: not a link
    expect(k({ tag: 'a', href: '/x', role: 'button' })).toBe('button');
    expect(k({ tag: 'button' })).toBe('button');
    expect(k({ tag: 'summary' })).toBe('button');
    expect(k({ tag: 'div', role: 'tab' })).toBe('button');
    expect(k({ tag: 'input', type: 'password' })).toBe('input');
    expect(k({ tag: 'input', type: 'checkbox' })).toBe('checkbox');
    expect(k({ tag: 'input', type: 'radio' })).toBe('radio');
    expect(k({ tag: 'input', type: 'submit' })).toBe('button');
    expect(k({ tag: 'input', type: 'text', role: 'combobox' })).toBe('input');
    expect(k({ tag: 'div', role: 'combobox' })).toBe('select');
    expect(k({ tag: 'div', role: 'switch' })).toBe('checkbox');
    expect(k({ tag: 'select' })).toBe('select');
    expect(k({ tag: 'textarea' })).toBe('textarea');
    expect(k({ tag: 'div', editable: true })).toBe('textarea');
  });
  it('media, tables, lists, text', () => {
    expect(k({ tag: 'img', r: [0, 0, 24, 24] })).toBe('icon');
    expect(k({ tag: 'img', r: [0, 0, 320, 200] })).toBe('image');
    expect(k({ tag: 'svg', r: [0, 0, 16, 16] })).toBe('icon');
    expect(k({ tag: 'div', role: 'img', r: [0, 0, 300, 200] })).toBe('image');
    expect(k({ tag: 'i', glyph: true, r: [0, 0, 16, 16] })).toBe('icon');
    expect(k({ tag: 'div', bgImg: true, r: [0, 0, 400, 200] })).toBe('image');
    expect(k({ tag: 'table' })).toBe('table');
    expect(k({ tag: 'tr' })).toBe('row');
    expect(k({ tag: 'td' })).toBe('cell');
    expect(k({ tag: 'th' })).toBe('cell');
    expect(k({ tag: 'div', role: 'gridcell' })).toBe('cell');
    expect(k({ tag: 'ul' })).toBe('list');
    expect(k({ tag: 'li' })).toBe('item');
    expect(k({ tag: 'p' })).toBe('text');
    expect(k({ tag: 'label' })).toBe('text');
  });
  it('plain boxes: card when it looks like one, clickable bits as buttons, else a container', () => {
    expect(k({ tag: 'div' }, true)).toBe('card');
    expect(k({ tag: 'div', r: [0, 0, 1280, 300] }, true)).toBe('section');
    expect(k({ tag: 'span', r: [0, 0, 40, 20] }, true)).toBe('container'); // a pill
    expect(k({ tag: 'div', ptr: true, text: 'Open', r: [0, 0, 80, 32] })).toBe('button');
    expect(k({ tag: 'div', onclick: true, text: 'Go' })).toBe('button');
    expect(k({ tag: 'div', ptr: true, text: 'A long clickable card', r: [0, 0, 600, 300] }, true)).toBe('card');
    expect(k({ tag: 'div' })).toBe('container');
  });
});

describe('buildNodes', () => {
  const page = 'https://shop.test/orders';
  const raw: RawCapture = {
    bg: 'rgb(244, 244, 244)', truncated: false,
    els: [
      E({ p: -1, tag: 'body', r: [0, 0, 1280, 800] }), // 0
      E({ p: 0, tag: 'header', tagU: true, r: [0, 0, 1280, 56], bg: 'rgb(30, 58, 95)' }), // 1
      E({ p: 1, tag: 'h1', r: [16, 10, 300, 36], text: 'Shop', tr: [16, 12, 80, 32], fg: 'rgb(255, 255, 255)', fs: 24, fw: 700, ta: 'start', level: 1 }), // 2
      E({ p: 0, tag: 'div', cls: ['wrap'], nth: 1, nthOf: 4, r: [0, 100, 300, 40] }), // 3: a wrapper the same size as its only child
      E({ p: 3, tag: 'div', cls: ['inner'], r: [0, 100, 300, 40], bg: 'rgb(224, 240, 255)', text: 'Wrapped', tr: [4, 110, 60, 20] }), // 4
      E({ p: 0, tag: 'div', nth: 2, nthOf: 4, r: [0, 200, 10, 10] }), // 5: an empty plain box
      E({ p: 0, tag: 'div', cls: ['card'], nth: 3, nthOf: 4, r: [20, 300, 240, 120], bg: 'rgb(255, 255, 255)', bd: 'rgb(208, 208, 208)', bdw: 1, bdAll: true, rad: 8, shadow: true, text: 'Total: 5', tr: [32, 310, 80, 50], runs: [{ text: 'Total:', r: [32, 310, 40, 18] }, { text: '5', r: [32, 342, 8, 18] }] }), // 6
      E({ p: 6, tag: 'h3', r: [32, 330, 200, 24], text: 'Truck 12', level: 3 }), // 7
      E({ p: 6, tag: 'a', r: [32, 360, 40, 18], href: 'https://shop.test/orders?id=5&token=x', text: 'Open', absorbed: true }), // 8
      E({ p: 0, tag: 'input', nth: 1, nthOf: 1, r: [20, 450, 200, 30], type: 'password', placeholder: 'Password', label: 'Password', text: 'should never show' }), // 9
      E({ p: 0, tag: 'p', r: [0, 500, 1280, 20], text: 'Hello there', tr: [0, 502, 90, 16] }), // 10
      E({ p: 0, tag: 'div', nth: 4, nthOf: 4, v: false }), // 11: not shown
      E({ p: 11, tag: 'span', r: [500, 600, 50, 20], text: 'Under a hidden box', tr: [500, 600, 50, 20] }), // 12
      E({ p: 0, tag: 'label', r: [0, 700, 60, 18] }), // 13: an inline <label>; its words belong to the block around it
    ],
  };
  const { nodes, truncated, background } = buildNodes(raw, { areaW: 1280, pageUrl: page });
  const byId = (id: string) => nodes.find((n) => n.id === id);
  it('drops wrappers, empty boxes and the body; keeps the rest with parents and selectors', () => {
    expect(truncated).toBe(false);
    expect(background).toBe('#f4f4f4');
    expect(byId('n0')).toBeUndefined();
    expect(byId('n3')).toBeUndefined(); // folded into its child
    expect(byId('n4')).toMatchObject({ kind: 'card', text: 'Wrapped', style: { bg: '#e0f0ff' } });
    expect(byId('n4')!.parent).toBeUndefined();
    expect(byId('n5')).toBeUndefined();
    expect(byId('n13')).toBeUndefined();
    expect(byId('n1')).toMatchObject({ kind: 'header', selector: 'header', style: { bg: '#1e3a5f' } });
    expect(byId('n2')).toMatchObject({ kind: 'heading', level: 1, parent: 'n1', text: 'Shop', textRect: { x: 16, y: 12, w: 80, h: 32 }, style: { fg: '#ffffff', fontSize: 24, fontWeight: 700, align: 'left' } });
    expect(byId('n7')).toMatchObject({ kind: 'heading', parent: 'n6', selector: 'body > div.card:nth-of-type(3) > h3' });
  });
  it('splits the words of a box that also holds boxes, one text node per run', () => {
    expect(byId('n6')).toMatchObject({ kind: 'card', style: { bg: '#ffffff', border: '#d0d0d0', radius: 8, shadow: true } });
    expect(byId('n6')!.text).toBeUndefined();
    expect(byId('n6t')).toMatchObject({ kind: 'text', text: 'Total:', parent: 'n6', rect: { x: 32, y: 310, w: 40, h: 18 } });
    expect(byId('n6t1')).toMatchObject({ kind: 'text', text: '5', parent: 'n6' });
    expect(byId('n6t')!.style.bg).toBeUndefined(); // lettering only
  });
  it('links: same-origin path without secrets, inline when inside running text', () => {
    expect(byId('n8')).toMatchObject({ kind: 'link', href: '/orders?id=5', inline: true, text: 'Open', parent: 'n6' });
  });
  it('never carries what is in a field', () => {
    expect(byId('n9')).toMatchObject({ kind: 'input', inputType: 'password', placeholder: 'Password', label: 'Password' });
    expect(byId('n9')!.text).toBeUndefined();
    expect(JSON.stringify(nodes)).not.toContain('should never show');
  });
  it('text nodes sit where their words are; text under a hidden box hangs on the nearest shown ancestor', () => {
    expect(byId('n10')).toMatchObject({ kind: 'text', text: 'Hello there', rect: { x: 0, y: 502, w: 90, h: 16 } });
    expect(byId('n12')).toMatchObject({ kind: 'text', text: 'Under a hidden box' });
    expect(byId('n12')!.parent).toBeUndefined();
  });
  it('keeps the most important first and at most maxNodes, re-linking parents to kept ancestors', () => {
    const els: RawEl[] = [E({ p: -1, tag: 'body', r: [0, 0, 1280, 20000] }), E({ p: 0, tag: 'main', tagU: true, r: [0, 0, 1280, 20000] })];
    const big = els.length;
    els.push(E({ p: 1, tag: 'div', r: [0, 0, 1280, 19000] })); // a plain group: lowest priority
    for (let i = 0; i < 300; i++) els.push(E({ p: big, tag: 'p', nth: i + 1, nthOf: 300, r: [0, 30 * i, 600, 20], text: `Line ${i}`, tr: [0, 30 * i, 100, 20] }));
    for (let i = 0; i < 400; i++) els.push(E({ p: big, tag: 'a', nth: i + 1, nthOf: 400, r: [700, 30 * i, 100, 20], href: `https://shop.test/x${i}`, text: `Link ${i}` }));
    const out = buildNodes({ els, truncated: false }, { areaW: 1280, pageUrl: page, maxNodes: 600 });
    expect(out.truncated).toBe(true);
    expect(out.nodes).toHaveLength(600);
    expect(out.nodes[0]).toMatchObject({ kind: 'main' });
    expect(out.nodes.filter((n) => n.kind === 'link')).toHaveLength(400);
    expect(out.nodes.filter((n) => n.kind === 'text')).toHaveLength(199);
    expect(out.nodes.find((n) => n.id === `n${big}`)).toBeUndefined(); // the plain group did not make it...
    expect(out.nodes.find((n) => n.kind === 'link')!.parent).toBe('n1'); // ...so its children hang on <main>
    const texts = out.nodes.filter((n) => n.kind === 'text').map((n) => n.text);
    expect(texts[0]).toBe('Line 0'); // text in reading order
  });
});

describe('request checks', () => {
  it('keeps same-origin link paths and drops secrets', () => {
    expect(safeHref('https://a.test/x?id=5&access_token=t&PHPSESSID=s&csrf=c', 'https://a.test/')).toBe('/x?id=5');
    expect(safeHref('/help#start', 'https://a.test/page')).toBe('/help#start');
    expect(safeHref('/cb#access_token=abc', 'https://a.test/')).toBe('/cb');
    expect(safeHref('https://b.test/x', 'https://a.test/')).toBeUndefined();
    expect(safeHref('javascript:alert(1)', 'https://a.test/')).toBeUndefined();
    expect(safeHref('mailto:x@y.z', 'https://a.test/')).toBeUndefined();
    expect(secretParam('side')).toBe(false);
    expect(secretParam('zip')).toBe(false);
    expect(secretParam('api_key')).toBe(true);
    expect(withoutSecrets('https://a.test/x?id=1&token=abc#k=v')).toBe('https://a.test/x?id=1');
  });
  it('refuses addresses that do something when opened', () => {
    const a = (u: string) => looksLikeAction(new URL(u));
    expect(a('https://prodbox.tail0000.ts.net/api/api_auth.php?action=logout')).toMatch(/action=logout/);
    expect(a('https://x.test/logout')).toMatch(/log out/);
    expect(a('https://x.test/auth/sign-out')).toMatch(/log out/);
    expect(a('https://x.test/wo.php?action=delete&id=4')).toMatch(/delete/);
    expect(a('https://x.test/wo.php?do=approve')).toMatch(/approve/);
    expect(a('https://x.test/x?delete=1')).toBe('delete');
    expect(a('https://x.test/list.php?action=view&id=4')).toBeNull();
    expect(a('https://x.test/list.php?action=add')).toBeNull(); // shows a form
    expect(a('https://x.test/reports.php?mode=edit')).toBeNull();
  });
  it('accepts web addresses only', () => {
    expect(captureUrl('192.168.202.100/test/')).toBe('http://192.168.202.100/test/');
    expect(captureUrl('localhost:5173')).toBe('http://localhost:5173/');
    expect(captureUrl('example.com/a')).toBe('https://example.com/a');
    for (const bad of ['', 'how to center a div', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://x.test/', 'https://user:pw@x.test/']) {
      expect(() => captureUrl(bad), bad).toThrow(CaptureError);
    }
  });
  it('validates the request body', () => {
    const ok = parseCaptureRequest({ project: '/srv/www/test', url: 'http://192.168.202.100/test/', viewport: { width: 1440, height: 900 } });
    expect(ok).toEqual({ project: '/srv/www/test', url: 'http://192.168.202.100/test/', viewport: { width: 1440, height: 900 }, fullPage: false, reach: 'ours', screenshot: true });
    expect(parseCaptureRequest({ project: '/p', url: 'x.test', viewport: { width: 320 }, fullPage: true, reach: 'world', screenshot: false })).toMatchObject({ viewport: { width: 320, height: 900 }, fullPage: true, reach: 'world', screenshot: false });
    const bad = (b: unknown) => expect(() => parseCaptureRequest(b)).toThrow(CaptureError);
    bad(null);
    bad({ url: 'http://x.test/', viewport: { width: 1000 } });
    bad({ project: 'relative', url: 'http://x.test/', viewport: { width: 1000 } });
    bad({ project: '/p', viewport: { width: 1000 } });
    bad({ project: '/p', url: 'http://x.test/' });
    bad({ project: '/p', url: 'http://x.test/', viewport: { width: 319 } });
    bad({ project: '/p', url: 'http://x.test/', viewport: { width: 2561 } });
    bad({ project: '/p', url: 'http://x.test/', viewport: { width: '1000' } });
    bad({ project: '/p', url: 'http://x.test/', viewport: { width: 1000, height: 50 } });
    bad({ project: '/p', url: 'http://x.test/', viewport: { width: 1000 }, fullPage: 'yes' });
    bad({ project: '/p', url: 'http://x.test/', viewport: { width: 1000 }, reach: 'everywhere' });
  });
  it('captures the viewport, or the whole page up to 8000 px', () => {
    expect(captureArea({ w: 1280, h: 3000 }, { w: 1280, h: 800 }, false)).toEqual({ x: 0, y: 0, w: 1280, h: 800 });
    expect(captureArea({ w: 1280, h: 3000 }, { w: 1280, h: 800 }, true)).toEqual({ x: 0, y: 0, w: 1280, h: 3000 });
    expect(captureArea({ w: 1280, h: 500 }, { w: 1280, h: 800 }, true)).toEqual({ x: 0, y: 0, w: 1280, h: 800 });
    expect(captureArea({ w: 1280, h: 20000 }, { w: 1280, h: 800 }, true)).toEqual({ x: 0, y: 0, w: 1280, h: 8000 });
  });
});

describe('source file', () => {
  const files = new Set(['/srv/www/orders/app/list.php', '/srv/www/orders/app/index.php', '/srv/www/test/index.php', '/srv/www/notes/dashboard/index.html', '/srv/www/orders/app/api/api_items.php', '/srv/www/lara/public/index.php']);
  const dirs = new Set(['/srv/www', '/srv/www/orders', '/srv/www/orders/app', '/srv/www/test', '/srv/www/test/app', '/srv/www/notes', '/srv/www/notes/dashboard', '/srv/www/orders/app/api', '/srv/www/lara', '/srv/www/lara/public']);
  const kind = (p: string): PathKind => (files.has(p) ? 'file' : dirs.has(p) ? 'dir' : null);
  const vhosts = parseApache([
    { file: 'codeworks.conf', text: '<VirtualHost *:7443>\n ServerName devbox\n SSLEngine on\n ProxyPass / http://127.0.0.1:7600/\n</VirtualHost>' },
    { file: 'sandbox.conf', text: '<VirtualHost *:80>\n DocumentRoot /srv/www\n</VirtualHost>' },
    { file: 'orders-ssl.conf', text: '<VirtualHost *:443>\n ServerName orders.example.com\n DocumentRoot /srv/www/orders/app\n SSLEngine on\n</VirtualHost>' },
    { file: 'orders.conf', text: '<VirtualHost *:8081>\n DocumentRoot /srv/www/orders/app\n</VirtualHost>' },
    { file: 'zz-notes-dashboard-ssl.conf', text: '<VirtualHost *:443>\n ServerName devbox.tail0000.ts.net\n DocumentRoot /srv/www/notes/dashboard\n Alias /notes/dashboard /srv/www/notes/dashboard\n SSLEngine on\n</VirtualHost>' },
  ]);
  const servers: OurServer[] = [
    { name: 'prodbox', hosts: ['prodbox', '100.64.0.10', 'prodbox.tail0000.ts.net'], project: 'orders', url: 'https://prodbox.tail0000.ts.net/', production: true },
    { name: 'stage', hosts: ['stage.example'], production: false },
  ];
  const deps: SourceDeps = {
    vhosts, kind,
    projects: [{ path: '/srv/www/orders', name: 'orders' }, { path: '/srv/www/test', name: 'test' }, { path: '/srv/www/notes', name: 'notes' }],
    isLocal: async (h) => ['192.168.202.100', 'localhost', '127.0.0.1', 'devbox', 'devbox.tail0000.ts.net'].includes(h),
    ourServer: async (h) => servers.find((s) => s.hosts.includes(h)),
    devServer: async (port) => (port === 5173 ? { label: 'Vite dev server', cwd: '/srv/www/test/app', detail: 'node vite (in /srv/www/test/app)' }
      : port === 8000 ? { label: 'PHP built-in server', cwd: '/srv/www/test', detail: 'php -S 0.0.0.0:8000 -t . (in /srv/www/test)' } : null),
  };
  const src = (u: string) => sourceFor(u, deps);
  it('maps local Apache addresses: DocumentRoot, index pages, Alias, name-based vhosts', async () => {
    expect(await src('http://192.168.202.100/orders/app/list.php?id=5')).toMatchObject({ file: '/srv/www/orders/app/list.php', project: '/srv/www/orders', projectName: 'orders', how: expect.stringContaining('sandbox.conf') });
    expect(await src('http://192.168.202.100:8081/')).toMatchObject({ file: '/srv/www/orders/app/index.php', how: expect.stringContaining('index page') });
    expect(await src('https://192.168.202.100/list.php')).toMatchObject({ file: '/srv/www/orders/app/list.php', how: expect.stringContaining('orders-ssl.conf') });
    expect(await src('https://devbox.tail0000.ts.net/notes/dashboard/')).toMatchObject({ file: '/srv/www/notes/dashboard/index.html', project: '/srv/www/notes' });
    expect(await src('http://192.168.202.100/test/')).toMatchObject({ file: '/srv/www/test/index.php', project: '/srv/www/test' });
  });
  it('PATH_INFO scripts, front controllers (as a guess), proxies, missing files, escapes', async () => {
    expect(await src('http://192.168.202.100/orders/app/api/api_items.php/list/5')).toMatchObject({ file: '/srv/www/orders/app/api/api_items.php', how: expect.stringContaining('passed to that script') });
    expect(await src('http://192.168.202.100/lara/public/users/5')).toMatchObject({ file: '/srv/www/lara/public/index.php', how: expect.stringContaining('probably') });
    expect(await src('https://localhost:7443/')).toMatchObject({ file: null, how: expect.stringContaining('another program') });
    expect(await src('http://192.168.202.100/orders/app/nothing.html')).toMatchObject({ file: '/srv/www/orders/app/index.php' }); // front-controller guess
    expect(await src('http://192.168.202.100/nowhere/x.html')).toMatchObject({ file: null });
    expect(resolveUnder('/srv/www', '/../etc/passwd', kind)).toBeNull();
    expect(resolveUnder('/srv/www/orders/app', '/list.php', kind)).toEqual({ file: '/srv/www/orders/app/list.php', via: 'file' });
  });
  it('maps our production server onto the same project here, and says it deploys normally', async () => {
    const s = await src('https://prodbox.tail0000.ts.net/list.php');
    expect(s).toMatchObject({ file: '/srv/www/orders/app/list.php', project: '/srv/www/orders', projectName: 'orders' });
    expect(s.how).toMatch(/prodbox \(production\)/);
    expect(s.how).toMatch(/normal deploy/);
    expect(await src('https://prodbox.tail0000.ts.net/')).toMatchObject({ file: '/srv/www/orders/app/index.php' });
    expect(await src('https://prodbox.tail0000.ts.net/nope.php')).toMatchObject({ file: null, project: '/srv/www/orders' });
    expect(await src('https://stage.example/x')).toMatchObject({ file: null, project: null, how: expect.stringContaining('no project') });
    expect(await src('https://example.com/')).toMatchObject({ file: null, project: null });
  });
  it('dev servers: app routes are not files; static servers map like Apache', async () => {
    expect(await src('http://localhost:5173/orders')).toMatchObject({ file: null, project: '/srv/www/test', how: expect.stringContaining('Vite') });
    expect(await src('http://localhost:8000/index.php')).toMatchObject({ file: '/srv/www/test/index.php' });
    expect(await src('http://localhost:9999/')).toMatchObject({ file: null, project: null });
  });
});

/* ---------------------------------------------------------------- the real extractor, in Chromium ----------------- */

const FIXTURE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fixture Shop</title>
<style>
  body { margin: 0; font: 16px/1.4 sans-serif; background: #f4f4f4; color: #222; }
  header.top { display: flex; justify-content: space-between; align-items: center; height: 56px; padding: 0 16px; background: #1e3a5f; color: #fff; }
  header.top h1 { font-size: 22px; margin: 0; }
  header.top nav a { color: #fff; margin-left: 12px; display: inline-block; padding: 6px 10px; }
  main { padding: 16px; }
  .cards { display: flex; gap: 16px; }
  .card { width: 240px; padding: 12px; background: #ffffff; border: 1px solid #d0d0d0; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,.2); }
  .modern { color: oklch(0.6 0.2 25); }
  .wrap { width: 300px; } .wrap > .inner { width: 300px; height: 40px; background: #e0f0ff; }
  .scroller { height: 60px; width: 300px; overflow: auto; background: #fff; } .scroller div { height: 40px; }
  .gone { display: none; } .ghost { visibility: hidden; } .faded { opacity: 0; } .away { position: absolute; left: -9999px; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #2e7d32; color: #fff; font-size: 12px; }
  .fa::before { content: "\\2605"; }
  .below { margin-top: 1400px; }
</style></head>
<body>
<header class="top"><h1 class="brand">Fixture Shop</h1>
  <nav id="mainnav"><a href="/orders">Orders</a><a href="/customers?id=5&amp;token=abc123">Customers</a><a href="https://example.com/out">Elsewhere</a></nav>
</header>
<main>
  <h2>Open work orders</h2>
  <p class="intro">Read the <a href="/help#start">help page</a> before you start.</p>
  <div class="cards">
    <div class="card" id="c1"><h3>Truck 12</h3><p>Brake job</p><span class="pill">Open</span></div>
    <div class="card"><h3>Truck 7</h3><p class="modern">Oil change</p><button type="button" style="text-transform: uppercase">Start <span style="display:none">hidden</span></button> <button type="button" style="background: linear-gradient(90deg, #ff0000, #0000ff); color: #fff">Go</button></div>
  </div>
  <form id="f" action="/write" method="post">
    <label for="cust">Customer</label> <input id="cust" name="cust" placeholder="Name" value="typed-SECRET">
    <label for="pw">Password</label> <input id="pw" type="password" value="hunter2-SECRET">
    <input type="hidden" name="csrf" value="csrf-SECRET">
    <select id="st" aria-label="Status"><option>Open</option><option selected>Closed</option></select>
    <textarea id="notes" placeholder="Notes">textarea-SECRET</textarea>
    <label><input type="checkbox" checked> Rush</label>
    <label><input type="radio" name="r"> Pickup</label>
    <input type="submit" value="Save order">
  </form>
  <table id="t"><tr><th>Unit</th><th>Status</th></tr><tr><td>12</td><td><span class="pill">Open</span></td></tr></table>
  <ul class="list"><li>First</li><li>Second</li></ul>
  <img alt="Shop logo" width="120" height="60" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='60'%3E%3Crect width='120' height='60' fill='%23999'/%3E%3C/svg%3E">
  <i class="fa" title="Star"></i>
  <div class="wrap"><div class="inner">Wrapped</div></div>
  <div class="scroller"><div>Row A</div><div>Row B</div><div>Row C hidden in scroll</div></div>
  <div class="gone">Gone text</div><div class="ghost">Ghost text</div><div class="faded">Faded text</div><div class="away">Away text</div>
  <div class="below"><h2 id="later">Below the fold</h2></div>
</main>
<script>
  fetch('/write', { method: 'POST', body: 'x=1' }).catch(function () {});
  navigator.sendBeacon('/beacon', 'b=1');
  try { var ws = new WebSocket('ws://' + location.host + '/ws'); ws.onopen = function () { ws.send('ws-SECRET'); }; } catch (e) {}
  window.open('/popup');
  alert('hello');
</script>
</body></html>`;

const SECRETS = ['typed-SECRET', 'hunter2-SECRET', 'csrf-SECRET', 'textarea-SECRET', 'cookie-SECRET', 'ws-SECRET', 'abc123'];

let browser: Browser;
let server: http.Server;
let wss: WebSocketServer;
let port = 0;
let base = '';
const seen = { requests: [] as string[], writes: [] as string[], wsConnections: 0, wsMessages: [] as string[] };

/** A fresh page in our own Chromium (never the CodeWorks service's browser). */
async function withPage<T>(o: { width: number; height: number }, fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ viewport: { width: o.width, height: o.height } });
  const page = await context.newPage();
  try { return await fn(page); } finally { await context.close(); }
}
const VH = 1000;
const capture = (url: string, extra: Partial<CaptureOptions> = {}) => withPage({ width: 1280, height: VH }, (page) =>
  capturePage(page, { url, viewport: { width: 1280, height: VH }, fullPage: false, screenshot: true, reach: 'world', isOurs: async () => true, ...extra }));
const pngSize = (b64: string) => { const b = Buffer.from(b64, 'base64'); return { png: b.subarray(1, 4).toString() === 'PNG', w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.requests.push(`${req.method} ${req.url}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') { seen.writes.push(`${req.method} ${req.url}`); req.resume(); res.writeHead(204).end(); return; }
    const u = new URL(req.url ?? '/', 'http://x');
    const html = (body: string, code = 200, headers: Record<string, string> = {}) => res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
    switch (u.pathname) {
      case '/': return html(FIXTURE, 200, { 'set-cookie': 'sid=cookie-SECRET; Path=/; HttpOnly' });
      case '/tall': return html('<!doctype html><title>Tall</title><body style="margin:0"><h1>Top</h1><div style="height:2500px"></div><h2>Bottom</h2></body>');
      case '/huge': return html('<!doctype html><title>Huge</title><body style="margin:0"><h1>Top</h1><div style="height:10000px"></div><p>End</p></body>');
      case '/jump': return html('<!doctype html><title>Jump</title><body style="margin:0"><h1>Top</h1><div style="height:3000px"></div><h2 id="end">End</h2><script>window.scrollTo(0, 2000)</script></body>');
      case '/tamper': return html('<!doctype html><title>Tamper</title><body><h1>Still here</h1><button>Press</button><script>'
        + 'Element.prototype.getBoundingClientRect = function () { return new DOMRect(0, 0, 0, 0); };'
        + 'window.getComputedStyle = function () { return { display: "none" }; };'
        + 'Map = function () { throw new Error("no"); }; JSON.stringify = function () { return "{}"; };</script></body>');
      case '/acts': return html('<!doctype html><title>Acts</title><body><h1>Acts</h1><script>'
        + "fetch('/api/orders.php?action=delete&id=5'); new Image().src = '/logout.php'; fetch('/api/list.php?page=2');</script></body>");
      case '/missing': return html('<h1>Not here</h1>', 404);
      case '/slow': return; // never answers
      case '/away': res.writeHead(302, { location: `http://localhost:${port}/tall` }).end(); return;
      default: return html('nothing', 404);
    }
  });
  wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => { seen.wsConnections++; ws.on('message', (m) => seen.wsMessages.push(String(m))); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  wss?.close();
  server?.closeAllConnections();
  await new Promise((r) => server?.close(r));
});

describe('capturePage (real Chromium, static test page)', () => {
  let r: CaptureResult;
  const find = (pred: (n: CaptureNode) => boolean) => r.nodes.find(pred);
  const byText = (text: string, kind?: string) => find((n) => n.text === text && (!kind || n.kind === kind));
  beforeAll(async () => { r = await capture(base + '/'); }, 60_000);

  it('describes the page and its captured area, with a matching screenshot', () => {
    expect(r.url).toBe(base + '/');
    expect(r.finalUrl).toBe(base + '/');
    expect(r.title).toBe('Fixture Shop');
    expect(r.status).toBe(200);
    expect(r.page).toEqual({ width: 1280, height: VH });
    expect(r.viewport).toEqual({ width: 1280, height: VH });
    expect(r.docSize.height).toBeGreaterThan(1400);
    expect(r.background).toBe('#f4f4f4');
    expect(new Date(r.capturedAt).getTime()).toBeGreaterThan(Date.now() - 120_000);
    expect(pngSize(r.screenshot!)).toEqual({ png: true, w: 1280, h: VH });
    expect(r.truncated).toBe(false);
    expect(r.notes.join(' ')).toMatch(/first screen/);
    for (const n of r.nodes) {
      expect(n.rect.x, n.id).toBeGreaterThanOrEqual(0);
      expect(n.rect.y, n.id).toBeGreaterThanOrEqual(0);
      expect(n.rect.x + n.rect.w, n.id).toBeLessThanOrEqual(1281);
      expect(n.rect.y + n.rect.h, n.id).toBeLessThanOrEqual(VH + 1);
    }
    expect(new Set(r.nodes.map((n) => n.id)).size).toBe(r.nodes.length);
    const ids = new Set(r.nodes.map((n) => n.id));
    for (const n of r.nodes) if (n.parent) expect(ids.has(n.parent), `${n.id} -> ${n.parent}`).toBe(true);
  });

  it('finds landmarks, headings, cards and their colours', () => {
    const header = find((n) => n.kind === 'header')!;
    expect(header.style.bg).toBe('#1e3a5f');
    expect(byText('Fixture Shop', 'heading')).toMatchObject({ level: 1, parent: header.id, style: { fg: '#ffffff' } });
    expect(find((n) => n.kind === 'nav')).toMatchObject({ selector: '#mainnav' });
    expect(find((n) => n.kind === 'main')).toBeDefined();
    expect(byText('Open work orders', 'heading')).toMatchObject({ level: 2 });
    const cards = r.nodes.filter((n) => n.kind === 'card' && n.style.border === '#d0d0d0');
    expect(cards).toHaveLength(2);
    for (const c of cards) expect(c.style).toMatchObject({ bg: '#ffffff', radius: 8, shadow: true });
    expect(byText('Truck 12', 'heading')!.parent).toBe(cards.find((c) => c.selector === '#c1')!.id);
    const pill = find((n) => n.text === 'Open' && n.style.bg === '#2e7d32' && n.parent === cards.find((c) => c.selector === '#c1')!.id)!;
    expect(pill.style.fg).toBe('#ffffff');
    const modern = byText('Oil change')!; // oklch() turned into hex by the page
    expect(modern.style.fg).toMatch(/^#[0-9a-f]{6}$/);
    const [rr, gg, bb] = [1, 3, 5].map((k) => parseInt(modern.style.fg!.slice(k, k + 2), 16));
    expect(rr).toBeGreaterThan(gg);
    expect(rr).toBeGreaterThan(bb);
    expect(byText('Go', 'button')).toMatchObject({ style: { bg: '#800080', gradient: true, fg: '#ffffff' } }); // a gradient as its average colour
  });

  it('links: same-origin paths without secrets; a link inside a sentence is inline', () => {
    expect(byText('Orders', 'link')).toMatchObject({ href: '/orders' });
    expect(byText('Customers', 'link')).toMatchObject({ href: '/customers?id=5' });
    expect(byText('Elsewhere', 'link')!.href).toBeUndefined();
    expect(byText('help page', 'link')).toMatchObject({ href: '/help#start', inline: true });
    expect(byText('Read the help page before you start.', 'text')).toBeDefined();
  });

  it('form controls by label and placeholder, never their contents', () => {
    expect(find((n) => n.kind === 'form')).toMatchObject({ selector: '#f' });
    expect(find((n) => n.kind === 'input' && n.label === 'Customer')).toMatchObject({ placeholder: 'Name', inputType: 'text' });
    const pw = find((n) => n.inputType === 'password')!;
    expect(pw).toMatchObject({ kind: 'input', label: 'Password' });
    expect(pw.text).toBeUndefined();
    expect(find((n) => n.kind === 'select')).toMatchObject({ text: 'Closed', label: 'Status' });
    const ta = find((n) => n.kind === 'textarea')!;
    expect(ta).toMatchObject({ placeholder: 'Notes' });
    expect(ta.text).toBeUndefined();
    expect(find((n) => n.kind === 'checkbox')).toMatchObject({ checked: true, label: 'Rush' });
    expect(find((n) => n.kind === 'radio')).toMatchObject({ checked: false, label: 'Pickup' });
    expect(byText('Save order', 'button')).toBeDefined();
    expect(byText('Start', 'button')).toMatchObject({ style: { textTransform: 'uppercase' } }); // as written, not as shown; hidden parts left out
    // The words between the fields are separate pieces, each where it sits.
    expect(byText('Customer', 'text')).toBeDefined();
    expect(byText('Rush', 'text')).toBeDefined();
    const json = JSON.stringify(r);
    for (const s of SECRETS) expect(json, s).not.toContain(s);
  });

  it('tables, lists, images, icons; wrappers folded; hidden, clipped and off-screen things left out', () => {
    expect(find((n) => n.kind === 'table')).toMatchObject({ selector: '#t' });
    expect(r.nodes.filter((n) => n.kind === 'row').length).toBeGreaterThanOrEqual(2);
    for (const t of ['Unit', 'Status', '12']) expect(byText(t, 'cell'), t).toBeDefined();
    expect(find((n) => n.kind === 'list')).toBeDefined();
    expect(byText('First', 'item')).toBeDefined();
    expect(find((n) => n.kind === 'image')).toMatchObject({ text: 'Shop logo', rect: { w: 120, h: 60 } });
    expect(find((n) => n.kind === 'icon')).toMatchObject({ text: 'Star' });
    expect(find((n) => n.text === 'Wrapped')).toMatchObject({ kind: 'card' });
    expect(find((n) => /div\.wrap$/.test(n.selector))).toBeUndefined();
    expect(byText('Row A')).toBeDefined();
    for (const t of ['Row C hidden in scroll', 'Gone text', 'Ghost text', 'Faded text', 'Away text', 'Below the fold']) expect(byText(t), t).toBeUndefined();
  });

  it('every selector matches exactly one element, the one measured', async () => {
    // Same page with scripts off (nothing re-runs against the test server).
    const context = await browser.newContext({ viewport: { width: 1280, height: VH }, javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(base + '/');
      const boxes = await page.evaluate((sels: string[]) => sels.map((s) => {
        const all = document.querySelectorAll(s);
        const b = all.length === 1 ? all[0].getBoundingClientRect() : null;
        return { count: all.length, box: b ? { x: b.x, y: b.y, w: b.width, h: b.height } : null };
      }), r.nodes.map((n) => n.selector));
      r.nodes.forEach((n, k) => {
        expect(boxes[k].count, `${n.id} ${n.selector}`).toBe(1);
        // Boxes that are fully on screen are exactly where the element is (text nodes are their words, inside it).
        const b = boxes[k].box!;
        if (n.kind !== 'text' && b.y + b.height <= VH && b.x >= 0 && b.y >= 0 && !n.selector.includes('scroller')) {
          expect(Math.abs(b.x - n.rect.x), `${n.id} x`).toBeLessThanOrEqual(1);
          expect(Math.abs(b.y - n.rect.y), `${n.id} y`).toBeLessThanOrEqual(1);
          expect(Math.abs(b.w - n.rect.w), `${n.id} w`).toBeLessThanOrEqual(1.5);
        } else if (n.kind === 'text') {
          expect(n.rect.x + 1, n.id).toBeGreaterThanOrEqual(Math.floor(b.x));
          expect(n.rect.y + 1, n.id).toBeGreaterThanOrEqual(Math.floor(b.y));
        }
      });
    } finally { await context.close(); }
  });

  it('only read: nothing was sent, no popup opened, dialogs did not block', async () => {
    await new Promise((res) => setTimeout(res, 300));
    expect(seen.writes).toEqual([]);
    expect(seen.wsConnections).toBe(1); // a live connection may listen...
    expect(seen.wsMessages).toEqual([]); // ...but says nothing
    expect(seen.requests.some((q) => q.includes('/popup'))).toBe(false);
    expect(r.notes.join(' ')).toMatch(/Held back 2 requests/);
  });
});

describe('capturePage: whole page, errors, reach', () => {
  it('whole page: everything down to the bottom, screenshot the same size', async () => {
    const r = await capture(base + '/', { fullPage: true });
    expect(r.page.width).toBe(1280);
    expect(r.page.height).toBe(r.docSize.height);
    expect(pngSize(r.screenshot!)).toMatchObject({ w: 1280, h: r.page.height });
    const later = r.nodes.find((n) => n.text === 'Below the fold')!;
    expect(later).toMatchObject({ kind: 'heading', selector: '#later' });
    expect(later.rect.y).toBeGreaterThan(1400);
    expect(r.notes.join(' ')).not.toMatch(/first screen/);
  }, 60_000);
  it('stops at 8000 px and says so', async () => {
    const r = await capture(base + '/huge', { fullPage: true });
    expect(r.page).toEqual({ width: 1280, height: 8000 });
    expect(pngSize(r.screenshot!)).toMatchObject({ h: 8000 });
    expect(r.notes.join(' ')).toMatch(/8000 px/);
    expect(r.nodes.find((n) => n.text === 'End')).toBeUndefined();
    for (const n of r.nodes) expect(n.rect.y + n.rect.h).toBeLessThanOrEqual(8000);
  }, 60_000);
  it('a page that scrolled itself is read from the top', async () => {
    const r = await capture(base + '/jump');
    expect(r.nodes.find((n) => n.text === 'Top')).toMatchObject({ rect: { y: expect.any(Number) } });
    expect(r.nodes.find((n) => n.text === 'Top')!.rect.y).toBeLessThan(100);
    expect(r.notes.join(' ')).toMatch(/put back at the top/);
  }, 60_000);
  it("reads in its own world: the page's scripts can't blind or fool it", async () => {
    const r = await capture(base + '/tamper');
    expect(r.nodes.find((n) => n.kind === 'heading')).toMatchObject({ text: 'Still here', level: 1 });
    expect(r.nodes.find((n) => n.kind === 'button')).toMatchObject({ text: 'Press' });
  }, 60_000);
  it('no screenshot when not asked for', async () => {
    const r = await capture(base + '/tall', { screenshot: false });
    expect(r.screenshot).toBeUndefined();
    expect(r.nodes.length).toBeGreaterThan(0);
  }, 60_000);
  it('error answers, refused connections and slow pages fail with 502/504', async () => {
    await expect(capture(base + '/missing')).rejects.toMatchObject({ status: 502, message: expect.stringContaining('404') });
    const closed = http.createServer();
    await new Promise<void>((res) => closed.listen(0, '127.0.0.1', res));
    const deadPort = (closed.address() as AddressInfo).port;
    await new Promise((res) => closed.close(res));
    await expect(capture(`http://127.0.0.1:${deadPort}/`)).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/refused/) });
    await expect(capture(base + '/slow', { timeoutMs: 1500 })).rejects.toMatchObject({ status: 504 });
  }, 60_000);
  it('"Our sites": a page that ends up elsewhere is refused (403)', async () => {
    await expect(capture(base + '/away', { reach: 'ours', isOurs: async (h) => h === '127.0.0.1' })).rejects.toMatchObject({ status: 403, message: expect.stringContaining('localhost') });
    const r = await capture(base + '/away', { reach: 'world' });
    expect(r.finalUrl).toBe(`http://localhost:${port}/tall`);
    expect(r.notes.join(' ')).toMatch(/went on to/);
  }, 60_000);
});

/* ---------------------------------------------------------------- the route ---------------------------------------- */

describe('POST /api/boards/capture', () => {
  let tmp: string;
  let proj: string;
  let site: string;
  let t: TestCtx;
  let app: FastifyInstance;
  const post = (body: unknown) => app.inject({ method: 'POST', url: '/api/boards/capture', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: body as Record<string, unknown> });
  const vp = { width: 1280, height: 800 };
  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcapture-')));
    proj = path.join(tmp, 'projects', 'demo');
    site = path.join(proj, 'site');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'index.html'), FIXTURE);
    t = makeCtx([path.join(tmp, 'projects')]);
    app = await buildApp(t.ctx, [boardCapturePlugin({
      withPage: (o, fn) => withPage(o, fn),
      isOurs: async (h) => h === '127.0.0.1',
      source: {
        vhosts: [{ port, ssl: false, aliases: [], dirAliases: [], docRoot: site, file: 'test-site.conf' }],
        projects: [{ path: proj, name: 'demo' }],
        isLocal: async (h) => h === '127.0.0.1',
        ourServer: async () => undefined,
      },
    })]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('400 for bad input, before any page is opened', async () => {
    const before = seen.requests.length;
    expect((await post({ project: proj, url: 'how to center a div', viewport: vp })).statusCode).toBe(400);
    expect((await post({ project: proj, url: base + '/', viewport: { width: 100, height: 800 } })).statusCode).toBe(400);
    expect((await post({ project: 'demo', url: base + '/', viewport: vp })).statusCode).toBe(400);
    expect((await post({ project: '/etc', url: base + '/', viewport: vp })).statusCode).toBe(400);
    const action = await post({ project: proj, url: base + '/api/api_auth.php?action=logout', viewport: vp });
    expect(action.statusCode).toBe(400);
    expect(action.json().error).toMatch(/action=logout/);
    expect(seen.requests.length).toBe(before);
  });
  it('403 for CodeWorks itself and, with "Our sites", for other hosts', async () => {
    const cw = await post({ project: proj, url: 'http://127.0.0.1:7600/api/sessions', viewport: vp, reach: 'world' });
    expect(cw.statusCode).toBe(403);
    expect(cw.json().error).toMatch(/CodeWorks itself/);
    const other = await post({ project: proj, url: `http://localhost:${port}/`, viewport: vp });
    expect(other.statusCode).toBe(403);
    expect(other.json().error).toMatch(/Our sites/);
  });
  it('captures a page and names the file that serves it', async () => {
    const res = await post({ project: proj, url: base + '/', viewport: vp });
    expect(res.statusCode).toBe(200);
    const body = res.json() as CaptureResult;
    expect(body.nodes.length).toBeGreaterThan(20);
    expect(body.screenshot!.startsWith('iVBORw0KGgo')).toBe(true);
    expect(body.source).toMatchObject({ file: path.join(site, 'index.html'), project: proj, projectName: 'demo' });
    expect(body.source!.how).toMatch(/test-site\.conf/);
    for (const s of SECRETS) expect(res.body, s).not.toContain(s);
  }, 60_000);
  it('502 with the reason when the page fails to load', async () => {
    const res = await post({ project: proj, url: base + '/missing', viewport: vp });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/404/);
  }, 60_000);
});

describe("captureShownPage (a Browser window's live tab: \"To Design board\")", () => {
  it('reads the page as shown: no reload, no scrolling; what is visible lines up with the window, the whole page starts at the top', async () => {
    await withPage({ width: 1280, height: VH }, async (page) => {
      await page.goto(base + '/tall');
      const sy = await page.evaluate(() => { window.scrollTo(0, 99_999); return window.scrollY; });
      expect(sy).toBeGreaterThan(1000);
      const loads = () => seen.requests.filter((r) => r === 'GET /tall').length;
      const before = loads();
      const vis = await captureShownPage(page, { fullPage: false, screenshot: true });
      const all = await captureShownPage(page, { fullPage: true, screenshot: false });
      expect(loads()).toBe(before); // not loaded again
      expect(page.url()).toBe(base + '/tall'); // not navigated (capturePage ends on about:blank; this must not)
      expect(await page.evaluate(() => window.scrollY)).toBe(sy); // left where the owner had it
      expect(vis.page).toEqual({ width: 1280, height: VH });
      expect(pngSize(vis.screenshot!)).toMatchObject({ png: true, w: 1280, h: VH });
      expect(vis.nodes.find((n) => n.text === 'Top')).toBeUndefined(); // scrolled out of view
      const bottomVis = vis.nodes.find((n) => n.text === 'Bottom')!;
      const bottomAll = all.nodes.find((n) => n.text === 'Bottom')!;
      expect(Math.abs(bottomVis.rect.y - (bottomAll.rect.y - sy))).toBeLessThanOrEqual(1);
      expect(all.nodes.find((n) => n.text === 'Top')!.rect.y).toBeLessThan(100);
      expect(all.page.height).toBeGreaterThan(2500);
      expect(all.screenshot).toBeUndefined();
    });
  }, 60_000);

  it('refuses a window that is not showing a web page', async () => {
    await withPage({ width: 800, height: 600 }, async (page) => {
      await expect(captureShownPage(page, { fullPage: true, screenshot: false })).rejects.toMatchObject({ status: 409 });
    });
  });
});

describe('POST /api/browser/capture', () => {
  it('400 bad window, 409 nothing open, and the capture of what a window shows', async () => {
    const t = makeCtx([]);
    let tabPage: Page | null = null;
    const app = await buildApp(t.ctx, [boardCapturePlugin({
      withPage: (o, fn) => withPage(o, fn),
      isOurs: async () => true,
      withTab: async (key, fn) => (key === 'S1:w1' && tabPage ? fn(tabPage) : null),
      source: { vhosts: [], projects: [], isLocal: async () => true, ourServer: async () => undefined },
    })]);
    const post = (body: unknown) => app.inject({ method: 'POST', url: '/api/browser/capture', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: body as Record<string, unknown> });
    try {
      expect((await post({ session: '../x', win: 'w1' })).statusCode).toBe(400);
      expect((await post({ session: 'S1', win: 'w1' })).statusCode).toBe(409);
      await withPage({ width: 1024, height: 700 }, async (page) => {
        await page.goto(base + '/tall');
        tabPage = page;
        const r = await post({ session: 'S1', win: 'w1', fullPage: false });
        expect(r.statusCode).toBe(200);
        expect(r.json()).toMatchObject({ title: 'Tall', page: { width: 1024, height: 700 } });
        expect(r.json().nodes.some((n: { text?: string }) => n.text === 'Top')).toBe(true);
        expect(page.url()).toBe(base + '/tall');
      });
    } finally { await app.close(); await t.cleanup(); }
  }, 60_000);
});

describe('capturePage never lets a page act while it loads', () => {
  it('its own scripts and images may read, but action-looking GETs (delete, logout) are held back', async () => {
    const r = await capture(base + '/acts');
    expect(r.title).toBe('Acts');
    await new Promise((res) => setTimeout(res, 300));
    expect(seen.requests).toContain('GET /api/list.php?page=2'); // a plain read goes through
    expect(seen.requests.some((x) => x.includes('action=delete'))).toBe(false);
    expect(seen.requests.some((x) => x.includes('/logout'))).toBe(false);
    expect(r.notes.join(' ')).toMatch(/Held back 2 requests/);
  }, 60_000);
});
