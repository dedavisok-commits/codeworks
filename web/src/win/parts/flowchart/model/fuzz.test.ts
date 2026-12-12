import { beforeAll, describe, expect, it } from 'vitest';
import mermaid from 'mermaid';
import { applyEdit } from './edit';
import { parseDiagram } from './parse';
import { STATE_END, STATE_START, type ArrowStyle, type Direction, type EditOp, type ErEnd, type NodeShape } from './types';
import { ALL_LINKS, ALL_SHAPES, FULL_ER, FULL_FLOW, FULL_STATE, SCREEN_FLOW, SEMI_FLOW, TRICKY_FLOW } from './samples';

beforeAll(() => {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
});

/** Repeatable random numbers: a failure here fails the same way next run. */
function rng(seed: number) {
  let s = seed;
  const n = (max: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % max; };
  return { n, pick: <T,>(list: readonly T[]) => list[n(list.length)] };
}

const LABELS = ['Sign in', 'Pay (card)', 'say "hi"', 'x|y', '[z]', '{w}', '50% off', 'a;b', 'a%%b', 'one', 'end', 'A & B', 'a#b', '#quot;', '`tick`', 'it\'s', 'a --> b', 'café', ''];
const FLOW_SHAPES: NodeShape[] = ['rect', 'round', 'stadium', 'subroutine', 'cylinder', 'circle', 'doublecircle', 'asymmetric', 'diamond', 'hexagon', 'parallelogram', 'parallelogramAlt', 'trapezoid', 'trapezoidAlt'];
const ARROWS: Exclude<ArrowStyle, 'other'>[] = ['arrow', 'line', 'dotted', 'dottedLine', 'thick', 'thickLine', 'invisible'];
const DIRS: Direction[] = ['TB', 'TD', 'BT', 'LR', 'RL'];
const ENDS: ErEnd[] = ['exactlyOne', 'zeroOrOne', 'zeroOrMore', 'oneOrMore'];

function randomOp(text: string, r: ReturnType<typeof rng>): EditOp {
  const d = parseDiagram(text);
  const ids = d.nodes.map((n) => n.id);
  const edges = d.edges.map((e) => e.id);
  const node = () => (ids.length ? r.pick(ids) : 'nope');
  const edge = () => (edges.length ? r.pick(edges) : 'nope');
  const label = r.pick(LABELS);
  const er = { fromEnd: r.pick(ENDS), toEnd: r.pick(ENDS), identifying: !!r.n(2) };
  const common: EditOp[] = [
    { op: 'setLabel', id: node(), label },
    { op: 'setEdgeLabel', edge: edge(), label },
    { op: 'deleteEdges', edges: [edge()] },
    { op: 'deleteNodes', ids: [node()] },
    { op: 'setDirection', direction: r.pick(DIRS) },
  ];
  if (d.kind === 'er') {
    return r.pick<EditOp>([...common,
      { op: 'addNode', label },
      { op: 'addEdge', from: node(), to: node(), label, er },
      { op: 'setErEnds', edge: edge(), er },
      { op: 'setEdgeArrow', edge: edge(), arrow: r.pick(ARROWS) },
      { op: 'setAttributes', id: node(), lines: r.pick([[], ['string name PK'], ['int a', 'decimal(10,2) b FK "note"']]) },
    ]);
  }
  if (d.kind === 'state') {
    return r.pick<EditOp>([...common,
      { op: 'addNode', label, shape: r.pick(['state', 'choice', 'fork', 'join'] as const) },
      { op: 'addEdge', from: r.pick([...ids, STATE_START]), to: r.pick([...ids, STATE_END]), label },
      { op: 'setShape', id: node(), shape: r.pick(['state', 'choice', 'fork', 'join'] as const) },
      { op: 'setDescription', id: node(), description: r.pick(['', 'one', 'one\ntwo']) },
    ]);
  }
  return r.pick<EditOp>([...common,
    { op: 'addNode', label, shape: r.pick(FLOW_SHAPES) },
    { op: 'addEdge', from: node(), to: node(), label, arrow: r.pick(ARROWS) },
    { op: 'setShape', id: node(), shape: r.pick(FLOW_SHAPES) },
    { op: 'setEdgeArrow', edge: edge(), arrow: r.pick(ARROWS) },
    { op: 'deleteEdges', edges: edges.length > 1 ? [edge(), edge()] : [edge()] },
    { op: 'deleteNodes', ids: ids.length > 1 ? [node(), node()] : [node()] },
  ]);
}

/** A plain refusal the op's own rules give. Anything else thrown (a crash, the patch guard) is a bug. */
const REFUSAL = /no box|no arrow|can't|already|keeps for itself|no label|needs a name|isn't|one kind of arrow|Only a state|always a table/;
const BUG = /twice|undefined|null|not a function|Cannot read/;

