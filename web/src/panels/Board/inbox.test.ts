import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { createElement } from 'react';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';

// Excalidraw, the Mermaid converter and Mermaid only run in a browser; these stand-ins convert skeletons the simple way,
// so the tests cover this module's logic. (The real converter was exercised separately in headless Chromium.)
const h = vi.hoisted(() => {
  let n = 0;
  const id = () => `gen${++n}`;
  type Sk = Record<string, unknown>;
  const convert = (sks: Sk[], opts?: { regenerateIds?: boolean }) => {
    const out: Array<Record<string, unknown>> = [];
    const map = new Map<string, string>();
    for (const sk of sks) {
      const linear = sk.type === 'arrow' || sk.type === 'line';
      const w = (sk.width as number | undefined) ?? 100, hgt = (sk.height as number | undefined) ?? (linear ? 0 : 100);
      const elId = opts?.regenerateIds === false && sk.id ? (sk.id as string) : id();
      if (sk.id) map.set(sk.id as string, elId);
      const e: Record<string, unknown> = {
        id: elId, type: sk.type, x: sk.x ?? 0, y: sk.y ?? 0, width: w, height: hgt, angle: 0, isDeleted: false, version: 1, versionNonce: 1,
        index: null, frameId: null, containerId: null, groupIds: sk.groupIds ?? [], boundElements: null, customData: sk.customData,
        name: sk.name ?? null, text: sk.text, originalText: sk.text, fontSize: sk.fontSize ?? 20,
        strokeColor: sk.strokeColor ?? '#1e1e1e', backgroundColor: sk.backgroundColor ?? 'transparent', fillStyle: sk.fillStyle ?? 'solid',
        ...(linear ? { points: sk.points ?? [[0, 0], [w, hgt]], startBinding: null, endBinding: null } : {}),
      };
      out.push(e);
      const label = sk.label as { text?: string } | undefined;
      if (label?.text) {
        const t = { id: id(), type: 'text', containerId: elId, text: label.text, originalText: label.text, x: (e.x as number) + 5, y: (e.y as number) + 5, width: label.text.length * 8, height: 20, angle: 0, isDeleted: false, version: 1, index: null, frameId: null, boundElements: null, groupIds: [] };
        e.boundElements = [{ type: 'text', id: t.id }];
        out.push(t);
      }
    }
    for (const sk of sks) {
      if (sk.type !== 'frame') continue;
      const frame = out.find((e) => e.id === map.get(sk.id as string))!;
      for (const c of (sk.children as string[]) ?? []) {
        const child = out.find((e) => e.id === map.get(c));
        if (!child) throw new Error(`Element with ${c} wasn't mapped correctly`);
        child.frameId = frame.id;
        for (const t of out) if (t.containerId === child.id) t.frameId = frame.id;
      }
    }
    return out;
  };
  return { convert, parse: vi.fn(), render: vi.fn(), exported: [] as Array<{ elements: unknown[] }> };
});
vi.mock('@excalidraw/excalidraw', () => ({
  convertToExcalidrawElements: (sk: Array<Record<string, unknown>>, o?: { regenerateIds?: boolean }) => h.convert(sk, o),
  restoreElements: (els: Array<Record<string, unknown>>) => els.map((e) => ({ angle: 0, isDeleted: false, version: 1, versionNonce: 1, index: null, frameId: null, groupIds: [], boundElements: null, ...e })),
  CaptureUpdateAction: { IMMEDIATELY: 'IMMEDIATELY', NEVER: 'NEVER', EVENTUALLY: 'EVENTUALLY' },
  exportToBlob: async (o: { elements: unknown[]; getDimensions?: (w: number, h: number) => unknown }) => { h.exported.push(o); return new Blob(['png'], { type: 'image/png' }); },
}));
vi.mock('@excalidraw/mermaid-to-excalidraw', () => ({ parseMermaidToExcalidraw: (...a: unknown[]) => h.parse(...a) }));
vi.mock('mermaid', () => ({ default: { render: (...a: unknown[]) => h.render(...a) } }));

import {
  INBOX_FORMAT_HELP, inboxFormatHelp, buildDrawPrompt, buildDrawWhatExistsPrompt, buildBuildThisPrompt, buildNotesPrompt,
  boxOf, unionBox, boxDistance, placementOffset, findFreeSpot, outlinePoint, routeEnds, prepareSkeletons, bindArrows, withIndices,
  collectOpenNotes, countOpenNotes, applyNoteUpdates, clearForReplace, noteSkeleton, notePosition, viewportCenter, wrapText,
  selectedIdsOf, exportSetFor, summarizeSelection, exportDimensions, mermaidKind, describeInboxResult, unprefixSvgIds, topLevelOf,
  applyInboxItem, pullInbox, fetchInbox, InboxAbort, NOTE_STYLE, type InboxSummary, type OpenNote,
} from './inbox';
import { afterArrival, type Waiting } from './ClaudeTools';

type El = ExcalidrawElement;
const el = (o: Record<string, unknown>): El => ({
  angle: 0, isDeleted: false, version: 1, versionNonce: 1, index: null, frameId: null, groupIds: [], boundElements: null,
  x: 0, y: 0, width: 100, height: 50, ...o,
}) as unknown as El;
const rect = (id: string, x: number, y: number, w = 100, hh = 50, extra: Record<string, unknown> = {}) => el({ id, type: 'rectangle', x, y, width: w, height: hh, ...extra });
const label = (id: string, containerId: string, text: string, extra: Record<string, unknown> = {}) => el({ id, type: 'text', containerId, text, originalText: text, width: 40, height: 20, ...extra });
const note = (id: string, x: number, y: number, text: string, status = 'open') => [
  rect(id, x, y, 260, 110, { customData: { cwNote: true, status }, boundElements: [{ type: 'text', id: `${id}-t` }] }),
  label(`${id}-t`, id, text, { x: x + 5, y: y + 5 }),
];
const L = (e: El) => e as unknown as Record<string, unknown> & { points: number[][]; startBinding: { elementId: string; focus: number; gap: number } | null; endBinding: { elementId: string } | null; boundElements: Array<{ id: string; type: string }> | null; customData: Record<string, unknown>; text: string; originalText: string; containerId: string | null };

/** A stand-in for the Excalidraw API: a scene array, plus a record of the calls made. */
function fakeApi(initial: El[], state: Record<string, unknown> = {}) {
  let scene = initial.slice();
  const calls: Array<[string, unknown]> = [];
  const listeners = new Set<() => void>();
  const appState = { isLoading: false, selectedElementIds: {}, scrollX: 0, scrollY: 0, width: 1000, height: 800, zoom: { value: 1 }, ...state };
  const api = {
    calls,
    get scene() { return scene; },
    getSceneElementsIncludingDeleted: () => scene,
    getSceneElements: () => scene.filter((e) => !e.isDeleted),
    getAppState: () => appState,
    getFiles: () => ({}),
    updateScene: (d: { elements?: El[] }) => { calls.push(['updateScene', d]); if (d.elements) scene = d.elements; listeners.forEach((l) => l()); },
    addFiles: (f: unknown) => calls.push(['addFiles', f]),
    scrollToContent: (t: unknown, o: unknown) => calls.push(['scrollToContent', [t, o]]),
    onChange: (cb: () => void) => { listeners.add(cb); return () => listeners.delete(cb); },
  };
  return api;
}
const asApi = (a: ReturnType<typeof fakeApi>) => a as unknown as ExcalidrawImperativeAPI;
const updates = (a: ReturnType<typeof fakeApi>) => a.calls.filter((c) => c[0] === 'updateScene').map((c) => c[1] as { elements: El[]; appState?: { selectedElementIds: Record<string, true> }; captureUpdate: string });
const indicesIncrease = (els: El[]) => els.every((e, i) => i === 0 || String(els[i - 1].index) < String(e.index));

