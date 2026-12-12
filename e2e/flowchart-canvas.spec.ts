import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import http from 'node:http';
import type net from 'node:net';
import { fileURLToPath } from 'node:url';

// The Flowchart window's canvas in a real Chromium: what jsdom can't do (drag a box, draw an arrow from a box's dot, click on
// the real React Flow) on the real Canvas.tsx with the real Mermaid model behind it, so each gesture is checked in the text
// it writes. The spec bundles e2e/flowchart-canvas.entry.tsx with esbuild (in memory) and serves it on 127.0.0.1; it needs no
// CodeWorks.  Run: npx playwright test -c e2e/flowchart-render.config.ts flowchart-canvas

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = new Map<string, { type: string; body: Buffer | string }>();
let server: http.Server;
let base = '';
let browser: Browser;
let page: Page;
let pageErrors: string[] = [];

const PAGE_HTML = '<!doctype html><html><head><title>Canvas</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/app.css"></head><body style="margin:0">'
  + '<div id="root"></div><script type="module" src="/app.js"></script></body></html>';
const FLOW = 'flowchart LR\n    %% keep this comment\n    A[Start] --> B{Ready?}\n    B -->|yes| C[Done]\n    classDef hot fill:#f96\n';
const LAYOUT = { version: 1, nodes: { A: { x: 60, y: 200 }, B: { x: 360, y: 200 }, C: { x: 660, y: 200 } } };

test.beforeAll(async () => {
  const out = await build({
    entryPoints: { app: path.join(ROOT, 'e2e', 'flowchart-canvas.entry.tsx') }, bundle: true, write: false, format: 'esm', splitting: true,
    outdir: path.join(ROOT, 'test-results', 'flowchart-canvas-bundle'), entryNames: '[name]', chunkNames: 'c-[hash]', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent', absWorkingDir: ROOT,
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
  browser = await chromium.launch({ channel: 'chromium' });
});
test.afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});
test.beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(base);
  await page.waitForFunction(() => 'showDiagram' in window);
});
test.afterEach(async () => {
  expect(pageErrors).toEqual([]);
  await page.close();
});

type S = { text: string; layout: { nodes: Record<string, { x: number; y: number }> }; moves: Array<{ positions: Record<string, { x: number; y: number }>; final: boolean }>; errors: string[] };
const state = () => page.evaluate(() => (window as unknown as { __state: S }).__state);
const show = async (text: string, layout: unknown = LAYOUT, scale = 1) => {
  await page.evaluate(([t, l, z]) => (window as unknown as { showDiagram(t: unknown, l: unknown, z: unknown): void }).showDiagram(t, l, z), [text, layout, scale]);
  await expect(page.getByTestId('fc-canvas')).toBeVisible();
};
const box = async (id: string) => {
  const b = await page.getByTestId(`fc-node-${id}`).boundingBox();
  expect(b, `box ${id}`).not.toBeNull();
  return b!;
};
const dragTo = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
};

test('every box shows, placed where the layout says', async () => {
  await show(FLOW);
  for (const label of ['Start', 'Ready?', 'Done']) await expect(page.getByTestId('fc-canvas').getByText(label, { exact: true }).first()).toBeVisible();
  expect((await box('A')).x).toBeLessThan((await box('B')).x);
  expect((await box('B')).x).toBeLessThan((await box('C')).x);
});

