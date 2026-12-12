import { describe, it, expect } from 'vitest';
import { generateNKeysBetween } from 'fractional-indexing';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  alignSelection, applyStyle, applyTextMetrics, boundsOf, bump, clampSlide, commonBox, deleteSelection, distributeSelection,
  downloadName, downscaleSize, duplicateSelection, elbowRoute, fitWithin, formatBytes, frameContaining, frameLabel, frameSignature, framesInOrder, insertElement,
  fullySelectedGroups, groupSelection, liveSelection, moveUnits, pruneTrail, readStyle, readingOrder, renameFrame, reorder,
  slideAction, syncIndices, toggleLock, trailSegments, ungroupSelection, unlockAll, viewportCenter, withBoundText,
  withFrameChildren, currentItemPatch, type El, type TextMetrics,
} from './sceneOps';

/* ---------- builders ---------- */

const base = {
  type: 'rectangle', x: 0, y: 0, width: 100, height: 100, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent',
  fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, roundness: null, seed: 7, version: 1,
  versionNonce: 1, index: null, isDeleted: false, groupIds: [], frameId: null, boundElements: null, updated: 1, link: null, locked: false,
};
type Spec = Record<string, unknown> & { id: string };
const rect = (p: Spec): El => ({ ...base, ...p }) as unknown as El;
const text = (p: Spec): El => rect({
  type: 'text', width: 40, height: 25, text: 'hi', originalText: 'hi', fontSize: 20, fontFamily: 5, textAlign: 'left',
  verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: 1.25, ...p,
});
const arrow = (p: Spec): El => rect({
  type: 'arrow', width: 100, height: 0, points: [[0, 0], [100, 0]], startBinding: null, endBinding: null, startArrowhead: null,
  endArrowhead: 'arrow', elbowed: false, lastCommittedPoint: null, roundness: { type: 2 }, ...p,
});
const frame = (p: Spec): El => rect({ type: 'frame', name: null, width: 400, height: 300, ...p });
/** A scene with valid fractional indices, in the given order. */
const scene = (...els: El[]): El[] => { const keys = generateNKeysBetween(null, null, els.length); return els.map((e, i) => ({ ...e, index: keys[i] }) as El); };
const ids = (...xs: string[]) => new Set(xs);
const get = (els: readonly El[], id: string) => els.find((e) => e.id === id)! as El & Record<string, unknown>;
const order = (els: readonly El[]) => els.map((e) => e.id);
const indicesValid = (els: readonly El[]) => els.every((e, i) => !!e.index && (i === 0 || (els[i - 1].index as string) < (e.index as string)));

/* ---------- basics ---------- */

describe('bump', () => {
  it('returns a changed copy with version, nonce and timestamp bumped', () => {
    const a = rect({ id: 'a', version: 4, versionNonce: 99, updated: 5 });
    const b = bump(a, { x: 10 });
    expect(b).not.toBe(a);
    expect(b.x).toBe(10);
    expect(b.version).toBe(5);
    expect(b.updated).toBeGreaterThan(5);
    expect(a.x).toBe(0);
    expect(a.version).toBe(4);
  });
});

describe('selection helpers', () => {
  const els = scene(
    rect({ id: 'box', boundElements: [{ type: 'text', id: 't' }] }), text({ id: 't', containerId: 'box' }),
    frame({ id: 'f' }), rect({ id: 'inF', frameId: 'f' }), rect({ id: 'gone', isDeleted: true }),
  );
  it('reads the live selection', () => expect(liveSelection(els, { box: true, gone: true, nope: true })).toEqual(ids('box')));
  it('adds bound text and frame contents', () => {
    expect(withBoundText(els, ids('box'))).toEqual(ids('box', 't'));
    expect(withFrameChildren(els, ids('f'))).toEqual(ids('f', 'inF'));
  });
});

describe('bounds', () => {
  it('uses width/height, points for linear elements, and rotation', () => {
    expect(boundsOf(rect({ id: 'r', x: 10, y: 20, width: 30, height: 40 }))).toEqual({ minX: 10, minY: 20, maxX: 40, maxY: 60 });
    expect(boundsOf(arrow({ id: 'a', x: 50, y: 50, points: [[0, 0], [-20, 30], [40, 10]] }))).toEqual({ minX: 30, minY: 50, maxX: 90, maxY: 80 });
    const r = boundsOf(rect({ id: 'r', x: 0, y: 0, width: 100, height: 50, angle: Math.PI / 2 }));
    expect(r.minX).toBeCloseTo(25); expect(r.maxX).toBeCloseTo(75); expect(r.minY).toBeCloseTo(-25); expect(r.maxY).toBeCloseTo(75);
    expect(commonBox([rect({ id: 'a' }), rect({ id: 'b', x: 200, y: -10, width: 10, height: 10 })])).toEqual({ minX: 0, minY: -10, maxX: 210, maxY: 100 });
  });
});

describe('syncIndices', () => {
  it('gives moved elements valid indices and leaves the rest alone', () => {
    const [a, b, c] = scene(rect({ id: 'a' }), rect({ id: 'b' }), rect({ id: 'c' }));
    const out = syncIndices([b, c, a], ids('a'));
    expect(indicesValid(out)).toBe(true);
    expect(out[0]).toBe(b);
    expect(out[1]).toBe(c);
    expect(out[2].version).toBe(2);
  });
  it('renumbers everything when the existing indices are broken', () => {
    const els = [rect({ id: 'a', index: 'a5' }), rect({ id: 'b', index: 'a1' }), rect({ id: 'c', index: null })];
    const out = syncIndices(els, ids('c'));
    expect(indicesValid(out)).toBe(true);
    expect(order(out)).toEqual(['a', 'b', 'c']);
  });
});

/* ---------- align / distribute ---------- */

