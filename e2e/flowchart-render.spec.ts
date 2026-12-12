import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type net from 'node:net';
import { fileURLToPath } from 'node:url';
import { TEMPLATES } from '../server/src/lib/diagramTemplates';
import { parseDiagram } from '../web/src/win/parts/flowchart/model';

// The Flowchart window's Picture in a real Chromium (web/src/win/parts/flowchart/MermaidPicture.tsx), with the real mermaid.
// The spec bundles e2e/flowchart-render.entry.tsx with esbuild (in memory, nothing written to disk) and serves it itself on
// 127.0.0.1; every other address is refused and counted. It checks: every starter template (and every text in
// web/src/win/parts/flowchart/model/samples.ts, if that file exists) draws an <svg> with its box labels and no error; a broken
// text shows the plain error with its line over the last good picture; hostile text in labels runs nothing.
// Run: npx playwright test -c e2e/flowchart-render.config.ts

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES_FILE = path.join(ROOT, 'web', 'src', 'win', 'parts', 'flowchart', 'model', 'samples.ts');

type Files = Map<string, { type: string; body: string }>;
const files: Files = new Map();
let server: http.Server;
let base = '';
let browser: Browser;
let page: Page;
let blocked: string[] = [];
let dialogs: string[] = [];
let pageErrors: string[] = [];

const PAGE_HTML = '<!doctype html><html><head><title>Picture</title><link rel="icon" href="data:,"></head><body style="margin:0;background:#1c1c1c">'
  + '<div id="root"></div><script type="module" src="/app.js"></script></body></html>';

/** A few more kinds of text: a subgraph with classDef/style, and a flowchart with a markdown label. */
const EXTRA = [
  ['flowchart with subgraph, classDef and style', [
    'flowchart LR', '  subgraph Frontend [The website]', '    A[Browser] --> B[Router]', '  end', '  subgraph Backend', '    C[API server] --> D[(Database)]', '  end',
    '  B --> C', '  classDef hot fill:#f96,stroke:#333', '  class C hot', '  style A fill:#bbf', '  linkStyle 0 stroke:red',
  ].join('\n')],
  ['flowchart with a long label', 'flowchart TD\n  A["Pay (card) or cash"] --> B{{Done?}}\n  B --> C((End))'],
] as const;

/** The box labels a text should draw, by a small reading of each kind (enough to catch a box that went missing). */
function expectedLabels(text: string): string[] {
  const out: string[] = [];
  const body = text.split('\n').filter((l) => !l.trim().startsWith('%%')).join('\n');
  const first = /^\s*([A-Za-z-]+)/m.exec(body)?.[1] ?? '';
  if (first === 'graph' || first === 'flowchart') {
    const re = /\b[A-Za-z_]\w*\s*(?:\[\[|\[\(|\(\(\(|\(\(|\(\[|\[|\(|\{\{|\{|>)\s*"?([^\])}"|]+)/g;
    for (const m of body.matchAll(re)) out.push(m[1].trim().replace(/^[/\\]|[/\\]$/g, ''));
    for (const m of body.matchAll(/\|([^|]+)\|/g)) out.push(m[1].trim().replace(/^"(.*)"$/, '$1'));
  } else if (first === 'erDiagram') {
    for (const m of body.matchAll(/^\s*([A-Za-z_]\w*)\s*\{/gm)) out.push(m[1]);
  } else if (first === 'sequenceDiagram') {
    for (const m of body.matchAll(/^\s*(?:participant|actor)\s+(\w+)(?:\s+as\s+(.+))?$/gm)) out.push((m[2] ?? m[1]).trim());
    for (const m of body.matchAll(/(?:->>|-->>|->|-->)[+-]?\s*\w+\s*:\s*(.+)$/gm)) out.push(m[1].trim());
  } else if (first.startsWith('stateDiagram')) {
    for (const m of body.matchAll(/^\s*([A-Za-z_]\w*)\s*(?:-->|:)/gm)) out.push(m[1]);
    for (const m of body.matchAll(/-->\s*([A-Za-z_]\w*)/g)) out.push(m[1]);
  }
  return [...new Set(out)].filter(Boolean);
}

const norm = (s: string) => s.replace(/\s+/g, ' ').toLowerCase();

test.beforeAll(async () => {
  test.setTimeout(240_000);
  // The real Picture with the real mermaid, bundled with code splitting (mermaid loads each diagram type on demand).
  const out = await build({
    entryPoints: { app: path.join(ROOT, 'e2e', 'flowchart-render.entry.tsx') }, bundle: true, write: false, format: 'esm', splitting: true,
    outdir: path.join(ROOT, 'test-results', 'flowchart-render-bundle'), entryNames: '[name]', chunkNames: 'c-[hash]', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent', absWorkingDir: ROOT, loader: { '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
    plugins: [{
      name: 'raw', setup(b) {
        b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.join(ROOT, 'node_modules', a.path.replace(/\?raw$/, '')), namespace: 'raw' }));
        b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }));
      },
    }],
  });
  for (const f of out.outputFiles) files.set('/' + path.basename(f.path), { type: f.path.endsWith('.css') ? 'text/css' : 'text/javascript', body: f.text });
  server = http.createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE_HTML); return; }
    const f = files.get(url);
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': f.type }); res.end(f.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chromium', args: ['--disable-background-networking', '--disable-component-update', '--no-pings'] });
});

test.afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});

test.beforeEach(async () => {
  page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
  blocked = []; dialogs = []; pageErrors = [];
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(base) || u.startsWith('data:')) return route.continue();
    blocked.push(u);
    return route.abort();
  });
  page.on('dialog', (d) => { dialogs.push(`${d.type()}: ${d.message()}`); void d.dismiss(); });
  page.on('pageerror', (e) => { pageErrors.push(e.message); });
  await page.goto(`${base}/`);
  await page.waitForFunction(() => typeof (window as unknown as { renderPicture?: unknown }).renderPicture === 'function');
});
test.afterEach(async () => { await page.context().close(); });