describe('random edit sequences stay valid', () => {
  it.each<[string, string, number]>([
    ['full flowchart', FULL_FLOW, 1],
    ['all shapes', ALL_SHAPES, 2],
    ['all links', ALL_LINKS, 3],
    ['; statements', SEMI_FLOW, 4],
    ['subgraphs and & chains', TRICKY_FLOW, 5],
    ['screen flow', SCREEN_FLOW, 6],
    ['full state diagram', FULL_STATE, 7],
    ['full database layout', FULL_ER, 8],
    ['windows line breaks', FULL_FLOW.replace(/\n/g, '\r\n'), 9],
    ['no final line break', FULL_STATE.trimEnd(), 10],
  ])('%s', async (_name, start, seed) => {
    // A comment inside a table's block goes with the table when the table is deleted; every other comment always stays.
    let applied = 0;
    let refused = 0;
    const comments = start.split(/\r?\n/).filter((l) => l.trim().startsWith('%%') && !l.includes('in a block'));
    for (let round = 0; round < 12; round++) {
      const r = rng(seed * 1000 + round);
      let text = start;
      for (let step = 0; step < 25; step++) {
        const op = randomOp(text, r);
        const where = `seed ${seed} round ${round} step ${step}: ${JSON.stringify(op)}\n--- before\n${text}`;
        let out: string;
        try {
          out = applyEdit(text, op).text;
        } catch (e) {
          const msg = (e as Error).message;
          expect(msg, where).not.toMatch(BUG);
          expect(msg, where).toMatch(REFUSAL);
          refused++;
          continue;
        }
        await expect(mermaid.parse(out), `${where}\n--- after\n${out}`).resolves.toBeTruthy();
        const after = parseDiagram(out);
        expect(after.editable, `${where}\n--- after\n${out}\n--- why\n${after.why}`).toBe(true);
        expect(new Set(after.edges.map((e) => e.id)).size, where).toBe(after.edges.length);
        // Comments are never touched by anything the canvas does.
        const left = out.split(/\r?\n/);
        let at = 0;
        for (const c of comments) {
          const found = left.indexOf(c, at);
          expect(found, `${where}\n--- lost comment ${c}\n${out}`).toBeGreaterThanOrEqual(0);
          at = found + 1;
        }
        text = out;
        applied++;
      }
    }
    // Most steps must really change the file, or a green run here would mean little.
    expect(applied, `${applied} applied, ${refused} refused`).toBeGreaterThan(refused * 2);
  }, 120_000);
});

describe('lines an edit must not disturb, in forms the samples don\'t have', () => {
  const block = 'accDescr {\n    Two lines\n    of words\n  }';

  it.each<[string, string, EditOp, string]>([
    ['flowchart', `flowchart LR\n  ${block}\n  A --> B\n`, { op: 'deleteEdges', edges: ['A->B#0'] }, 'flowchart LR\n  ' + block + '\n  A\n  B\n'],
    ['state', `stateDiagram-v2\n  ${block}\n  A --> B\n`, { op: 'deleteEdges', edges: ['A->B#0'] }, 'stateDiagram-v2\n  ' + block + '\n  A\n  B\n'],
    ['er', `erDiagram\n  ${block}\n  A ||--o{ B : has\n`, { op: 'deleteEdges', edges: ['A->B#0'] }, 'erDiagram\n  ' + block + '\n  A\n  B\n'],
  ])('a multi-line accDescr block in a %s', async (_name, text, op, want) => {
    expect(parseDiagram(text).editable).toBe(true);
    await expect(mermaid.parse(text)).resolves.toBeTruthy();
    expect(applyEdit(text, op).text).toBe(want);
  });

  it('a multi-line directive before the header', async () => {
    const text = '%%{\n  init: {"theme": "dark"}\n}%%\nflowchart LR\n  A --> B\n';
    const out = applyEdit(text, { op: 'addNode', label: 'C' }).text;
    expect(out).toBe('%%{\n  init: {"theme": "dark"}\n}%%\nflowchart LR\n  A --> B\n  C[C]\n');
    await expect(mermaid.parse(out)).resolves.toBeTruthy();
  });

  it('a rewritten statement on a Windows file keeps Windows line breaks throughout', () => {
    const text = 'flowchart LR\r\n  A[x] --> B[y] --> C[z]\r\n  %% note\r\n';
    const out = applyEdit(text, { op: 'deleteNodes', ids: ['B'] }).text;
    expect(out).toBe('flowchart LR\r\n  A[x]\r\n  C[z]\r\n  %% note\r\n');
    const ids = applyEdit('erDiagram\r\n  A ||--o{ B : has\r\n', { op: 'deleteEdges', edges: ['A->B#0'] }).text;
    expect(ids).toBe('erDiagram\r\n  A\r\n  B\r\n');
    const col = applyEdit('erDiagram\r\n  A { string name }\r\n', { op: 'setAttributes', id: 'A', lines: ['int a', 'int b'] }).text;
    expect(col).toBe('erDiagram\r\n  A {\r\n      int a\r\n      int b\r\n  }\r\n');
  });

  it.each<[string, string, EditOp]>([
    ['flowchart', '\uFEFFflowchart LR\n  A --> B\n', { op: 'addNode', label: 'C' }],
    ['state diagram', '\uFEFFstateDiagram-v2\n  A --> B\n', { op: 'addNode', label: 'C' }],
    ['database layout', '\uFEFFerDiagram\n  A ||--o{ B : has\n', { op: 'addNode', label: 'C' }],
  ])('a byte-order mark at the top of a %s is read past and kept', (_name, text, op) => {
    const d = parseDiagram(text);
    expect(d.editable, d.why).toBe(true);
    expect(d.header.startsWith('\uFEFF')).toBe(false);
    const out = applyEdit(text, op).text;
    expect(out.startsWith('\uFEFF')).toBe(true);
    expect(out.split('\n').length).toBe(text.split('\n').length + 1);
  });

  it('tabs stay tabs', () => {
    expect(applyEdit('flowchart LR\n\tA --> B\n', { op: 'addNode', label: 'C' }).text).toBe('flowchart LR\n\tA --> B\n\tC[C]\n');
  });

  it('a refused edit changes nothing, and the error is plain words', () => {
    const t = 'flowchart LR\n  A@{ shape: cloud }\n';
    expect(() => applyEdit(t, { op: 'setLabel', id: 'A', label: 'x' })).toThrow('The canvas can\'t change this diagram: Line 2');
  });
});
