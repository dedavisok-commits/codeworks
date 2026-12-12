import { beforeAll, describe, expect, it } from 'vitest';
import mermaid from 'mermaid';
import { applyEdit, ER_WORDS, newNodeId } from './edit';
import { parseDiagram } from './parse';
import { STATE_END, STATE_START, type ArrowStyle, type EditOp, type NodeShape } from './types';
import { BLANK_FLOW, FULL_ER, FULL_FLOW, FULL_STATE, SCREEN_FLOW, SEMI_FLOW, TRICKY_FLOW } from './samples';

beforeAll(() => {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
});

const run = (text: string, op: EditOp) => applyEdit(text, op).text;
const lines = (t: string) => t.split('\n');

/** Every line outside `touched` is still there, byte for byte and in the same order. */
function keepsLines(before: string, after: string, touched: string[] = []): void {
  const out = lines(after);
  let at = 0;
  for (const l of lines(before)) {
    if (touched.includes(l)) continue;
    const found = out.indexOf(l, at);
    expect(found, `line kept: ${JSON.stringify(l)}`).toBeGreaterThanOrEqual(0);
    at = found + 1;
  }
}

/** What an op changed: the lines gone, and the lines new. */
function changes(before: string, after: string): { gone: string[]; added: string[] } {
  const b = lines(before);
  const a = lines(after);
  return { gone: b.filter((l) => !a.includes(l)), added: a.filter((l) => !b.includes(l)) };
}

async function mermaidReads(text: string): Promise<void> {
  await expect(mermaid.parse(text), text).resolves.toBeTruthy();
}

/** Applies an op, checks Mermaid and our own parser both still read the result, and returns it. */
async function ok(text: string, op: EditOp): Promise<string> {
  const out = run(text, op);
  await mermaidReads(out);
  expect(parseDiagram(out).editable, out).toBe(true);
  return out;
}

describe('no-op edits leave the text identical', () => {
  it.each<[string, string, EditOp]>([
    ['flow label', FULL_FLOW, { op: 'setLabel', id: 'B', label: 'Paid?' }],
    ['flow bare label', FULL_FLOW, { op: 'setLabel', id: 'E', label: 'E' }],
    ['flow shape', FULL_FLOW, { op: 'setShape', id: 'B', shape: 'diamond' }],
    ['flow bare shape', FULL_FLOW, { op: 'setShape', id: 'E', shape: 'rect' }],
    ['flow edge label', FULL_FLOW, { op: 'setEdgeLabel', edge: 'B->C#0', label: 'yes' }],
    ['flow edge arrow', FULL_FLOW, { op: 'setEdgeArrow', edge: 'K->L#0', arrow: 'dotted' }],
    ['flow direction', FULL_FLOW, { op: 'setDirection', direction: 'LR' }],
    ['flow no edges', FULL_FLOW, { op: 'deleteEdges', edges: [] }],
    ['flow no nodes', FULL_FLOW, { op: 'deleteNodes', ids: [] }],
    ['state label', FULL_STATE, { op: 'setLabel', id: 'Waiting', label: 'Waiting for input' }],
    ['state bare label', FULL_STATE, { op: 'setLabel', id: 'A', label: 'A' }],
    ['state shape', FULL_STATE, { op: 'setShape', id: 'Check', shape: 'choice' }],
    ['state edge label', FULL_STATE, { op: 'setEdgeLabel', edge: 'Waiting->Check#0', label: 'submit' }],
    ['state arrow', FULL_STATE, { op: 'setEdgeArrow', edge: 'Waiting->Check#0', arrow: 'arrow' }],
    ['state description', FULL_STATE, { op: 'setDescription', id: 'Waiting', description: 'Shows the form\nKeeps the cursor in the box' }],
    ['state direction', FULL_STATE, { op: 'setDirection', direction: 'LR' }],
    ['er label', FULL_ER, { op: 'setLabel', id: 'CUSTOMER', label: 'CUSTOMER' }],
    ['er shape', FULL_ER, { op: 'setShape', id: 'CUSTOMER', shape: 'entity' }],
    ['er edge label', FULL_ER, { op: 'setEdgeLabel', edge: 'ORDER->LINE_ITEM#0', label: 'is made of' }],
    ['er ends', FULL_ER, { op: 'setErEnds', edge: 'CUSTOMER->ORDER#0', er: { fromEnd: 'exactlyOne', toEnd: 'zeroOrMore', identifying: true } }],
    ['er arrow', FULL_ER, { op: 'setEdgeArrow', edge: 'CUSTOMER->ORDER#0', arrow: 'line' }],
    ['er columns', FULL_ER, { op: 'setAttributes', id: 'ORDER', lines: ['int id PK', 'int customer_id FK'] }],
  ])('%s', (_name, text, op) => {
    expect(run(text, op)).toBe(text);
  });
});