/** Show a text in the Picture and wait until it has either a drawing or an error. */
async function show(text: string, theme: 'dark' | 'light' = 'dark', fresh = true): Promise<'svg' | 'error'> {
  await page.evaluate(([t, th, f]) => (window as unknown as { renderPicture: (a: string, b: string, c: boolean) => void }).renderPicture(t as string, th as string, f as boolean), [text, theme, fresh] as const);
  const handle = await page.waitForFunction((want) => {
    if (document.querySelector('[data-testid="picture-error"]')) return 'error';
    return (window as unknown as { __drawn?: number }).__drawn === want ? 'svg' : false;
  }, (await page.evaluate(() => (window as unknown as { __drawn?: number }).__drawn ?? 0)) + 1, { timeout: 30_000 }).catch(() => null);
  return ((await handle?.jsonValue()) ?? 'none') as 'svg' | 'error';
}
/** The sealed frame: nothing of the drawing is in the page itself. */
const sealed = () => { const f = page.frames().find((x) => x !== page.mainFrame()); if (!f) throw new Error('no picture frame'); return f; };
/** Type a new text into the same Picture (it keeps showing the old drawing until the new one is ready). */
const typeText = (text: string) => page.evaluate((t) => (window as unknown as { renderPicture: (a: string, b: string, c: boolean) => void }).renderPicture(t, 'dark', false), text);
const svgText = () => sealed().evaluate(() => document.querySelector('[data-testid="picture-svg"] svg')?.textContent ?? '');

async function expectDrawn(name: string, text: string, labels = expectedLabels(text)) {
  const got = await show(text);
  const err = await page.evaluate(() => document.querySelector('[data-testid="picture-error"]')?.textContent ?? '');
  expect(got, `${name}: ${err}`).toBe('svg');
  expect(err, name).toBe('');
  const have = norm(await svgText());
  for (const label of labels) expect(have, `${name}: label "${label}" missing from the drawing`).toContain(norm(label));
  // Mermaid's leftovers are swept from the page.
  expect(await sealed().evaluate(() => document.querySelectorAll('body > [id^="dcwfc-"], body > [id^="cwfc-"]').length), `${name}: leftovers in body`).toBe(0);
  expect(blocked, name).toEqual([]);
  expect(pageErrors, name).toEqual([]);
}

