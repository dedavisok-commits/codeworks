import { describe, it, expect } from 'vitest';
import { TEMPLATES, BOARD_CATEGORIES, labelRoom } from '../src/lib/boardTemplates.js';

type El = Record<string, unknown> & { id: string; type: string };
type Ref = { type: string; id: string };
type Binding = { elementId: string } | null;

const SHAPES = new Set(['rectangle', 'ellipse', 'diamond', 'text']);
const num = (v: unknown) => v as number;
const rect = (e: El) => ({ x0: num(e.x), y0: num(e.y), x1: num(e.x) + num(e.width), y1: num(e.y) + num(e.height) });
const inside = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) => a.x0 >= b.x0 - 0.5 && a.y0 >= b.y0 - 0.5 && a.x1 <= b.x1 + 0.5 && a.y1 <= b.y1 + 0.5;

describe('board templates', () => {
  it('have unique ids and a name, description and known category each', () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    for (const t of TEMPLATES) {
      expect(t.name.trim()).not.toBe('');
      expect(t.description.trim()).not.toBe('');
      expect(BOARD_CATEGORIES).toContain(t.category);
    }
    for (const id of ['blank', 'phone', 'tablet', 'desktop', 'wireframe', 'flowchart', 'sequence', 'architecture', 'dataflow', 'erd',
      'sitemap', 'journey', 'mindmap', 'kanban', 'uikit']) expect(TEMPLATES.map((t) => t.id)).toContain(id);
  });

  it('blank is empty', () => {
    expect(TEMPLATES.find((t) => t.id === 'blank')!.scene().elements).toEqual([]);
  });

  it('are deterministic', () => {
    for (const t of TEMPLATES) expect(JSON.stringify(t.scene())).toBe(JSON.stringify(t.scene()));
  });

  for (const t of TEMPLATES) {
    describe(t.id, () => {
      const els = t.scene().elements as El[];
      const byId = new Map(els.map((e) => [e.id, e]));

      it('has unique ids and the fields restore() expects, with finite numbers', () => {
        expect(byId.size).toBe(els.length);
        for (const e of els) {
          for (const k of ['seed', 'version', 'versionNonce']) expect(Number.isInteger(e[k]), `${e.id}.${k}`).toBe(true);
          for (const k of ['x', 'y', 'width', 'height', 'angle', 'strokeWidth', 'opacity']) expect(Number.isFinite(e[k]), `${e.id}.${k}`).toBe(true);
          expect(Array.isArray(e.groupIds)).toBe(true);
          expect(e.isDeleted).toBe(false);
          if (e.type === 'arrow' || e.type === 'line') {
            const pts = e.points as number[][];
            expect(pts.length).toBeGreaterThanOrEqual(2);
            expect(pts[0]).toEqual([0, 0]);
            for (const p of pts) for (const v of p) expect(Number.isFinite(v)).toBe(true);
          }
          if (e.type === 'text') {
            expect(typeof e.text).toBe('string');
            expect(e.originalText).toBe(e.text);
            expect(Number.isFinite(e.fontSize)).toBe(true);
          }
        }
      });

      it('has every reference pointing at an element that exists, both ways', () => {
        for (const e of els) {
          const refs = (e.boundElements as Ref[] | null) ?? [];
          expect(refs.filter((r) => r.type === 'text').length).toBeLessThanOrEqual(1);
          for (const r of refs) {
            const other = byId.get(r.id);
            expect(other, `${e.id} -> ${r.id}`).toBeDefined();
            expect(other!.type).toBe(r.type);
            if (r.type === 'text') expect(other!.containerId).toBe(e.id);
            else {
              const ends = [other!.startBinding as Binding, other!.endBinding as Binding].map((b) => b?.elementId);
              expect(ends).toContain(e.id);
            }
          }
          if (e.type === 'text' && e.containerId) {
            const c = byId.get(e.containerId as string);
            expect(c, `${e.id} container`).toBeDefined();
            expect((c!.boundElements as Ref[]).some((r) => r.type === 'text' && r.id === e.id)).toBe(true);
          }
          if (e.type === 'arrow') {
            for (const b of [e.startBinding as Binding, e.endBinding as Binding]) {
              if (!b) continue;
              const target = byId.get(b.elementId);
              expect(target, `${e.id} binds ${b.elementId}`).toBeDefined();
              expect(((target!.boundElements as Ref[] | null) ?? []).some((r) => r.type === 'arrow' && r.id === e.id)).toBe(true);
            }
          }
        }
      });

      it('has every arrow bound at both ends, tips on the shapes they bind to', () => {
        for (const e of els.filter((x) => x.type === 'arrow')) {
          const s = e.startBinding as Binding, z = e.endBinding as Binding;
          expect(s && z, e.id).toBeTruthy();
          const pts = e.points as number[][];
          const tips = [[num(e.x), num(e.y)], [num(e.x) + pts[pts.length - 1][0], num(e.y) + pts[pts.length - 1][1]]];
          [s!, z!].forEach((b, i) => {
            const r = rect(byId.get(b.elementId)!);
            const [px, py] = tips[i];
            // Within a few px of the target's box, outside its center.
            expect(px >= r.x0 - 6 && px <= r.x1 + 6 && py >= r.y0 - 6 && py <= r.y1 + 6, `${e.id} tip ${i}`).toBe(true);
          });
        }
      });

      it('fits bound labels inside their shapes', () => {
        for (const e of els.filter((x) => x.type === 'text' && x.containerId)) {
          const c = byId.get(e.containerId as string)!;
          if (c.type === 'arrow') continue;
          const room = labelRoom(c.type, num(c.width), num(c.height));
          expect(num(e.width), `${e.id} "${e.text as string}" width`).toBeLessThanOrEqual(room.w + 0.5);
          expect(num(e.height), `${e.id} "${e.text as string}" height`).toBeLessThanOrEqual(room.h + 0.5);
        }
      });

      it('has no shapes or text partly overlapping each other', () => {
        const items = els.filter((e) => SHAPES.has(e.type)).map((e) => ({ e, r: rect(e) }));
        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i].r, b = items[j].r;
            const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
            if (ix <= 0.5 || iy <= 0.5) continue;
            const nested = inside(a, b) || inside(b, a);
            expect(nested, `${items[i].e.id} ${String(items[i].e.text ?? '')} overlaps ${items[j].e.id} ${String(items[j].e.text ?? '')}`).toBe(true);
          }
        }
      });
    });
  }
});