test('dragging a box saves its new place once, on drop, and leaves the text alone', async () => {
  await show(FLOW);
  const b = await box('A');
  const before = (await state()).layout.nodes.A;
  await dragTo({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, { x: b.x + b.width / 2 + 40, y: b.y + b.height / 2 + 120 });
  const s = await state();
  const finals = s.moves.filter((m) => m.final);
  expect(finals).toHaveLength(1);
  expect(Object.keys(finals[0].positions)).toEqual(['A']);
  expect(s.layout.nodes.A.y).toBeGreaterThan(before.y + 50);
  expect(s.text).toBe(FLOW);
});

test("dragging from a box's dot to another box draws a real arrow into the file", async () => {
  await show(FLOW);
  const a = page.getByTestId('fc-node-A');
  await a.hover();
  const dot = await a.locator('.fc-dot').nth(1).boundingBox(); // the right-hand dot
  expect(dot).not.toBeNull();
  const c = await box('C');
  await dragTo({ x: dot!.x + dot!.width / 2, y: dot!.y + dot!.height / 2 }, { x: c.x + c.width / 2, y: c.y + c.height / 2 });
  await expect.poll(async () => (await state()).text).toContain('A --> C');
  const s = await state();
  expect(s.text).toContain('%% keep this comment');
  expect(s.text).toContain('classDef hot fill:#f96');
  expect(s.errors).toEqual([]);
});

test('every dot of a box draws an arrow, also after something was clicked', async () => {
  for (const [i, side] of ['top', 'right', 'bottom', 'left'].entries()) {
    await show('flowchart LR\n    A[One]\n    B[Two]\n', { version: 1, nodes: { A: { x: 300, y: 250 }, B: { x: 760, y: 500 } } });
    await page.getByTestId('fc-node-B').click();
    await page.getByTestId('fc-node-A').click();
    const a = page.getByTestId('fc-node-A');
    await a.hover();
    const dot = await a.locator('.fc-dot').nth(i).boundingBox();
    expect(dot, side).not.toBeNull();
    const b = await box('B');
    await dragTo({ x: dot!.x + dot!.width / 2, y: dot!.y + dot!.height / 2 }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await expect.poll(async () => (await state()).text, side).toContain('A --> B');
  }
});

test('keys stay with the canvas after a label is typed or a box deleted (Ctrl+Z, Delete)', async () => {
  await show(FLOW);
  const inCanvas = () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="fc-canvas"]'));
  await page.getByTestId('fc-node-C').dblclick();
  const input = page.getByTestId('fc-canvas').locator('input, textarea').first();
  await input.fill('Finished');
  await input.press('Enter');
  await expect.poll(inCanvas).toBe(true);
  await page.getByTestId('fc-node-B').click();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await state()).text).not.toContain('Ready?');
  await expect.poll(inCanvas).toBe(true);
});

test('with the window\'s text size up, arrows land and a new box comes where the mouse is', async () => {
  await show(FLOW, LAYOUT, 1.25);
  const a = page.getByTestId('fc-node-A');
  await a.hover();
  const dot = await a.locator('.fc-dot').nth(1).boundingBox();
  const c = await box('C');
  await dragTo({ x: dot!.x + dot!.width / 2, y: dot!.y + dot!.height / 2 }, { x: c.x + c.width / 2, y: c.y + c.height / 2 });
  await expect.poll(async () => (await state()).text).toContain('A --> C');
  const stage = (await page.getByTestId('fc-canvas').boundingBox())!;
  const x = stage.x + 500, y = stage.y + 560;
  await page.mouse.dblclick(x, y);
  await expect.poll(async () => (await state()).moves.filter((m) => m.final).length).toBe(1);
  const id = Object.keys((await state()).moves[0].positions)[0];
  const made = await box(id);
  expect(Math.abs(made.x + made.width / 2 - x)).toBeLessThan(12);
  expect(Math.abs(made.y + made.height / 2 - y)).toBeLessThan(12);
});

