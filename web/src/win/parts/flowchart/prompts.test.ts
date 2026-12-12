import { describe, it, expect } from 'vitest';
import { buildBuildFromDiagramPrompt, buildDrawFromCodePrompt, DIAGRAM_NAME_RE, EDITABLE_SUBSET } from './prompts';
import { slugFromRequest } from './DrawFromCodeDialog';
import type { DiagramKind } from './model/types';

const base = { project: '/srv/www/shop', name: 'login', what: 'how a user signs in', redraw: false };
const KINDS: DiagramKind[] = ['flowchart', 'screenflow', 'state', 'er', 'sequence', 'other'];

describe('buildDrawFromCodePrompt', () => {
  it('asks for a read of the real code, quotes the request and names the file', () => {
    const t = buildDrawFromCodePrompt({ ...base, kind: 'flowchart' });
    expect(t).toContain('Read the code; don\'t guess.');
    expect(t).toContain('The request: "how a user signs in"');
    expect(t).toContain('/srv/www/shop/docs/diagrams/login.mmd');
    expect(t).toContain('Draw a flowchart.');
    expect(t).toContain('Use the real names from the code and short labels, at most about 30 boxes.');
    expect(t).toContain('Don\'t touch the .layout.json file beside it');
    expect(t).toContain('the window places new boxes itself');
    expect(t).toContain('The window shows your changes highlighted.');
    expect(t).toContain('summarise in a few lines what you drew and anything that surprised you');
    expect(t).not.toContain('This diagram already exists');
  });

  it('quotes a path with spaces', () => {
    const t = buildDrawFromCodePrompt({ ...base, project: '/srv/my shop', name: 'user flow', kind: 'any' });
    expect(t).toContain('"/srv/my shop/docs/diagrams/user flow.mmd"');
  });

  it('flattens and quotes a multi-line request', () => {
    const t = buildDrawFromCodePrompt({ ...base, what: 'the "pay" page\n and\n  its API', kind: 'any' });
    expect(t).toContain('The request: "the \'pay\' page and its API"');
  });

  it('lets Claude pick the kind for "any" and "other", listing the five kinds', () => {
    for (const kind of ['any', 'other'] as const) {
      const t = buildDrawFromCodePrompt({ ...base, kind });
      expect(t).toContain('Pick the kind that fits best: flowchart, screen flow (a flowchart whose first line is the comment `%% Screen flow: ...`), database layout (erDiagram), sequence diagram or state diagram.');
      expect(t).toContain(EDITABLE_SUBSET.er);
    }
  });

  it('names the chosen kind and gives only its syntax subset', () => {
    const er = buildDrawFromCodePrompt({ ...base, kind: 'er' });
    expect(er).toContain('Draw a database layout (erDiagram).');
    expect(er).toContain(EDITABLE_SUBSET.er);
    expect(er).not.toContain(EDITABLE_SUBSET.state);
    const sf = buildDrawFromCodePrompt({ ...base, kind: 'screenflow' });
    expect(sf).toContain('Draw a screen flow.');
    expect(sf).toContain('%% Screen flow:');
  });

  it('the redraw sentence appears only for a redraw', () => {
    const t = buildDrawFromCodePrompt({ ...base, kind: 'state', redraw: true });
    expect(t).toContain('This diagram already exists: read it first, keep the ids of boxes that still apply (so their places stay), and change what the code shows differently.');
  });

  it('every kind has a subset paragraph and stays under 2,500 characters', () => {
    for (const k of KINDS) {
      expect(EDITABLE_SUBSET[k].length).toBeGreaterThan(40);
      for (const redraw of [false, true]) {
        const t = buildDrawFromCodePrompt({ ...base, kind: k, redraw });
        expect(t.length).toBeLessThan(2500);
      }
    }
    expect(buildDrawFromCodePrompt({ ...base, kind: 'any', redraw: true }).length).toBeLessThan(2500);
  });

  it('a very long request is cut, keeping the prompt under the cap', () => {
    const t = buildDrawFromCodePrompt({ ...base, kind: 'any', redraw: true, what: 'x'.repeat(5000) });
    expect(t.length).toBeLessThan(2500);
    expect(t).toContain('…"');
  });

  it('subsets name the syntax the editor understands', () => {
    expect(EDITABLE_SUBSET.flowchart).toContain('-->');
    expect(EDITABLE_SUBSET.flowchart).toContain('A@{');
    expect(EDITABLE_SUBSET.state).toContain('<<choice>>');
    expect(EDITABLE_SUBSET.state).toContain('No composite states');
    expect(EDITABLE_SUBSET.er).toContain('||--o{');
    expect(EDITABLE_SUBSET.er).toContain('PK');
    expect(EDITABLE_SUBSET.sequence).toContain('Any Mermaid sequence syntax');
  });
});

describe('buildBuildFromDiagramPrompt', () => {
  it('says the diagram is the plan and lists the care rules', () => {
    const t = buildBuildFromDiagramPrompt({ project: '/srv/www/shop', name: 'login' });
    expect(t).toContain('The diagram is the plan.');
    expect(t).toContain('docs/diagrams/login.mmd');
    expect(t).toContain('and the code that exists now first');
    expect(t).toContain('say what is unclear instead of guessing');
    expect(t).toContain('Don\'t edit the diagram unless');
    expect(t).toContain('Ask before deleting files or changing a database.');
    expect(t).toContain('report what you changed');
    expect(t.length).toBeLessThan(2500);
  });

  it('quotes a name with spaces', () => {
    expect(buildBuildFromDiagramPrompt({ project: '/p', name: 'user flow' })).toContain('"docs/diagrams/user flow.mmd"');
  });
});

describe('names', () => {
  it('slugs a request into a name the rule accepts', () => {
    for (const what of ['how a user signs in', 'src/payments', 'The DB tables!!', '???', '', 'a very long request that keeps going on and on and on']) {
      const s = slugFromRequest(what);
      expect(DIAGRAM_NAME_RE.test(s)).toBe(true);
    }
    expect(slugFromRequest('how a user signs in')).toBe('how-a-user-signs-in');
    expect(slugFromRequest('src/payments')).toBe('src-payments');
    expect(slugFromRequest('???')).toBe('diagram');
  });

  it('the name rule is the Design board\'s', () => {
    expect(DIAGRAM_NAME_RE.test('my flow_1')).toBe(true);
    expect(DIAGRAM_NAME_RE.test('-bad')).toBe(false);
    expect(DIAGRAM_NAME_RE.test('a/b')).toBe(false);
    expect(DIAGRAM_NAME_RE.test('a'.repeat(62))).toBe(false);
  });
});