describe('alignSelection', () => {
  const three = () => scene(
    rect({ id: 'a', x: 10, y: 0, width: 50, height: 20 }),
    rect({ id: 'b', x: 50, y: 100, width: 100, height: 40 }),
    rect({ id: 'c', x: 200, y: 50, width: 30, height: 30 }),
  );
  it('aligns edges and centres of the selection', () => {
    const cases: Array<[Parameters<typeof alignSelection>[2], (e: El) => number, number]> = [
      ['left', (e) => e.x, 10], ['right', (e) => e.x + e.width, 230], ['centerX', (e) => e.x + e.width / 2, 120],
      ['top', (e) => e.y, 0], ['bottom', (e) => e.y + e.height, 140], ['centerY', (e) => e.y + e.height / 2, 70],
    ];
    for (const [how, edge, want] of cases) {
      const out = alignSelection(three(), ids('a', 'b', 'c'), how);
      for (const id of ['a', 'b', 'c']) expect(edge(get(out, id)), `${how} ${id}`).toBeCloseTo(want);
    }
  });
  it('bumps only what moved and keeps the order', () => {
    const els = three();
    const out = alignSelection(els, ids('a', 'b', 'c'), 'left');
    expect(get(out, 'a')).toBe(els[0]); // already at the left edge
    expect(get(out, 'b').version).toBe(2);
    expect(order(out)).toEqual(['a', 'b', 'c']);
  });
  it('does nothing for fewer than two units', () => {
    const els = scene(rect({ id: 'a', groupIds: ['g'] }), rect({ id: 'b', x: 300, groupIds: ['g'] }));
    const out = alignSelection(els, ids('a', 'b'), 'left');
    expect(out[0]).toBe(els[0]);
    expect(out[1]).toBe(els[1]);
  });
  it('moves a group as one unit, with its bound text', () => {
    const els = scene(
      rect({ id: 'g1', x: 100, y: 0, groupIds: ['G'], boundElements: [{ type: 'text', id: 't' }] }),
      text({ id: 't', x: 120, y: 30, containerId: 'g1', groupIds: ['G'] }),
      rect({ id: 'g2', x: 250, y: 0, groupIds: ['G'] }),
      rect({ id: 'solo', x: 0, y: 200 }),
    );
    expect(moveUnits(els, ids('g1', 'g2', 'solo')).map((u) => u.map((e) => e.id).sort())).toEqual([['g1', 'g2', 't'], ['solo']]);
    const out = alignSelection(els, ids('g1', 'g2', 'solo'), 'left');
    expect(get(out, 'g1').x).toBe(0);
    expect(get(out, 'g2').x).toBe(150); // kept its offset inside the group
    expect(get(out, 't').x).toBe(20);
    expect(get(out, 'solo').x).toBe(0);
  });
  it('treats groups below the one being edited as units', () => {
    const els = scene(rect({ id: 'a', x: 0, groupIds: ['inner', 'outer'] }), rect({ id: 'b', x: 50, groupIds: ['inner', 'outer'] }), rect({ id: 'c', x: 300, y: 300, groupIds: ['outer'] }));
    expect(moveUnits(els, ids('a', 'b', 'c'), 'outer')).toHaveLength(2);
    expect(get(alignSelection(els, ids('a', 'b', 'c'), 'left', 'outer'), 'c').x).toBe(0);
  });
  it('drags bound arrow ends along, and moves an arrow whose both ends moved', () => {
    const els = scene(
      rect({ id: 's', x: 0, y: 0, boundElements: [{ type: 'arrow', id: 'ar' }] }),
      rect({ id: 'e', x: 300, y: 300, boundElements: [{ type: 'arrow', id: 'ar' }] }),
      arrow({ id: 'ar', x: 100, y: 50, points: [[0, 0], [200, 250]], startBinding: { elementId: 's', focus: 0, gap: 1 }, endBinding: { elementId: 'e', focus: 0, gap: 1 } }),
    );
    const out = alignSelection(els, ids('s', 'e'), 'top'); // e moves up by 300; s stays
    const a = get(out, 'ar') as El & { points: number[][] };
    expect(a.x).toBe(100); expect(a.y).toBe(50);
    expect(a.points).toEqual([[0, 0], [200, -50]]);
    expect(a.height).toBe(50);
    expect(a.version).toBe(2);
  });
  it('keeps elbow arrows orthogonal', () => {
    const els = scene(
      rect({ id: 's', x: 0, y: 0 }), rect({ id: 'e', x: 300, y: 300 }),
      arrow({ id: 'ar', elbowed: true, roundness: null, x: 100, y: 50, points: [[0, 0], [100, 0], [100, 250], [200, 250]], startBinding: { elementId: 's', focus: 0, gap: 1, fixedPoint: [1, 0.5] }, endBinding: { elementId: 'e', focus: 0, gap: 1, fixedPoint: [0, 0.5] }, fixedSegments: [], startIsSpecial: false, endIsSpecial: false }),
    );
    const a = get(alignSelection(els, ids('s', 'e'), 'left'), 'ar') as El & { points: number[][]; fixedSegments: unknown };
    for (let i = 1; i < a.points.length; i++) expect(a.points[i][0] === a.points[i - 1][0] || a.points[i][1] === a.points[i - 1][1]).toBe(true);
    expect(a.points.at(-1)).toEqual([-100, 250]);
    expect(a.fixedSegments).toBeNull();
    expect(elbowRoute([0, 40])).toEqual([[0, 0], [0, 40]]);
  });
  it('moves an arrow label with its arrow', () => {
    const els = scene(
      rect({ id: 's', x: 0 }), rect({ id: 'e', x: 300, y: 200 }),
      arrow({ id: 'ar', x: 100, y: 50, points: [[0, 0], [200, 150]], boundElements: [{ type: 'text', id: 'lbl' }], startBinding: { elementId: 's', focus: 0, gap: 1 }, endBinding: { elementId: 'e', focus: 0, gap: 1 } }),
      text({ id: 'lbl', x: 180, y: 110, containerId: 'ar' }),
    );
    const out = alignSelection(els, ids('s', 'e'), 'top'); // e moves up 200: midpoint moves up 100
    expect(get(out, 'lbl').y).toBe(10);
  });
  it('moves frames with their contents, by the frame edges', () => {
    const els = scene(rect({ id: 'kid', x: 520, y: 20, width: 500, frameId: 'f' }), frame({ id: 'f', x: 500, y: 0 }), rect({ id: 'r', x: 0, y: 400 }));
    const out = alignSelection(els, ids('f', 'r'), 'left');
    expect(get(out, 'f').x).toBe(0);
    expect(get(out, 'kid').x).toBe(20);
    expect(get(out, 'r').x).toBe(0);
  });
  it('takes an element out of a frame it no longer touches', () => {
    const els = scene(rect({ id: 'kid', x: 10, y: 10, width: 50, height: 50, frameId: 'f' }), frame({ id: 'f', x: 0, y: 0 }), rect({ id: 'far', x: 0, y: 1000 }));
    const out = alignSelection(els, ids('kid', 'far'), 'bottom');
    expect(get(out, 'kid').frameId).toBeNull();
  });
});

