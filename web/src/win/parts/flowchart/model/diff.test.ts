import { describe, expect, it } from 'vitest';
import { diffDiagrams, lineDiff, textLines, type LineOp } from './diff';
import { parseDiagram } from './parse';
import { applyEdit } from './edit';
import { FULL_ER, FULL_FLOW, FULL_STATE } from './samples';

const diff = (a: string, b: string) => diffDiagrams(parseDiagram(a), a, parseDiagram(b), b);

/** The edit really turns a into b, and keeps every matched line equal. */
function applies(a: string[], b: string[], ops: LineOp[]): void {
  const out: string[] = [];
  let ai = 0;
  for (const op of ops) {
    if (op.t === '=') {
      expect(a[op.a]).toBe(b[op.b]);
      expect(op.a).toBe(ai);
      out.push(a[op.a]);
      ai++;
    } else if (op.t === '-') {
      expect(op.a).toBe(ai);
      ai++;
    } else out.push(b[op.b]);
  }
  expect(ai).toBe(a.length);
  expect(out).toEqual(b);
}

describe('lineDiff', () => {
  const size = (ops: LineOp[]) => ops.filter((o) => o.t !== '=').length;

  it.each<[string[], string[], number]>([
    [[], [], 0],
    [['a'], [], 1],
    [[], ['a'], 1],
    [['a', 'b', 'c'], ['a', 'b', 'c'], 0],
    [['a', 'b', 'c'], ['a', 'x', 'c'], 2],
    [['a', 'b', 'c', 'a', 'b', 'b', 'a'], ['c', 'b', 'a', 'b', 'a', 'c'], 5],
    [['x', 'y'], ['y', 'x'], 2],
    [['a', 'a', 'a'], ['a'], 2],
  ])('%j to %j', (a, b, want) => {
    const ops = lineDiff(a, b);
    applies(a, b, ops);
    expect(size(ops)).toBe(want);
  });

  it('agrees with a plain longest-common-subsequence table on random texts', () => {
    let seed = 12345;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const lcs = (a: string[], b: string[]) => {
      const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]);
      return t[a.length][b.length];
    };
    for (let i = 0; i < 300; i++) {
      const a = Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)]);
      const b = Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)]);
      const ops = lineDiff(a, b);
      applies(a, b, ops);
      expect(size(ops)).toBe(a.length + b.length - 2 * lcs(a, b));
    }
  });

  it('stays correct when two huge texts share nothing', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 6000 }, (_, i) => `b${i}`);
    applies(a, b, lineDiff(a, b));
  });
});

describe('textLines', () => {
  it('ignores the final line break and the file\'s line-break style', () => {
    expect(textLines('')).toEqual([]);
    expect(textLines('a\nb\n')).toEqual(['a', 'b']);
    expect(textLines('a\r\nb')).toEqual(['a', 'b']);
  });
});