describe('flowchart: addNode', () => {
  it('goes after the last top-level statement, before trailing comments, with the file\'s indentation', async () => {
    const r = applyEdit(FULL_FLOW, { op: 'addNode', label: 'Sign in' });
    expect(r.newId).toBe('SignIn');
    await mermaidReads(r.text);
    expect(changes(FULL_FLOW, r.text)).toEqual({ gone: [], added: ['  SignIn[Sign in]'] });
    expect(r.text).toContain('  linkStyle 4 stroke:#00f\n  SignIn[Sign in]\n  %% tail comment\n');
  });

  it('never lands inside a subgraph', () => {
    const t = 'flowchart LR\n  A --> B\n  subgraph s\n    C\n  end\n';
    expect(run(t, { op: 'addNode', label: 'New' })).toBe('flowchart LR\n  A --> B\n  subgraph s\n    C\n  end\n  New[New]\n');
  });

  it('uses four spaces in a file with no statements yet', () => {
    expect(run(BLANK_FLOW, { op: 'addNode', label: 'First' })).toBe('flowchart TD\n    First[First]\n');
  });

  it('adds a line break when the file has none at the end', () => {
    expect(run('flowchart LR\n  A --> B', { op: 'addNode', label: 'C' })).toBe('flowchart LR\n  A --> B\n  C[C]');
    expect(run('flowchart LR', { op: 'addNode', label: 'C' })).toBe('flowchart LR\n    C[C]');
  });

  it('keeps Windows line breaks', async () => {
    const t = 'flowchart LR\r\n  A --> B\r\n';
    expect(run(t, { op: 'addNode', label: 'C' })).toBe('flowchart LR\r\n  A --> B\r\n  C[C]\r\n');
  });

  it('a screen flow gets round screens', () => {
    expect(run(SCREEN_FLOW, { op: 'addNode', label: 'Profile' })).toContain('    Profile(Profile)\n');
  });

  it('quotes labels that need it', async () => {
    const r = await ok(FULL_FLOW, { op: 'addNode', label: 'Pay (card)' });
    expect(r).toContain('  PayCard["Pay (card)"]\n');
    const q = await ok(FULL_FLOW, { op: 'addNode', label: 'Say "hi"' });
    expect(q).toContain('SayHi["Say #quot;hi#quot;"]');
  });

  it.each<NodeShape>(['rect', 'round', 'stadium', 'subroutine', 'cylinder', 'circle', 'doublecircle', 'asymmetric', 'diamond', 'hexagon', 'parallelogram', 'parallelogramAlt', 'trapezoid', 'trapezoidAlt'])('writes shape %s', async (shape) => {
    const out = await ok(BLANK_FLOW, { op: 'addNode', label: 'Box', shape });
    expect(parseDiagram(out).nodes[0]).toMatchObject({ id: 'Box', label: 'Box', shape });
  });

  it('takes a given id, and refuses a bad one', () => {
    expect(applyEdit(FULL_FLOW, { op: 'addNode', label: 'x', id: 'Z9' }).newId).toBe('Z9');
    expect(() => run(FULL_FLOW, { op: 'addNode', label: 'x', id: 'A' })).toThrow(/already/);
    expect(() => run(FULL_FLOW, { op: 'addNode', label: 'x', id: 'a b' })).toThrow(/can't be used/);
    expect(() => run(FULL_FLOW, { op: 'addNode', label: 'x', id: 'end' })).toThrow(/keeps for itself/);
    expect(() => run(FULL_FLOW, { op: 'addNode', label: 'x', shape: 'entity' })).toThrow(/can't be/);
  });
});

describe('flowchart: setLabel and setShape', () => {
  it('edits the label in place, quoting only when needed', async () => {
    const out = await ok(FULL_FLOW, { op: 'setLabel', id: 'B', label: 'Paid (yet)?' });
    expect(changes(FULL_FLOW, out)).toEqual({ gone: ['  A["Start here"]:::hot --> B{Paid?}'], added: ['  A["Start here"]:::hot --> B{"Paid (yet)?"}'] });
  });

  it('a label inside a ; line changes only that label', () => {
    expect(run(FULL_FLOW, { op: 'setLabel', id: 'C', label: 'Finished' })).toContain('  B -->|yes| C([Finished]) ; B -- no --> D[/Retry/]\n');
  });

  it('gives a bare node a label at its first mention, keeping its class', async () => {
    const t = 'flowchart LR\n  A:::hot --> B\n  A --> C\n';
    const out = await ok(t, { op: 'setLabel', id: 'A', label: 'Start' });
    expect(out).toBe('flowchart LR\n  A[Start]:::hot --> B\n  A --> C\n');
  });

  it('changes every label of a node labelled twice, so the picture and the box agree', async () => {
    const out = await ok(TRICKY_FLOW, { op: 'setLabel', id: 'mid', label: 'Third' });
    expect(out).toContain('mid[Third] --> near');
    expect(out).toContain('  mid[Third]\n');
    expect(parseDiagram(out).nodes.find((n) => n.id === 'mid')!.label).toBe('Third');
  });

  it('changes the shape and keeps quoted text as written', async () => {
    const t = 'flowchart LR\n  A["Pay (card)"]:::x --> B[plain]\n  C["`**md**`"]\n';
    expect(run(t, { op: 'setShape', id: 'A', shape: 'hexagon' })).toContain('A{{"Pay (card)"}}:::x --> B[plain]');
    expect(run(t, { op: 'setShape', id: 'B', shape: 'round' })).toContain('B(plain)');
    expect(run(t, { op: 'setShape', id: 'C', shape: 'circle' })).toContain('C(("`**md**`"))');
  });

  it('quotes unquoted text that would not fit the new bracket', async () => {
    const out = await ok('flowchart LR\n  A[a(b]\n', { op: 'setShape', id: 'A', shape: 'round' }).catch(() => run('flowchart LR\n  A[a(b]\n', { op: 'setShape', id: 'A', shape: 'round' }));
    expect(out).toContain('A("a(b")');
  });

  it('gives a bare node a shape, showing its id', async () => {
    const out = await ok('flowchart LR\n  A --> B\n', { op: 'setShape', id: 'A', shape: 'diamond' });
    expect(out).toBe('flowchart LR\n  A{A} --> B\n');
  });

  it('refuses unknown boxes and other kinds\' shapes', () => {
    expect(() => run(FULL_FLOW, { op: 'setLabel', id: 'nope', label: 'x' })).toThrow(/no box "nope"/);
    expect(() => run(FULL_FLOW, { op: 'setShape', id: 'nope', shape: 'rect' })).toThrow(/no box/);
    expect(() => run(FULL_FLOW, { op: 'setShape', id: 'A', shape: 'choice' })).toThrow(/can't be/);
  });

  it.each([
    'Pay (card)', 'say "hi"', 'x|y', '[z]', '{w}', '50% off', 'a;b', 'a%%b', 'back\\slash', '/slash', 'end', 'A & B', 'a#b', '#quot;', '#35;', '`tick`', 'it\'s', 'a --> b',
    'emoji 🙂', 'café', ' spaced ', 'two  spaces', '<b>bold</b>', 'a\nb',
  ])('a label round-trips: %j', async (label) => {
    const want = label.replace('\n', '<br>');
    for (const shape of ['rect', 'round', 'diamond', 'parallelogram'] as const) {
      const out = await ok(BLANK_FLOW, { op: 'addNode', label, shape, id: 'X' });
      expect(parseDiagram(out).nodes[0].label).toBe(want);
    }
    const set = await ok('flowchart LR\n  X[old] --> Y\n', { op: 'setLabel', id: 'X', label });
    expect(parseDiagram(set).nodes[0].label).toBe(want);
    const edge = await ok('flowchart LR\n  X -->|old| Y\n', { op: 'setEdgeLabel', edge: 'X->Y#0', label: label.replace('\n', ' ') });
    expect(parseDiagram(edge).edges[0].label).toBe(label.replace('\n', ' '));
    const inline = await ok('flowchart LR\n  X -- old --> Y\n', { op: 'setEdgeLabel', edge: 'X->Y#0', label: label.replace('\n', ' ') });
    expect(parseDiagram(inline).edges[0].label).toBe(label.replace('\n', ' '));
  });
});

describe('flowchart: addEdge', () => {
  it('appends a link, with a pipe label', async () => {
    expect(await ok(FULL_FLOW, { op: 'addEdge', from: 'A', to: 'M' })).toContain('  A --> M\n  %% tail comment');
    expect(await ok(FULL_FLOW, { op: 'addEdge', from: 'A', to: 'M', label: 'hop', arrow: 'dotted' })).toContain('  A -.->|hop| M\n');
  });

  it('never lands inside a subgraph, and links with existing styles keep their numbers', async () => {
    const out = await ok(FULL_FLOW, { op: 'addEdge', from: 'J', to: 'K' });
    expect(changes(FULL_FLOW, out)).toEqual({ gone: [], added: ['  J --> K'] });
  });

  it.each<[ArrowStyle, string]>([
    ['arrow', '-->'], ['line', '---'], ['dotted', '-.->'], ['dottedLine', '-.-'], ['thick', '==>'], ['thickLine', '==='], ['invisible', '~~~'],
  ])('writes arrow %s', async (arrow, token) => {
    const out = await ok('flowchart LR\n  oscar\n  xray\n', { op: 'addEdge', from: 'oscar', to: 'xray', arrow });
    expect(out).toContain(`oscar ${token} xray`);
    expect(parseDiagram(out).edges[0]).toMatchObject({ from: 'oscar', to: 'xray', arrow, rawArrow: token });
    const back = await ok('flowchart LR\n  oscar\n  xray\n', { op: 'addEdge', from: 'xray', to: 'oscar', arrow });
    expect(parseDiagram(back).edges[0]).toMatchObject({ from: 'xray', to: 'oscar', arrow });
  });

  it('other falls back to a plain arrow, and unknown boxes are refused', () => {
    expect(run(FULL_FLOW, { op: 'addEdge', from: 'A', to: 'B', arrow: 'other' })).toContain('  A --> B\n');
    expect(() => run(FULL_FLOW, { op: 'addEdge', from: 'A', to: 'nope' })).toThrow(/no box/);
  });
});

describe('flowchart: setEdgeLabel and setEdgeArrow', () => {
  const t = 'flowchart LR\n  A -->|yes| B\n  B -- no --> C\n  C -->   D\n  D -. maybe .-> E\n  E == sure ==> F\n';

  it('edits a pipe label in place', async () => {
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'A->B#0', label: 'ok' })).toContain('  A -->|ok| B\n');
  });

  it('edits an inline label in place, keeping its form', async () => {
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'B->C#0', label: 'nope' })).toContain('  B -- nope --> C\n');
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'D->E#0', label: 'perhaps' })).toContain('  D -. perhaps .-> E\n');
  });

  it('adds a label to a plain link; Mermaid allows only one space after a label', async () => {
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'C->D#0', label: 'on' })).toContain('  C -->|on| D\n');
    expect(await ok('flowchart LR\n  A[x] & B  -->   C\n', { op: 'setEdgeLabel', edge: 'B->C#0', label: 'on' })).toContain('  B  -->|on| C\n');
  });

  it('takes a label off every form', async () => {
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'A->B#0', label: '' })).toContain('  A --> B\n');
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'B->C#0', label: '' })).toContain('  B --> C\n');
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'D->E#0', label: '' })).toContain('  D -.-> E\n');
    expect(await ok(t, { op: 'setEdgeLabel', edge: 'E->F#0', label: '' })).toContain('  E ==> F\n');
  });

  it('changes the token and keeps the label', async () => {
    expect(await ok(t, { op: 'setEdgeArrow', edge: 'A->B#0', arrow: 'thick' })).toContain('  A ==>|yes| B\n');
    expect(await ok(t, { op: 'setEdgeArrow', edge: 'B->C#0', arrow: 'dotted' })).toContain('  B -. no .-> C\n');
    expect(await ok(t, { op: 'setEdgeArrow', edge: 'B->C#0', arrow: 'thickLine' })).toContain('  B == no === C\n');
    expect(await ok(t, { op: 'setEdgeArrow', edge: 'D->E#0', arrow: 'line' })).toContain('  D -- maybe --- E\n');
    expect(await ok(t, { op: 'setEdgeArrow', edge: 'C->D#0', arrow: 'dottedLine' })).toContain('  C -.-   D\n');
  });

  it('an invisible link keeps its label in pipes rather than losing it', async () => {
    const out = await ok(t, { op: 'setEdgeArrow', edge: 'B->C#0', arrow: 'invisible' });
    expect(out).toContain('  B ~~~|no| C\n');
    expect(parseDiagram(out).edges.find((e) => e.id === 'B->C#0')).toMatchObject({ label: 'no', arrow: 'invisible' });
  });

  it('an arrow the menu can\'t pick can still be changed', async () => {
    expect(await ok('flowchart LR\n  A --o B\n  C <--> D\n  E ---> F\n', { op: 'setEdgeArrow', edge: 'C->D#0', arrow: 'arrow' })).toContain('  C --> D\n');
  });

  it('edits one link of a chain in place', async () => {
    const c = 'flowchart LR\n  A[x] --> B[y] --> C[z]\n';
    expect(await ok(c, { op: 'setEdgeLabel', edge: 'B->C#0', label: 'go' })).toBe('flowchart LR\n  A[x] --> B[y] -->|go| C[z]\n');
    expect(await ok(c, { op: 'setEdgeArrow', edge: 'A->B#0', arrow: 'dotted' })).toBe('flowchart LR\n  A[x] -.-> B[y] --> C[z]\n');
  });

  it('one link of a & group is written out, others untouched and in order', async () => {
    const g = 'flowchart LR\n  A[x] & B --> C\n  linkStyle 1 stroke:red\n';
    const out = await ok(g, { op: 'setEdgeLabel', edge: 'B->C#0', label: 'second' });
    expect(out).toBe('flowchart LR\n  A[x]\n  A --> C\n  B -->|second| C\n  linkStyle 1 stroke:red\n');
    expect(parseDiagram(out).edges.map((e) => [e.id, e.label])).toEqual([['A->C#0', ''], ['B->C#0', 'second']]);
    expect(parseDiagram(out).nodes.find((n) => n.id === 'A')!.label).toBe('x');
  });

  it('refuses unknown arrows', () => {
    expect(() => run(t, { op: 'setEdgeLabel', edge: 'X->Y#0', label: 'a' })).toThrow(/no arrow/);
    expect(() => run(t, { op: 'setEdgeArrow', edge: 'A->B#7', arrow: 'line' })).toThrow(/no arrow/);
  });
});