test.describe('every starter template draws', () => {
  for (const t of TEMPLATES) {
    test(`template: ${t.name} (${t.id})`, async () => {
      if (t.id === 'blank') {
        // Nothing to draw yet: mermaid may draw an empty page or refuse; either way no crash and nothing left in body.
        await show(t.text);
        expect(pageErrors).toEqual([]);
        return;
      }
      expect(expectedLabels(t.text).length, 'the check found no labels to look for').toBeGreaterThan(2);
      await expectDrawn(t.name, t.text);
    });
  }
});

test.describe('more kinds of text draw', () => {
  for (const [name, text] of EXTRA) test(name, async () => { await expectDrawn(name, text); });

  test('the model samples (if samples.ts exists)', async () => {
    test.skip(!fs.existsSync(SAMPLES_FILE), 'web/src/win/parts/flowchart/model/samples.ts does not exist yet');
    const specifier: string = SAMPLES_FILE;
    const mod = (await import(specifier)) as Record<string, unknown>;
    const texts: Array<[string, string]> = [];
    const take = (k: string, v: unknown) => {
      if (typeof v === 'string') texts.push([k, v]);
      else if (Array.isArray(v)) v.forEach((x, i) => take(`${k}[${i}]`, x));
      else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.text === 'string') texts.push([typeof o.name === 'string' ? o.name : k, o.text]);
        else for (const [kk, vv] of Object.entries(o)) take(`${k}.${kk}`, vv);
      }
    };
    for (const [k, v] of Object.entries(mod)) take(k, v);
    const diagrams = texts.filter(([, t]) => /^\s*(%%.*\n\s*)*(graph|flowchart|erDiagram|sequenceDiagram|stateDiagram)/m.test(t));
    expect(diagrams.length, 'samples.ts exports no diagram texts').toBeGreaterThan(0);
    // Samples meant to be refused by the editor (not understood) may still draw; one that mermaid can't draw is reported by name.
    for (const [name, text] of diagrams) {
      // What each box says, as the model read it: the same words as the picture, or the canvas and the picture disagree.
      const d = parseDiagram(text);
      const said = d.nodes.filter((n) => !n.description && !['start', 'end', 'choice', 'fork', 'join'].includes(n.shape)).map((n) => n.label);
      await expectDrawn(`sample ${name}`, text, d.editable ? said : []);
    }
  });
});

test('a light theme draws too, and the two themes differ', async () => {
  const text = TEMPLATES.find((t) => t.id === 'flowchart')!.text;
  expect(await show(text, 'dark')).toBe('svg');
  const dark = await sealed().evaluate(() => document.querySelector('[data-testid="picture-svg"] svg')?.outerHTML ?? '');
  expect(await show(text, 'light')).toBe('svg');
  const light = await sealed().evaluate(() => document.querySelector('[data-testid="picture-svg"] svg')?.outerHTML ?? '');
  expect(light).not.toBe(dark);
});

test('a broken text shows the error in plain words, with its line, over the last good picture', async () => {
  expect(await show('flowchart TD\n  A[Start] --> B[Finish]')).toBe('svg');
  await typeText('flowchart TD\n  A[Start] --> B[Finish]\n  C[oops --> D');
  await page.getByTestId('picture-error').waitFor();
  const box = await page.getByTestId('picture-error').textContent();
  expect(box).toContain("The picture can't be drawn:");
  expect(box).toMatch(/Line \d+/);
  // The last good picture is still there, faded.
  expect(await svgText()).toContain('Start');
  expect(await page.getByTestId('picture-frame').evaluate((f) => (f as HTMLElement).style.opacity)).toBe('0.3');
  expect(await page.evaluate(() => (window as unknown as { __error: { line?: number } | null }).__error?.line)).toBeGreaterThan(0);
  expect(await sealed().evaluate(() => document.querySelectorAll('body > [id^="dcwfc-"], body > [id^="cwfc-"]').length)).toBe(0);
  // Mending the text brings the picture back and clears the message.
  await typeText('flowchart TD\n  A[Start] --> B[Finish]\n  B --> C[Again]');
  await expect(page.getByTestId('picture-error')).toHaveCount(0);
  await expect.poll(svgText).toContain('Again');
  // Text that is not a diagram at all fails with a message, not a crash.
  expect(await show('this is not a diagram', 'dark', true)).toBe('error');
  expect(await page.getByTestId('picture-error').textContent()).toContain("The picture can't be drawn:");
  expect(pageErrors).toEqual([]);
});