describe('distributeSelection', () => {
  it('makes the gaps equal and keeps the outermost in place', () => {
    const els = scene(rect({ id: 'a', x: 0, width: 10 }), rect({ id: 'b', x: 15, width: 10 }), rect({ id: 'c', x: 100, width: 10 }));
    const out = distributeSelection(els, ids('a', 'b', 'c'), 'x');
    expect([get(out, 'a').x, get(out, 'b').x, get(out, 'c').x]).toEqual([0, 50, 100]);
    expect(get(out, 'a')).toBe(els[0]);
  });
  it('works vertically and sorts by centre', () => {
    const els = scene(rect({ id: 'low', y: 300, height: 20 }), rect({ id: 'top', y: 0, height: 20 }), rect({ id: 'mid', y: 40, height: 20 }));
    const out = distributeSelection(els, ids('low', 'top', 'mid'), 'y');
    expect(get(out, 'mid').y).toBe(150);
  });
  it('spreads centres when the units overlap too much for gaps', () => {
    const els = scene(rect({ id: 'a', x: 0, width: 100 }), rect({ id: 'b', x: 10, width: 100 }), rect({ id: 'c', x: 40, width: 100 }));
    const out = distributeSelection(els, ids('a', 'b', 'c'), 'x');
    expect(get(out, 'b').x + 50).toBeCloseTo(70); // centres 50, 70, 90
  });
  it('needs three units', () => {
    const els = scene(rect({ id: 'a' }), rect({ id: 'b', x: 500 }));
    expect(distributeSelection(els, ids('a', 'b'), 'x')[1]).toBe(els[1]);
  });
});

/* ---------- z-order ---------- */

describe('reorder', () => {
  const abcd = () => scene(rect({ id: 'a' }), rect({ id: 'b' }), rect({ id: 'c' }), rect({ id: 'd' }));
  it('moves one step or all the way, with valid indices', () => {
    const cases: Array<[Parameters<typeof reorder>[2], string[]]> = [
      ['front', ['a', 'c', 'd', 'b']], ['back', ['b', 'a', 'c', 'd']], ['forward', ['a', 'c', 'b', 'd']], ['backward', ['b', 'a', 'c', 'd']],
    ];
    for (const [op, want] of cases) {
      const out = reorder(abcd(), ids('b'), op);
      expect(order(out), op).toEqual(want);
      expect(indicesValid(out), op).toBe(true);
      expect(get(out, 'b').version, op).toBe(2);
      expect(get(out, 'a').version, op).toBe(1);
    }
  });
  it('is a no-op (same objects) when already there', () => {
    const els = abcd();
    const out = reorder(els, ids('d'), 'front');
    expect(out.every((e, i) => e === els[i])).toBe(true);
  });
  it('steps over a whole group, and over a container with its text', () => {
    const els = scene(rect({ id: 'a' }), rect({ id: 'g1', groupIds: ['G'] }), rect({ id: 'g2', groupIds: ['G'] }), rect({ id: 'd' }));
    expect(order(reorder(els, ids('a'), 'forward'))).toEqual(['g1', 'g2', 'a', 'd']);
    const els2 = scene(rect({ id: 'a' }), rect({ id: 'box', boundElements: [{ type: 'text', id: 't' }] }), text({ id: 't', containerId: 'box' }), rect({ id: 'd' }));
    expect(order(reorder(els2, ids('a'), 'forward'))).toEqual(['box', 't', 'a', 'd']);
  });
  it('moves a container together with its bound text', () => {
    const els = scene(rect({ id: 'box', boundElements: [{ type: 'text', id: 't' }] }), text({ id: 't', containerId: 'box' }), rect({ id: 'x' }));
    expect(order(reorder(els, ids('box'), 'front'))).toEqual(['x', 'box', 't']);
  });
  it('keeps an element inside its frame when sent to the front', () => {
    const els = scene(rect({ id: 'c1', frameId: 'f' }), rect({ id: 'c2', frameId: 'f' }), frame({ id: 'f' }), rect({ id: 'z' }));
    const out = reorder(els, ids('c1'), 'front');
    expect(order(out)).toEqual(['c2', 'f', 'c1', 'z']);
    expect(indicesValid(out)).toBe(true);
  });
  it('steps over a whole frame and moves a selected frame with its contents', () => {
    const els = scene(rect({ id: 'a' }), rect({ id: 'c1', frameId: 'f' }), frame({ id: 'f' }), rect({ id: 'z' }));
    expect(order(reorder(els, ids('a'), 'forward'))).toEqual(['c1', 'f', 'a', 'z']);
    expect(order(reorder(els, ids('f'), 'front'))).toEqual(['a', 'z', 'c1', 'f']);
  });
  it('stays inside the group being edited', () => {
    const els = scene(rect({ id: 'x' }), rect({ id: 'g1', groupIds: ['G'] }), rect({ id: 'g2', groupIds: ['G'] }), rect({ id: 'y' }));
    expect(order(reorder(els, ids('g1'), 'front', 'G'))).toEqual(['x', 'g2', 'g1', 'y']);
    expect(order(reorder(els, ids('g1'), 'backward', 'G'))).toEqual(['x', 'g1', 'g2', 'y']);
  });
});