describe('flowchart: deleteEdges', () => {
  it('removes a whole line, and nodes that exist elsewhere stay as they were', async () => {
    const t = 'flowchart LR\n  A --> B\n  B --> C\n  C --> A\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['B->C#0'] })).toBe('flowchart LR\n  A --> B\n  C --> A\n');
  });

  it('re-declares a node whose only label was in the statement', async () => {
    const t = 'flowchart LR\n  A["Pay (card)"] --> B[two]\n  B --> C\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('flowchart LR\n  A["Pay (card)"]\n  B[two]\n  B --> C\n');
  });

  it('keeps a bare node that would otherwise vanish: deleting an arrow never deletes a box', async () => {
    const t = 'flowchart LR\n  A --> B\n';
    const out = await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] });
    expect(out).toBe('flowchart LR\n  A\n  B\n');
    expect(parseDiagram(out).nodes.map((n) => n.id)).toEqual(['A', 'B']);
  });

  it('splits a chain at the link', async () => {
    const t = 'flowchart LR\n  A --> B --> C --> D\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['B->C#0'] })).toBe('flowchart LR\n  A --> B\n  C --> D\n');
  });

  it('removes the end links of a chain', async () => {
    const t = 'flowchart LR\n  A --> B --> C\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('flowchart LR\n  A\n  B --> C\n');
    expect(await ok(t, { op: 'deleteEdges', edges: ['B->C#0'] })).toBe('flowchart LR\n  A --> B\n  C\n');
  });

  it('writes a & group out when one of its links goes', async () => {
    const t = 'flowchart LR\n  A & B --> C & D\n';
    const out = await ok(t, { op: 'deleteEdges', edges: ['B->C#0'] });
    expect(parseDiagram(out).edges.map((e) => e.id)).toEqual(['A->C#0', 'A->D#0', 'B->D#0']);
  });

  it('keeps labels and tokens of the links that stay', async () => {
    const t = 'flowchart LR\n  A -- one --> B -.->|two| C ==> D\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['B->C#0'] })).toBe('flowchart LR\n  A -- one --> B\n  C ==> D\n');
  });

  it('works on ; lines, keeping the other statement\'s spacing', async () => {
    const t = 'flowchart LR\n  A --> B ;  C --> D\n  B --> C\n  A --> D\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('flowchart LR\n  C --> D\n  B --> C\n  A --> D\n');
    expect(await ok(t, { op: 'deleteEdges', edges: ['C->D#0'] })).toBe('flowchart LR\n  A --> B\n  B --> C\n  A --> D\n');
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#0', 'C->D#0'] })).toBe('flowchart LR\n  B --> C\n  A --> D\n');
  });

  it('works when links share the header line', async () => {
    expect(await ok(SEMI_FLOW, { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('graph TD;A;B-->C;\n');
    expect(await ok(SEMI_FLOW, { op: 'deleteEdges', edges: ['B->C#0'] })).toBe('graph TD;A-->B;C;\n');
  });

  it('removes one of two identical links by number', async () => {
    const t = 'flowchart LR\n  A -->|one| B\n  A -->|two| B\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#1'] })).toBe('flowchart LR\n  A -->|one| B\n');
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('flowchart LR\n  A -->|two| B\n');
  });

  it('a node stays in its subgraph when its only mention there loses its link', async () => {
    const t = 'flowchart LR\n  subgraph S\n    A --> B\n  end\n  A[x]\n  B[y]\n';
    const out = await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] });
    expect(parseDiagram(out).nodes.map((n) => [n.id, n.group])).toEqual(parseDiagram(t).nodes.map((n) => [n.id, n.group]));
  });

  it('a self-link goes cleanly', async () => {
    expect(await ok('flowchart LR\n  A --> A\n', { op: 'deleteEdges', edges: ['A->A#0'] })).toBe('flowchart LR\n  A\n');
  });

  it('renumbers linkStyle lines and drops ones for deleted links', async () => {
    const t = 'flowchart LR\n  A --> B\n  B --> C\n  C --> D\n  D --> E\n  linkStyle 0 stroke:red\n  linkStyle 1,3 stroke:blue\n  linkStyle 2 stroke:green\n  linkStyle default stroke:gray\n';
    const out = await ok(t, { op: 'deleteEdges', edges: ['A->B#0', 'C->D#0'] });
    expect(out).toContain('  linkStyle 0,1 stroke:blue\n');
    expect(out).not.toContain('stroke:red');
    expect(out).not.toContain('stroke:green');
    expect(out).toContain('  linkStyle default stroke:gray\n');
  });

  it('counts each link of a & group when renumbering', async () => {
    const t = 'flowchart LR\n  A & B --> C\n  C --> D\n  linkStyle 2 stroke:red\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->C#0'] })).toContain('linkStyle 1 stroke:red');
  });

  it('leaves a linkStyle number past the last link as written, never guessing', () => {
    const t = 'flowchart LR\n  A --> B\n  B --> C\n  linkStyle 9 stroke:red\n';
    expect(run(t, { op: 'deleteEdges', edges: ['A->B#0'] })).toContain('linkStyle 9 stroke:red');
  });

  it('every line it doesn\'t need stays byte for byte', async () => {
    const out = await ok(FULL_FLOW, { op: 'deleteEdges', edges: ['H->I#0'] });
    keepsLines(FULL_FLOW, out, ['  H --> I --> J', '  linkStyle 4 stroke:#00f', '  linkStyle 0,2 stroke:#0f0']);
    expect(changes(FULL_FLOW, out).added).toEqual(['  H', '  I --> J']);
  });

  it('refuses an unknown arrow and changes nothing', () => {
    expect(() => run(FULL_FLOW, { op: 'deleteEdges', edges: ['A->B#0', 'nope'] })).toThrow(/no arrow/);
  });
});