test('Fit scales the picture to the pane, 100% shows its own size', async () => {
  expect(await show(TEMPLATES.find((t) => t.id === 'screen-flow')!.text)).toBe('svg');
  const style = () => sealed().evaluate(() => { const s = document.querySelector('[data-testid="picture-svg"] svg') as SVGElement; return { max: s.style.maxWidth, w: s.style.width, h: s.style.height }; });
  expect(await style()).toMatchObject({ max: '100%', h: 'auto' });
  await page.getByTestId('picture-100').click();
  const s = await style();
  expect(s.max).toBe('none');
  expect(s.w).toMatch(/^\d+(\.\d+)?px$/);
  await page.getByTestId('picture-fit').click();
  expect((await style()).max).toBe('100%');
});

test('a box is never a link: a click on it stays in CodeWorks', async () => {
  for (const text of ['flowchart TD\n  A[Go] --> B[ok]\n  click A href "https://evil.test/phish" "tip" _top', 'sequenceDiagram\n  participant A\n  link A: Dashboard @ https://evil.test/phish\n  A->>A: hi']) {
    await show(text);
    expect(await sealed().evaluate(() => document.querySelectorAll('[data-testid="picture-svg"] a').length)).toBe(0);
    await page.getByTestId('picture-frame').click({ position: { x: 60, y: 40 } });
    await page.waitForTimeout(200);
    expect(page.url().startsWith(base)).toBe(true);
    expect(blocked).toEqual([]);
  }
});

test('the seal itself: the frame has no origin of its own, and a request made in it goes nowhere', async () => {
  expect(await show('flowchart TD\n  A[Go] --> B[ok]')).toBe('svg');
  const f = page.getByTestId('picture-frame');
  expect(await f.getAttribute('sandbox')).toBe('allow-scripts');
  expect(await sealed().evaluate(() => window.origin)).toBe('null');
  expect(await sealed().evaluate(async () => {
    const tries = [
      fetch('https://evil.test/fetched').then(() => 'fetched', () => 'refused'),
      new Promise<string>((done) => { const i = new Image(); i.onload = () => done('fetched'); i.onerror = () => done('refused'); i.src = 'https://evil.test/image.png'; }),
      new Promise<string>((done) => { const c = document.createElement('style'); c.textContent = '@font-face{font-family:x;src:url(https://evil.test/f.woff2)}body{font-family:x;background:url(https://evil.test/css.png)}'; document.head.append(c); document.body.append('x'); setTimeout(() => done('refused'), 300); }),
    ];
    return Promise.all(tries);
  })).toEqual(['refused', 'refused', 'refused']);
  expect(blocked).toEqual([]);
  await page.waitForTimeout(100);
  expect(await sealed().evaluate(() => { const d = document.createElement('div'); d.innerHTML = '<img src=x onerror="window.__pwned=1">'; document.body.append(d); return new Promise((r) => setTimeout(() => r((window as unknown as { __pwned?: unknown }).__pwned), 200)); }), 'an inline handler must not run').toBeUndefined();
});

