import { describe, expect, it } from 'vitest';
import { detectKind } from './detect';

describe('detectKind', () => {
  it.each([
    ['flowchart LR\n  A --> B\n', 'flowchart'],
    ['graph TD\n', 'flowchart'],
    ['flowchart\n', 'flowchart'],
    ['graph TD;A-->B;\n', 'flowchart'],
    ['stateDiagram\n', 'state'],
    ['stateDiagram-v2\n', 'state'],
    ['erDiagram\n', 'er'],
    ['sequenceDiagram\n', 'sequence'],
    ['gantt\n', 'other'],
    ['classDiagram\n', 'other'],
    ['flowchart-elk TD\n', 'other'],
    ['graphs\n', 'other'],
    ['', 'other'],
    ['\n\n', 'other'],
    ['%% only a comment\n', 'other'],
  ])('%j is %s', (text, kind) => {
    expect(detectKind(text)).toBe(kind);
  });

  it('skips blank lines, comments, directives and front matter', () => {
    expect(detectKind('---\ntitle: x\nerDiagram: not this\n---\n\n%%{init: {"theme":"dark"}}%%\n%% hello\n\nerDiagram\n')).toBe('er');
    expect(detectKind('%%{\n  init: {"theme":"dark"}\n}%%\nstateDiagram-v2\n')).toBe('state');
  });

  it('reads a screen flow from its first comment line, before or after the header', () => {
    expect(detectKind('%% Screen flow: each box is a screen\nflowchart LR\n')).toBe('screenflow');
    expect(detectKind('flowchart LR\n  %% Screen flow\n  A --> B\n')).toBe('screenflow');
    expect(detectKind('%% Something else\n%% Screen flow\nflowchart LR\n')).toBe('flowchart');
    expect(detectKind('%% Screen flow\nerDiagram\n')).toBe('er');
  });

  it('a screen-flow comment inside front matter does not count', () => {
    expect(detectKind('---\n%% Screen flow\n---\nflowchart LR\n')).toBe('flowchart');
  });

  it('handles Windows line breaks', () => {
    expect(detectKind('%% Screen flow\r\nflowchart LR\r\n')).toBe('screenflow');
  });
});