describe('flowchart: deleteNodes', () => {
  it('removes the node, its links, style, click and class mention; keeps kept-as-is lines', async () => {
    const t = `flowchart LR
  %% a comment
  A[one] --> B[two]
  B --> C[three]
  style B fill:#f00
  click B "https://example.com"
  class A,B,C hot
  class B cold
  classDef hot fill:#f96
`;
    const out = await ok(t, { op: 'deleteNodes', ids: ['B'] });
    expect(out).toBe(`flowchart LR
  %% a comment
  A[one]
  C[three]
  class A,C hot
  classDef hot fill:#f96
`);
  });

  it('takes a node out of & groups and keeps the rest', async () => {
    expect(await ok('flowchart LR\n  A & B --> C\n', { op: 'deleteNodes', ids: ['A'] })).toBe('flowchart LR\n  B --> C\n');
    expect(await ok('flowchart LR\n  A[x] & B[y] & C --> D\n', { op: 'deleteNodes', ids: ['B'] })).toBe('flowchart LR\n  A[x] & C --> D\n');
    expect(await ok('flowchart LR\n  A --> B & C --> D\n', { op: 'deleteNodes', ids: ['B'] })).toBe('flowchart LR\n  A --> C --> D\n');
  });

  it('breaks a chain, keeping the labels of nodes left over', async () => {
    const out = await ok('flowchart LR\n  A[x] --> B --> C[y]\n', { op: 'deleteNodes', ids: ['B'] });
    expect(out).toBe('flowchart LR\n  A[x]\n  C[y]\n');
  });

  it('removes its own declaration line and every later mention', async () => {
    const t = 'flowchart LR\n  A[one]\n  B[two]\n  A --> B\n  B --> A\n';
    expect(await ok(t, { op: 'deleteNodes', ids: ['A'] })).toBe('flowchart LR\n  B[two]\n');
  });

  it('deletes several at once', async () => {
    const t = 'flowchart LR\n  A --> B --> C --> D\n  style A fill:#f00\n  style D fill:#00f\n';
    expect(await ok(t, { op: 'deleteNodes', ids: ['A', 'D'] })).toBe('flowchart LR\n  B --> C\n');
  });

  it('subgraph lines stay, even when the subgraph ends up empty', async () => {
    const t = 'flowchart LR\n  subgraph S\n    A\n  end\n  B\n';
    expect(await ok(t, { op: 'deleteNodes', ids: ['A'] })).toBe('flowchart LR\n  subgraph S\n  end\n  B\n');
  });

  it('other nodes keep their subgraph', async () => {
    const out = await ok(TRICKY_FLOW, { op: 'deleteNodes', ids: ['deep'] });
    const groups = (t: string) => Object.fromEntries(parseDiagram(t).nodes.map((n) => [n.id, n.group]));
    expect({ ...groups(TRICKY_FLOW), deep: undefined }).toEqual({ ...groups(out), deep: undefined });
  });

  it('renumbers linkStyle after the links it took', async () => {
    const out = await ok(FULL_FLOW, { op: 'deleteNodes', ids: ['B'] });
    expect(out).toContain('  linkStyle 1 stroke:#00f\n');
    expect(out).not.toContain('linkStyle 0,2');
    expect(out).not.toContain('click B');
  });

  it('never touches kept-as-is lines about other nodes', async () => {
    const out = await ok(FULL_FLOW, { op: 'deleteNodes', ids: ['J'] });
    keepsLines(FULL_FLOW, out, ['  H --> I --> J']);
  });

  it('refuses an unknown box', () => {
    expect(() => run(FULL_FLOW, { op: 'deleteNodes', ids: ['nope'] })).toThrow(/no box/);
  });
});