describe('diffDiagrams', () => {
  it('nothing changed', () => {
    expect(diff(FULL_FLOW, FULL_FLOW)).toEqual({ nodes: {}, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 0, linesRemoved: 0 });
  });

  it('marks added nodes and edges', () => {
    const h = diff('flowchart LR\n  A --> B\n', 'flowchart LR\n  A --> B\n  B --> C[New]\n');
    expect(h.nodes).toEqual({ C: 'added' });
    expect(h.edges).toEqual({ 'B->C#0': 'added' });
    expect([h.linesAdded, h.linesRemoved]).toEqual([1, 0]);
  });

  it('keeps removed nodes and edges whole', () => {
    const h = diff('flowchart LR\n  A["Old box"] -->|go| B\n', 'flowchart LR\n  B\n');
    expect(h.removedNodes).toEqual([{ id: 'A', label: 'Old box', shape: 'rect' }]);
    expect(h.removedEdges).toEqual([{ id: 'A->B#0', from: 'A', to: 'B', label: 'go', arrow: 'arrow', rawArrow: '-->' }]);
    expect([h.linesAdded, h.linesRemoved]).toEqual([1, 1]);
  });

  it.each([
    ['label', 'flowchart LR\n  A[x]\n', 'flowchart LR\n  A[y]\n'],
    ['shape', 'flowchart LR\n  A[x]\n', 'flowchart LR\n  A(x)\n'],
    ['group', 'flowchart LR\n  A[x]\n', 'flowchart LR\n  subgraph S\n    A[x]\n  end\n'],
  ])('a changed %s marks the node', (_n, a, b) => {
    expect(diff(a, b).nodes).toEqual({ A: 'changed' });
  });

  it('a state\'s description and a table\'s columns mark the node', () => {
    expect(diff('stateDiagram-v2\n  A\n', 'stateDiagram-v2\n  A\n  A : words\n').nodes).toEqual({ A: 'changed' });
    expect(diff('erDiagram\n  A {\n    int x\n  }\n', 'erDiagram\n  A {\n    int y\n  }\n').nodes).toEqual({ A: 'changed' });
  });

  it.each([
    ['label', 'flowchart LR\n  A -->|x| B\n', 'flowchart LR\n  A -->|y| B\n'],
    ['arrow', 'flowchart LR\n  A --> B\n', 'flowchart LR\n  A -.-> B\n'],
    ['raw token', 'flowchart LR\n  A --o B\n', 'flowchart LR\n  A --x B\n'],
  ])('a changed %s marks the edge', (_n, a, b) => {
    expect(diff(a, b).edges).toEqual({ 'A->B#0': 'changed' });
  });

  it('changed database ends mark the edge', () => {
    expect(diff('erDiagram\n  A ||--o{ B : x\n', 'erDiagram\n  A ||--|{ B : x\n').edges).toEqual({ 'A->B#0': 'changed' });
    expect(diff('erDiagram\n  A ||--o{ B : x\n', 'erDiagram\n  A ||..o{ B : x\n').edges).toEqual({ 'A->B#0': 'changed' });
  });

  it('a comment changes the line counts, not the marks', () => {
    const h = diff('flowchart LR\n  %% old\n  A\n', 'flowchart LR\n  %% new\n  A\n');
    expect(h.nodes).toEqual({});
    expect([h.linesAdded, h.linesRemoved]).toEqual([1, 1]);
  });

  it('sequence and other kinds give only line counts', () => {
    const h = diff('sequenceDiagram\n  A->>B: hi\n', 'sequenceDiagram\n  A->>B: hi\n  B->>A: yo\n');
    expect(h).toEqual({ nodes: {}, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 1, linesRemoved: 0 });
  });

  it('a change of kind: everything is added and removed, nothing is lost', () => {
    const h = diff('flowchart LR\n  A --> B\n', 'erDiagram\n  C ||--o{ D : x\n');
    expect(h.nodes).toEqual({ C: 'added', D: 'added' });
    expect(h.removedNodes.map((n) => n.id)).toEqual(['A', 'B']);
  });

  it('marks what each kind of op did', () => {
    const del = applyEdit(FULL_ER, { op: 'deleteNodes', ids: ['SUPPLIER'] }).text;
    expect(diff(FULL_ER, del).removedNodes.map((n) => n.id)).toEqual(['SUPPLIER']);
    const add = applyEdit(FULL_STATE, { op: 'addEdge', from: 'A', to: 'B' }).text;
    expect(diff(FULL_STATE, add).edges).toEqual({ 'A->B#0': 'added' });
  });

  it('writing a & group out shows nothing changed in the picture', () => {
    const t = 'flowchart LR\n  A[x] & B --> C\n';
    const out = applyEdit(t, { op: 'setEdgeLabel', edge: 'B->C#0', label: 'on' }).text;
    const h = diff(t, out);
    expect(h.nodes).toEqual({});
    expect(h.edges).toEqual({ 'B->C#0': 'changed' });
    expect(h.removedEdges).toEqual([]);
  });
});
