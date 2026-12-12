import { describe, expect, it } from 'vitest';
import { applyEdit, detectKind, newNodeId, parseDiagram } from '.';
import { samples } from './samples';
import { CANVAS_KINDS } from './types';
import { TEMPLATES, diagramKindOf } from '../../../../../../server/src/lib/diagramTemplates';

// The server keeps its own small copy of the kind rule (the list shows the kind without loading the model), and its starter
// files are read by the model: these tests hold the two sides together.
const CASES = [
  'flowchart LR\n  A --> B', 'graph TD;A-->B', 'flowchart', 'flowcharts are fun', 'graphite', 'stateDiagram', 'stateDiagram-v2\n[*] --> A', 'erDiagram', 'sequenceDiagram', 'gantt', 'classDiagram', '', '\n\n',
  '%% Screen flow: x\nflowchart LR\n  A --> B', 'flowchart LR\n  %% Screen flow: x\n  A --> B', '%% Other\n%% Screen flow\nflowchart LR', '%% screen FLOW\ngraph TD', '%%Screen flow\nsequenceDiagram',
  '---\ntitle: x\n---\nflowchart TD', '---\ntitle: x\n---\n%% Screen flow\ngraph LR', '---\nnot closed\nflowchart TD', '%%{init: {"theme":"dark"}}%%\nerDiagram', '%%{init:\n {"x":1}\n}%%\n%% c\nstateDiagram-v2',
  '﻿flowchart TD\n  A --> B', '﻿---\ntitle: x\n---\nerDiagram', 'flowchart TD\r\n  A --> B\r\n', '%% Screen flow\r\nflowchart TD\r\n', '  \n  %% c\n  sequenceDiagram\n',
];

describe('the server and the window read a file the same way', () => {
  it.each(CASES.map((c) => [JSON.stringify(c), c]))('%s', (_, text) => {
    expect(diagramKindOf(text)).toBe(detectKind(text));
  });
  it('on every sample too', () => {
    for (const [name, text] of Object.entries(samples)) expect([name, diagramKindOf(text)]).toEqual([name, detectKind(text)]);
  });
});

describe('names and sizes the window has to be safe with', () => {
  it.each(['constructor', '__proto__', 'toString'])('a box called %s draws, but stays out of the canvas with the reason', (id) => {
    const d = parseDiagram(`flowchart TD\n    ${id}[x] --> B\n`);
    expect(d.editable).toBe(false);
    expect(d.why).toContain(`"${id}"`);
  });
  it('a new box never gets one of those names', () => {
    const d = parseDiagram('flowchart TD\n    A --> B\n');
    expect(newNodeId(d, 'constructor')).toBe('n1');
    expect(applyEdit('flowchart TD\n    A --> B\n', { op: 'addNode', label: 'toString' }).newId).toBe('n1');
  });
  it('the biggest file there can be parses in moments (it runs on every key in the Text tab)', () => {
    const lines = ['flowchart TD'];
    for (let i = 0, size = 0; size < 512 * 1024; i += 1) { const l = `    n${i}[Box ${i}] -->|go| n${i + 1}`; lines.push(l); size += l.length + 1; }
    const text = lines.join('\n');
    const t0 = performance.now();
    const d = parseDiagram(text);
    expect(d.nodes.length).toBeGreaterThan(1000);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
  it('a line built to make a pattern backtrack costs nothing', () => {
    const t0 = performance.now();
    for (const text of [`flowchart TD\n    A[${'['.repeat(100_000)}`, `flowchart TD\n    ${'A -- '.repeat(40_000)}`, `flowchart TD\n    ${'-'.repeat(200_000)}>`, `erDiagram\n    ${'A |'.repeat(50_000)}`, `stateDiagram-v2\n    ${'"'.repeat(200_000)}`]) parseDiagram(text);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe('a file the parser trips over is a file it leaves alone', () => {
  it.each([
    ['a no-break space before the header', '\u00A0flowchart TD\n    A --> B\n'],
    ['a form feed before the header', '\fflowchart TD\n    A --> B\n'],
    ['an entity past the end of Unicode', 'flowchart TD\n    subgraph s ["#99999999;"]\n    A\n    end\n'],
    ['the same in a state name', 'stateDiagram-v2\n    state "#x7fffffff;" as A\n    A --> B\n'],
  ])('%s', (_, text) => {
    expect(() => parseDiagram(text)).not.toThrow();
    expect(detectKind(text)).toBe(parseDiagram(text).kind);
  });
  it('a named state can become a decision: its name line becomes the decision line', () => {
    const r = applyEdit('stateDiagram-v2\n    state "Check it" as C\n    [*] --> C\n', { op: 'setShape', id: 'C', shape: 'choice' });
    expect(r.text).toContain('state C <<choice>>');
    expect(parseDiagram(r.text).nodes.find((n) => n.id === 'C')?.shape).toBe('choice');
  });
  it('a table can not be renamed to a word the window can not use', () => {
    expect(() => applyEdit('erDiagram\n    A ||--o{ B : has\n', { op: 'setLabel', id: 'A', label: 'constructor' })).toThrow(/pick another name/);
  });
});

describe('the starter files', () => {
  it.each(TEMPLATES.map((t) => [t.name, t]))('%s is the kind it says, and opens on the canvas unless it is a sequence diagram', (_, t) => {
    expect(detectKind(t.text)).toBe(t.kind);
    const d = parseDiagram(t.text);
    if (CANVAS_KINDS.includes(t.kind)) expect([d.editable, d.why]).toEqual([true, undefined]);
    else expect(d.editable).toBe(false);
  });
});