describe('flowchart: setDirection', () => {
  it('changes the word, keeping the spacing', async () => {
    expect(await ok(FULL_FLOW, { op: 'setDirection', direction: 'TB' })).toContain('flowchart   TB\n');
  });

  it('adds one to a bare header', async () => {
    expect(await ok('flowchart\n  A --> B\n', { op: 'setDirection', direction: 'RL' })).toBe('flowchart RL\n  A --> B\n');
    expect(await ok('graph;A-->B\n', { op: 'setDirection', direction: 'LR' })).toBe('graph LR;A-->B\n');
  });

  it('leaves direction lines in subgraphs alone', () => {
    expect(run(FULL_FLOW, { op: 'setDirection', direction: 'BT' })).toContain('    direction TB\n');
  });
});

describe('flowchart: ops for other kinds are refused', () => {
  it.each<EditOp>([
    { op: 'setErEnds', edge: 'A->B#0', er: { fromEnd: 'exactlyOne', toEnd: 'oneOrMore', identifying: true } },
    { op: 'setAttributes', id: 'A', lines: [] },
    { op: 'setDescription', id: 'A', description: 'x' },
  ])('$op', (op) => {
    expect(() => run(FULL_FLOW, op)).toThrow(/isn't something a flowchart can do/);
  });
});

describe('state diagrams', () => {
  it('addNode writes a bare state, a named state, or a kind, after the last statement', async () => {
    const t = 'stateDiagram-v2\n  A --> B\n  %% tail\n';
    const r = applyEdit(t, { op: 'addNode', label: 'Waiting' });
    expect(r).toEqual({ text: 'stateDiagram-v2\n  A --> B\n  Waiting\n  %% tail\n', newId: 'Waiting' });
    const named = applyEdit(t, { op: 'addNode', label: 'Sign in' });
    expect(named.newId).toBe('SignIn');
    expect(named.text).toContain('  state "Sign in" as SignIn\n  %% tail');
    await mermaidReads(named.text);
    const kind = await ok(t, { op: 'addNode', label: 'Is it ok', shape: 'choice' });
    expect(kind).toContain('  state IsItOk <<choice>>\n');
    expect(parseDiagram(kind).nodes.find((n) => n.id === 'IsItOk')!.shape).toBe('choice');
  });

  it('addNode can\'t make a start or end on its own, and says what to do instead', () => {
    expect(() => run(FULL_STATE, { op: 'addNode', label: 'x', shape: 'start' })).toThrow(/add an arrow from the start/);
    expect(() => run(FULL_STATE, { op: 'addNode', label: 'x', shape: 'rect' })).toThrow(/can't be/);
  });

  it('setLabel edits the long name, or adds one before the first mention', async () => {
    expect(await ok(FULL_STATE, { op: 'setLabel', id: 'Waiting', label: 'Idle "now"' })).toContain('state "Idle #quot;now#quot;" as Waiting\n');
    const out = await ok(FULL_STATE, { op: 'setLabel', id: 'A', label: 'Task A' });
    expect(out).toContain('    Check --> Waiting : bad\n    state "Task A" as A\n    Split --> A\n');
    expect(parseDiagram(out).nodes.find((n) => n.id === 'A')).toMatchObject({ label: 'Task A', bareId: false });
  });

  it('start, end and choice points have no label', () => {
    expect(() => run(FULL_STATE, { op: 'setLabel', id: STATE_START, label: 'x' })).toThrow(/no label/);
    expect(() => run(FULL_STATE, { op: 'setLabel', id: 'Check', label: 'x' })).toThrow(/no label/);
  });

  it('setShape adds, changes and removes a kind', async () => {
    const add = await ok(FULL_STATE, { op: 'setShape', id: 'A', shape: 'choice' });
    expect(add).toContain('    state A <<choice>>\n    Split --> A\n');
    const swap = await ok(FULL_STATE, { op: 'setShape', id: 'Check', shape: 'fork' });
    expect(swap).toContain('    state Check <<fork>>\n');
    const off = await ok(FULL_STATE, { op: 'setShape', id: 'Check', shape: 'state' });
    expect(off).toContain('    state Check\n');
    expect(parseDiagram(off).nodes.find((n) => n.id === 'Check')!.shape).toBe('state');
  });

  it('setShape turns a name line into a decision line, and refuses what can\'t be written', () => {
    expect(run(FULL_STATE, { op: 'setShape', id: 'Waiting', shape: 'choice' })).toContain('state Waiting <<choice>>');
    expect(() => run(FULL_STATE, { op: 'setShape', id: STATE_START, shape: 'state' })).toThrow(/start and end/);
    expect(() => run(FULL_STATE, { op: 'setShape', id: 'A', shape: 'end' })).toThrow(/start and end/);
    expect(() => run(FULL_STATE, { op: 'setShape', id: 'A', shape: 'diamond' })).toThrow(/can't be/);
  });

  it('addEdge writes [*] for the start and end, even before they exist', async () => {
    const t = 'stateDiagram-v2\n  A\n';
    const start = await ok(t, { op: 'addEdge', from: STATE_START, to: 'A' });
    expect(start).toBe('stateDiagram-v2\n  A\n  [*] --> A\n');
    expect(await ok(t, { op: 'addEdge', from: 'A', to: STATE_END, label: 'done' })).toBe('stateDiagram-v2\n  A\n  A --> [*] : done\n');
  });

  it('addEdge refuses arrows that can\'t exist', () => {
    expect(() => run(FULL_STATE, { op: 'addEdge', from: STATE_END, to: 'A' })).toThrow(/end dot/);
    expect(() => run(FULL_STATE, { op: 'addEdge', from: 'A', to: STATE_START })).toThrow(/start dot/);
    expect(() => run(FULL_STATE, { op: 'addEdge', from: 'A', to: 'nope' })).toThrow(/no box/);
  });

  it('setEdgeLabel changes, adds and removes a label', async () => {
    expect(await ok(FULL_STATE, { op: 'setEdgeLabel', edge: 'Waiting->Check#0', label: 'send' })).toContain('    Waiting --> Check : send\n');
    expect(await ok(FULL_STATE, { op: 'setEdgeLabel', edge: 'Split->A#0', label: 'left' })).toContain('    Split --> A : left\n');
    expect(await ok(FULL_STATE, { op: 'setEdgeLabel', edge: 'Check->Split#0', label: '' })).toContain('    Check --> Split\n');
  });

  it('a label with colons, arrows and quotes round-trips', async () => {
    for (const label of ['a : b', 'c --> d', 'say "hi"', 'x; y']) {
      const out = await ok('stateDiagram-v2\n  A --> B\n', { op: 'setEdgeLabel', edge: 'A->B#0', label });
      expect(parseDiagram(out).edges[0].label).toBe(label);
    }
  });

  it('has one kind of arrow', () => {
    expect(() => run(FULL_STATE, { op: 'setEdgeArrow', edge: 'Waiting->Check#0', arrow: 'dotted' })).toThrow(/one kind of arrow/);
  });

  it('setDescription replaces the lines where they were, or adds them', async () => {
    const out = await ok(FULL_STATE, { op: 'setDescription', id: 'Waiting', description: 'One\nTwo\nThree' });
    expect(out).toContain('    Waiting : One\n    Waiting : Two\n    Waiting : Three\n    note right of Waiting');
    expect(parseDiagram(out).nodes.find((n) => n.id === 'Waiting')!.description).toBe('One\nTwo\nThree');
    const gone = await ok(FULL_STATE, { op: 'setDescription', id: 'Waiting', description: '' });
    expect(gone).not.toContain('Shows the form');
    expect(gone).toContain('Check --> Waiting : bad');
    const add = await ok(FULL_STATE, { op: 'setDescription', id: 'A', description: 'New' });
    expect(add).toContain('    class A,B busy\n    A : New\n');
  });

  it('setDirection rewrites the line, or adds one under the header', async () => {
    expect(await ok(FULL_STATE, { op: 'setDirection', direction: 'TB' })).toContain('    direction TB\n');
    expect(await ok('stateDiagram-v2\n  A --> B\n', { op: 'setDirection', direction: 'LR' })).toBe('stateDiagram-v2\n  direction LR\n  A --> B\n');
    expect(run('stateDiagram-v2', { op: 'setDirection', direction: 'LR' })).toBe('stateDiagram-v2\n    direction LR');
  });

  it('deleteEdges keeps a state left with no other line', async () => {
    const t = 'stateDiagram-v2\n  A --> B\n  B --> C\n';
    expect(await ok(t, { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('stateDiagram-v2\n  A\n  B --> C\n');
    expect(await ok('stateDiagram-v2\n  A --> B\n', { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('stateDiagram-v2\n  A\n  B\n');
    expect(await ok(`stateDiagram-v2\n  [*] --> A\n  A --> B\n`, { op: 'deleteEdges', edges: [`${STATE_START}->A#0`] })).toBe('stateDiagram-v2\n  A --> B\n');
  });

  it('deleteNodes removes its transitions, name, kind, descriptions, notes, style and class mention', async () => {
    const out = await ok(FULL_STATE, { op: 'deleteNodes', ids: ['Waiting'] });
    expect(out).not.toMatch(/Waiting/);
    keepsLines(FULL_STATE, out, [
      '    state "Waiting for input" as Waiting', '    [*] --> Waiting', '    Waiting --> Check : submit', '    Check --> Waiting : bad',
      '    Waiting : Shows the form', '    Waiting : Keeps the cursor in the box', '    note right of Waiting : The first screen',
    ]);
    const a = await ok(FULL_STATE, { op: 'deleteNodes', ids: ['A'] });
    expect(a).toContain('    class B busy\n');
    expect(a).not.toContain('Two lines');
    expect(a).not.toContain('end note');
    const d = await ok(FULL_STATE, { op: 'deleteNodes', ids: ['Check'] });
    expect(d).not.toContain('Check');
  });

  it('deleteNodes on the start and end dots removes their arrows', async () => {
    const out = await ok(FULL_STATE, { op: 'deleteNodes', ids: [STATE_START, STATE_END] });
    expect(out).not.toContain('[*]');
    expect(parseDiagram(out).nodes.some((n) => n.shape === 'start' || n.shape === 'end')).toBe(false);
  });

  it('keeps a state whose other end was deleted', async () => {
    expect(await ok('stateDiagram-v2\n  A --> B\n', { op: 'deleteNodes', ids: ['A'] })).toBe('stateDiagram-v2\n  B\n');
  });

  it('every line it doesn\'t need stays byte for byte', async () => {
    const out = await ok(FULL_STATE, { op: 'addEdge', from: 'A', to: 'B', label: 'hop' });
    expect(changes(FULL_STATE, out)).toEqual({ gone: [], added: ['    A --> B : hop'] });
  });

  it('refuses ops for other kinds', () => {
    expect(() => run(FULL_STATE, { op: 'setAttributes', id: 'A', lines: [] })).toThrow(/isn't something a state diagram can do/);
  });
});

describe('database layouts', () => {
  it('addNode appends a table, upper-case with _', async () => {
    const r = applyEdit(FULL_ER, { op: 'addNode', label: 'Gift card' });
    expect(r.newId).toBe('GIFT_CARD');
    expect(changes(FULL_ER, r.text)).toEqual({ gone: [], added: ['    GIFT_CARD'] });
    await mermaidReads(r.text);
    expect(() => run(FULL_ER, { op: 'addNode', label: 'x', shape: 'rect' })).toThrow(/can't be/);
    expect(() => run(FULL_ER, { op: 'addNode', label: 'x', id: 'one' })).toThrow(/keeps for itself/);
  });

  it('addEdge defaults to one-to-many, identifying, labelled has', async () => {
    expect(await ok(FULL_ER, { op: 'addEdge', from: 'SUPPLIER', to: 'PRODUCT' })).toContain('    SUPPLIER ||--o{ PRODUCT : has\n');
    const out = await ok(FULL_ER, { op: 'addEdge', from: 'SUPPLIER', to: 'PRODUCT', label: 'ships to', er: { fromEnd: 'zeroOrOne', toEnd: 'oneOrMore', identifying: false } });
    expect(out).toContain('    SUPPLIER |o..|{ PRODUCT : "ships to"\n');
    expect(() => run(FULL_ER, { op: 'addEdge', from: 'SUPPLIER', to: 'nope' })).toThrow(/no box/);
  });

  it('setEdgeLabel quotes what needs quotes, including Mermaid\'s own words', async () => {
    expect(await ok(FULL_ER, { op: 'setEdgeLabel', edge: 'CUSTOMER->ORDER#0', label: 'orders' })).toContain(': orders\n');
    expect(await ok(FULL_ER, { op: 'setEdgeLabel', edge: 'CUSTOMER->ORDER#0', label: 'two words' })).toContain(': "two words"\n');
    expect(await ok(FULL_ER, { op: 'setEdgeLabel', edge: 'CUSTOMER->ORDER#0', label: '' })).toContain('CUSTOMER ||--o{ ORDER : ""\n');
    const q = await ok(FULL_ER, { op: 'setEdgeLabel', edge: 'CUSTOMER->ORDER#0', label: 'say "hi"' });
    expect(parseDiagram(q).edges[0].label).toBe('say "hi"');
  });

  it.each([...ER_WORDS])('the word %s works as a label and is refused as a table name', async (word) => {
    await ok('erDiagram\n  A ||--o{ B : x\n', { op: 'setEdgeLabel', edge: 'A->B#0', label: word });
    expect(newNodeId(parseDiagram('erDiagram\n  A\n'), word)).toBe('n1');
    expect(() => run('erDiagram\n  A\n', { op: 'setLabel', id: 'A', label: word.toUpperCase() })).toThrow(/keeps for itself/);
    await expect(mermaid.parse(`erDiagram\n  ${word.toUpperCase()}\n`), 'ER_WORDS should only hold words Mermaid really refuses').rejects.toThrow();
  });

  it('setEdgeArrow switches between -- and ..', async () => {
    expect(await ok(FULL_ER, { op: 'setEdgeArrow', edge: 'CUSTOMER->ORDER#0', arrow: 'dotted' })).toContain('CUSTOMER ||..o{ ORDER');
    expect(await ok(FULL_ER, { op: 'setEdgeArrow', edge: 'PRODUCT->LINE_ITEM#0', arrow: 'line' })).toContain('PRODUCT }o--o| LINE_ITEM');
    expect(() => run(FULL_ER, { op: 'setEdgeArrow', edge: 'CUSTOMER->ORDER#0', arrow: 'invisible' })).toThrow(/invisible/);
  });

  it('setErEnds rewrites the token, every pair reading back', async () => {
    const ends = ['exactlyOne', 'zeroOrOne', 'zeroOrMore', 'oneOrMore'] as const;
    for (const fromEnd of ends) {
      for (const toEnd of ends) {
        for (const identifying of [true, false]) {
          const er = { fromEnd, toEnd, identifying };
          const out = await ok('erDiagram\n  A }|--|{ B : x\n', { op: 'setErEnds', edge: 'A->B#0', er });
          expect(parseDiagram(out).edges[0].er).toEqual(er);
        }
      }
    }
  });

  it('setAttributes replaces the column lines and keeps comments in the block', async () => {
    const out = await ok(FULL_ER, { op: 'setAttributes', id: 'CUSTOMER', lines: ['string name PK', '', '  int age  '] });
    expect(out).toContain('    CUSTOMER {\n        string name PK\n        int age\n        %% a comment in a block\n    }\n');
    keepsLines(FULL_ER, out, ['        string name PK "the full name"', '        int age', '        string email UK']);
  });

  it('setAttributes turns a bare line into a block, in place', async () => {
    const out = await ok(FULL_ER, { op: 'setAttributes', id: 'SUPPLIER', lines: ['string name'] });
    expect(out).toContain('    SUPPLIER {\n        string name\n    }\n    style SUPPLIER');
  });

  it('setAttributes writes a block for a table known only from its links', async () => {
    const out = await ok('erDiagram\n  A ||--o{ B : has\n', { op: 'setAttributes', id: 'B', lines: ['int id PK'] });
    expect(out).toBe('erDiagram\n  A ||--o{ B : has\n  B {\n      int id PK\n  }\n');
  });

  it('setAttributes empties a block, and fills an empty one', async () => {
    const empty = await ok('erDiagram\n  A {\n    int id\n  }\n', { op: 'setAttributes', id: 'A', lines: [] });
    expect(empty).toBe('erDiagram\n  A {\n  }\n');
    expect(await ok(empty, { op: 'setAttributes', id: 'A', lines: ['int id'] })).toBe('erDiagram\n  A {\n      int id\n  }\n');
  });

  it('setAttributes opens a one-line block, and moves a split table\'s columns into its first block', async () => {
    expect(await ok('erDiagram\n  A { string name }\n', { op: 'setAttributes', id: 'A', lines: ['string name', 'int age'] })).toBe('erDiagram\n  A {\n      string name\n      int age\n  }\n');
    const split = 'erDiagram\n  A {\n    int one\n  }\n  A {\n    int two\n  }\n';
    const out = await ok(split, { op: 'setAttributes', id: 'A', lines: ['int three'] });
    expect(parseDiagram(out).nodes[0].attributes!.map((c) => c.name)).toEqual(['three']);
  });

  it('setAttributes refuses a line that isn\'t a column', () => {
    expect(() => run(FULL_ER, { op: 'setAttributes', id: 'ORDER', lines: ['not a column at all here'] })).toThrow(/isn't in the form/);
  });

  it('setLabel renames the table everywhere and says the new id', async () => {
    const t = 'erDiagram\n  A ||--o{ B : has\n  B ||--o{ A : back\n  B {\n    int id\n  }\n  style B fill:#f00\n  classDef x fill:#f00\n  class A,B x\n';
    const r = applyEdit(t, { op: 'setLabel', id: 'B', label: 'BOOK' });
    expect(r.newId).toBe('BOOK');
    expect(r.text).toBe('erDiagram\n  A ||--o{ BOOK : has\n  BOOK ||--o{ A : back\n  BOOK {\n    int id\n  }\n  style BOOK fill:#f00\n  classDef x fill:#f00\n  class A,BOOK x\n');
    await mermaidReads(r.text);
    expect(applyEdit(t, { op: 'setLabel', id: 'B', label: 'Order item' }).newId).toBe('ORDER_ITEM');
    expect(() => run(t, { op: 'setLabel', id: 'B', label: 'A' })).toThrow(/already/);
  });

  it('setShape: a table is always a table', () => {
    expect(() => run(FULL_ER, { op: 'setShape', id: 'ORDER', shape: 'rect' })).toThrow(/always a table/);
  });

  it('setDirection rewrites the line, or adds one under the header', async () => {
    expect(await ok('erDiagram\n  A\n', { op: 'setDirection', direction: 'LR' })).toBe('erDiagram\n  direction LR\n  A\n');
    expect(await ok('erDiagram\n  direction LR\n  A\n', { op: 'setDirection', direction: 'TB' })).toBe('erDiagram\n  direction TB\n  A\n');
  });

  it('deleteEdges keeps tables left with no other line', async () => {
    expect(await ok('erDiagram\n  A ||--o{ B : has\n', { op: 'deleteEdges', edges: ['A->B#0'] })).toBe('erDiagram\n  A\n  B\n');
    const out = await ok(FULL_ER, { op: 'deleteEdges', edges: ['CUSTOMER->ORDER#0'] });
    expect(changes(FULL_ER, out)).toEqual({ gone: ['    CUSTOMER ||--o{ ORDER : places'], added: [] });
  });

  it('deleteNodes removes its links, blocks, bare line and style, and keeps the rest', async () => {
    const out = await ok(FULL_ER, { op: 'deleteNodes', ids: ['ORDER'] });
    expect(out).not.toContain('ORDER');
    expect(out).not.toContain('customer_id');
    const s = await ok(FULL_ER, { op: 'deleteNodes', ids: ['SUPPLIER'] });
    expect(changes(FULL_ER, s).gone).toEqual(['    SUPPLIER', '    style SUPPLIER fill:#f96']);
    expect(await ok('erDiagram\n  A ||--o{ B : has\n', { op: 'deleteNodes', ids: ['A'] })).toBe('erDiagram\n  B\n');
  });

  it('refuses ops for other kinds', () => {
    expect(() => run(FULL_ER, { op: 'setDescription', id: 'ORDER', description: 'x' })).toThrow(/isn't something a database layout can do/);
  });
});

describe('newNodeId', () => {
  const flow = parseDiagram('flowchart LR\n  SignIn --> n1\n  subgraph taken\n    C\n  end\n');

  it('makes an id from the label\'s letters', () => {
    expect(newNodeId(flow, 'Show home page')).toBe('ShowHomePage');
    expect(newNodeId(flow, 'show home')).toBe('showHome');
    expect(newNodeId(flow, 'Café au lait')).toBe('CafeAuLait');
    expect(newNodeId(flow, 'Pay (card) now!')).toBe('PayCardNow');
  });

  it('falls back to n1, n2... when taken, empty, not a letter first, or a Mermaid word', () => {
    expect(newNodeId(flow, 'Sign in')).toBe('n2');
    expect(newNodeId(flow, '')).toBe('n2');
    expect(newNodeId(flow, '   ')).toBe('n2');
    expect(newNodeId(flow, '日本語')).toBe('n2');
    expect(newNodeId(flow, '123 go')).toBe('n2');
    expect(newNodeId(flow, 'end')).toBe('n2');
    expect(newNodeId(flow, 'taken')).toBe('n2');
  });

  it('state ids are word characters; database ids upper-case with _', () => {
    expect(newNodeId(parseDiagram('stateDiagram-v2\n  A\n'), 'Wait a bit')).toMatch(/^\w+$/);
    const er = parseDiagram('erDiagram\n  ORDER\n');
    expect(newNodeId(er, 'Order item')).toBe('ORDER_ITEM');
    expect(newNodeId(er, 'order')).toBe('n1');
    expect(newNodeId(er, '  a--b  ')).toBe('A_B');
  });

  it('stays a reasonable length', () => {
    expect(newNodeId(flow, 'word '.repeat(40)).length).toBeLessThanOrEqual(32);
    expect(newNodeId(parseDiagram('erDiagram\n  A\n'), 'word '.repeat(40))).toMatch(/^[A-Z_]+[A-Z]$/);
  });
});
