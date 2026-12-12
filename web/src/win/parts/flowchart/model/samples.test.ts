import { beforeAll, describe, expect, it } from 'vitest';
import mermaid from 'mermaid';
import { samples, FULL_FLOW } from './samples';
import { parseDiagram } from './parse';
import { applyEdit } from './edit';
import { STATE_END, STATE_START, type Diagram } from './types';

beforeAll(() => {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
});

interface FlowDb {
  getVertices(): Map<string, { id: string; text: string }>;
  getEdges(): { start: string; end: string; text: string; style?: string[] }[];
  getSubGraphs(): { id: string; title: string; nodes: string[]; }[];
}

async function flowDb(text: string): Promise<FlowDb> {
  return (await mermaid.mermaidAPI.getDiagramFromText(text)).db as unknown as FlowDb;
}

const isFlow = (d: Diagram) => d.kind === 'flowchart' || d.kind === 'screenflow';

describe('samples', () => {
  it('has at least 25 texts, including op outputs', () => {
    expect(Object.keys(samples).length).toBeGreaterThanOrEqual(25);
    expect(Object.keys(samples).filter((k) => k.startsWith('op ')).length).toBeGreaterThanOrEqual(15);
  });

  it.each(Object.entries(samples))('Mermaid reads %s', async (_name, text) => {
    await expect(mermaid.parse(text), text).resolves.toBeTruthy();
  });

  it.each(Object.entries(samples).filter(([k]) => !k.startsWith('not editable') && k !== 'sequence' && k !== 'gantt'))('the editor reads %s', (_name, text) => {
    const d = parseDiagram(text);
    expect(d.editable, d.why).toBe(true);
    expect(d.unknownLines).toEqual([]);
  });

  it.each(Object.entries(samples).filter(([k]) => k.startsWith('not editable') || k === 'sequence' || k === 'gantt'))('the editor declines %s', (_name, text) => {
    const d = parseDiagram(text);
    expect(d.editable).toBe(false);
    expect(d.why).toBeTruthy();
  });
});

