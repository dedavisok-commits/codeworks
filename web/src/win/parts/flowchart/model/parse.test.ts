import { describe, expect, it } from 'vitest';
import { parseDiagram } from './parse';
import { applyEdit } from './edit';
import { STATE_END, STATE_START, type DNode } from './types';
import { ALL_LINKS, ALL_SHAPES, FULL_ER, FULL_FLOW, FULL_STATE, SCREEN_FLOW, SEMI_FLOW, TRICKY_FLOW } from './samples';

const node = (text: string, id: string): DNode => {
  const n = parseDiagram(text).nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n;
};

describe('flowchart', () => {
  it('reads the header as written, with its direction', () => {
    const d = parseDiagram(FULL_FLOW);
    expect(d.kind).toBe('flowchart');
    expect(d.header).toBe('flowchart   LR');
    expect(d.direction).toBe('LR');
    expect(d.editable).toBe(true);
    expect(d.unknownLines).toEqual([]);
    const bare = parseDiagram('flowchart\n  A --> B\n');
    expect(bare.header).toBe('flowchart');
    expect(bare.direction).toBeUndefined();
    expect(parseDiagram('graph TD;A-->B;\n').header).toBe('graph TD');
  });

  it('reads all fourteen shapes', () => {
    const want: Record<string, DNode['shape']> = {
      a: 'rect', b: 'round', c: 'stadium', d: 'subroutine', e: 'cylinder', f: 'circle', g: 'doublecircle', h: 'asymmetric',
      i: 'diamond', j: 'hexagon', k: 'parallelogram', l: 'parallelogramAlt', m: 'trapezoid', n: 'trapezoidAlt',
    };
    const d = parseDiagram(ALL_SHAPES);
    expect(d.editable).toBe(true);
    for (const [id, shape] of Object.entries(want)) expect(node(ALL_SHAPES, id).shape).toBe(shape);
    expect(node(ALL_SHAPES, 'l').label).toBe('alt');
    expect(node(ALL_SHAPES, 'n').label).toBe('trapalt');
  });

  it('takes quotes, markdown strings and entities off labels', () => {
    const t = 'flowchart LR\n  A["Pay (card)"] --> B["`**bold** text`"]\n  C["say #quot;hi#quot;"]\n  D[plain text]\n  E["a#35;b"]\n';
    expect(node(t, 'A').label).toBe('Pay (card)');
    expect(node(t, 'B').label).toBe('**bold** text');
    expect(node(t, 'C').label).toBe('say "hi"');
    expect(node(t, 'D').label).toBe('plain text');
    expect(node(t, 'E').label).toBe('a#b');
  });

  it('a node without a label shows its id', () => {
    expect(node('flowchart LR\n  A --> B\n', 'A')).toEqual({ id: 'A', label: 'A', bareId: true, shape: 'rect' });
  });

  it('reads every link form, with Mermaid\'s longer forms kept as other', () => {
    const d = parseDiagram(ALL_LINKS);
    expect(d.editable).toBe(true);
    expect(d.edges.map((e) => [e.rawArrow, e.arrow, e.label])).toEqual([
      ['-->', 'arrow', ''], ['---', 'line', ''], ['-.->', 'dotted', ''], ['-.-', 'dottedLine', ''], ['==>', 'thick', ''], ['===', 'thickLine', ''],
      ['~~~', 'invisible', ''], ['--o', 'other', ''], ['--x', 'other', ''], ['<-->', 'other', ''], ['--->', 'other', ''], ['-..->', 'other', ''],
      ['====>', 'other', ''], ['-->', 'arrow', 'pipe'], ['-->', 'arrow', 'inline'], ['-.->', 'dotted', 'dotted'], ['==>', 'thick', 'thick'],
      ['-->', 'arrow', 'quoted (label)'],
    ]);
  });

  it('expands chains and & groups in Mermaid\'s order, numbering repeats', () => {
    const d = parseDiagram('flowchart LR\n  A & B --> C & D --> E\n  A --> C\n');
    expect(d.edges.map((e) => e.id)).toEqual(['A->C#0', 'A->D#0', 'B->C#0', 'B->D#0', 'C->E#0', 'D->E#0', 'A->C#1']);
  });

  it('splits ; statements, but not inside labels', () => {
    const d = parseDiagram(SEMI_FLOW);
    expect(d.edges.map((e) => e.id)).toEqual(['A->B#0', 'B->C#0']);
    const q = parseDiagram('flowchart LR\n  A["x;y"] --> B[p;q] ; B -->|"r;s"| C\n');
    expect(q.edges).toHaveLength(2);
    expect(q.nodes.map((n) => n.label)).toEqual(['x;y', 'p;q', 'C']);
    expect(q.edges[1].label).toBe('r;s');
  });

  it('understands A:::cls and keeps classes out of the id', () => {
    const d = parseDiagram('flowchart LR\n  A:::hot --> B[x]:::cold\n');
    expect(d.nodes.map((n) => n.id)).toEqual(['A', 'B']);
    expect(d.nodes[1].label).toBe('x');
  });

  it('allows - in ids without swallowing a link', () => {
    expect(parseDiagram('flowchart LR\n  user-db-->other-one\n').edges[0].id).toBe('user-db->other-one#0');
  });

  it('reads subgraphs: titles, nesting and generated ids', () => {
    const d = parseDiagram(TRICKY_FLOW);
    expect(d.editable).toBe(true);
    expect(d.groups).toEqual([
      { id: 'outer', label: 'Outer', members: ['near'] },
      { id: 'inner', label: 'Inner', members: ['mid', 'deep'], parent: 'outer' },
      { id: 'subGraph2', label: 'Two words', members: ['p', 'q', 'r', 's', 't'] },
    ]);
    expect(node(TRICKY_FLOW, 'top').group).toBeUndefined();
    const named = parseDiagram('flowchart LR\n  subgraph one\n    A\n  end\n  subgraph two["Second"]\n    B\n  end\n');
    expect(named.groups.map((x) => [x.id, x.label])).toEqual([['one', 'one'], ['two', 'Second']]);
  });

  it('shows the label Mermaid draws when a node is labelled twice (the last one)', () => {
    expect(node(TRICKY_FLOW, 'mid').label).toBe('Second');
  });

  it('keeps as-is lines without treating them as nodes', () => {
    const d = parseDiagram(FULL_FLOW);
    expect(d.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M']);
    expect(d.nodes.find((n) => n.id === 'K')!.group).toBe('pay');
  });

  it('a node may be called direction, and a word that merely starts like a keyword is a node', () => {
    expect(parseDiagram('flowchart LR\n  direction --> B\n').edges[0].id).toBe('direction->B#0');
    expect(parseDiagram('flowchart LR\n  style1 --> classy\n').edges[0].id).toBe('style1->classy#0');
    expect(parseDiagram('flowchart LR\n  endpoint --> B\n').nodes[0].id).toBe('endpoint');
  });

  it('marks a screen flow', () => {
    expect(parseDiagram(SCREEN_FLOW).kind).toBe('screenflow');
  });

  it('reads Windows line breaks and a file with no final break', () => {
    const d = parseDiagram('flowchart LR\r\n  A --> B\r\n  B --> C');
    expect(d.editable).toBe(true);
    expect(d.edges.map((e) => e.id)).toEqual(['A->B#0', 'B->C#0']);
  });
});

describe('state diagrams', () => {
  const d = parseDiagram(FULL_STATE);

  it('reads every statement', () => {
    expect(d.kind).toBe('state');
    expect(d.editable).toBe(true);
    expect(d.header).toBe('stateDiagram-v2');
    expect(d.direction).toBe('LR');
    expect(d.nodes.map((n) => [n.id, n.shape])).toEqual([
      ['Waiting', 'state'], ['Check', 'choice'], ['Split', 'fork'], ['Join', 'join'], [STATE_START, 'start'], ['A', 'state'], ['B', 'state'], [STATE_END, 'end'],
    ]);
  });

  it('reads the long name and description lines', () => {
    const w = node(FULL_STATE, 'Waiting');
    expect(w.label).toBe('Waiting for input');
    expect(w.bareId).toBe(false);
    expect(w.description).toBe('Shows the form\nKeeps the cursor in the box');
    expect(node(FULL_STATE, 'A').bareId).toBe(true);
  });

  it('reads transitions with and without labels', () => {
    expect(d.edges.find((e) => e.id === 'Waiting->Check#0')!.label).toBe('submit');
    expect(d.edges.find((e) => e.id === `${STATE_START}->Waiting#0`)!.label).toBe('');
    expect(d.edges.find((e) => e.id === `Join->${STATE_END}#0`)).toBeTruthy();
    expect(parseDiagram('stateDiagram\n  A --> B: tight colon\n').edges[0].label).toBe('tight colon');
    expect(parseDiagram('stateDiagram\n  A --> B : a : b --> c\n').edges[0].label).toBe('a : b --> c');
  });

  it('notes and class lines do not make states', () => {
    expect(parseDiagram('stateDiagram-v2\n  S1\n  note right of S1 : hello\n  note left of S1\n    many\n  end note\n').nodes.map((n) => n.id)).toEqual(['S1']);
  });
});

describe('database layouts', () => {
  const d = parseDiagram(FULL_ER);

  it('reads relationships', () => {
    expect(d.kind).toBe('er');
    expect(d.editable).toBe(true);
    expect(d.edges.map((e) => [e.id, e.label, e.rawArrow, e.er])).toEqual([
      ['CUSTOMER->ORDER#0', 'places', '||--o{', { fromEnd: 'exactlyOne', toEnd: 'zeroOrMore', identifying: true }],
      ['ORDER->LINE_ITEM#0', 'is made of', '||--|{', { fromEnd: 'exactlyOne', toEnd: 'oneOrMore', identifying: true }],
      ['PRODUCT->LINE_ITEM#0', 'appears on', '}o..o|', { fromEnd: 'zeroOrMore', toEnd: 'zeroOrOne', identifying: false }],
    ]);
  });

  it.each([
    ['||', 'exactlyOne'], ['|o', 'zeroOrOne'], ['}o', 'zeroOrMore'], ['}|', 'oneOrMore'],
  ])('reads the left end %s', (card, end) => {
    expect(parseDiagram(`erDiagram\n  A ${card}--|| B : x\n`).edges[0].er!.fromEnd).toBe(end);
  });

  it.each([
    ['||', 'exactlyOne'], ['o|', 'zeroOrOne'], ['o{', 'zeroOrMore'], ['|{', 'oneOrMore'],
  ])('reads the right end %s', (card, end) => {
    expect(parseDiagram(`erDiagram\n  A ||..${card} B : x\n`).edges[0].er!.toEnd).toBe(end);
  });

  it('reads table blocks, keys and comments', () => {
    expect(node(FULL_ER, 'CUSTOMER').attributes).toEqual([
      { type: 'string', name: 'name', keys: ['PK'], comment: 'the full name' },
      { type: 'int', name: 'age', keys: [] },
      { type: 'string', name: 'email', keys: ['UK'] },
    ]);
    expect(parseDiagram('erDiagram\n  A {\n    int id PK, FK "both"\n    decimal(10,2) price\n  }\n').nodes[0].attributes).toEqual([
      { type: 'int', name: 'id', keys: ['PK', 'FK'], comment: 'both' },
      { type: 'decimal(10,2)', name: 'price', keys: [] },
    ]);
  });

  it('reads a bare table line and a one-line block', () => {
    expect(node(FULL_ER, 'SUPPLIER').attributes).toEqual([]);
    expect(parseDiagram('erDiagram\n  A { string name }\n  B { }\n').nodes.map((n) => [n.id, n.attributes!.length])).toEqual([['A', 1], ['B', 0]]);
  });
});

describe('files the canvas can\'t edit', () => {
  const refuses = (text: string) => expect(() => applyEdit(text, { op: 'addNode', label: 'x' })).toThrow(/can't change this diagram/);

  it('new shape syntax', () => {
    const t = 'flowchart LR\n  A --> B\n  C@{ shape: cloud }\n  D --> E\n';
    const d = parseDiagram(t);
    expect(d.editable).toBe(false);
    expect(d.unknownLines).toEqual([3]);
    expect(d.why).toBe('Line 3 ("C@{ shape: cloud }") uses Mermaid\'s newer shape syntax (@{ ... }), which the canvas can\'t edit yet');
    refuses(t);
  });

  it('link ids', () => {
    const d = parseDiagram('flowchart LR\n  A e1@--> B\n');
    expect(d.editable).toBe(false);
    expect(d.unknownLines).toEqual([2]);
  });

  it('a random garbage line, naming the first of several', () => {
    const t = 'flowchart LR\n  A --> B\n  this is ((( garbage\n  and so is this\n';
    const d = parseDiagram(t);
    expect(d.editable).toBe(false);
    expect(d.unknownLines).toEqual([3, 4]);
    expect(d.why).toMatch(/^Line 3 \("this is \(\(\( garbage"\) /);
    expect(d.why).toMatch(/and 1 more line\)$/);
    refuses(t);
  });

  it('comments after a statement (Mermaid refuses them too)', () => {
    expect(parseDiagram('flowchart LR\n  A --> B %% hi\n').why).toMatch(/comment/);
  });

  it('subgraphs that never end or end twice', () => {
    expect(parseDiagram('flowchart LR\n  subgraph x\n  A\n').why).toMatch(/never ends/);
    expect(parseDiagram('flowchart LR\n  A\n  end\n').why).toMatch(/never opened/);
  });

  it('links to a subgraph', () => {
    const d = parseDiagram('flowchart LR\n  subgraph one\n    A\n  end\n  B --> one\n');
    expect(d.editable).toBe(false);
    expect(d.unknownLines).toEqual([5]);
    expect(d.why).toMatch(/links to the subgraph "one"/);
  });

  it('a space before a bracket (Mermaid refuses it too)', () => {
    expect(parseDiagram('flowchart LR\n  A [x] --> B\n').editable).toBe(false);
  });

  it('malformed keyword lines', () => {
    expect(parseDiagram('flowchart LR\n  A\n  style A\n').editable).toBe(false);
    expect(parseDiagram('flowchart LR\n  A\n  class\n').editable).toBe(false);
    expect(parseDiagram('flowchart LR\n  A\n  linkStyle x stroke:red\n').editable).toBe(false);
  });

  it('composite states and concurrency', () => {
    const t = 'stateDiagram-v2\n  state Outer {\n    [*] --> Inner\n  }\n';
    const d = parseDiagram(t);
    expect(d.editable).toBe(false);
    expect(d.unknownLines).toEqual([2, 4]);
    expect(d.why).toMatch(/^Line 2 \("state Outer \{"\) uses a composite state/);
    refuses(t);
    const c = 'stateDiagram-v2\n  A --> B\n  --\n  C --> D\n';
    expect(parseDiagram(c).why).toMatch(/parallel/);
    refuses(c);
  });

  it('database aliases and word relationships', () => {
    const t = 'erDiagram\n  p["The person"] {\n    string name\n  }\n';
    const d = parseDiagram(t);
    expect(d.editable).toBe(false);
    expect(d.why).toMatch(/^Line 2 \("p\["The person"\] \{"\) gives a table a display name/);
    refuses(t);
    const w = 'erDiagram\n  A one or more to zero or more B : has\n';
    expect(parseDiagram(w).why).toMatch(/in words/);
    refuses(w);
  });

  it('a garbage line in a table block', () => {
    const d = parseDiagram('erDiagram\n  A {\n    not a column at all here\n  }\n');
    expect(d.editable).toBe(false);
    expect(d.unknownLines).toEqual([3]);
  });

  it('sequence diagrams and other kinds, with empty nodes and edges', () => {
    const s = parseDiagram('sequenceDiagram\n  Alice->>Bob: Hi\n');
    expect(s).toMatchObject({ kind: 'sequence', editable: false, nodes: [], edges: [], why: 'Sequence diagrams are edited as text, with the picture beside it' });
    refuses('sequenceDiagram\n  Alice->>Bob: Hi\n');
    const g = parseDiagram('gantt\n  title x\n');
    expect(g).toMatchObject({ kind: 'other', editable: false, nodes: [], edges: [] });
    expect(g.why).toMatch(/gantt/);
    refuses('gantt\n  title x\n');
  });

  it('an empty file', () => {
    const d = parseDiagram('');
    expect(d.editable).toBe(false);
    expect(d.kind).toBe('other');
    refuses('');
  });
});