test('the Inspector shows only while something is selected, and Direction is always in the toolbar', async () => {
  await show(FLOW);
  await expect(page.getByTestId('fc-inspector')).toHaveCount(0);
  await page.getByTestId('fc-node-A').click();
  await expect(page.getByTestId('fc-inspector')).toBeVisible();
  const c = (await page.getByTestId('fc-canvas').boundingBox())!;
  await page.mouse.click(c.x + 200, c.y + 600);
  await expect(page.getByTestId('fc-inspector')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Direction' }).selectOption('TB');
  await expect.poll(async () => (await state()).text).toContain('flowchart TB');
});

test('in a narrow canvas a double-click still renames, and the Inspector opens clear of the box', async () => {
  await show(FLOW, { version: 1, nodes: { A: { x: 60, y: 200 }, B: { x: 300, y: 200 }, C: { x: 480, y: 200 } } });
  await page.evaluate(() => { (document.getElementById('stage') as HTMLElement).style.width = '620px'; });
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: 'Fit view' }).click();
  await page.waitForTimeout(500);
  await page.getByTestId('fc-node-C').dblclick();
  const input = page.getByLabel('Box label');
  await input.fill('Named');
  await input.press('Enter');
  await expect.poll(async () => (await state()).text).toContain('C[Named]');
  await page.getByTestId('fc-node-C').click();
  await expect(page.getByTestId('fc-inspector')).toBeVisible();
  await page.waitForTimeout(400);
  const c = await box('C'), side = (await page.getByTestId('fc-inspector').boundingBox())!;
  expect(c.x + c.width).toBeLessThan(side.x);
});

test('double-clicking a box and typing changes its label in the file', async () => {
  await show(FLOW);
  await page.getByTestId('fc-node-C').dblclick();
  const input = page.getByTestId('fc-canvas').locator('input, textarea').first();
  await input.fill('All finished');
  await input.press('Enter');
  await expect.poll(async () => (await state()).text).toContain('C[All finished]');
  expect((await state()).text).toContain('A[Start] --> B{Ready?}');
});

test('double-clicking the empty canvas adds a box there', async () => {
  await show(FLOW);
  const c = await page.getByTestId('fc-canvas').boundingBox();
  await page.mouse.dblclick(c!.x + 500, c!.y + 520);
  await expect.poll(async () => (await state()).moves.filter((m) => m.final).length).toBe(1);
  const s = await state();
  const id = Object.keys(s.moves[0].positions)[0];
  expect(s.text).toContain(id);
  await expect(page.getByTestId(`fc-node-${id}`)).toBeVisible();
});

test('selecting a box and pressing Delete takes it and its arrows out of the file, keeping the rest', async () => {
  await show(FLOW);
  await page.getByTestId('fc-node-C').click();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await state()).text).not.toContain('C[Done]');
  const s = await state();
  expect(s.text).not.toContain('--> C');
  expect(s.text).toContain('A[Start] --> B{Ready?}');
  expect(s.text).toContain('%% keep this comment');
});

test('a state diagram always shows its start and end dots, and an arrow from one writes [*] into the file', async () => {
  await show('stateDiagram-v2\n    Idle --> Busy\n', { version: 1, nodes: { '[*]start': { x: 60, y: 60 }, Idle: { x: 300, y: 60 }, Busy: { x: 300, y: 260 }, '[*]end': { x: 60, y: 260 } } });
  const start = page.getByTestId('fc-node-[*]start');
  await expect(start).toBeVisible();
  await expect(page.getByTestId('fc-node-[*]end')).toBeVisible();
  await start.hover();
  const dot = await start.locator('.fc-dot').nth(1).boundingBox();
  const idle = await box('Idle');
  await dragTo({ x: dot!.x + dot!.width / 2, y: dot!.y + dot!.height / 2 }, { x: idle.x + idle.width / 2, y: idle.y + idle.height / 2 });
  await expect.poll(async () => (await state()).text).toContain('[*] --> Idle');
  expect((await state()).errors).toEqual([]);
});

test('Fit view shows every box clear of the toolbar, also after the canvas got shorter (the changes bar appearing)', async () => {
  const TALL = 'flowchart TD\n    A[One] --> B[Two]\n    B --> C[Three]\n    C --> D[Four]\n    D --> E[Five]\n';
  await show(TALL, { version: 1, nodes: { A: { x: 100, y: 0 }, B: { x: 100, y: 160 }, C: { x: 100, y: 320 }, D: { x: 100, y: 480 }, E: { x: 100, y: 640 } } });
  await page.evaluate(() => { (document.getElementById('stage') as HTMLElement).style.height = '520px'; });
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Fit view' }).click();
  await page.waitForTimeout(600);
  const bar = (await page.getByRole('toolbar', { name: 'Diagram tools' }).boundingBox())!;
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  const first = await box('A'), last = await box('E');
  expect(first.y).toBeGreaterThan(bar.y + bar.height);
  expect(last.y + last.height).toBeLessThan(pane.y + pane.height);
});