// mermaid.parse only says a text is valid. These compare what the model read with Mermaid's own tables, so link numbers,
// labels and subgraph membership (what linkStyle renumbering and the canvas rely on) can't quietly drift from the picture.
describe('the model agrees with Mermaid\'s own tables', () => {
  const flows = Object.entries(samples).filter(([, t]) => { const d = parseDiagram(t); return d.editable && isFlow(d); });

  it.each(flows)('%s: nodes, labels and links', async (_name, text) => {
    const d = parseDiagram(text);
    const db = await flowDb(text);
    const verts = db.getVertices();
    expect(d.nodes.map((n) => n.id).sort()).toEqual([...verts.keys()].sort());
    for (const n of d.nodes) expect(n.label.replace(/#(quot|35);/g, '')).toBe(n.label);
    expect(d.edges.map((e) => [e.from, e.to])).toEqual(db.getEdges().map((e) => [e.start, e.end]));
  });

  it.each(flows)('%s: subgraphs', async (_name, text) => {
    const d = parseDiagram(text);
    const subs = (await flowDb(text)).getSubGraphs();
    const ids = new Set(subs.map((s) => s.id));
    expect(d.groups.map((g) => g.id).sort()).toEqual(subs.map((s) => s.id).sort());
    for (const s of subs) {
      const mine = d.groups.find((g) => g.id === s.id)!;
      expect(mine.label).toBe(s.title);
      expect([...mine.members].sort()).toEqual(s.nodes.filter((n) => !ids.has(n)).sort());
    }
  });

  const states = Object.entries(samples).filter(([, t]) => { const d = parseDiagram(t); return d.editable && d.kind === 'state'; });

  it.each(states)('%s: states, labels, kinds, descriptions and transitions', async (_name, text) => {
    const d = parseDiagram(text);
    const db = (await mermaid.mermaidAPI.getDiagramFromText(text)).db as unknown as {
      getRelations(): { id1: string; id2: string; relationTitle: string }[];
      getData(): { nodes: { id: string; label: string; shape: string; description?: string[] }[] };
    };
    const theirId = (id: string) => (id === STATE_START ? 'root_start' : id === STATE_END ? 'root_end' : id);
    // getData also lists notes, as made-up nodes named <state>----note-<n> and <state>----parent.
    const nodes = new Map(db.getData().nodes.filter((n) => !n.id.includes('----')).map((n) => [n.id, n]));
    expect(d.nodes.map((n) => theirId(n.id)).sort()).toEqual([...nodes.keys()].sort());
    for (const n of d.nodes) {
      const m = nodes.get(theirId(n.id))!;
      if (n.shape === 'state') {
        // Without a long name, Mermaid draws a state's first description line as its title, not the id. The model keeps
        // the contract's shape (label = the id, description = every line); this pins down that difference.
        const lines = n.description ? n.description.split('\n') : [];
        const named = !n.bareId || !lines.length;
        expect(m.label).toBe(named ? n.label : lines[0]);
        expect(m.description ?? []).toEqual(named ? lines : lines.slice(1));
      } else if (n.shape === 'choice') expect(m.shape).toBe('choice');
      else if (n.shape === 'fork' || n.shape === 'join') expect(m.shape).toMatch(/fork|join/);
    }
    const rel = db.getRelations().map((r) => [r.id1, r.id2, r.relationTitle ?? '']);
    expect(d.edges.map((e) => [theirId(e.from), theirId(e.to), e.label])).toEqual(rel);
  });

  it('a database layout\'s tables and links match', async () => {
    const text = samples['er full'];
    const db = (await mermaid.mermaidAPI.getDiagramFromText(text)).db as unknown as {
      getEntities(): Map<string, { attributes: unknown[] }>;
      getRelationships(): { roleA: string; relSpec: { cardA: string; cardB: string; relType: string } }[];
    };
    const d = parseDiagram(text);
    expect(d.nodes.map((n) => n.id).sort()).toEqual([...db.getEntities().keys()].sort());
    expect(d.edges.map((e) => e.label)).toEqual(db.getRelationships().map((r) => r.roleA));
    for (const n of d.nodes) expect(n.attributes!.length).toBe(db.getEntities().get(n.id)!.attributes.length);
  });
});

describe('linkStyle stays on the same links after an edit (read back from Mermaid)', () => {
  const styled = async (text: string) => {
    const db = await flowDb(text);
    const d = parseDiagram(text);
    return Object.fromEntries(db.getEdges().map((e, i) => [d.edges[i].id, (e.style ?? []).join(';')]));
  };

  it.each([
    ['one line', ['H->I#0']],
    ['an early link', ['A->B#0']],
    ['one link of a group', ['E->G#0']],
    ['several', ['B->C#0', 'I->J#0', 'L->M#0']],
  ])('deleteEdges %s', async (_name, gone) => {
    const out = applyEdit(FULL_FLOW, { op: 'deleteEdges', edges: gone }).text;
    const before = await styled(FULL_FLOW);
    for (const id of gone) delete before[id];
    expect(await styled(out)).toEqual(before);
  });

  it('deleteNodes', async () => {
    const out = applyEdit(FULL_FLOW, { op: 'deleteNodes', ids: ['I'] }).text;
    const before = await styled(FULL_FLOW);
    delete before['H->I#0'];
    delete before['I->J#0'];
    expect(await styled(out)).toEqual(before);
  });

  it('a label on one link of a & group', async () => {
    const out = applyEdit(FULL_FLOW, { op: 'setEdgeLabel', edge: 'F->G#0', label: 'on' }).text;
    expect(await styled(out)).toEqual(await styled(FULL_FLOW));
  });
});

describe('no edit changes what it wasn\'t asked to', () => {
  const edges = parseDiagram(FULL_FLOW).edges.map((e) => e.id);
  const ids = parseDiagram(FULL_FLOW).nodes.map((n) => n.id);

  it.each(edges)('deleting link %s leaves every other link, node, label and group', async (id) => {
    const out = applyEdit(FULL_FLOW, { op: 'deleteEdges', edges: [id] }).text;
    await expect(mermaid.parse(out), out).resolves.toBeTruthy();
    const b = parseDiagram(FULL_FLOW);
    const a = parseDiagram(out);
    // A node's first mention can move within its statement when a & group is written out, so boxes compare by id.
    const byId = (d: Diagram) => [...d.nodes].sort((x, y) => x.id.localeCompare(y.id));
    expect(byId(a)).toEqual(byId(b));
    expect(a.groups).toEqual(b.groups);
    const keep = (d: Diagram) => d.edges.map((e) => [e.from, e.to, e.label, e.rawArrow]);
    expect(keep(a)).toEqual(keep(b).filter((_, i) => b.edges[i].id !== id));
  });

  it.each(ids)('deleting box %s leaves every other box, and every link not touching it', async (id) => {
    const out = applyEdit(FULL_FLOW, { op: 'deleteNodes', ids: [id] }).text;
    await expect(mermaid.parse(out), out).resolves.toBeTruthy();
    const b = parseDiagram(FULL_FLOW);
    const a = parseDiagram(out);
    expect(a.nodes).toEqual(b.nodes.filter((n) => n.id !== id));
    const keep = (d: Diagram) => d.edges.map((e) => [e.from, e.to, e.label, e.rawArrow]);
    expect(keep(a)).toEqual(keep(b).filter((_, i) => b.edges[i].from !== id && b.edges[i].to !== id));
  });
});
