import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseChecklist, parseMinutes, waitsOnOwner } from '../src/lib/checklist.js';
import { parsePlan } from '../src/lib/plan.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { owner } from '../src/lib/owner.js';

const NONE = { when: '', how: '', who: '', eta: '' };

describe('parseChecklist', () => {
  it('reads plain "- [ ] step" lines as before', () => {
    const d = parseChecklist('- [x] Read the code\n- [ ] Write the route\n* [X] Star bullet\n+ [ ] Plus bullet\n');
    expect(d).toMatchObject({ done: 2, total: 4, percent: 50, sections: [] });
    expect(d.steps.map((s) => s.text)).toEqual(['Read the code', 'Write the route', 'Star bullet', 'Plus bullet']);
    for (const s of d.steps) expect(s).toMatchObject({ claude: NONE, estimateMin: null, waitsOnOwner: false });
  });

  it("reads the four detail lines of the system prompt's example", () => {
    const d = parseChecklist([
      '- [x] Read the cron setup',
      '- [ ] Add the nightly cleanup script',
      '  - When: after step 2',
      '  - How: a bash script scripts/cleanup.sh, run by cron every night at 02:00',
      '  - Who: Claude, with an Opus subagent writing its tests',
      '  - ETA: 20 min',
      '- [ ] the owner checks the first run',
      '  - Who: the owner',
    ].join('\n'));
    expect(d.total).toBe(3);
    expect(d.steps[0]).toMatchObject({ text: 'Read the cron setup', done: true, claude: NONE, estimateMin: null });
    expect(d.steps[1]).toMatchObject({
      text: 'Add the nightly cleanup script', done: false, estimateMin: 20, waitsOnOwner: false,
      claude: {
        when: 'after step 2', how: 'a bash script scripts/cleanup.sh, run by cron every night at 02:00',
        who: 'Claude, with an Opus subagent writing its tests', eta: '20 min',
      },
    });
    expect(d.steps[2]).toMatchObject({ claude: { ...NONE, who: 'the owner' }, waitsOnOwner: true, estimateMin: null });
  });

  it('accepts every way of writing a detail line', () => {
    const forms: Array<[string, string]> = [
      ['  - ETA: 10 min', '10 min'],
      ['  - **ETA:** 10 min', '10 min'],
      ['  - **ETA**: 10 min', '10 min'],
      ['  - **ETA: 10 min**', '10 min'],
      ['  - __ETA__: 10 min', '10 min'],
      ['  - *ETA*: 10 min', '10 min'],
      ['  ETA: 10 min', '10 min'], // no bullet
      ['  * ETA: 10 min', '10 min'],
      ['  + ETA: 10 min', '10 min'],
      ['\t- ETA: 10 min', '10 min'], // tab indent
      ['    - eta : 10 min', '10 min'], // any case, space before the colon
      ['  - Estimate: 10 min', '10 min'],
      ['  - TAKES: 10 min', '10 min'],
    ];
    for (const [line, eta] of forms) {
      const d = parseChecklist(`- [ ] Step\n${line}\n`);
      expect(d.steps[0].claude, line).toEqual({ ...NONE, eta });
      expect(d.steps[0].estimateMin, line).toBe(10);
    }
    const keys = parseChecklist('- [ ] Step\n  - WHEN: first\n  - how: by hand\n  - Who: Claude\n');
    expect(keys.steps[0].claude).toEqual({ when: 'first', how: 'by hand', who: 'Claude', eta: '' });
  });

  it('joins a repeated key with a space, and keeps blank lines and deeper notes inside the step', () => {
    const d = parseChecklist([
      '- [ ] Build it',
      '  - How: write the parser',
      '',
      '  some note Claude added',
      '  - How: then its tests',
      '  - Estimate: 15 min',
      '  - ETA: (review included)',
    ].join('\n'));
    expect(d.steps[0].claude).toEqual({ when: '', how: 'write the parser then its tests', who: '', eta: '15 min (review included)' });
    expect(d.steps[0].estimateMin).toBe(15);
  });

  it('ends a step at a heading or at any other line not indented under it', () => {
    const d = parseChecklist([
      '# Task',
      '- [ ] One',
      '- When: this is not indented, so it is not a detail',
      '  - How: and this one belongs to no step',
      '- [ ] Two',
      'A paragraph ends step two.',
      '  - ETA: 5 min',
      '- [ ] Three',
      '## Later',
      '  - ETA: 9 min',
      '- [x] Four',
    ].join('\n'));
    expect(d.steps.map((s) => s.claude)).toEqual([NONE, NONE, NONE, NONE]);
    expect(d.steps.map((s) => s.section)).toEqual(['Task', 'Task', 'Task', 'Later']);
    expect(d.sections).toEqual([{ name: 'Task', done: 0, total: 3 }, { name: 'Later', done: 1, total: 1 }]);
  });

  it('nested steps are steps, and their details belong to them', () => {
    const d = parseChecklist('- [ ] Parent\n  - ETA: 30 min\n  - [ ] Child\n    - ETA: 5 min\n- [ ] Next\n');
    expect(d.steps.map((s) => [s.text, s.estimateMin])).toEqual([['Parent', 30], ['Child', 5], ['Next', null]]);
  });

  it('caps step text at 300 and detail lines at 400 characters', () => {
    const d = parseChecklist(`- [ ] ${'s'.repeat(500)}\n  - How: ${'h'.repeat(300)}\n  - How: ${'i'.repeat(300)}\n`);
    expect(d.steps[0].text).toHaveLength(300);
    expect(d.steps[0].claude.how).toHaveLength(400);
    expect(d.steps[0].claude.how.startsWith('h'.repeat(300) + ' i')).toBe(true);
  });

  // reads this repo's own plan, which the clean source leaves out
  it.skipIf(IN_CLEAN_SOURCE)("counts exactly what parsePlan counts (this repo's PLAN.md and odd inputs)", () => {
    const docs = [
      fs.readFileSync(path.resolve(__dirname, '..', '..', 'docs', 'PLAN.md'), 'utf8'),
      '# Plan\n## M0\n- [x] a\n- [ ] b\n## M1\n* [X] c\n  - [ ] nested d\ntext - [x] not an item\n',
      '- [ ] a\r\n  - ETA: 5 min\r\n- [x] b\r\n',
      '```\n- [ ] in a code block\n```\n# Heading #\n-[ ] no space\n- [] empty box\n- [ ]\n- [ ] x\n',
      '',
    ];
    for (const md of docs) {
      const a = parseChecklist(md);
      const b = parsePlan(md);
      expect([a.done, a.total, a.percent]).toEqual([b.done, b.total, b.percent]);
      expect(a.sections).toEqual(b.sections);
      expect(a.steps.map((s) => [s.text.slice(0, 300), s.done, s.section])).toEqual(b.items.map((i) => [i.text.slice(0, 300), i.done, i.section]));
    }
  });
});