/* ----------------------------------------------------------- help + prompts */

describe('format help and prompts', () => {
  const P = '/srv/www/demo', N = 'Main Board';

  it('the help names the inbox, the error note and every option, and its examples are valid JSON', () => {
    const help = inboxFormatHelp(P, N);
    expect(help).toContain(`${P}/docs/design/${N}.add.json`);
    expect(help).toContain(`${N}.add.error.txt`);
    for (const word of ['"mermaid"', '"elements"', '"replace"', '"frame"', '"position"', '"note"', 'children', '"start"', 'Never edit the .excalidraw']) expect(help).toContain(word);
    const lines = help.split('\n');
    const mermaidLine = lines.find((l) => l.startsWith('{"mermaid"'))!;
    expect(JSON.parse(mermaidLine).mermaid).toMatch(/^flowchart LR\n {2}ui\[Web app\]/);
    const start = lines.findIndex((l) => l.startsWith('{"elements"'));
    const end = lines.findIndex((l, i) => i > start && l.startsWith(']'));
    const example = JSON.parse(lines.slice(start, end + 1).join('\n'));
    expect(example.elements).toHaveLength(6);
    expect(INBOX_FORMAT_HELP).toContain('<project>/docs/design/<board>.add.json');
  });

  it('buildDrawPrompt carries the request, the board path, the selection and the format help', () => {
    const p = buildDrawPrompt({ request: '  a login screen  ', project: P, name: N, selectionSummary: '- rectangle id "a": "Checkout"' });
    expect(p).toContain('Please draw this on the CodeWorks design board "Main Board"');
    expect(p).toContain(`${P}/docs/design/${N}.excalidraw`);
    expect(p).toContain(': a login screen\n');
    expect(p).toContain('- rectangle id "a": "Checkout"');
    expect(p).toContain(inboxFormatHelp(P, N));
    expect(buildDrawPrompt({ request: 'x', project: P, name: N })).not.toContain('selected');
  });

  it('buildDrawWhatExistsPrompt asks for real structure, one frame per part, one file at a time', () => {
    const p = buildDrawWhatExistsPrompt({ project: P, name: N });
    for (const part of ['"Pages & routes"', '"Data model"', '"Services"', '"frame": "<title>"', "Read the code; don't guess", inboxFormatHelp(P, N)]) expect(p).toContain(part);
  });

  it('buildBuildThisPrompt points at the image and the board file, quotes paths with spaces', () => {
    const p = buildBuildThisPrompt({ project: P, name: N, imagePath: '/x/.codeworks/uploads/design-Main_Board.png', scope: 'selection', selectionSummary: '- frame id "f": "Login"' });
    expect(p).toMatch(/^Implement what this design shows in the project: \/x\/\.codeworks\/uploads\/design-Main_Board\.png\n/);
    expect(p).toContain('the selected part of the design board "Main Board"');
    expect(p).toContain(`docs/design/${N}.excalidraw in ${P}`);
    expect(p).toContain('Ask me before big changes');
    expect(p).toContain('- frame id "f": "Login"');
    expect(buildBuildThisPrompt({ project: P, name: N, imagePath: '/a b/c.png', scope: 'board' })).toContain('"/a b/c.png"');
  });

  it('buildNotesPrompt lists each note with its context and shows how to mark it done', () => {
    const notes: OpenNote[] = [
      { id: 'n1', text: 'Make the header sticky', frame: 'Home', nearby: [{ id: 'h', kind: 'rectangle', text: 'Header' }] },
      { id: 'n2', text: 'Add a footer', nearby: [], lastReply: 'Which pages?' },
    ];
    const p = buildNotesPrompt({ project: P, name: N, notes });
    expect(p).toContain('the owner left 2 notes');
    expect(p).toContain('Note 1 (id "n1"): Make the header sticky');
    expect(p).toContain('In frame: "Home"');
    expect(p).toContain('Near it: rectangle "Header"');
    expect(p).toContain('Your last reply: Which pages?');
    expect(p).toContain(`${P}/docs/design/${N}.add.json`);
    const example = p.split('\n').find((l) => l.startsWith('{"notes"'))!;
    expect(JSON.parse(example)).toEqual({ notes: [{ id: 'n1', status: 'done', reply: expect.any(String) }] });
    expect(p).toContain('customData.cwNote is true');
    expect(p).toContain('containerId');
    expect(buildNotesPrompt({ project: P, name: N, notes: [notes[0]] })).toContain('the owner left a note');
  });
});

/* ------------------------------------------------------------------ geometry */

describe('geometry', () => {
  it('boxOf handles shapes, rotation, lines and deleted elements', () => {
    expect(boxOf(rect('a', 10, 20, 100, 50))).toEqual({ x1: 10, y1: 20, x2: 110, y2: 70 });
    const r = boxOf(rect('a', 0, 0, 100, 50, { angle: Math.PI / 2 }))!;
    expect(r.x2 - r.x1).toBeCloseTo(50);
    expect(r.y2 - r.y1).toBeCloseTo(100);
    expect(boxOf(el({ id: 'l', type: 'arrow', x: 100, y: 100, points: [[0, 0], [-40, 30], [20, -10]] }))).toEqual({ x1: 60, y1: 90, x2: 120, y2: 130 });
    expect(boxOf(rect('d', 0, 0, 10, 10, { isDeleted: true }))).toBeNull();
    expect(unionBox([{ x1: 0, y1: 0, x2: 1, y2: 1 }, null, { x1: -5, y1: 2, x2: 0, y2: 9 }])).toEqual({ x1: -5, y1: 0, x2: 1, y2: 9 });
    expect(unionBox([])).toBeNull();
    expect(boxDistance({ x1: 0, y1: 0, x2: 10, y2: 10 }, { x1: 13, y1: 14, x2: 20, y2: 20 })).toBe(5);
    expect(boxDistance({ x1: 0, y1: 0, x2: 10, y2: 10 }, { x1: 5, y1: 5, x2: 20, y2: 20 })).toBe(0);
  });

  it('placementOffset: right of everything (top-aligned), below, keep, empty board', () => {
    const existing = { x1: 0, y1: 100, x2: 500, y2: 400 }, added = { x1: 10, y1: 10, x2: 110, y2: 60 };
    expect(placementOffset(existing, added, 'right', 100)).toEqual({ dx: 590, dy: 90 });
    expect(placementOffset(existing, added, 'below', 100)).toEqual({ dx: -10, dy: 490 });
    expect(placementOffset(existing, added, 'keep')).toEqual({ dx: 0, dy: 0 });
    expect(placementOffset(null, added)).toEqual({ dx: 0, dy: 0 });
  });

  it('findFreeSpot: next to the anchor, sliding past obstacles, never overlapping', () => {
    const anchor = { x1: 0, y1: 0, x2: 100, y2: 50 }, added = { x1: 0, y1: 0, x2: 200, y2: 100 };
    expect(findFreeSpot([anchor], anchor, added, 80)).toEqual({ dx: 180, dy: 0 });
    const blocker = { x1: 150, y1: -20, x2: 400, y2: 120 };
    const off = findFreeSpot([anchor, blocker], anchor, added, 80);
    const moved = { x1: added.x1 + off.dx, y1: added.y1 + off.dy, x2: added.x2 + off.dx, y2: added.y2 + off.dy };
    expect(moved.x1).toBe(180);
    expect(moved.y1).toBeGreaterThanOrEqual(blocker.y2 + 40);
    for (const o of [anchor, blocker]) expect(boxDistance(o, moved)).toBeGreaterThan(0);
  });

  it('outlinePoint finds the edge of rectangles, ellipses and diamonds', () => {
    const r = rect('r', 0, 0, 100, 50);
    expect(outlinePoint(r, { x: 1000, y: 25 }, 0)).toEqual({ x: 100, y: 25 });
    expect(outlinePoint(r, { x: 50, y: -1000 }, 6)).toEqual({ x: 50, y: -6 });
    const e = el({ id: 'e', type: 'ellipse', x: 0, y: 0, width: 200, height: 100 });
    const p = outlinePoint(e, { x: 100 + 1000, y: 50 + 1000 }, 0); // 45°: on the ellipse x²/a² + y²/b² = 1
    expect(((p.x - 100) / 100) ** 2 + ((p.y - 50) / 50) ** 2).toBeCloseTo(1);
    const d = el({ id: 'd', type: 'diamond', x: 0, y: 0, width: 100, height: 100 });
    const q = outlinePoint(d, { x: 1050, y: 1050 }, 0);
    expect(Math.abs(q.x - 50) / 50 + Math.abs(q.y - 50) / 50).toBeCloseTo(1);
  });

  it('routeEnds: element to element, element to point', () => {
    const a = rect('a', 0, 0, 100, 50), b = rect('b', 300, 0, 100, 50);
    expect(routeEnds(a, b, 5)).toEqual({ from: { x: 105, y: 25 }, to: { x: 295, y: 25 } });
    expect(routeEnds(a, { x: 50, y: 300 }, 0)).toEqual({ from: { x: 50, y: 50 }, to: { x: 50, y: 300 } });
  });

  it('exportDimensions: twice the size, capped on the long side', () => {
    expect(exportDimensions(800, 600)).toEqual({ width: 1600, height: 1200, scale: 2 });
    const big = exportDimensions(10_000, 2000);
    expect(big.width).toBe(4000);
    expect(big.scale).toBeCloseTo(0.4);
  });
});