/* ---------- group / lock / duplicate / delete ---------- */

describe('groupSelection / ungroupSelection', () => {
  it('groups, makes the members contiguous and selects the group', () => {
    const els = scene(rect({ id: 'a' }), rect({ id: 'x' }), rect({ id: 'b', boundElements: [{ type: 'text', id: 't' }] }), text({ id: 't', containerId: 'b' }), rect({ id: 'y' }));
    const r = groupSelection(els, ids('a', 'b'), null, 'NEW')!;
    expect(order(r.elements)).toEqual(['x', 'a', 'b', 't', 'y']);
    for (const id of ['a', 'b', 't']) expect(get(r.elements, id).groupIds).toEqual(['NEW']);
    expect(get(r.elements, 'x').groupIds).toEqual([]);
    expect(r.selectedElementIds).toEqual({ a: true, b: true });
    expect(r.selectedGroupIds).toEqual({ NEW: true });
    expect(indicesValid(r.elements)).toBe(true);
  });
  it('nests inside the group being edited', () => {
    const els = scene(rect({ id: 'a', groupIds: ['outer'] }), rect({ id: 'b', groupIds: ['outer'] }), rect({ id: 'c', groupIds: ['outer'] }));
    const r = groupSelection(els, ids('a', 'b'), 'outer', 'NEW')!;
    expect(get(r.elements, 'a').groupIds).toEqual(['NEW', 'outer']);
    expect(get(r.elements, 'c').groupIds).toEqual(['outer']);
    const els2 = scene(rect({ id: 'a', groupIds: ['i1', 'outer'] }), rect({ id: 'b', groupIds: ['outer'] }));
    expect(get(groupSelection(els2, ids('a', 'b'), 'outer', 'NEW')!.elements, 'a').groupIds).toEqual(['i1', 'NEW', 'outer']);
    // Already grouped together below the edited group: nothing to do.
    const els3 = scene(rect({ id: 'a', groupIds: ['i1', 'outer'] }), rect({ id: 'b', groupIds: ['i1', 'outer'] }));
    expect(groupSelection(els3, ids('a', 'b'), 'outer')).toBeNull();
    expect(groupSelection(els3, ids('a', 'b'))).toBeNull();
  });
  it('refuses one element, or a frame with its own contents', () => {
    expect(groupSelection(scene(rect({ id: 'a' })), ids('a'))).toBeNull();
    expect(groupSelection(scene(rect({ id: 'k', frameId: 'f' }), frame({ id: 'f' })), ids('k', 'f'))).toBeNull();
  });
  it('takes elements out of frames when grouping across frames', () => {
    const els = scene(rect({ id: 'k', frameId: 'f' }), frame({ id: 'f' }), rect({ id: 'o' }));
    expect(get(groupSelection(els, ids('k', 'o'))!.elements, 'k').frameId).toBeNull();
  });
  it('ungroups the selected group and selects what is left grouped', () => {
    const els = scene(rect({ id: 'a', groupIds: ['inner', 'outer'] }), rect({ id: 'b', groupIds: ['inner', 'outer'] }), rect({ id: 'c', groupIds: ['outer'] }));
    const r = ungroupSelection(els, ids('a', 'b', 'c'), { outer: true })!;
    expect(get(r.elements, 'a').groupIds).toEqual(['inner']);
    expect(get(r.elements, 'c').groupIds).toEqual([]);
    expect(r.selectedGroupIds).toEqual({ inner: true });
    expect(r.selectedElementIds).toEqual({ a: true, b: true, c: true });
  });
  it('works out the group when Excalidraw did not record one', () => {
    const els = scene(rect({ id: 'a', groupIds: ['G'] }), rect({ id: 'b', groupIds: ['G'] }), rect({ id: 'c' }));
    expect(fullySelectedGroups(els, ids('a', 'b'))).toEqual({ G: true });
    expect(fullySelectedGroups(els, ids('a'))).toEqual({});
    expect(get(ungroupSelection(els, ids('a', 'b'))!.elements, 'a').groupIds).toEqual([]);
    expect(ungroupSelection(els, ids('c'))).toBeNull();
  });
});

describe('lock', () => {
  it('locks when anything is unlocked, unlocks when all are locked, frames included', () => {
    const els = scene(frame({ id: 'f' }), rect({ id: 'k', frameId: 'f' }), rect({ id: 'z' }));
    const locked = toggleLock(els, ids('f'))!;
    expect(get(locked, 'f').locked).toBe(true);
    expect(get(locked, 'k').locked).toBe(true);
    expect(get(locked, 'z')).toBe(els[2]);
    expect(get(toggleLock(locked, ids('f'))!, 'k').locked).toBe(false);
    expect(toggleLock(els, ids())).toBeNull();
  });
  it('unlocks everything and selects it', () => {
    const els = scene(rect({ id: 'a', locked: true }), rect({ id: 'b' }), rect({ id: 'c', locked: true, isDeleted: true }));
    const r = unlockAll(els)!;
    expect(get(r.elements, 'a').locked).toBe(false);
    expect(get(r.elements, 'c').locked).toBe(true);
    expect(r.selectedElementIds).toEqual({ a: true });
    expect(unlockAll(r.elements)).toBeNull();
  });
});