describe('parseMinutes', () => {
  it('reads the durations Claude writes', () => {
    const cases: Array<[string, number | null]> = [
      ['10 min', 10], ['1 h 30 min', 90], ['1h30', 90], ['1.5 h', 90], ['90', 90], ['10-15 min', 15], ['2 days', 960],
      ['20 min (plus 5 min review)', 20], ['soon', null],
      ['10–15 min', 15], ['10 to 15 minutes', 15], ['about 25 minutes', 25], ['2 hours', 120], ['1 hr', 60], ['3 hrs', 180],
      ['45m', 45], ['1 day', 480], ['1d', 480], ['0.25 h', 15], ['30 sec', 1], ['0 min', 1], ['', null], ['a few minutes', null],
      ['15 min; longer if the build is slow', 15], ['5 min, then a review', 5],
    ];
    for (const [s, m] of cases) expect(parseMinutes(s), s).toBe(m);
  });
});

describe('waitsOnOwner', () => {
  it('is true only when the Who line names the owner and not Claude', () => {
    expect(waitsOnOwner('the owner')).toBe(true);
    expect(waitsOnOwner('the owner (he pairs the phone in person)')).toBe(true);
    expect(waitsOnOwner(owner().toLowerCase())).toBe(true); // any case
    expect(waitsOnOwner('Claude, then the owner checks it')).toBe(false);
    expect(waitsOnOwner('Claude')).toBe(false);
    expect(waitsOnOwner("the owner's phone")).toBe(true);
    expect(waitsOnOwner(`${owner()}le`)).toBe(false); // a longer name that starts with the owner's
    expect(waitsOnOwner('')).toBe(false);
  });
});