/* ---------------------------------------------------- skeleton preparation */

describe('prepareSkeletons', () => {
  let n = 0;
  const newId = () => `new${++n}`;
  beforeEach(() => { n = 0; });

  it('keeps known, valid properties and reports what it dropped', () => {
    const r = prepareSkeletons([
      { type: 'rectangle', id: 'a', x: 1, y: 2, width: -50, height: 40, label: 'Hi', fillStyle: 'gradient', strokeColor: 'red', backgroundColor: 'url(x)', roughness: 9, roundness: 'round', link: 'javascript:alert(1)', isDeleted: true, frameId: 'zz', containerId: 'q' },
      { type: 'text', x: 0, y: 0, text: 'T', fontFamily: 'code', fontSize: 999, textAlign: 'middle', width: 5 },
      { type: 'text', x: 0, y: 0, text: '  ' },
      { type: 'hexagon', x: 0, y: 0 },
      { type: 'ellipse', id: 'nox' },
    ], { live: new Set(), taken: new Set(), newId });
    const [a, t] = r.skeletons as unknown as Array<Record<string, unknown>>;
    expect(a).toEqual({ type: 'rectangle', id: 'a', x: 1, y: 2, width: 50, height: 40, strokeColor: 'red', roughness: 2, roundness: { type: 3 }, label: { text: 'Hi' } });
    expect(t).toEqual({ type: 'text', x: 0, y: 0, text: 'T', fontFamily: 8, fontSize: 200 });
    expect(r.skeletons).toHaveLength(2);
    expect(r.warnings.join('\n')).toMatch(/text #3 was skipped: it has no text/);
    expect(r.warnings.join('\n')).toMatch(/hexagon #4 was skipped: unsupported type/);
    expect(r.warnings.join('\n')).toMatch(/ellipse "nox" was skipped: it has no x and y/);
    expect(r.warnings.join('\n')).toMatch(/4 style values were not valid/);
  });

  it('makes ids unique against the board (also deleted elements) and gives groups fresh ids', () => {
    const r = prepareSkeletons([
      { type: 'rectangle', id: 'box', x: 0, y: 0, groupIds: ['g'] },
      { type: 'rectangle', id: 'box-2', x: 0, y: 0, groupIds: ['g'] },
      { type: 'arrow', start: { id: 'box' }, end: { id: 'box-2' } },
    ], { live: new Set(['box']), taken: new Set(['box', 'gone']), newId });
    const sk = r.skeletons as unknown as Array<Record<string, unknown>>;
    expect(sk[0].id).toBe('box-2');
    expect(sk[1].id).toBe('box-2-2');
    expect(sk[0].groupIds).toEqual(['new1']);
    expect(sk[1].groupIds).toEqual(['new1']);
    expect(r.bindings).toEqual([{ arrowId: 'new2', start: 'box-2', end: 'box-2-2', routed: true }]); // Claude's ids, renamed
  });

  it('turns arrow ends with ids into bindings, also to elements already on the board', () => {
    const r = prepareSkeletons([
      { type: 'rectangle', id: 'a', x: 0, y: 0 },
      { type: 'arrow', id: 'x1', start: { id: 'a' }, end: { id: 'onBoard' }, label: { text: 'calls' } },
      { type: 'arrow', id: 'x2', x: 5, y: 5, width: 50, start: { id: 'a' }, end: { id: 'ghost' } },
      { type: 'arrow', id: 'x3', start: { id: 'a' }, end: { id: 'ghost' } },
      { type: 'arrow', id: 'x4', x: 0, y: 0, start: { id: 'a' }, end: { id: 'a' } },
      { type: 'arrow', id: 'x5', x: 0, y: 0, start: { type: 'ellipse', width: 40 }, end: { type: 'text', text: 'Done' } },
    ], { live: new Set(['onBoard']), taken: new Set(['onBoard']), newId });
    const byId = new Map((r.skeletons as unknown as Array<Record<string, unknown>>).map((s) => [s.id, s]));
    expect(r.bindings).toEqual([
      { arrowId: 'x1', start: 'a', end: 'onBoard', routed: true },
      { arrowId: 'x2', start: 'a', routed: false },
    ]);
    expect(byId.get('x1')).toMatchObject({ x: 0, y: 0, label: { text: 'calls' } });
    expect(byId.get('x1')).not.toHaveProperty('start');
    expect(byId.get('x2')).toMatchObject({ x: 5, y: 5, width: 50 });
    expect(byId.has('x3')).toBe(false);
    expect(byId.get('x4')).not.toHaveProperty('start');
    expect(byId.get('x5')).toMatchObject({ start: { type: 'ellipse', width: 40 }, end: { type: 'text', text: 'Done' } });
    const w = r.warnings.join('\n');
    expect(w).toMatch(/arrow "x2": its end "ghost" is neither in this drawing nor on the board/);
    expect(w).toMatch(/arrow "x3" was skipped/);
    expect(w).toMatch(/arrow "x4" pointed from an element to itself/);
  });

  it('resolves frame children, keeps routed arrows out of them, drops empty frames', () => {
    const r = prepareSkeletons([
      { type: 'frame', id: 'f', name: 'Login', children: ['a', 'b', 'ar', 'missing'] },
      { type: 'rectangle', id: 'a', x: 0, y: 0 },
      { type: 'rectangle', id: 'b', x: 0, y: 100 },
      { type: 'arrow', id: 'ar', start: { id: 'a' }, end: { id: 'b' } },
      { type: 'frame', id: 'empty', children: ['nothing'] },
      { type: 'frame', id: 'sized', x: 0, y: 0, width: 300, height: 200, children: [] },
    ], { live: new Set(), taken: new Set(), newId });
    const byId = new Map((r.skeletons as unknown as Array<Record<string, unknown>>).map((s) => [s.id, s]));
    expect(byId.get('f')).toMatchObject({ name: 'Login', children: ['a', 'b'] });
    expect(byId.has('empty')).toBe(false);
    expect(byId.get('sized')).toMatchObject({ children: [] });
    const w = r.warnings.join('\n');
    expect(w).toMatch(/frame "Login": 1 of its children are not in the drawing/);
    expect(w).toMatch(/was skipped: none of its children/);
  });

  it('normalises points so the first one is [0, 0]', () => {
    const r = prepareSkeletons([{ type: 'line', x: 10, y: 10, width: 5, points: [[5, 5], [105, 5], [105, 55]] }], { live: new Set(), taken: new Set() });
    expect(r.skeletons[0]).toMatchObject({ x: 15, y: 15, points: [[0, 0], [100, 0], [100, 50]] });
    expect(r.skeletons[0]).not.toHaveProperty('width');
  });
});

describe('bindArrows', () => {
  it('routes between outlines, binds both ends, centres the label, joins a shared frame', () => {
    const drawn = [
      rect('a', 0, 0, 100, 50, { frameId: 'f' }), rect('b', 300, 0, 100, 50, { frameId: 'f' }),
      el({ id: 'ar', type: 'arrow', x: 0, y: 0, width: 100, height: 0, points: [[0, 0], [100, 0]], boundElements: [{ type: 'text', id: 'lab' }] }),
      label('lab', 'ar', 'calls', { width: 40, height: 20 }),
    ];
    const r = bindArrows(drawn, [], [{ arrowId: 'ar', start: 'a', end: 'b', routed: true }], 6);
    const ar = L(r.drawn.find((e) => e.id === 'ar')!);
    expect(ar.x).toBe(106);
    expect(ar.points).toEqual([[0, 0], [188, 0]]);
    expect(ar.startBinding).toEqual({ elementId: 'a', focus: 0, gap: 6 });
    expect(ar.endBinding).toMatchObject({ elementId: 'b' });
    expect(ar.frameId).toBe('f');
    expect(L(r.drawn.find((e) => e.id === 'a')!).boundElements).toEqual([{ id: 'ar', type: 'arrow' }]);
    const lab = r.drawn.find((e) => e.id === 'lab')!;
    expect(lab.x + lab.width / 2).toBe(200);
    expect(lab.y + lab.height / 2).toBe(25);
    expect(r.warnings).toEqual([]);
  });

  it('binds to an element already on the board (bumped copy), via its label too', () => {
    const scene = [rect('old', 0, 0, 100, 50, { boundElements: [{ type: 'text', id: 'oldt' }] }), label('oldt', 'old', 'Old')];
    const drawn = [rect('n', 400, 0), el({ id: 'ar', type: 'arrow', x: 0, y: 0, points: [[0, 0], [100, 0]] })];
    const r = bindArrows(drawn, scene, [{ arrowId: 'ar', start: 'oldt', end: 'n', routed: true }]);
    expect(L(r.drawn.find((e) => e.id === 'ar')!).startBinding?.elementId).toBe('old');
    const old = r.scene[0];
    expect(old.version).toBe(2);
    expect(L(old).boundElements).toEqual([{ type: 'text', id: 'oldt' }, { id: 'ar', type: 'arrow' }]);
    expect(scene[0].version).toBe(1); // inputs are not mutated
  });

  it('keeps the free end of a one-sided arrow, drops a routed arrow whose target vanished', () => {
    const drawn = [rect('a', 0, 0), el({ id: 'one', type: 'arrow', x: 300, y: 300, points: [[0, 0], [100, 0]] }), el({ id: 'two', type: 'arrow', x: 0, y: 0, points: [[0, 0], [1, 0]] }), label('twol', 'two', 'x')];
    const r = bindArrows(drawn, [rect('gone', 0, 0, 10, 10, { isDeleted: true })], [
      { arrowId: 'one', start: 'a', routed: false },
      { arrowId: 'two', start: 'a', end: 'gone', routed: true },
    ]);
    const oneEl = r.drawn.find((e) => e.id === 'one')!;
    const one = L(oneEl);
    expect(oneEl.x + one.points[1][0]).toBe(400); // free end unchanged
    expect(one.startBinding?.elementId).toBe('a');
    expect(one.endBinding).toBeNull();
    expect(r.drawn.some((e) => e.id === 'two' || e.id === 'twol')).toBe(false);
    expect(r.warnings.join()).toMatch(/lost its end/);
  });
});

describe('withIndices', () => {
  it('appends after the last index, in order, and falls back to null on a broken index', () => {
    const scene = [rect('a', 0, 0, 1, 1, { index: 'a0' }), rect('b', 0, 0, 1, 1, { index: 'a5' })];
    const out = withIndices(scene, [rect('c', 0, 0), rect('d', 0, 0)]);
    expect(indicesIncrease([...scene, ...out])).toBe(true);
    expect(withIndices([], [rect('x', 0, 0)])[0].index).toBe('a0');
    expect(withIndices([rect('a', 0, 0, 1, 1, { index: '!!' })], [rect('x', 0, 0)])[0].index).toBeNull();
  });
});

/* ------------------------------------------------------------ sticky notes */

describe('sticky notes', () => {
  it('collectOpenNotes: open notes with text, their frame, and what is near them by distance', () => {
    const scene = [
      rect('frame', -50, -50, 1000, 600, { type: 'frame', name: 'Home' }),
      ...note('n1', 0, 0, 'Make the header sticky').map((e) => ({ ...e, frameId: 'frame' }) as El),
      ...note('n2', 0, 400, 'Already done ✅', 'done'),
      ...note('n3', 600, 0, '   '),
      rect('hdr', 300, 0, 100, 40, { boundElements: [{ type: 'text', id: 'hdrt' }] }), label('hdrt', 'hdr', 'Header'),
      el({ id: 'free', type: 'text', x: 0, y: 140, text: 'Logo', originalText: 'Logo', width: 40, height: 20 }),
      rect('far', 2000, 2000, 100, 40, { boundElements: [{ type: 'text', id: 'fart' }] }), label('fart', 'far', 'Far away'),
      rect('blank', 270, 0),
    ];
    const notes = collectOpenNotes(scene);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ id: 'n1', text: 'Make the header sticky', frame: 'Home' });
    expect(notes[0].nearby.map((x) => x.text)).toEqual(['Logo', 'Header']); // its own frame is reported as "frame"
    expect(countOpenNotes(scene)).toBe(1);
  });

  it('applyNoteUpdates: done (green, ✅ once), reply (replaces the previous one), reopen, unknown ids', () => {
    let reply = 0;
    const make = (n: El, text: string) => [el({ id: `reply${++reply}`, type: 'text', x: n.x, y: n.y + n.height, text, customData: { cwNoteReply: n.id } })];
    const scene = [...note('n1', 0, 0, 'Blue header'), el({ id: 'oldReply', type: 'text', customData: { cwNoteReply: 'n1' } })];
    const r = applyNoteUpdates(scene, [{ id: 'n1', status: 'done', reply: 'Done in Header.tsx' }, { id: 'nope', status: 'done' }], make);
    const n1 = L(r.elements.find((e) => e.id === 'n1')!);
    expect(n1.customData).toMatchObject({ cwNote: true, status: 'done', reply: 'Done in Header.tsx' });
    expect(n1.backgroundColor).toBe(NOTE_STYLE.doneBg);
    const t = L(r.elements.find((e) => e.id === 'n1-t')!);
    expect(t.text).toBe('Blue header ✅');
    expect(t.originalText).toBe('Blue header ✅');
    expect(r.elements.find((e) => e.id === 'oldReply')!.isDeleted).toBe(true);
    expect(r.created.map((e) => e.id)).toEqual(['reply1']);
    expect(r).toMatchObject({ done: 1, replied: 1, reopened: 0 });
    expect(r.warnings).toEqual(['note "nope" is not on the board any more']);
    const again = applyNoteUpdates(r.elements, [{ id: 'n1', status: 'done' }], make);
    expect(again.done).toBe(0);
    expect(again.elements).toEqual(r.elements);
    const reopened = applyNoteUpdates(r.elements, [{ id: 'n1', status: 'open' }], make);
    expect(L(reopened.elements.find((e) => e.id === 'n1-t')!).text).toBe('Blue header');
    expect(L(reopened.elements.find((e) => e.id === 'n1')!).customData.status).toBe('open');
  });

  it('clearForReplace removes everything but notes, their texts and replies', () => {
    const scene = [
      rect('f', 0, 0, 900, 900, { type: 'frame' }),
      ...note('n1', 0, 0, 'Keep me').map((e) => ({ ...e, frameId: 'f' }) as El),
      el({ id: 'reply', type: 'text', customData: { cwNoteReply: 'n1' } }),
      rect('box', 10, 10), rect('dead', 0, 0, 1, 1, { isDeleted: true }),
    ];
    const r = clearForReplace(scene);
    expect(r.removed).toBe(2);
    const live = r.elements.filter((e) => !e.isDeleted).map((e) => e.id);
    expect(live).toEqual(['n1', 'n1-t', 'reply']);
    expect(r.elements.find((e) => e.id === 'n1')!.frameId).toBeNull();
    expect(r.elements.find((e) => e.id === 'dead')).toBe(scene[5]);
  });

  it('noteSkeleton, notePosition, viewportCenter, wrapText', () => {
    const sk = noteSkeleton(' Fix it ', { x: 10.4, y: 20.6 }, 'id1') as unknown as Record<string, unknown>;
    expect(sk).toMatchObject({ type: 'rectangle', id: 'id1', x: 10, y: 21, backgroundColor: NOTE_STYLE.bg, customData: { cwNote: true, status: 'open' }, label: { text: 'Fix it', textAlign: 'left', verticalAlign: 'top' } });
    const view = { scrollX: -100, scrollY: -50, width: 1000, height: 800, zoom: { value: 2 } };
    expect(viewportCenter(view)).toEqual({ x: 350, y: 250 });
    expect(notePosition(view, null)).toEqual({ x: 220, y: 195 });
    expect(notePosition(view, { x1: 0, y1: 5, x2: 100, y2: 50 })).toEqual({ x: 140, y: 5 });
    expect(wrapText('one two three four five', 9)).toBe('one two\nthree\nfour five');
    expect(wrapText('abcdefghijkl', 5)).toBe('abcde\nfghij\nkl');
  });
});