describe('duplicateSelection', () => {
  it('copies with offset, fresh ids, consistent groups, containers, bindings and frames', () => {
    const els = scene(
      frame({ id: 'f' }),
      rect({ id: 'box', frameId: 'f', groupIds: ['G'], boundElements: [{ type: 'text', id: 't' }, { type: 'arrow', id: 'ar' }, { type: 'arrow', id: 'ext' }] }),
      text({ id: 't', containerId: 'box', frameId: 'f', groupIds: ['G'] }),
      rect({ id: 'other', groupIds: ['G'], boundElements: [{ type: 'arrow', id: 'ar' }] }),
      arrow({ id: 'ar', groupIds: ['G'], startBinding: { elementId: 'box', focus: 0, gap: 1 }, endBinding: { elementId: 'outside', focus: 0, gap: 1 } }),
      rect({ id: 'outside' }),
      rect({ id: 'top' }),
    );
    const r = duplicateSelection(els, ids('box', 'other', 'ar'))!;
    const copies = r.elements.filter((e) => !els.some((o) => o.id === e.id));
    expect(copies).toHaveLength(4); // box, t, other, ar
    const box = copies.find((c) => c.type === 'rectangle' && (c.boundElements?.length ?? 0) > 1)! as El & Record<string, unknown>;
    const t = copies.find((c) => c.type === 'text')! as El & { containerId: string };
    const ar = copies.find((c) => c.type === 'arrow')! as El & { startBinding: { elementId: string } | null; endBinding: unknown };
    expect(box.x).toBe(10); expect(box.y).toBe(10);
    expect(t.containerId).toBe(box.id);
    expect(box.boundElements).toEqual([{ type: 'text', id: t.id }, { type: 'arrow', id: ar.id }]);
    expect(ar.startBinding?.elementId).toBe(box.id);
    expect(ar.endBinding).toBeNull();
    expect(box.frameId).toBe('f'); // the frame was not copied: the copy stays in it
    const g = box.groupIds[0];
    expect(g).not.toBe('G');
    expect(copies.every((c) => c.groupIds[0] === g)).toBe(true);
    expect(order(r.elements).slice(-2)).toEqual(['outside', 'top']); // copies sit just above the originals
    expect(indicesValid(r.elements)).toBe(true);
    expect(Object.keys(r.selectedElementIds).sort()).toEqual([ar.id, box.id, copies.find((c) => c.id !== box.id && c.type === 'rectangle')!.id].sort());
    expect(r.selectedGroupIds).toEqual({ [g]: true });
    expect(new Set(r.elements.map((e) => e.id)).size).toBe(r.elements.length);
  });
  it('copies a frame with its contents into the new frame', () => {
    const els = scene(rect({ id: 'k', frameId: 'f' }), frame({ id: 'f' }));
    const r = duplicateSelection(els, ids('f'))!;
    const f2 = r.elements.find((e) => e.type === 'frame' && e.id !== 'f')!;
    const k2 = r.elements.find((e) => e.type === 'rectangle' && e.id !== 'k')!;
    expect(k2.frameId).toBe(f2.id);
    expect(r.selectedElementIds).toEqual({ [f2.id]: true });
  });
  it('returns null with nothing selected', () => expect(duplicateSelection(scene(rect({ id: 'a' })), ids())).toBeNull());
});

describe('deleteSelection', () => {
  it('deletes with bound text and frame contents, unbinding arrows and cleaning references', () => {
    const els = scene(
      rect({ id: 'box', boundElements: [{ type: 'text', id: 't' }, { type: 'arrow', id: 'ar' }] }),
      text({ id: 't', containerId: 'box' }),
      rect({ id: 'end', boundElements: [{ type: 'arrow', id: 'ar' }] }),
      arrow({ id: 'ar', startBinding: { elementId: 'box', focus: 0, gap: 1 }, endBinding: { elementId: 'end', focus: 0, gap: 1 } }),
      frame({ id: 'f' }), rect({ id: 'k', frameId: 'f' }), rect({ id: 'lockedKid', frameId: 'f', locked: true }),
    );
    const out = deleteSelection(els, ids('box', 'f'))!;
    for (const id of ['box', 't', 'f', 'k']) expect(get(out, id).isDeleted, id).toBe(true);
    expect(get(out, 'lockedKid').isDeleted).toBe(false);
    expect(get(out, 'lockedKid').frameId).toBeNull();
    expect(get(out, 'ar').isDeleted).toBe(false);
    expect(get(out, 'ar').startBinding).toBeNull();
    expect(get(out, 'ar').endBinding).toEqual({ elementId: 'end', focus: 0, gap: 1 });
    expect(get(out, 'end')).toBe(els[2]);
  });
  it('removes a deleted arrow from the shapes it was bound to', () => {
    const els = scene(rect({ id: 's', boundElements: [{ type: 'arrow', id: 'ar' }] }), arrow({ id: 'ar', startBinding: { elementId: 's', focus: 0, gap: 1 } }));
    expect(get(deleteSelection(els, ids('ar'))!, 's').boundElements).toBeNull();
  });
  it('returns null when there is nothing to delete', () => {
    expect(deleteSelection(scene(rect({ id: 'a', locked: true })), ids('a'))).toBeNull();
  });
});

/* ---------- style ---------- */