test('the first box dragged in a diagram with no saved places moves that box alone', async () => {
  await show(FLOW, { version: 1, nodes: {} });
  const a = await box('A'), b = await box('B'), c = await box('C');
  await dragTo({ x: a.x + a.width / 2, y: a.y + a.height / 2 }, { x: a.x + a.width / 2 + 30, y: a.y + a.height / 2 + 160 });
  await expect.poll(async () => (await state()).moves.filter((m) => m.final).length).toBe(1);
  await page.waitForTimeout(200);
  const b2 = await box('B'), c2 = await box('C'), a2 = await box('A');
  expect(a2.y).toBeGreaterThan(a.y + 50);
  expect(Math.abs(b2.x - b.x) + Math.abs(b2.y - b.y)).toBeLessThan(2);
  expect(Math.abs(c2.x - c.x) + Math.abs(c2.y - c.y)).toBeLessThan(2);
});

test('the arrow keys move a selected box, and the move is saved', async () => {
  await show(FLOW);
  await page.getByTestId('fc-node-A').click();
  const y0 = (await state()).layout.nodes.A.y;
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await state()).moves.filter((m) => m.final).length).toBe(1);
  expect((await state()).layout.nodes.A.y).toBeGreaterThan(y0);
});

test('Fit view after an outside change shows every box, new ones and ghosts too, also with the canvas shorter', async () => {
  const BEFORE = 'flowchart TD\n    S([Start]) --> E[Enter]\n    E --> C{OK?}\n    C -->|Yes| H[Home]\n    C -->|No| R[Error]\n    H --> F([Finish])\n';
  const AFTER = 'flowchart TD\n    S([Start]) --> E[Enter]\n    E --> C{OK?}\n    C -->|Yes| H[Home]\n    C -->|No| R[Error]\n    C -->|Forgot| L[Reset link]\n';
  await show(BEFORE, { version: 1, nodes: { S: { x: 180, y: 0 }, E: { x: 130, y: 110 }, C: { x: 130, y: 230 }, H: { x: 0, y: 420 }, R: { x: 240, y: 420 }, F: { x: 40, y: 530 } } });
  await page.getByRole('button', { name: 'Fit view' }).click();
  await page.waitForTimeout(400);
  await page.evaluate((t) => {
    (window as unknown as { outsideChange(t: string, h: unknown): void }).outsideChange(t, { nodes: { L: 'added', R: 'changed' }, edges: {}, removedNodes: [{ id: 'F', label: 'Finish', shape: 'stadium' }], removedEdges: [], linesAdded: 1, linesRemoved: 1 });
    (document.getElementById('stage') as HTMLElement).style.height = '640px';
  }, AFTER);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Fit view' }).click();
  await page.waitForTimeout(600);
  const bar = (await page.getByRole('toolbar', { name: 'Diagram tools' }).boundingBox())!;
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  for (const id of ['S', 'E', 'C', 'H', 'R', 'L']) {
    const b = await box(id);
    expect(b.y, id).toBeGreaterThan(bar.y + bar.height - 1);
    expect(b.y + b.height, id).toBeLessThan(pane.y + pane.height);
  }
});

test('a diagram with no saved places is arranged, and Auto-arrange saves every box once', async () => {
  await show(FLOW, { version: 1, nodes: {} });
  const a = await box('A'), b = await box('B');
  expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBeGreaterThan(50); // not piled up
  await page.getByRole('button', { name: /auto-arrange/i }).click();
  await expect.poll(async () => (await state()).moves.filter((m) => m.final).length).toBe(1);
  const s = await state();
  expect(Object.keys(s.moves[0].positions).sort()).toEqual(['A', 'B', 'C']);
  expect(s.text).toBe(FLOW);
});