/* -------------------------------------------------------------- selection */

describe('selection helpers', () => {
  const scene = [
    rect('f', 0, 0, 500, 400, { type: 'frame', name: 'Login' }),
    rect('a', 10, 10, 100, 50, { frameId: 'f', boundElements: [{ type: 'text', id: 'at' }] }), label('at', 'a', 'Email', { frameId: 'f' }),
    rect('b', 600, 0, 100, 50), el({ id: 'ar', type: 'arrow', x: 110, y: 30, points: [[0, 0], [490, 0]], startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } }),
    rect('gone', 0, 0, 1, 1, { isDeleted: true }),
  ];
  it('selectedIdsOf / exportSetFor take frame contents and labels along', () => {
    expect([...selectedIdsOf({ selectedElementIds: { a: true, b: false } })]).toEqual(['a']);
    expect(exportSetFor(scene, new Set(['f'])).map((e) => e.id)).toEqual(['f', 'a', 'at']);
    expect(exportSetFor(scene, new Set()).map((e) => e.id)).toEqual(['f', 'a', 'at', 'b', 'ar']);
  });
  it('summarizeSelection gives ids, texts, positions, frame contents and arrow ends', () => {
    const s = summarizeSelection(scene, new Set(['f', 'a', 'ar']));
    expect(s).toBe([
      '- frame id "f": "Login" at (0, 0), 500×400, 1 element inside (Email)',
      '- arrow id "ar" at (110, 30), 490×0, from "Email" to "b"',
    ].join('\n'));
    expect(summarizeSelection(scene, new Set())).toBe('');
    expect(summarizeSelection(scene, new Set(['a', 'b', 'f']), 1)).toMatch(/…and 1 more$/);
  });
});