describe('applyStyle', () => {
  const els = () => scene(
    rect({ id: 'box', boundElements: [{ type: 'text', id: 't' }] }),
    text({ id: 't', containerId: 'box' }),
    rect({ id: 'dia', type: 'diamond' }),
    arrow({ id: 'ar' }),
    arrow({ id: 'elbow', elbowed: true, roundness: null, fixedSegments: [], startIsSpecial: false, endIsSpecial: false }),
    text({ id: 'free', x: 100, y: 100, width: 40, height: 25, textAlign: 'center' }),
    frame({ id: 'f' }),
  );
  it('applies stroke colour to shapes and their bound text, not to frames', () => {
    const r = applyStyle(els(), ids('box', 'f'), { strokeColor: '#e03131' });
    expect(get(r.elements, 'box').strokeColor).toBe('#e03131');
    expect(get(r.elements, 't').strokeColor).toBe('#e03131');
    expect(get(r.elements, 'f').strokeColor).toBe('#1e1e1e');
    expect(r.appState).toEqual({ currentItemStrokeColor: '#e03131' });
    expect(r.changed).toBe(2);
  });
  it('applies the background only where it shows', () => {
    const r = applyStyle(els(), ids('box', 'free', 'ar'), { backgroundColor: '#a5d8ff', fillStyle: 'hachure' });
    expect(get(r.elements, 'box').backgroundColor).toBe('#a5d8ff');
    expect(get(r.elements, 'box').fillStyle).toBe('hachure');
    expect(get(r.elements, 'free').version).toBe(1);
    expect(get(r.elements, 'ar').version).toBe(1);
  });
  it('re-seeds on sloppiness and picks the right roundness kind', () => {
    const r = applyStyle(els(), ids('box', 'dia'), { roughness: 2, roundness: 'round' });
    expect(get(r.elements, 'box').roughness).toBe(2);
    expect(get(r.elements, 'box').seed).not.toBe(7);
    expect(get(r.elements, 'box').roundness).toEqual({ type: 3 });
    expect(get(r.elements, 'dia').roundness).toEqual({ type: 2 });
    expect(get(applyStyle(r.elements, ids('box'), { roundness: 'sharp' }).elements, 'box').roundness).toBeNull();
  });
  it('flags text that needs measuring, and sets the family line height', () => {
    const r = applyStyle(els(), ids('box', 'free'), { fontSize: 36, fontFamily: 6 });
    expect(r.remeasure.sort()).toEqual(['free', 't']);
    expect(r.resized.sort()).toEqual(['free', 't']);
    expect(get(r.elements, 'free').fontSize).toBe(36);
    expect(get(r.elements, 't').lineHeight).toBe(1.35);
    expect(r.appState).toEqual({ currentItemFontSize: 36, currentItemFontFamily: 6 });
    const a = applyStyle(els(), ids('box'), { textAlign: 'right', verticalAlign: 'bottom' });
    expect(a.remeasure).toEqual(['t']);
    expect(a.resized).toEqual([]);
    expect(get(a.elements, 't').verticalAlign).toBe('bottom');
    expect(get(applyStyle(els(), ids('free'), { verticalAlign: 'bottom' }).elements, 'free').version).toBe(1); // only bound text
  });
  it('sets arrowheads and arrow types; an elbow cannot be created here', () => {
    const r = applyStyle(els(), ids('ar', 'elbow', 'box'), { startArrowhead: 'dot', endArrowhead: null, arrowType: 'sharp' });
    expect(get(r.elements, 'ar').startArrowhead).toBe('dot');
    expect(get(r.elements, 'ar').endArrowhead).toBeNull();
    expect(get(r.elements, 'ar').roundness).toBeNull();
    expect(get(r.elements, 'elbow').elbowed).toBe(false);
    expect(get(r.elements, 'elbow').fixedSegments).toBeNull();
    expect(get(r.elements, 'box').startArrowhead).toBeUndefined();
    expect(get(applyStyle(els(), ids('ar'), { arrowType: 'elbow' }).elements, 'ar').version).toBe(1);
    expect(get(applyStyle(els(), ids('elbow'), { arrowType: 'round' }).elements, 'elbow').roundness).toEqual({ type: 2 });
  });
  it('skips values that are already set and only touches the selection', () => {
    const before = els();
    const r = applyStyle(before, ids('box'), { strokeColor: '#1e1e1e', opacity: 100 });
    expect(r.changed).toBe(0);
    expect(r.elements.every((e, i) => e === before[i])).toBe(true);
    const r2 = applyStyle(before, ids(), { opacity: 50 });
    expect(r2.changed).toBe(0);
    expect(r2.appState).toEqual({ currentItemOpacity: 50 });
  });
  it('maps every key to its currentItem default', () => {
    expect(currentItemPatch({ roundness: 'sharp', arrowType: 'elbow', verticalAlign: 'top', endArrowhead: 'bar' })).toEqual({ currentItemRoundness: 'sharp', currentItemArrowType: 'elbow', currentItemEndArrowhead: 'bar' });
  });
});

describe('applyTextMetrics', () => {
  it('re-anchors resized free text by its alignment, like Excalidraw', () => {
    for (const [align, x] of [['left', 100], ['center', 80], ['right', 60]] as const) {
      const before = text({ id: 'free', x: 100, y: 100, width: 40, height: 25, textAlign: align });
      const styled = bump(before, { fontSize: 36 });
      const m = new Map<string, TextMetrics>([['free', { text: 'hi', width: 80, height: 45, lineHeight: 1.25 }]]);
      const [out] = applyTextMetrics([styled], new Map([['free', before]]), m, ids('free'));
      expect(out.x, align).toBe(x);
      expect(out.y).toBe(90);
      expect(out.width).toBe(80);
      expect(out.height).toBe(45);
    }
  });
  it('keeps the corner when only the family changed, and the width of fixed-width text', () => {
    const before = text({ id: 'a', x: 5, y: 6, textAlign: 'center' });
    const [out] = applyTextMetrics([before], new Map([['a', before]]), new Map([['a', { text: 'hi', width: 70, height: 30 }]]));
    expect([out.x, out.y, out.width]).toEqual([5, 6, 70]);
    const fixed = text({ id: 'b', autoResize: false, width: 120 });
    const [out2] = applyTextMetrics([fixed], new Map(), new Map([['b', { text: 'a long\nline', width: 118, height: 50 }]]));
    expect(out2.width).toBe(120);
    expect((out2 as El & { text: string }).text).toBe('a long\nline');
  });
  it('places bound text and grows its container', () => {
    const els = scene(rect({ id: 'box', width: 100, height: 40, boundElements: [{ type: 'text', id: 't' }] }), text({ id: 't', containerId: 'box' }));
    const out = applyTextMetrics(els, new Map(), new Map([['t', { text: 'big', width: 90, height: 60, x: 5, y: 7, container: { width: 100, height: 70 } }]]));
    expect([get(out, 't').x, get(out, 't').y, get(out, 't').height]).toEqual([5, 7, 60]);
    expect(get(out, 'box').height).toBe(70);
    expect(get(out, 'box').width).toBe(100);
  });
});