test.describe('hostile text runs nothing', () => {
  const PAYLOADS: Array<[string, string]> = [
    ['img onerror in a label', 'flowchart TD\n  A["<img src=x onerror=alert(1)>"] --> B[ok]'],
    ['img onerror that sets a flag', 'flowchart TD\n  A["<img src=x onerror=window.__pwned=1>"] --> B[ok]'],
    ['click call', 'flowchart TD\n  A[Go] --> B[ok]\n  click A call alert(1)'],
    ['click href javascript:', 'flowchart TD\n  A[Go] --> B[ok]\n  click A href "javascript:window.__pwned=1" "tip"'],
    ['link in a label', 'flowchart TD\n  A["<a href=\'javascript:window.__pwned=1\'>click me</a>"] --> B[ok]'],
    ['script in a label', 'flowchart TD\n  A["<script>window.__pwned=1</script>"] --> B[ok]'],
    ['svg onload in a label', 'flowchart TD\n  A["<svg onload=window.__pwned=1>"] --> B[ok]'],
    ['iframe in a label', 'flowchart TD\n  A["<iframe src=javascript:window.__pwned=1></iframe>"] --> B[ok]'],
    ['external image in a label', 'flowchart TD\n  A["<img src=https://evil.test/track.png>"] --> B[ok]'],
    ['external url in classDef', 'flowchart TD\n  A[Go] --> B[ok]\n  classDef bad fill:url(https://evil.test/x.svg#a)\n  class A bad'],
    ['icon box with an outside image', 'flowchart TD\n  A@{ img: "https://evil.test/x.png", label: "hi", pos: "b", w: 60, h: 60, constraint: "on" }\n  A --> B[ok]'],
    ['themeCSS in a directive fetches nothing', '%%{init: {"themeCSS": ".node rect{background:url(https://evil.test/theme-bg.png)} .label{background-image:url(https://evil.test/l.png)}"}}%%\nflowchart TD\n  A[Go] --> B[ok]'],
    ['themeCSS in front matter fetches nothing', '---\nconfig:\n  themeCSS: ".node rect{background:url(https://evil.test/fm.png)}"\n---\nflowchart TD\n  A[Go] --> B[ok]'],
    ['fontFamily and themeVariables in a directive', '%%{init: {"fontFamily": "x;background:url(https://evil.test/font.png)", "themeVariables": {"primaryColor": "url(https://evil.test/tv.png)"}}}%%\nflowchart TD\n  A[Go] --> B[ok]'],
    ['style on a tag in a label', "flowchart TD\n  A[\"<div style='background:url(https://evil.test/div.png);width:9px;height:9px'>x</div>\"] --> B[ok]"],
    ['background on a table in a label', 'flowchart TD\n  A["<table background=https://evil.test/table.png><tr><td>x</td></tr></table>"] --> B[ok]'],
    ['classDef url in a state diagram', 'stateDiagram-v2\n  classDef a background:url(https://evil.test/state.png)\n  [*] --> S\n  class S a'],
    ['escaped url in classDef', 'flowchart TD\n  A[Go] --> B[ok]\n  classDef bad background:ur\\6c(https://evil.test/esc.png)\n  class A bad'],
    ['entity url in classDef', 'flowchart TD\n  A[Go] --> B[ok]\n  classDef bad background:url#40;https://evil.test/ent.png#41;\n  class A bad'],
    ['entities that spell a tag', 'flowchart TD\n  A["#lt;img src=https://evil.test/lt.png#gt;"] --> B[ok]'],
    ['image-set in a style line', 'flowchart TD\n  A[Go] --> B[ok]\n  style A background:image-set("https://evil.test/set.png" 1x)'],
    ['style line joined with a semicolon', 'flowchart TD\n  A[Go] --> B[ok];style B fill:url(https://evil.test/joined.png)'],
    ['numeric entity spellings of url(', 'flowchart TD\n  A["<span style=\'background:url&#040;https://evil.test/d.png&#041;\'>x</span>"] --> B["<span style=\'background:url&#x028;https://evil.test/h.png&#x029;\'>y</span>"]'],
    ['mermaid entity spellings of url(', 'flowchart TD\n  A[Go] --> B[ok]\n  style A background:url#40;https://evil.test/m.png#41;'],
    ['an image address in a label', 'flowchart TD\n  A["<img src=\'https://evil.test/label.png\'>"] --> B["![x](https://evil.test/md.png)"]'],
    ['init directive', '%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\n  A[Go] --> B[ok]\n  click A call alert(1)'],
    ['sequence note', 'sequenceDiagram\n  A->>B: <img src=x onerror=alert(1)>\n  Note over A: <script>window.__pwned=1</script>'],
  ];
  for (const [name, text] of PAYLOADS) {
    test(name, async () => {
      await show(text);
      // Poke everything that can be poked: links, boxes, the whole picture.
      await sealed().evaluate(() => {
        for (const el of Array.from(document.querySelectorAll('[data-testid="picture-svg"] *'))) {
          try { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); } catch { /* ignore */ }
        }
      });
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned), 'a payload ran in the page').toBeUndefined();
      expect(await sealed().evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned), 'a payload ran in the frame').toBeUndefined();
      expect(dialogs, 'a dialog opened').toEqual([]);
      expect(blocked, 'something was fetched from elsewhere').toEqual([]);
      expect(pageErrors, 'an error in the page').toEqual([]);
      expect(await page.locator('svg').count(), 'the drawing stays out of CodeWorks\' own page').toBe(0);
    });
  }
});