/* ------------------------------------------------------------ small helpers */

describe('helpers', () => {
  it('mermaidKind', () => {
    expect(mermaidKind('flowchart LR\n A-->B')).toBe('flowchart');
    expect(mermaidKind('%% comment\ngraph TD')).toBe('flowchart');
    expect(mermaidKind('---\ntitle: x\n---\nerDiagram\n A ||--o{ B : has')).toBe('ER diagram');
    expect(mermaidKind('stateDiagram-v2\n [*] --> A')).toBe('state diagram');
    expect(mermaidKind('sequenceDiagram')).toBe('sequence diagram');
    expect(mermaidKind('gantt\n title x')).toBe('Gantt chart');
    expect(mermaidKind('whatever')).toBe('diagram');
  });

  it('describeInboxResult', () => {
    const base: InboxSummary = { kind: 'mermaid', added: 7, warnings: [], diagram: 'flowchart' };
    expect(describeInboxResult({ ...base, note: 'Request flow', frame: 'Flow' })).toBe('Claude added a flowchart (7 elements) in frame "Flow": Request flow.');
    expect(describeInboxResult({ ...base, diagram: 'ER diagram', picture: true })).toBe('Claude added an ER diagram (as a picture).');
    expect(describeInboxResult({ kind: 'elements', added: 1, replaced: 30, warnings: ['a', 'b'] })).toBe('Claude replaced the board with 1 element (30 old elements removed; Ctrl+Z brings them back). Note: a (+1 more).');
    expect(describeInboxResult({ kind: 'notes', added: 0, notesDone: 2, replies: 1, warnings: [] })).toBe('Claude finished 2 notes and replied to 1 note.');
    expect(describeInboxResult({ kind: 'elements', added: 3, notesDone: 1, warnings: [] })).toBe('Claude added 3 elements and finished 1 note.');
  });

  it('unprefixSvgIds removes only the render id prefix', () => {
    const svg = '<svg id="r1"><g id="r1-entity-A-0"></g><marker id="r1_er-onlyOneEnd"/><g id=\'r1-x\'/><g id="r12-y"/></svg>';
    expect(unprefixSvgIds(svg, 'r1')).toBe('<svg id="r1"><g id="entity-A-0"></g><marker id="r1_er-onlyOneEnd"/><g id=\'x\'/><g id="r12-y"/></svg>');
  });

  it('topLevelOf leaves out labels and members of new frames', () => {
    const els = [rect('f', 0, 0, 1, 1, { type: 'frame' }), rect('a', 0, 0, 1, 1, { frameId: 'f' }), label('t', 'b', 'x'), rect('b', 0, 0), rect('c', 0, 0, 1, 1, { frameId: 'elsewhere' })];
    expect(topLevelOf(els).map((e) => e.id)).toEqual(['f', 'b', 'c']);
  });
});

/* -------------------------------------------------------------- applying */