describe('readStyle', () => {
  const app = { currentItemStrokeColor: '#2f9e44', currentItemFontSize: 28, currentItemEndArrowhead: null, selectedElementIds: {} };
  it('shows the next-shape defaults with nothing selected', () => {
    const s = readStyle(scene(rect({ id: 'a', locked: true })), app);
    expect(s.count).toBe(0);
    expect(s.values.strokeColor).toBe('#2f9e44');
    expect(s.values.fontSize).toBe(28);
    expect(s.values.endArrowhead).toBeNull();
    expect(Object.values(s.applies).every(Boolean)).toBe(true);
    expect(s.lockedInScene).toBe(1);
    expect(s.tool).toBeNull();
  });
  it('narrows the controls to the active drawing tool', () => {
    const arrowTool = readStyle([], { ...app, activeTool: { type: 'arrow' } as never });
    expect(arrowTool.tool).toBe('arrow');
    expect(arrowTool.applies.endArrowhead).toBe(true);
    expect(arrowTool.applies.backgroundColor).toBe(false);
    expect(arrowTool.applies.fontSize).toBe(false);
    const textTool = readStyle([], { ...app, activeTool: { type: 'text' } as never });
    expect(textTool.applies.fontSize).toBe(true);
    expect(textTool.applies.verticalAlign).toBe(false);
    expect(textTool.applies.strokeWidth).toBe(false);
    expect(readStyle([], { ...app, activeTool: { type: 'hand' } as never }).applies.fontSize).toBe(true);
  });
  it('shows common values, null for mixed, and only the controls that apply', () => {
    const els = scene(rect({ id: 'a', strokeColor: '#e03131', boundElements: [{ type: 'text', id: 't' }] }), text({ id: 't', containerId: 'a', strokeColor: '#e03131' }), rect({ id: 'b', strokeColor: '#1971c2' }));
    const one = readStyle(els, { ...app, selectedElementIds: { a: true } });
    expect(one.values.strokeColor).toBe('#e03131');
    expect(one.applies.fontSize).toBe(true); // through the bound text
    expect(one.applies.startArrowhead).toBe(false);
    expect(one.mixed.strokeColor).toBe(false);
    const two = readStyle(els, { ...app, selectedElementIds: { a: true, b: true } });
    expect(two.values.strokeColor).toBeNull();
    expect(two.mixed.strokeColor).toBe(true);
    expect(two.units).toBe(2);
    expect(two.canGroup).toBe(true);
    expect(two.canUngroup).toBe(false);
  });
  it('tells "no arrowhead" apart from mixed arrowheads', () => {
    const els = scene(arrow({ id: 'p' }), arrow({ id: 'q' }), arrow({ id: 'r', startArrowhead: 'dot' }));
    const same = readStyle(els, { selectedElementIds: { p: true, q: true } });
    expect(same.values.startArrowhead).toBeNull();
    expect(same.mixed.startArrowhead).toBe(false);
    const mix = readStyle(els, { selectedElementIds: { p: true, r: true } });
    expect(mix.values.startArrowhead).toBeNull();
    expect(mix.mixed.startArrowhead).toBe(true);
    expect(mix.mixed.endArrowhead).toBe(false);
    expect(mix.values.endArrowhead).toBe('arrow');
  });
  it('knows about groups, locks and frames', () => {
    const els = scene(rect({ id: 'a', groupIds: ['G'] }), rect({ id: 'b', groupIds: ['G'] }), frame({ id: 'f', locked: true }));
    const s = readStyle(els, { selectedElementIds: { a: true, b: true }, selectedGroupIds: { G: true } });
    expect(s.canUngroup).toBe(true);
    expect(s.canGroup).toBe(false);
    expect(s.units).toBe(1);
    const f = readStyle(els, { selectedElementIds: { f: true } });
    expect(f.hasFrame).toBe(true);
    expect(f.allLocked).toBe(true);
    expect(f.applies.strokeColor).toBe(false);
  });
});

/* ---------- frames ---------- */

describe('frames', () => {
  it('orders frames as you read: rows top to bottom, each row left to right', () => {
    const els = scene(
      frame({ id: 'r2c2', x: 500, y: 410 }), frame({ id: 'r1c2', x: 500, y: 12 }), frame({ id: 'r1c1', x: 0, y: 0 }),
      frame({ id: 'r2c1', x: 0, y: 400 }), frame({ id: 'r1c3', x: 1000, y: -20 }), frame({ id: 'gone', isDeleted: true }), rect({ id: 'notAFrame' }),
      rect({ id: 'ai', type: 'magicframe', name: null, x: 0, y: 900 }),
    );
    expect(framesInOrder(els).map((f) => f.id)).toEqual(['r1c1', 'r1c2', 'r1c3', 'r2c1', 'r2c2', 'ai']);
  });
  it('starts a new row below the middle of the row', () => {
    const items = [{ id: 'a', x: 0, y: 0, width: 10, height: 100 }, { id: 'b', x: 50, y: 49, width: 10, height: 10 }, { id: 'c', x: 20, y: 51, width: 10, height: 10 }];
    expect(readingOrder(items).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });
  it('labels frames', () => {
    expect(frameLabel({ name: '  Login  ', type: 'frame' }, 0)).toBe('Login');
    expect(frameLabel({ name: null, type: 'frame' }, 2)).toBe('Frame 3');
    expect(frameLabel({ name: '', type: 'magicframe' }, 0)).toBe('AI frame 1');
  });
  it('signature changes with what is in the frame, not with things far away', () => {
    const els = scene(frame({ id: 'f' }), rect({ id: 'in', x: 10, y: 10, width: 10, height: 10 }), rect({ id: 'far', x: 5000 }));
    const s = frameSignature(els, els[0]);
    expect(frameSignature(els.map((e) => (e.id === 'far' ? bump(e, { x: 6000 }) : e)), els[0])).toBe(s);
    expect(frameSignature(els.map((e) => (e.id === 'in' ? bump(e, { x: 20 }) : e)), els[0])).not.toBe(s);
  });
  it('renames a frame', () => {
    const els = scene(frame({ id: 'f' }), rect({ id: 'r' }));
    const out = renameFrame(els, 'f', '  Step   one ');
    expect(get(out, 'f').name).toBe('Step one');
    expect(get(out, 'r')).toBe(els[1]);
    expect(get(renameFrame(out, 'f', '   '), 'f').name).toBeNull();
    expect(renameFrame(out, 'f', 'Step one')[0]).toBe(out[0]);
  });
});

/* ---------- images, files ---------- */

describe('inserting elements', () => {
  it('finds the topmost frame that wholly contains a box', () => {
    const els = scene(frame({ id: 'big', x: 0, y: 0, width: 1000, height: 1000 }), frame({ id: 'small', x: 100, y: 100, width: 200, height: 200 }), frame({ id: 'gone', isDeleted: true, width: 5000, height: 5000 }));
    expect(frameContaining(els, { minX: 120, minY: 120, maxX: 180, maxY: 180 })?.id).toBe('small');
    expect(frameContaining(els, { minX: 50, minY: 50, maxX: 180, maxY: 180 })?.id).toBe('big');
    expect(frameContaining(els, { minX: 900, minY: 900, maxX: 1100, maxY: 1100 })).toBeNull();
  });
  it('adds on top, or just below its frame, with a valid index', () => {
    const els = scene(rect({ id: 'a' }), frame({ id: 'f' }), rect({ id: 'b' }));
    const top = insertElement(els, rect({ id: 'new', index: 'a0' }));
    expect(order(top)).toEqual(['a', 'f', 'b', 'new']);
    expect(indicesValid(top)).toBe(true);
    const inFrame = insertElement(els, rect({ id: 'kid', frameId: 'f' }));
    expect(order(inFrame)).toEqual(['a', 'kid', 'f', 'b']);
    expect(indicesValid(inFrame)).toBe(true);
    expect(inFrame[0]).toBe(els[0]);
  });
});

describe('image placement', () => {
  it('fits within the box without enlarging', () => {
    expect(fitWithin(1800, 900)).toEqual({ width: 900, height: 450 });
    expect(fitWithin(1080, 2400)).toEqual({ width: 540, height: 1200 });
    expect(fitWithin(300, 200)).toEqual({ width: 300, height: 200 });
    expect(fitWithin(0, 0)).toEqual({ width: 400, height: 300 });
  });
  it('downscales only big images', () => {
    expect(downscaleSize(1000, 800)).toBeNull();
    expect(downscaleSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(downscaleSize(1080, 4000)).toEqual({ width: 518, height: 1920 });
  });
  it('finds the scene point at the centre of the view', () => {
    expect(viewportCenter({ scrollX: 0, scrollY: 0, width: 1000, height: 600, zoom: { value: 1 } })).toEqual({ x: 500, y: 300 });
    expect(viewportCenter({ scrollX: -100, scrollY: 50, width: 1000, height: 600, zoom: { value: 2 } })).toEqual({ x: 350, y: 100 });
  });
  it('formats sizes and download names', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3.5 * 1024 * 1024)).toBe('3.5 MB');
    expect(formatBytes(30 * 1024 * 1024)).toBe('30 MB');
    expect(downloadName('Login flow', 'Step: 1/2', 'png')).toBe('Login flow - Step 1 2.png');
    expect(downloadName('', '', 'svg')).toBe('board.svg');
  });
});

/* ---------- presenter ---------- */

describe('presenter helpers', () => {
  it('maps keys to slide actions and leaves chords alone', () => {
    expect(slideAction({ key: 'ArrowRight' })).toBe('next');
    expect(slideAction({ key: ' ' })).toBe('next');
    expect(slideAction({ key: ' ', shiftKey: true })).toBe('prev');
    expect(slideAction({ key: 'PageUp' })).toBe('prev');
    expect(slideAction({ key: 'Home' })).toBe('first');
    expect(slideAction({ key: 'End' })).toBe('last');
    expect(slideAction({ key: 'Escape' })).toBe('close');
    expect(slideAction({ key: 'l' })).toBe('laser');
    expect(slideAction({ key: 'b' })).toBe('background');
    expect(slideAction({ key: 'f' })).toBe('fullscreen');
    expect(slideAction({ key: 'g' })).toBe('overview');
    expect(slideAction({ key: 'r', ctrlKey: true })).toBeNull();
    expect(slideAction({ key: 'ArrowRight', altKey: true })).toBeNull();
    expect(slideAction({ key: 'x' })).toBeNull();
  });
  it('clamps the slide number', () => {
    expect(clampSlide(-3, 5)).toBe(0);
    expect(clampSlide(9, 5)).toBe(4);
    expect(clampSlide(2, 5)).toBe(2);
    expect(clampSlide(2, 0)).toBe(0);
  });
  it('fades the laser trail with age', () => {
    const pts = [{ x: 0, y: 0, t: 0 }, { x: 10, y: 0, t: 500 }, { x: 20, y: 0, t: 1000 }];
    expect(pruneTrail(pts, 1000)).toHaveLength(2);
    const segs = trailSegments(pts, 1000);
    expect(segs).toHaveLength(2);
    expect(segs[1].alpha).toBe(1);
    expect(segs[1].width).toBe(8);
    expect(segs[0].alpha).toBeLessThan(1);
    expect(trailSegments(pts, 5000)).toEqual([]);
  });
});

it('elements typecheck as Excalidraw elements', () => {
  const e: ExcalidrawElement = rect({ id: 'x' });
  expect(e.id).toBe('x');
});