describe('applyInboxItem', () => {
  beforeEach(() => { h.parse.mockReset(); h.render.mockReset(); });

  it('adds skeletons right of the board in one undoable step, selected and scrolled into view', async () => {
    const a = fakeApi([rect('old', 0, 0, 400, 300, { index: 'a0' })]);
    const s = await applyInboxItem(asApi(a), { elements: [
      { type: 'rectangle', id: 'x', x: 0, y: 0, width: 100, height: 50, label: 'X' },
      { type: 'rectangle', id: 'y', x: 300, y: 0, width: 100, height: 50 },
      { type: 'arrow', id: 'xy', start: { id: 'x' }, end: { id: 'y' } },
    ], note: 'hi' });
    expect(s).toMatchObject({ kind: 'elements', added: 3, note: 'hi', warnings: [] });
    const [u] = updates(a);
    expect(u.captureUpdate).toBe('IMMEDIATELY');
    expect(Object.keys(u.appState!.selectedElementIds).sort()).toEqual(['x', 'xy', 'y']);
    const x = a.scene.find((e) => e.id === 'x')!;
    expect(x.x).toBe(400 + 160); // PLACE_GAP right of the existing content
    expect(x.y).toBe(0);
    expect(L(a.scene.find((e) => e.id === 'xy')!).startBinding?.elementId).toBe('x');
    expect(indicesIncrease(a.scene)).toBe(true);
    expect(a.calls.some((c) => c[0] === 'scrollToContent')).toBe(true);
  });

  it('keeps coordinates with position "keep", and frames the drawing with "frame"', async () => {
    const a = fakeApi([rect('old', 0, 0, 400, 300, { index: 'a0' })]);
    const s = await applyInboxItem(asApi(a), { elements: [{ type: 'rectangle', id: 'k', x: 5, y: 6, width: 10, height: 10 }], position: 'keep', frame: 'Data model' });
    expect(s.frame).toBe('Data model');
    expect(s.added).toBe(1);
    const k = a.scene.find((e) => e.id === 'k')!;
    expect([k.x, k.y]).toEqual([5, 6]);
    const frame = a.scene.find((e) => e.type === 'frame')!;
    expect(L(frame).name).toBe('Data model');
    expect(k.frameId).toBe(frame.id);
    expect(Object.keys(updates(a)[0].appState!.selectedElementIds)).toEqual([frame.id]);
  });

  it('replaces the board but keeps the notes', async () => {
    const a = fakeApi([rect('old', 0, 0, 10, 10, { index: 'a0' }), ...note('n1', 0, 100, 'Keep').map((e, i) => ({ ...e, index: `a${i + 1}` }) as El)]);
    const s = await applyInboxItem(asApi(a), { replace: true, elements: [{ type: 'text', id: 't', x: 0, y: 0, text: 'New' }] });
    expect(s.replaced).toBe(1);
    expect(a.scene.find((e) => e.id === 'old')!.isDeleted).toBe(true);
    expect(a.scene.find((e) => e.id === 'n1')!.isDeleted).toBe(false);
    expect(indicesIncrease(a.scene)).toBe(true);
  });

  it('converts Mermaid with the compatibility shim, keeps files, reports pictures', async () => {
    h.parse.mockResolvedValue({ elements: [{ type: 'image', x: 0, y: 0, width: 50, height: 50, fileId: 'f1' }], files: { f1: { id: 'f1', mimeType: 'image/svg+xml', dataURL: 'data:,' } } });
    h.render.mockResolvedValue({ svg: '<g id="rid-entity-A-0"></g>' });
    const a = fakeApi([]);
    const s = await applyInboxItem(asApi(a), { mermaid: 'pie title Pets\n "Dogs" : 3' });
    expect(s).toMatchObject({ kind: 'mermaid', diagram: 'pie chart', picture: true, added: 1 });
    expect(h.parse).toHaveBeenCalledWith('pie title Pets\n "Dogs" : 3');
    const files = a.calls.find((c) => c[0] === 'addFiles')![1] as Array<{ id: string; created: number }>;
    expect(files[0].id).toBe('f1');
    expect(typeof files[0].created).toBe('number');
    const mermaid = (await import('mermaid')).default as unknown as { render: (id: string, t: string) => Promise<{ svg: string }> };
    expect((await mermaid.render('rid', 'x')).svg).toBe('<g id="entity-A-0"></g>');
  });

  it('explains Mermaid errors, and aborts when the board changed meanwhile', async () => {
    h.parse.mockRejectedValue(new Error('Parse error on line 2:\n...A -->\n------^\nExpecting NODE'));
    const a = fakeApi([]);
    await expect(applyInboxItem(asApi(a), { mermaid: 'flowchart LR\n A -->' })).rejects.toThrow(/Mermaid could not read the diagram: Parse error on line 2: \/ \.\.\.A -->/);
    expect(updates(a)).toEqual([]);
    h.parse.mockResolvedValue({ elements: [{ type: 'rectangle', x: 0, y: 0 }] });
    await expect(applyInboxItem(asApi(a), { mermaid: 'flowchart LR\n A' }, { isCurrent: () => false })).rejects.toBeInstanceOf(InboxAbort);
    expect(updates(a)).toEqual([]);
  });

  it('note updates change the notes without moving the view; nothing to do means no update', async () => {
    const a = fakeApi(note('n1', 0, 0, 'Fix').map((e, i) => ({ ...e, index: `a${i}` }) as El));
    const s = await applyInboxItem(asApi(a), { notes: [{ id: 'n1', status: 'done', reply: 'Fixed' }] });
    expect(s).toMatchObject({ kind: 'notes', notesDone: 1, replies: 1 });
    expect(updates(a)).toHaveLength(1);
    expect(updates(a)[0].appState).toBeUndefined();
    expect(a.calls.some((c) => c[0] === 'scrollToContent')).toBe(false);
    expect(a.scene.some((e) => L(e).customData?.cwNoteReply === 'n1')).toBe(true);
    await applyInboxItem(asApi(a), { notes: [{ id: 'n1', status: 'done' }] });
    expect(updates(a)).toHaveLength(1);
  });

  it('refuses a drawing in which nothing can be drawn', async () => {
    await expect(applyInboxItem(asApi(fakeApi([])), { elements: [{ type: 'hexagon', x: 0, y: 0 }] })).rejects.toThrow(/None of the elements could be drawn \(hexagon #1 was skipped/);
  });
});

/* ------------------------------------------------------------------ network */

describe('pullInbox / fetchInbox', () => {
  const fetchMock = vi.fn();
  const res = (body: unknown, status = 200) => ({ ok: status < 400, status, statusText: 'x', headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
  const calls = () => fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url).split('?')[0]}${init && (init as RequestInit).body ? ` ${String((init as RequestInit).body)}` : ''}`);
  beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); h.parse.mockReset(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('claims, applies, confirms, tells the owner and the window, then looks for the next drawing', async () => {
    fetchMock
      .mockResolvedValueOnce(res({ item: { elements: [{ type: 'rectangle', id: 'r', x: 0, y: 0 }], note: 'Box' }, token: 't1' }))
      .mockResolvedValueOnce(res({ ok: true }))
      .mockResolvedValueOnce(res({ item: null }));
    const a = fakeApi([]);
    const notify = vi.fn();
    const events: unknown[] = [];
    const h2 = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('cw-board-inbox', h2);
    const r = await pullInbox({ getApi: () => asApi(a), project: '/p', name: 'b', notify });
    window.removeEventListener('cw-board-inbox', h2);
    expect(r.status).toBe('applied');
    expect(calls()).toEqual([
      'GET /api/boards/inbox',
      'POST /api/boards/inbox/done {"project":"/p","name":"b","token":"t1","ok":true}',
      'GET /api/boards/inbox',
    ]);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/boards/inbox?project=%2Fp&name=b&quiet=1');
    expect(notify).toHaveBeenCalledWith('Claude added 1 element: Box.', 'success');
    expect(events).toEqual([{ project: '/p', name: 'b', summary: expect.objectContaining({ added: 1 }) }]);
    expect(a.scene.map((e) => e.id)).toEqual(['r']);
  });

  it('reports a drawing it could not add back to the server (for Claude) and to the owner', async () => {
    h.parse.mockRejectedValue(new Error('Lexical error on line 1'));
    fetchMock.mockResolvedValueOnce(res({ item: { mermaid: 'flowchart ??' }, token: 't2' })).mockResolvedValueOnce(res({ ok: true }));
    const notify = vi.fn();
    const a = fakeApi([]);
    const r = await pullInbox({ getApi: () => asApi(a), project: '/p', name: 'b', notify });
    expect(r.status).toBe('failed');
    const done = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(done).toMatchObject({ token: 't2', ok: false, error: expect.stringMatching(/Mermaid could not read the diagram: Lexical error/) });
    expect(notify.mock.calls[0][0]).toMatch(/could not be added: Mermaid could not read.*docs\/design\/b\.add\.error\.txt/);
    expect(notify.mock.calls[0][1]).toBe('error');
  });

  it('passes the server refusal on, and does nothing when the editor is missing or switches', async () => {
    fetchMock.mockResolvedValueOnce(res({ error: 'Claude\'s drawing for "b" was not added: bad', errorFile: 'x' }, 422));
    const notify = vi.fn();
    const a = fakeApi([]);
    expect((await pullInbox({ getApi: () => asApi(a), project: '/p', name: 'b', notify })).status).toBe('failed');
    expect(notify).toHaveBeenCalledWith('Claude\'s drawing for "b" was not added: bad', 'error');
    expect((await pullInbox({ getApi: () => null, project: '/p', name: 'b' })).status).toBe('skipped');
    let api: ReturnType<typeof fakeApi> | null = fakeApi([]);
    fetchMock.mockImplementationOnce(async () => { api = fakeApi([]); return res({ item: { elements: [{ type: 'text', x: 0, y: 0, text: 'x' }] }, token: 't3' }); });
    expect((await pullInbox({ getApi: () => asApi(api!), project: '/p', name: 'b' })).status).toBe('skipped');
    expect(calls().filter((c) => c.startsWith('POST'))).toEqual([]); // the claim is left to expire and come back
  });

  it('never runs two pulls for one board at once; a call meanwhile triggers one more look', async () => {
    let release!: () => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { release = () => r(res({ item: null })); })).mockResolvedValue(res({ item: null }));
    const a = fakeApi([]);
    const o = { getApi: () => asApi(a), project: '/p', name: 'b' };
    const p1 = pullInbox(o);
    const p2 = pullInbox(o);
    await new Promise((r) => setTimeout(r, 120));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    expect(await p1).toEqual({ status: 'empty' });
    expect(await p2).toEqual({ status: 'empty' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fetchInbox claims and consumes at once', async () => {
    fetchMock.mockResolvedValueOnce(res({ item: { mermaid: 'graph TD\nA-->B' }, token: 't9' })).mockResolvedValueOnce(res({ ok: true }));
    expect(await fetchInbox('/p', 'b')).toEqual({ mermaid: 'graph TD\nA-->B' });
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toMatchObject({ token: 't9', ok: true });
    fetchMock.mockResolvedValueOnce(res({ item: null }));
    expect(await fetchInbox('/p', 'b')).toBeNull();
  });
});

/* ------------------------------------------------------------- ClaudeTools */

describe('ClaudeTools waiting chip', () => {
  const w = (o: Partial<Waiting>): Waiting => ({ kind: 'draw', label: 'x', since: 0, until: 1e15, parts: 0, ...o });
  it('a drawing request ends when a drawing arrives (not a note update)', () => {
    expect(afterArrival(w({}), 'mermaid', [])).toEqual({ waiting: null, done: 'Drawing added' });
    expect(afterArrival(w({}), 'notes', []).waiting).toMatchObject({ kind: 'draw' });
  });
  it('"draw what exists" waits for three parts', () => {
    const one = afterArrival(w({ kind: 'exists' }), 'elements', []).waiting!;
    expect(one).toMatchObject({ parts: 1, label: 'Claude is drawing: 1 part so far' });
    expect(afterArrival({ ...one, parts: 2 }, 'mermaid', [])).toEqual({ waiting: null, done: 'All parts drawn' });
  });
  it('notes end when every note that was sent is done', () => {
    const scene = [...note('n1', 0, 0, 'a', 'done'), ...note('n2', 0, 200, 'b')];
    expect(afterArrival(w({ kind: 'notes', noteIds: ['n1', 'n2'] }), 'notes', scene).waiting).toMatchObject({ label: 'Claude finished 1 of 2 notes' });
    expect(afterArrival(w({ kind: 'notes', noteIds: ['n1'] }), 'notes', scene)).toEqual({ waiting: null, done: 'All notes done' });
  });
});

// Mounted with react-dom directly and checked by polling (no act()), so it also runs where NODE_ENV=production
// selects React's production build.
async function mount(node: ReturnType<typeof createElement>) {
  const { createRoot } = await import('react-dom/client');
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);
  root.render(node);
  await until(() => expect(div.childElementCount).toBeGreaterThan(0));
  return { div, unmount: () => { root.unmount(); div.remove(); } };
}
async function until(check: () => void, ms = 3000) {
  const t0 = Date.now();
  for (;;) {
    try { check(); return; } catch (e) { if (Date.now() - t0 > ms) throw e; }
    await new Promise((r) => setTimeout(r, 20));
  }
}
const button = (root: HTMLElement, re: RegExp) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''))!;
const typeInto = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const session = (status: string) => ({ id: 's1', tmux: 'cw-x', project: 'p', cwd: '/p', status, since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as never;

describe('ClaudeTools component', () => {
  const fetchMock = vi.fn();
  const res = (body: unknown) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
  let mounted: { div: HTMLElement; unmount: () => void } | null = null;
  const hadRO = 'ResizeObserver' in window;
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => res({ ok: true, item: null }));
    vi.stubGlobal('fetch', fetchMock);
    // jsdom has no ResizeObserver; Fluent's popover positioning needs one.
    if (!hadRO) (window as unknown as Record<string, unknown>).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  });
  afterEach(() => {
    mounted?.unmount(); mounted = null; vi.unstubAllGlobals();
    if (!hadRO) delete (window as unknown as Record<string, unknown>).ResizeObserver;
  });

  it('without a session: sending tools are disabled, notes still work', async () => {
    const { default: ClaudeTools } = await import('./ClaudeTools');
    const a = fakeApi([]);
    mounted = await mount(createElement(ClaudeTools, { getApi: () => asApi(a), project: '/p', name: 'b', theme: 'dark', notify: vi.fn() }));
    const { div } = mounted;
    expect((div.querySelector('input[aria-label="Ask Claude to draw"]') as HTMLInputElement).disabled).toBe(true);
    expect(button(div, /Draw what exists/).getAttribute('aria-disabled')).toBe('true');
    expect(button(div, /Build this/).getAttribute('aria-disabled')).toBe('true');
    expect(button(div, /Send notes \(0\)/).getAttribute('aria-disabled')).toBe('true');
    expect(button(div, /^Note$/).getAttribute('aria-disabled')).not.toBe('true');
  });

  it('counts open notes live, sends a draw request with the selection, and waits for the drawing', async () => {
    const { useApp } = await import('../../store/app');
    useApp.setState({ sessions: [session('idle')] });
    const { default: ClaudeTools } = await import('./ClaudeTools');
    const a = fakeApi([rect('sel', 0, 0, 100, 50, { index: 'a0' })], { selectedElementIds: { sel: true } });
    const notify = vi.fn();
    mounted = await mount(createElement(ClaudeTools, { getApi: () => asApi(a), project: '/p', name: 'b', theme: 'dark', tmux: 'cw-x', notify }));
    const { div } = mounted;
    const input = div.querySelector('input[aria-label="Ask Claude to draw"]') as HTMLInputElement;
    await until(() => expect(input.getAttribute('placeholder')).toMatch(/1 selected element/));
    // A note appears on the board: the count follows.
    a.updateScene({ elements: [...a.scene, ...note('n1', 300, 0, 'Fix the header').map((e, i) => ({ ...e, index: `a${i + 1}` }) as El)] });
    await until(() => expect(button(div, /Send notes \(1\)/).getAttribute('aria-disabled')).not.toBe('true'));
    // Ask for a drawing.
    typeInto(input, 'the checkout flow');
    await until(() => expect(input.value).toBe('the checkout flow'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until(() => expect(notify).toHaveBeenCalledWith('Asked Claude to draw: the checkout flow.', 'success'));
    const [url, init] = fetchMock.mock.calls.find(([u]) => String(u).includes('/input'))!;
    expect(url).toBe('/api/sessions/cw-x/input');
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.submit).toBe(true);
    expect(body.text).toContain('Please draw this on the CodeWorks design board "b"');
    expect(body.text).toContain('- rectangle id "sel"');
    expect(body.text).toContain('/p/docs/design/b.add.json');
    await until(() => expect(div.querySelector('[data-testid="claude-waiting"]')?.textContent).toMatch(/Claude is drawing/));
    expect(input.value).toBe('');
    // The drawing arrives: the chip turns into "Drawing added".
    window.dispatchEvent(new CustomEvent('cw-board-inbox', { detail: { project: '/p', name: 'b', summary: { kind: 'elements', added: 2, warnings: [] } } }));
    await until(() => expect(div.querySelector('[data-testid="claude-waiting"]')).toBeNull());
    expect(div.textContent).toContain('Drawing added');
  });

  it('Note: the popover adds a yellow note next to the selection; Send notes sends it and waits for it', async () => {
    const { useApp } = await import('../../store/app');
    useApp.setState({ sessions: [session('idle')] });
    const { default: ClaudeTools } = await import('./ClaudeTools');
    const a = fakeApi([rect('sel', 0, 0, 100, 50, { index: 'a0' })], { selectedElementIds: { sel: true } });
    const notify = vi.fn();
    mounted = await mount(createElement(ClaudeTools, { getApi: () => asApi(a), project: '/p', name: 'b', theme: 'light', tmux: 'cw-x', notify }));
    button(mounted.div, /^Note$/).click();
    let area: HTMLTextAreaElement | null = null;
    await until(() => { area = document.body.querySelector('textarea[aria-label="Note text"]'); expect(area).not.toBeNull(); });
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Make it blue');
    area!.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => expect(area!.value).toBe('Make it blue'));
    button(document.body, /^Add note$/).click();
    await until(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(/^Note added/), 'success'));
    const n = a.scene.find((e) => L(e).customData?.cwNote)!;
    expect([n.x, n.y]).toEqual([140, 0]); // 40 px right of the selection
    expect(n.backgroundColor).toBe(NOTE_STYLE.bg);
    expect(a.scene.find((e) => L(e).containerId === n.id && L(e).text === 'Make it blue')).toBeTruthy();
    expect(indicesIncrease(a.scene)).toBe(true);
    await until(() => expect(button(mounted!.div, /Send notes \(1\)/).getAttribute('aria-disabled')).not.toBe('true'));
    button(mounted.div, /Send notes \(1\)/).click();
    await until(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(/^Sent 1 note to Claude/), 'success'));
    const sent = JSON.parse(String((fetchMock.mock.calls.find(([u]) => String(u).includes('/input'))![1] as RequestInit).body));
    expect(sent.text).toContain(`Note 1 (id "${n.id}"): Make it blue`);
    await until(() => expect(mounted!.div.querySelector('[data-testid="claude-waiting"]')?.textContent).toMatch(/Claude is working on 1 note/));
  });

  it('Build this: exports the selection, uploads it, and puts the prompt in the message box (or the input line)', async () => {
    const { useApp } = await import('../../store/app');
    const { useWorkbook } = await import('../../win/workbook');
    useApp.setState({ sessions: [session('idle')] });
    const { default: ClaudeTools } = await import('./ClaudeTools');
    fetchMock.mockImplementation(async (u: string) => res(String(u).includes('/drop') ? { files: [{ path: '/p/.codeworks/uploads/design-b.png', bytes: 3 }] } : { ok: true }));
    const a = fakeApi([rect('f', 0, 0, 400, 300, { type: 'frame', name: 'Login', index: 'a0' }), rect('in', 10, 10, 50, 20, { frameId: 'f', index: 'a1' }), rect('out', 900, 0, 50, 20, { index: 'a2' })], { selectedElementIds: { f: true } });
    const flush = vi.fn(async () => true);
    const notify = vi.fn();
    const inserted: unknown[] = [];
    const onInsert = (e: Event) => inserted.push((e as CustomEvent).detail);
    window.addEventListener('cw-insert', onInsert);
    const closeBox = (await import('../../win/parts/boxOpen')).listenForInserts('s1'); // its message box is open
    onTestFinished(closeBox);
    useWorkbook.setState({ sheets: [{ sessionId: 's1', tmux: 'cw-x', layout: { cols: [{ id: 'c', size: 100, windows: [{ id: 'w', view: 'conversation', size: 100, scale: 1 }] }] } }] as never });
    mounted = await mount(createElement(ClaudeTools, { getApi: () => asApi(a), project: '/p', name: 'b', theme: 'dark', tmux: 'cw-x', sessionId: 's1', notify, flush }));
    h.exported.length = 0;
    button(mounted.div, /Build this/).click();
    await until(() => expect(inserted).toHaveLength(1));
    expect(flush).toHaveBeenCalled();
    expect((h.exported[0].elements as El[]).map((e) => e.id)).toEqual(['f', 'in']);
    const drop = fetchMock.mock.calls.find(([u]) => String(u).includes('/drop'))!;
    expect(drop[0]).toBe('/api/sessions/cw-x/drop');
    expect(((drop[1] as RequestInit).body as FormData).get('file')).toBeInstanceOf(Blob);
    expect(inserted[0]).toMatchObject({ sessionId: 's1', text: expect.stringMatching(/^Implement what this design shows in the project: \/p\/\.codeworks\/uploads\/design-b\.png/) });
    expect(notify).toHaveBeenCalledWith(expect.stringMatching(/in your message box/), 'success');
    // Its message box not open (the session's tab not showing): the box's saved draft,
    // which it loads when it opens; nothing lost, nothing typed into the terminal.
    closeBox();
    localStorage.removeItem('cw-draft:s1');
    const inputs = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('/input')).length;
    button(mounted.div, /Build this/).click();
    await until(() => expect(localStorage.getItem('cw-draft:s1')).toMatch(/^Implement what this design shows in the project: /));
    expect(inserted).toHaveLength(1);
    expect(inputs()).toBe(0);
    localStorage.removeItem('cw-draft:s1');
    localStorage.removeItem('cw-draft-inserted:s1');
    // No Conversation window: it goes to Claude's input line instead, without pressing Enter.
    useWorkbook.setState({ sheets: [] });
    button(mounted.div, /Build this/).click();
    await until(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(/in Claude's input line/), 'success'));
    const input = JSON.parse(String((fetchMock.mock.calls.filter(([u]) => String(u).includes('/input')).at(-1)![1] as RequestInit).body));
    expect(input).toMatchObject({ submit: false, text: expect.stringContaining('docs/design/b.excalidraw') });
    window.removeEventListener('cw-insert', onInsert);
  });

  it('refuses to type into Claude while it is asking a question', async () => {
    const { useApp } = await import('../../store/app');
    useApp.setState({ sessions: [session('needs_input')] });
    const { default: ClaudeTools } = await import('./ClaudeTools');
    const notify = vi.fn();
    const a = fakeApi([]);
    mounted = await mount(createElement(ClaudeTools, { getApi: () => asApi(a), project: '/p', name: 'b', theme: 'dark', tmux: 'cw-x', notify }));
    button(mounted.div, /Draw what exists/).click();
    await until(() => expect(notify).toHaveBeenCalledWith(expect.stringMatching(/waiting for your answer/), 'error'));
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/input'))).toBe(false);
  });
});
