import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BadChange, StaleIdea, changeIdeas, ideaSection, readIdeas, type IdeaGroup } from '../src/lib/ideasFile.js';
import {
  LIMITS, StalePlan, boardProblem, boardTemplate, cardFromIdea, cardSection, changeBoard, changeRequirements, ideaFromCard,
  readBoard, readRequirements, requirementsProblem, requirementsTemplate, sectionKey, type BoardChange, type BoardColumn,
  type Card, type RequirementsChange,
} from '../src/lib/planFile.js';
import { owner } from '../src/lib/owner.js';

// The Plan window's files: board.md and requirements.md, read tolerantly and
// changed only by operations on the text as it is, every line a change doesn't touch written back as it was.

const NOW = new Date(2026, 9, 30, 14, 5); // 2026-10-30, this box's time
const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'samples', 'plan');
const BOARD = fs.readFileSync(path.join(SAMPLES, 'board.md'), 'utf8');
const REQS = fs.readFileSync(path.join(SAMPLES, 'requirements.md'), 'utf8');
const lines = (...l: string[]) => l.join('\n') + '\n';
const board = (text: string | null, c: BoardChange) => changeBoard(text, c, NOW);
const reqs = (text: string | null, c: RequirementsChange) => changeRequirements(text, c, NOW);
const at = (text: string, column: BoardColumn, index: number) => ({ column, index, key: readBoard(text)[column][index].key });
const mAt = (text: string, index: number) => ({ index, key: readBoard(text).milestones[index].key });
const rAt = (text: string, index: number) => ({ index, key: readRequirements(text).items[index].key });
const titles = (text: string, column: BoardColumn | 'milestones') => (readBoard(text)[column] as Array<{ title: string }>).map((c) => c.title);
const fieldsOf = (c: Card) => ({ title: c.title, details: c.details, size: c.size ?? '', milestone: c.milestone ?? '', links: c.links });
/** Every card and milestone's key, in its place. */
const keys = (text: string) => { const b = readBoard(text); return { m: b.milestones.map((x) => x.key), p: b.planned.map((x) => x.key), b: b.building.map((x) => x.key), d: b.done.map((x) => x.key) }; };
/** The lines of `a` missing from `b` and the other way round (a rough diff: what a change touched). */
const touched = (a: string, b: string) => {
  const less = (x: string[], y: string[]) => { const left = y.slice(); return x.filter((l) => { const i = left.indexOf(l); if (i < 0) return true; left.splice(i, 1); return false; }); };
  const A = a.split('\n'), B = b.split('\n');
  return { gone: less(A, B), added: less(B, A) };
};

describe('a drag between columns', () => {
  it('keeps every line ending of a bare-CR card next to a blank LF line', () => {
    const card = '## Two\r_Added 2026-10-29 by Sam_\r\rDetails.\r';
    const text = `# Planned\n\n## One\n\n${card}\n# Building\n\n## Three\n\n# Done\n`;
    const next = board(text, { op: 'card.move', at: at(text, 'planned', 1), to: 'building', index: 1 });
    expect(titles(next, 'building')).toEqual(['Three', 'Two']);
    expect(next).toBe(`# Planned\n\n## One\n\n# Building\n\n## Three\n\n${card}\n\n# Done\n`);
  });
});

describe('reading the sample plan', () => {
  it('board.md: milestones, the three columns, notes, links and details', () => {
    const b = readBoard(BOARD);
    expect(b.milestones.map((m) => [m.title, m.due])).toEqual([['First version', '2026-11-15'], ['Sharing', '2026-12-06']]);
    expect(b.milestones[0].details).toMatch(/^A to-do list that works/);
    expect(titles(BOARD, 'planned')).toEqual(['Due dates and reminders', 'Shared lists']);
    expect(titles(BOARD, 'building')).toEqual(['Sign in']);
    expect(titles(BOARD, 'done')).toEqual(['Add and delete tasks', 'Keep tasks after a reload', 'Tick tasks off']);
    expect(b.building[0]).toEqual({
      key: expect.stringMatching(/^[0-9a-f]{16}$/), title: 'Sign in', note: 'Added 2026-10-29 by Sam · about 3 hours · Milestone: Sharing',
      by: 'Sam', added: '2026-10-29', kept: null, size: 'about 3 hours', milestone: 'Sharing',
      links: [{ kind: 'diagram', target: 'docs/diagrams/login.mmd' }, { kind: 'file', target: 'server/routes/auth.js' }, { kind: 'session', target: 'cw-todo-1' }],
      details: 'An email and a password (at least 8 characters). Passwords are stored hashed, never as typed.', requirements: [],
    });
    expect(b.notice).toEqual({ loose: null, stray: null, other: [] });
  });

  it('requirements.md: numbers, status lines (met, not met, unclear, none), features, details', () => {
    const r = readRequirements(REQS);
    expect(r.items.map((i) => [i.id, i.status, i.checked])).toEqual([['R1', 'met', '2026-10-30'], ['R2', 'met', '2026-10-30'], ['R3', 'unclear', '2026-10-30'], ['R4', 'not met', '2026-10-30'], ['R5', null, null]]);
    expect(r.items[3]).toMatchObject({ title: 'Users sign in with an email and a password of at least 8 characters', reason: 'The sign-in form has no length check yet (server/routes/auth.js).', features: ['Sign in'], details: 'Passwords are never stored as typed: only a hash of them.' });
    expect(r.items[4].features).toEqual(['Shared lists', 'Sign in']);
    expect(r.notice).toEqual({ loose: null, stray: null, other: [] });
  });

  it('both samples read as plan files a professor could hand out', () => {
    expect(boardProblem(BOARD)).toBeNull();
    expect(requirementsProblem(REQS)).toBeNull();
  });

  it('a change that changes nothing gives back every byte; a card moved up and down again too', () => {
    const b = readBoard(BOARD);
    for (const col of ['planned', 'building', 'done'] as const) {
      b[col].forEach((c, i) => expect(board(BOARD, { op: 'card.edit', at: { column: col, index: i, key: c.key }, fields: fieldsOf(c) })).toBe(BOARD));
    }
    b.milestones.forEach((m, i) => expect(board(BOARD, { op: 'milestone.edit', at: { index: i, key: m.key }, fields: { title: m.title, due: m.due ?? '', details: m.details } })).toBe(BOARD));
    const down = board(BOARD, { op: 'card.move', at: at(BOARD, 'done', 0), to: 'done', index: 1 });
    expect(titles(down, 'done')).toEqual(['Keep tasks after a reload', 'Add and delete tasks', 'Tick tasks off']);
    expect(board(down, { op: 'card.move', at: at(down, 'done', 1), to: 'done', index: 0 })).toBe(BOARD);
    const r = readRequirements(REQS);
    r.items.forEach((x, i) => expect(reqs(REQS, { op: 'req.edit', at: { index: i, key: x.key }, fields: { title: x.title, details: x.details, features: x.features } })).toBe(REQS));
    const moved = reqs(REQS, { op: 'req.move', at: rAt(REQS, 0), dir: 'down' });
    expect(reqs(moved, { op: 'req.move', at: rAt(moved, 1), dir: 'up' })).toBe(REQS);
  });
});

describe('odd files', () => {
  it('a missing or empty file is an empty board; a first change starts from the template', () => {
    for (const t of [null, '', '\n\n', boardTemplate()]) expect(readBoard(t)).toEqual({ milestones: [], planned: [], building: [], done: [], notice: { loose: null, stray: null, other: [] } });
    for (const t of [null, '', requirementsTemplate()]) expect(readRequirements(t)).toEqual({ items: [], notice: { loose: null, stray: null, other: [] } });
    const out = board(null, { op: 'card.add', column: 'planned', fields: { title: 'First card', details: 'Hello.', size: 'small' } });
    expect(out.startsWith(boardTemplate().replace(/\n# Building\n\n# Done\n$/, ''))).toBe(true);
    expect(out).toContain(`# Planned\n\n## First card\n_Added 2026-10-30 by ${owner()} · small_\n\nHello.\n\n# Building\n`);
    expect(boardTemplate()).toContain(`_Added 2026-10-30 by ${owner()} · about 2 hours · Milestone: First version_`);
    const r = reqs('', { op: 'req.add', fields: { title: 'It works', details: '', features: [] } });
    expect(r.endsWith('# Requirements\n\n## R1. It works\n')).toBe(true);
  });

  it('CRLF and a BOM are kept; a change writes only its card, in the file\'s own line endings', () => {
    const crlf = '﻿' + BOARD.replace(/\n/g, '\r\n');
    const r = readBoard(crlf);
    expect(r.planned.map((c) => c.key)).toEqual(readBoard(BOARD).planned.map((c) => c.key));
    const c = r.done[1];
    const out = board(crlf, { op: 'card.edit', at: { column: 'done', index: 1, key: c.key }, fields: { ...fieldsOf(c), details: 'Saved on every change.' } });
    expect(out.startsWith('﻿')).toBe(true);
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
    expect(out).toBe(crlf.replace('Tasks are saved in the browser (localStorage) every time the list changes.', 'Saved on every change.'));
  });

  it('unknown sections, cards before any section and a second "# Done" are kept and named, never shown or changed', () => {
    const text = lines('## Stray card at the top', 'x', '', '# Milestones', '', '# Planned:', '', '## A', '', '# Notes for the class', '', '## Not a card', '', '# Building (now)', '', '## B', '', '# Done', '', '# Done', '', '## Old');
    const r = readBoard(text);
    expect([titles(text, 'planned'), titles(text, 'building'), titles(text, 'done')]).toEqual([['A'], ['B'], []]);
    expect(r.notice.other).toEqual(['Notes for the class', 'Done']);
    // The card above every section shows nowhere, so it is counted.
    expect(r.notice.loose).toEqual({ lines: 2, where: 'the top of the file', first: '## Stray card at the top' });
    expect(readRequirements('## Above\n\n# Requirements\n\n## R1. A\n').notice.loose).toEqual({ lines: 1, where: 'the top of the file', first: '## Above' });
    expect(readBoard('Words above any section.\n\n# Planned\n').notice.loose).toBeNull();
    const out = board(text, { op: 'card.move', at: at(text, 'planned', 0), to: 'done', index: 0 });
    expect(titles(out, 'done')).toEqual(['A']);
    for (const keep of ['## Stray card at the top', '# Notes for the class\n\n## Not a card', '# Done\n\n## Old']) expect(out).toContain(keep);
  });

  it('loose text in a section is counted; a stray fence is reported, and a change that would close it is refused', () => {
    const text = lines('# Planned', '', 'a bullet typed by hand', '', '## A', '_Added 2026-10-30 by Sam_', '```sh', 'npm test', '', '## B', 'b');
    const r = readBoard(text);
    expect(r.notice.loose).toEqual({ lines: 1, where: 'Planned', first: 'a bullet typed by hand' });
    expect(r.notice.stray).toEqual({ line: 7, kind: 'code', text: '```sh', count: 1, where: 'A' });
    expect(titles(text, 'planned')).toEqual(['A', 'B']);
    expect(() => board(text, { op: 'card.add', column: 'planned', fields: { title: 'C', details: 'Run:\n```\nnpm test\n```', size: '' } }))
      .toThrow('That change would hide other cards and milestones, so nothing was changed: a code block (```) in the file was opened by hand and never closed, at line 7, in "A" ("```sh").');
    // A change that closes nothing goes through, and the fence is still text.
    const ok = board(text, { op: 'card.move', at: at(text, 'planned', 1), to: 'planned', index: 0 });
    expect(titles(ok, 'planned')).toEqual(['B', 'A']);
    const comment = lines('# Planned', '', '## A', '<!-- todo', '', '## B');
    expect(readBoard(comment).notice.stray).toMatchObject({ kind: 'comment', where: 'A' });
    expect(() => board(comment, { op: 'card.add', column: 'planned', fields: { title: 'C', details: 'an arrow -->', size: '' } })).toThrow(BadChange);
  });

  it('headings inside code blocks and comments are text; requirement headings in every form', () => {
    const text = lines('# Requirements', '', '## R1. One', '```', '## not a heading', '```', '', '## R2: Two', '', '## R3 - Three', '', '## 4. Four', '', '## 5) Five', '', '## No number', '<!--', '## hidden', '-->');
    const r = readRequirements(text);
    expect(r.items.map((i) => [i.id, i.title])).toEqual([['R1', 'One'], ['R2', 'Two'], ['R3', 'Three'], ['R4', 'Four'], ['R5', 'Five'], [null, 'No number']]);
    expect(r.items[0].details).toBe('```\n## not a heading\n```');
    // A file of "## " requirements with no "# Requirements" heading is the list itself.
    expect(readRequirements('## R1. Alone\n').items.map((i) => i.title)).toEqual(['Alone']);
    expect(requirementsProblem('## R1. Alone\n')).toMatch(/no # Requirements section/);
  });

  it('a number needs a space after its "." or ")": "## 3.5 second page load" has none', () => {
    const r = readRequirements(lines('# Requirements', '', '## 3.5 second page load', '', '## R3.5 seconds', '', '## 2)typo', '', '## 4. Real', '', '## R5: Real too', '', '## 6.'));
    expect(r.items.map((i) => [i.id, i.title])).toEqual([[null, '3.5 second page load'], [null, 'R3.5 seconds'], [null, '2)typo'], ['R4', 'Real'], ['R5', 'Real too'], ['R6', '']]);
  });

  it('a status line: the word read case-insensitively; any other word is unclear, kept in the reason', () => {
    const r = readRequirements(lines('# Requirements', '', '## R1. A', '*Status: NOT MET · checked 2026-10-29 · why*', '', '## R2. B', '_Status: maybe · it depends_', '- Feature: X'));
    expect(r.items.map((i) => [i.status, i.checked, i.reason, i.features])).toEqual([['not met', '2026-10-29', 'why', []], ['unclear', null, 'maybe · it depends', ['X']]]);
  });

  it('link paths: "./" dropped, an absolute path in the project shown relative, ".." and outside paths kept as written', () => {
    const text = lines('# Planned', '', '## A', '_Added 2026-10-30 by Sam_', '- File: ./src/a.js', '* diagram: /proj/docs/d.mmd', '- File: ../x', '- file: /etc/passwd', '', 'Details.');
    expect(readBoard(text, { project: '/proj' }).planned[0]).toMatchObject({
      links: [{ kind: 'file', target: 'src/a.js' }, { kind: 'diagram', target: 'docs/d.mmd' }, { kind: 'file', target: '../x' }, { kind: 'file', target: '/etc/passwd' }],
      details: 'Details.',
    });
  });

  it('load checks: a board needs one of its sections, requirements their section; no stray block', () => {
    expect(boardProblem('# Something else\n')).toMatch(/none of the sections/);
    expect(boardProblem('# Done\n\n## A\n```\n')).toMatch(/opened and never closed at line 4/);
    expect(requirementsProblem('# Requirements\n\n## R1. A\n<!--\n')).toMatch(/comment \(<!--\) opened and never closed/);
  });
});

describe('board changes: each changes only its card', () => {
  it('add puts a card last in its column with the owner\'s note, size, milestone and links', () => {
    const out = board(BOARD, { op: 'card.add', column: 'planned', fields: { title: 'Dark mode', details: 'For night owls.', size: 'about 1 hour', milestone: 'Sharing', links: [{ kind: 'file', target: './src/theme.css' }] } });
    expect(titles(out, 'planned')).toEqual(['Due dates and reminders', 'Shared lists', 'Dark mode']);
    expect(out).toContain(`## Dark mode\n_Added 2026-10-30 by ${owner()} · about 1 hour · Milestone: Sharing_\n- File: src/theme.css\n\nFor night owls.\n\n# Building`);
    expect(touched(BOARD, out).gone).toEqual([]);
    const k = keys(BOARD), k2 = keys(out);
    expect([k2.m, k2.b, k2.d, k2.p.slice(0, 2)]).toEqual([k.m, k.b, k.d, k.p]);
  });

  it('edit writes only what changed: the heading, the note\'s size or milestone, the links, the details', () => {
    const c = readBoard(BOARD).planned[1];
    const a = at(BOARD, 'planned', 1);
    expect(touched(BOARD, board(BOARD, { op: 'card.edit', at: a, fields: { ...fieldsOf(c), title: 'Shared lists for two' } }))).toEqual({ gone: ['## Shared lists'], added: ['## Shared lists for two'] });
    expect(touched(BOARD, board(BOARD, { op: 'card.edit', at: a, fields: { ...fieldsOf(c), size: 'a day' } }))).toEqual({ gone: ['_Added 2026-10-30 by Sam · about 4 hours · Milestone: Sharing_'], added: ['_Added 2026-10-30 by Sam · a day · Milestone: Sharing_'] });
    expect(touched(BOARD, board(BOARD, { op: 'card.edit', at: a, fields: { ...fieldsOf(c), milestone: 'First version' } })).added).toEqual(['_Added 2026-10-30 by Sam · about 4 hours · Milestone: First version_']);
    const noMs = board(BOARD, { op: 'card.edit', at: a, fields: { ...fieldsOf(c), milestone: '' } });
    expect(readBoard(noMs).planned[1]).toMatchObject({ milestone: null, size: 'about 4 hours', note: 'Added 2026-10-30 by Sam · about 4 hours' });
    const links = board(BOARD, { op: 'card.edit', at: a, fields: { ...fieldsOf(c), links: [{ kind: 'session', target: 'cw-todo-2' }, { kind: 'file', target: 'server/routes/lists.js' }] } });
    expect(touched(BOARD, links)).toEqual({ gone: [], added: ['- Session: cw-todo-2'] });
    // Links not given: kept as they are.
    const { links: _l, ...noLinks } = fieldsOf(c);
    expect(board(BOARD, { op: 'card.edit', at: a, fields: { ...noLinks, details: 'New words.' } })).toBe(BOARD.replace("The owner of a list types a friend's email address; the friend sees the list and can tick tasks off.", 'New words.'));
  });

  it('a hand-written card without a note gets one only when a size or milestone is set, its details kept apart', () => {
    const text = lines('# Planned', '', '## Bare', 'Details right under it.');
    const c = readBoard(text).planned[0];
    expect(c).toMatchObject({ note: '', details: 'Details right under it.', links: [] });
    const out = board(text, { op: 'card.edit', at: at(text, 'planned', 0), fields: { ...fieldsOf(c), size: 'small' } });
    expect(out).toBe(lines('# Planned', '', '## Bare', '_Size: small_', 'Details right under it.'));
    expect(readBoard(out).planned[0]).toMatchObject({ size: 'small', details: 'Details right under it.' });
  });

  it('remove takes out exactly its card; move goes to a place in another column', () => {
    const r = board(BOARD, { op: 'card.remove', at: at(BOARD, 'building', 0) });
    expect(titles(r, 'building')).toEqual([]);
    expect(r).toContain('# Building\n\n# Done');
    expect(touched(BOARD, r).added).toEqual([]);
    const m = board(BOARD, { op: 'card.move', at: at(BOARD, 'building', 0), to: 'done', index: 1 });
    expect(titles(m, 'done')).toEqual(['Add and delete tasks', 'Sign in', 'Keep tasks after a reload', 'Tick tasks off']);
    expect(readBoard(m).done[1].key).toBe(readBoard(BOARD).building[0].key);
    const last = board(BOARD, { op: 'card.move', at: at(BOARD, 'planned', 0), to: 'done', index: 99 });
    expect(titles(last, 'done').at(-1)).toBe('Due dates and reminders');
    expect(last.endsWith('A checkbox on each task; a ticked task is struck through and moves to the bottom.\n\n## Due dates and reminders\n_Added 2026-10-30 by Sam · about 3 hours · Milestone: Sharing_\n- Diagram: docs/diagrams/reminders.mmd\n\nA task can have a due date. Tasks due today show at the top, in red when they are late.\n')).toBe(true);
  });

  it('a missing column section is made in its place', () => {
    const text = lines('# Planned', '', '## A', '', '# Done', '', '## B');
    const out = board(text, { op: 'card.move', at: at(text, 'planned', 0), to: 'building', index: 0 });
    expect(out).toBe(lines('# Planned', '', '# Building', '', '## A', '', '# Done', '', '## B'));
  });

  it('a change aimed at a card that changed or moved meanwhile is refused (StalePlan, a StaleIdea): nothing changes', () => {
    const seen = at(BOARD, 'planned', 0);
    const edited = BOARD.replace('A task can have a due date.', 'A task can have a due date (Claude added this).');
    for (const c of [{ op: 'card.remove', at: seen }, { op: 'card.edit', at: seen, fields: { title: 'x' } }, { op: 'card.move', at: seen, to: 'done', index: 0 }] as BoardChange[]) {
      expect(() => board(edited, c)).toThrow(StalePlan);
      expect(() => board(edited, c)).toThrow(StaleIdea);
    }
    expect(() => board(BOARD, { op: 'card.remove', at: { column: 'planned', index: 5, key: seen.key } })).toThrow(StalePlan);
    expect(() => board(BOARD, { op: 'milestone.remove', at: { index: 0, key: '0123456789abcdef' } })).toThrow(StalePlan);
  });

  it('limits on what a change sets: title, size, details, milestone, links', () => {
    const add = (fields: Record<string, unknown>) => () => board(BOARD, { op: 'card.add', column: 'planned', fields: { title: 'T', details: '', size: '', ...fields } as never });
    expect(add({ title: 'x'.repeat(LIMITS.title + 1) })).toThrow(/at most 200/);
    expect(add({ title: '  ' })).toThrow(/needs a title/);
    expect(add({ size: 'x'.repeat(LIMITS.size + 1) })).toThrow(/at most 80/);
    expect(add({ details: 'x'.repeat(LIMITS.details + 1) })).toThrow(/at most 20000/);
    expect(add({ milestone: 'x'.repeat(LIMITS.milestone + 1) })).toThrow(/at most 200/);
    expect(add({ links: Array.from({ length: LIMITS.links + 1 }, (_, i) => ({ kind: 'file', target: `f${i}` })) })).toThrow(/at most 30 links/);
    expect(add({ links: [{ kind: 'file', target: 'x'.repeat(LIMITS.link + 1) }] })).toThrow(/at most 500/);
    expect(add({ links: [{ kind: 'toString', target: 'x' }] })).toThrow(/diagram, a file or a session/);
    expect(add({ title: 'x'.repeat(LIMITS.title) })).not.toThrow();
    // A hand-written card's long details don't stop a change of its size.
    const long = lines('# Planned', '', '## A', '', 'y'.repeat(LIMITS.details + 5));
    const c = readBoard(long).planned[0];
    expect(() => board(long, { op: 'card.edit', at: at(long, 'planned', 0), fields: { ...fieldsOf(c), size: 'big' } })).not.toThrow();
  });
});

/** The real path: onto the board, a milestone given in the window, and off the board again. */
function backThrough(section: string, milestone: string) {
  const on = board(BOARD, { op: 'card.insert', column: 'planned', index: 0, section: cardFromIdea(section) });
  const edited = board(on, { op: 'card.edit', at: at(on, 'planned', 0), fields: { ...fieldsOf(readBoard(on).planned[0]), milestone } });
  return ideaFromCard(cardSection(edited, at(edited, 'planned', 0)));
}

describe('note lines', () => {
  const HAND = ['_This one is urgent, see Mike_', '**Why:** because **reasons**', '*Started by hand*'];

  it('a line set in _ or * that is not a note is details: never shown as the note, and never lost to a size or milestone', () => {
    for (const first of HAND) {
      for (const text of [lines('# Planned', '', '## A', first, '', 'More.'), lines('# Planned', '', '## A', '', first, '', 'More.')]) {
        const c = readBoard(text).planned[0];
        expect(c, first).toMatchObject({ note: '', size: null, milestone: null, details: `${first}\n\nMore.` });
        const sized = board(text, { op: 'card.edit', at: at(text, 'planned', 0), fields: { ...fieldsOf(c), size: 'about 2 hours' } });
        expect(sized.split('\n').slice(2, 4), first).toEqual(['## A', '_Size: about 2 hours_']);
        expect(readBoard(sized).planned[0]).toMatchObject({ size: 'about 2 hours', details: `${first}\n\nMore.` });
        const dated = board(text, { op: 'card.edit', at: at(text, 'planned', 0), fields: { ...fieldsOf(c), milestone: 'First version' } });
        expect(readBoard(dated).planned[0]).toMatchObject({ note: 'Milestone: First version', milestone: 'First version', details: `${first}\n\nMore.` });
        expect(dated).toContain(first);
        // Taken off again: the note goes, the line stays.
        const off = board(dated, { op: 'card.edit', at: at(dated, 'planned', 0), fields: { ...fieldsOf(readBoard(dated).planned[0]), milestone: '' } });
        expect(readBoard(off).planned[0]).toMatchObject({ note: '', details: `${first}\n\nMore.` });
      }
    }
  });

  it('that goes for an idea moved onto the board: the same line, and back again exactly', () => {
    const section = '## Idea\n_This one is urgent, see Mike_\n\nMore.\n';
    const on = board(BOARD, { op: 'card.insert', column: 'planned', index: 0, section: cardFromIdea(section) });
    const c = readBoard(on).planned[0];
    expect(c).toMatchObject({ note: '', size: null, details: '_This one is urgent, see Mike_\n\nMore.' });
    expect(ideaFromCard(cardFromIdea(section))).toEqual({ section, group: 'mine' });
    expect(backThrough(section, 'M').section).toBe(section);
  });

  it('a note ideas.md reads without its _ _ is a note on the board too, so a suggestion of Claude\'s stays one', () => {
    const section = '## Offline\nSuggested 2026-10-14 by Claude · small\n\nWorks offline.\n';
    const ideas = `# Claude's suggestions\n\n${section}`;
    expect(readIdeas(ideas).suggested[0]).toMatchObject({ by: 'Claude', size: 'small' });
    const on = board(BOARD, { op: 'card.insert', column: 'planned', index: 0, section: cardFromIdea(section) });
    expect(readBoard(on).planned[0]).toMatchObject({ note: 'Suggested 2026-10-14 by Claude · small', by: 'Claude', size: 'small', details: 'Works offline.' });
    expect(ideaFromCard(cardFromIdea(section))).toEqual({ section, group: 'suggested' });
    expect(backThrough(section, 'M')).toEqual({ section, group: 'suggested' });
    // Only right under the heading: after a blank line it must be set in _ _, as in ideas.md.
    expect(readBoard(lines('# Planned', '', '## A', '', 'Suggested 2026-10-14 by Claude')).planned[0]).toMatchObject({ note: '', details: 'Suggested 2026-10-14 by Claude' });
    expect(readBoard(lines('# Planned', '', '## A', 'Size: small', '', 'x')).planned[0]).toMatchObject({ size: 'small', details: 'x' });
    expect(readBoard(lines('# Planned', '', '## A', 'Milestone: M', '', 'x')).planned[0]).toMatchObject({ milestone: 'M', details: 'x' });
  });

  it('a size edit keeps who and when wherever the milestone part stands, and the read-back holds it to that', () => {
    const text = lines('# Planned', '', '## A', '_Milestone: M · Added 2026-10-03 by Bob · small_', '', 'x');
    const c = readBoard(text).planned[0];
    expect(c).toMatchObject({ by: 'Bob', added: '2026-10-03', size: 'small', milestone: 'M' });
    const out = board(text, { op: 'card.edit', at: at(text, 'planned', 0), fields: { ...fieldsOf(c), size: 'big' } });
    expect(readBoard(out).planned[0]).toMatchObject({ by: 'Bob', added: '2026-10-03', size: 'big', milestone: 'M', details: 'x' });
    expect(out).toContain('_Added 2026-10-03 by Bob · big · Milestone: M_');
    const off = board(out, { op: 'card.edit', at: at(out, 'planned', 0), fields: { ...fieldsOf(readBoard(out).planned[0]), size: '' } });
    expect(readBoard(off).planned[0]).toMatchObject({ by: 'Bob', added: '2026-10-03', size: null });
    // Kept suggestions keep their "kept" date through a size edit too.
    const kept = lines('# Planned', '', '## B', '_Suggested 2026-10-01 by Claude, kept 2026-10-02 · small_');
    const k = readBoard(kept).planned[0];
    expect(readBoard(board(kept, { op: 'card.edit', at: at(kept, 'planned', 0), fields: { ...fieldsOf(k), size: 'big' } })).planned[0]).toMatchObject({ by: 'Claude', added: '2026-10-01', kept: '2026-10-02', size: 'big' });
  });

  it('a note taken off leaves details that would then read as a note or link kept apart from the heading', () => {
    const text = lines('# Planned', '', '## A', '_Size: small_', 'Size: depends on the server');
    const c = readBoard(text).planned[0];
    expect(c.details).toBe('Size: depends on the server');
    const out = board(text, { op: 'card.edit', at: at(text, 'planned', 0), fields: { ...fieldsOf(c), size: '' } });
    expect(out).toBe(lines('# Planned', '', '## A', '', 'Size: depends on the server'));
    expect(readBoard(out).planned[0]).toMatchObject({ note: '', details: 'Size: depends on the server' });
  });

  it('a size or milestone that would read back as something else is refused, the words saying so; nothing is stored wrong', () => {
    const add = (fields: Record<string, unknown>) => () => board(BOARD, { op: 'card.add', column: 'planned', fields: { title: 'T', details: '', size: '', ...fields } as never });
    for (const f of [{ milestone: 'A · B' }, { milestone: 'v2_' }, { milestone: 'x*' }, { size: 'x*' }, { size: 'v2_' }, { size: 'Milestone: z' }, { size: 'Size: 3' }]) {
      expect(add(f), JSON.stringify(f)).toThrow(/can't be kept in the card's note line/);
    }
    expect(add({ size: 'a · b' })).not.toThrow(); // read back whole: all the parts after who and when are the size
    expect(readBoard(add({ milestone: 'v2.0', size: 'about 2 hours' })()).planned[2]).toMatchObject({ milestone: 'v2.0', size: 'about 2 hours' });
    const c = readBoard(BOARD).planned[1];
    expect(() => board(BOARD, { op: 'card.edit', at: at(BOARD, 'planned', 1), fields: { ...fieldsOf(c), milestone: 'A · B' } })).toThrow(/can't be kept in the card's note line/);
    for (const title of ['A · B', 'v2_', 'x*']) {
      expect(() => board(BOARD, { op: 'milestone.add', fields: { title, due: '', details: '' } }), title).toThrow(/can't have a " · " in it/);
      const m = readBoard(BOARD).milestones[0];
      expect(() => board(BOARD, { op: 'milestone.edit', at: mAt(BOARD, 0), fields: { title, due: m.due ?? '', details: m.details } }), title).toThrow(/can't have a " · " in it/);
    }
  });

  it('milestone details whose first line would read as its note are refused, not moved into it; under a due date they are fine', () => {
    const italic = '_Italic first line_\n\nMore.';
    expect(() => board(BOARD, { op: 'milestone.add', fields: { title: 'New', due: '', details: italic } })).toThrow(/would read as the milestone's note line/);
    expect(readBoard(board(BOARD, { op: 'milestone.add', fields: { title: 'New', due: '2027-01-10', details: italic } })).milestones[2]).toMatchObject({ due: '2027-01-10', note: '', details: italic });
    const m = readBoard(BOARD).milestones[0];
    const noDue = board(BOARD, { op: 'milestone.edit', at: mAt(BOARD, 0), fields: { title: m.title, due: m.due!, details: italic } });
    const m2 = readBoard(noDue).milestones[0];
    expect(() => board(noDue, { op: 'milestone.edit', at: mAt(noDue, 0), fields: { title: m2.title, due: '', details: m2.details } })).toThrow(/would read as the milestone's note line/);
  });
});

describe('big boards', () => {
  const COUNT = 7000; // about 500 KB
  const BIG = ['# Milestones', '', '## Big', '', '# Planned', ''].concat(...Array.from({ length: COUNT }, (_, i) => [`## Card ${i}`, `_Added 2026-10-30 by Sam · about ${i} hours · Milestone: Big_`, '- File: src/a.js', '', 'Some details about this card, a line of ordinary length.', ''])).join('\n');
  const ONLY = ['# Milestones', '', '## Big', '', '# Planned', ''].concat(...Array.from({ length: COUNT }, (_, i) => [`## Card ${i}`, '', '_Milestone: Big_', '- File: src/a.js', '', 'Some details about this card, a line of ordinary length.', ''])).join('\n');
  const timed = <T>(fn: () => T) => { const t = Date.now(); const out = fn(); return { out, ms: Date.now() - t }; };

  it('removing a milestone goes through once, however many cards carry it', () => {
    expect(BIG.length).toBeGreaterThan(450_000);
    for (const text of [BIG, ONLY]) {
      const { out, ms } = timed(() => board(text, { op: 'milestone.remove', at: mAt(text, 0) }));
      const b = readBoard(out);
      expect(b.milestones).toEqual([]);
      expect(b.planned).toHaveLength(COUNT);
      expect(b.planned.every((c) => c.milestone === null && c.links.length === 1)).toBe(true);
      expect(ms).toBeLessThan(10_000);
    }
  });

  it('renaming one goes through once too', () => {
    const { out, ms } = timed(() => board(BIG, { op: 'milestone.edit', at: mAt(BIG, 0), fields: { title: 'Bigger', due: '', details: '' } }));
    expect(readBoard(out).planned.every((c) => c.milestone === 'Bigger')).toBe(true);
    expect(ms).toBeLessThan(10_000);
  });
});

describe('milestones', () => {
  it('add, move, and a due date set or taken off', () => {
    const a = board(BOARD, { op: 'milestone.add', fields: { title: 'Polish', due: '2027-01-10', details: 'Last fixes.' } });
    expect(titles(a, 'milestones')).toEqual(['First version', 'Sharing', 'Polish']);
    expect(a).toContain('## Polish\n_Due 2027-01-10_\n\nLast fixes.\n\n# Planned');
    expect(() => board(BOARD, { op: 'milestone.add', fields: { title: 'sharing', due: '', details: '' } })).toThrow(/already a milestone named/);
    expect(() => board(BOARD, { op: 'milestone.add', fields: { title: 'X', due: 'next week', details: '' } })).toThrow(/YYYY-MM-DD/);
    const m = board(BOARD, { op: 'milestone.move', at: mAt(BOARD, 1), dir: 'up' });
    expect(titles(m, 'milestones')).toEqual(['Sharing', 'First version']);
    expect(() => board(BOARD, { op: 'milestone.move', at: mAt(BOARD, 0), dir: 'up' })).toThrow(/already first/);
    const ms = readBoard(BOARD).milestones[0];
    const noDue = board(BOARD, { op: 'milestone.edit', at: mAt(BOARD, 0), fields: { title: ms.title, due: '', details: ms.details } });
    expect(touched(BOARD, noDue)).toEqual({ gone: ['_Due 2026-11-15_'], added: [] });
    expect(readBoard(noDue).milestones[0].due).toBeNull();
  });

  it('a rename renames the cards\' milestone parts in the same write; nothing else in them changes', () => {
    const ms = readBoard(BOARD).milestones[1];
    const out = board(BOARD, { op: 'milestone.edit', at: mAt(BOARD, 1), fields: { title: 'Sharing with friends', due: ms.due!, details: ms.details } });
    const b = readBoard(out);
    expect([...b.planned, ...b.building].map((c) => c.milestone)).toEqual(['Sharing with friends', 'Sharing with friends', 'Sharing with friends']);
    expect(b.done.map((c) => c.milestone)).toEqual(['First version', 'First version', 'First version']);
    expect(out).toBe(BOARD.replace('## Sharing\n', '## Sharing with friends\n').replace(/Milestone: Sharing_/g, 'Milestone: Sharing with friends_'));
  });

  it('remove takes the milestone out and its part off its cards, which keep their places', () => {
    const out = board(BOARD, { op: 'milestone.remove', at: mAt(BOARD, 0) });
    const b = readBoard(out);
    expect(titles(out, 'milestones')).toEqual(['Sharing']);
    expect(b.done.map((c) => [c.title, c.milestone, c.note])).toEqual([
      ['Add and delete tasks', null, 'Added 2026-10-28 by Sam · about 2 hours'],
      ['Keep tasks after a reload', null, 'Added 2026-10-28 by Sam · about 1 hour'],
      ['Tick tasks off', null, 'Added 2026-10-28 by Sam · about 1 hour'],
    ]);
    expect(b.planned.map((c) => c.milestone)).toEqual(['Sharing', 'Sharing']);
    // A note that said only the milestone goes, and the links stay links.
    const text = lines('# Milestones', '', '## M', '', '# Planned', '', '## A', '', '_Milestone: M_', '- File: a.js', '', 'Details.');
    const gone = board(text, { op: 'milestone.remove', at: mAt(text, 0) });
    expect(gone).toBe(lines('# Milestones', '', '# Planned', '', '## A', '- File: a.js', '', 'Details.'));
    expect(readBoard(gone).planned[0]).toMatchObject({ milestone: null, links: [{ kind: 'file', target: 'a.js' }], details: 'Details.' });
  });
});

describe('requirements', () => {
  it('add takes the next number (R1 when none), with its features', () => {
    const out = reqs(REQS, { op: 'req.add', fields: { title: 'Works on a phone', details: 'Narrow screens.', features: ['Add and delete tasks', ' add and delete tasks '] } });
    expect(out.endsWith("The other user can't delete the list.\n\n## R6. Works on a phone\n- Feature: Add and delete tasks\n\nNarrow screens.\n")).toBe(true);
    expect(readRequirements(out).items[5]).toMatchObject({ id: 'R6', status: null, features: ['Add and delete tasks'] });
  });

  it('a title or details edit takes the status line off; a features-only edit keeps it', () => {
    const r = readRequirements(REQS).items[0];
    const title = reqs(REQS, { op: 'req.edit', at: rAt(REQS, 0), fields: { title: 'A user can add a task, and delete it', details: r.details, features: r.features } });
    expect(touched(REQS, title).gone).toEqual(['## R1. A user can add a task and delete it', "_Status: met · checked 2026-10-30 · The Add button and each task's delete button work (src/app.js)._"]);
    expect(readRequirements(title).items[0]).toMatchObject({ id: 'R1', title: 'A user can add a task, and delete it', status: null, features: ['Add and delete tasks'] });
    const details = reqs(REQS, { op: 'req.edit', at: rAt(REQS, 0), fields: { title: r.title, details: 'Also with the Delete key.', features: r.features } });
    expect(readRequirements(details).items[0]).toMatchObject({ status: null, details: 'Also with the Delete key.' });
    const features = reqs(REQS, { op: 'req.edit', at: rAt(REQS, 0), fields: { title: r.title, details: r.details, features: ['Add and delete tasks', 'Tick tasks off'] } });
    expect(touched(REQS, features)).toEqual({ gone: [], added: ['- Feature: Tick tasks off'] });
    expect(readRequirements(features).items[0]).toMatchObject({ status: 'met', reason: "The Add button and each task's delete button work (src/app.js)." });
  });

  it('a "3) Title" heading keeps its own numbering when renamed', () => {
    const text = lines('# Requirements', '', '## 3) Old');
    expect(reqs(text, { op: 'req.edit', at: rAt(text, 0), fields: { title: 'New', details: '', features: [] } })).toBe(lines('# Requirements', '', '## 3) New'));
  });

  it('remove and move change only their requirement; a renamed feature is renamed in every requirement linking to it', () => {
    const rm = reqs(REQS, { op: 'req.remove', at: rAt(REQS, 2) });
    expect(readRequirements(rm).items.map((i) => i.id)).toEqual(['R1', 'R2', 'R4', 'R5']);
    expect(() => reqs(REQS, { op: 'req.move', at: rAt(REQS, 4), dir: 'down' })).toThrow(/already last/);
    const ren = reqs(REQS, { op: 'features.rename', from: 'sign IN', to: 'Sign in with email' });
    expect(touched(REQS, ren)).toEqual({ gone: ['- Feature: Sign in', '- Feature: Sign in'], added: ['- Feature: Sign in with email', '- Feature: Sign in with email'] });
    expect(readRequirements(ren).items.filter((i) => i.features.includes('Sign in with email')).map((i) => i.id)).toEqual(['R4', 'R5']);
    expect(readRequirements(ren).items[3].status).toBe('not met');
  });

  it('limits: title, details, 50 features', () => {
    const add = (fields: Record<string, unknown>) => () => reqs(REQS, { op: 'req.add', fields: { title: 'T', details: '', features: [], ...fields } as never });
    expect(add({ title: 'x'.repeat(201) })).toThrow(/at most 200/);
    expect(add({ details: 'x'.repeat(20_001) })).toThrow(/at most 20000/);
    expect(add({ features: Array.from({ length: 51 }, (_, i) => `F${i}`) })).toThrow(/at most 50 features/);
    expect(add({ features: Array.from({ length: 50 }, (_, i) => `F${i}`) })).not.toThrow();
  });
});

describe('moves between ideas.md and board.md', () => {
  const IDEAS = lines(
    '# Future ideas', '', '## Drag and drop tasks', '_Added 2026-10-29 by Sam · about 2 hours_', '', 'Reorder tasks by dragging.', '```js', '## not a heading', '```',
    '', '## Unwrapped note', 'Added 2026-10-29 by Claude', 'Details here.', '', "# Claude's suggestions", '', '## Keyboard shortcuts', '_Suggested 2026-10-30 by Claude · small_', '', 'N for a new task.',
  );
  const ideaAt = (text: string, group: IdeaGroup, index: number) => ({ group, index, key: readIdeas(text)[group][index].key });

  it('an idea becomes a card as written, and given a milestone on the board and moved back gives the exact idea', () => {
    for (const [group, index] of [['mine', 0], ['mine', 1], ['suggested', 0]] as const) {
      const section = ideaSection(IDEAS, ideaAt(IDEAS, group, index));
      const card = cardFromIdea(section);
      expect(card).toBe(section);
      expect(ideaFromCard(card)).toEqual({ section, group });
      expect(backThrough(section, 'First version')).toEqual({ section, group });
      const on = board(BOARD, { op: 'card.insert', column: 'planned', index: 1, section: card });
      const c = readBoard(on).planned[1];
      expect(c.key).toBe(sectionKey(card));
      expect(c.milestone).toBeNull();
      expect(cardSection(on, { column: 'planned', index: 1, key: c.key })).toBe(card);
    }
    // The milestone goes in the note line as it stands, and an idea with no note gets one right under its heading.
    const on = board(BOARD, { op: 'card.insert', column: 'planned', index: 0, section: '## Plain\nJust details.' });
    const edited = board(on, { op: 'card.edit', at: at(on, 'planned', 0), fields: { ...fieldsOf(readBoard(on).planned[0]), milestone: 'M' } });
    expect(edited).toContain('## Plain\n_Milestone: M_\nJust details.\n');
    expect(ideaFromCard(cardSection(edited, at(edited, 'planned', 0))).section).toBe('## Plain\nJust details.\n');
  });

  it('text that would read as the card\'s milestone stops the move, naming the line, rather than be lost on the way back', () => {
    for (const [section, named] of [
      ['## A\nMilestone: Q3 launch\n\nMore.', 'Milestone: Q3 launch'],
      ['## A\n\n_Milestone: x_\n\nMore.', '_Milestone: x_'],
      ['## A\nMilestone: A · plus some words', 'Milestone: A · plus some words'],
      ['## A\n_Added 2026-10-01 by Sam · Milestone: Q3_', '_Added 2026-10-01 by Sam · Milestone: Q3_'],
      ['## A\nAdded 2026-10-01 by Sam · Milestone: Q3', 'Added 2026-10-01 by Sam · Milestone: Q3'],
      ['## A\n_Suggested 2026-10-01 by Claude · small · Milestone: Q3_', '_Suggested 2026-10-01 by Claude · small · Milestone: Q3_'],
      ['## A\n_Size: 3 · Milestone: Q3_', '_Size: 3 · Milestone: Q3_'],
      ['## A\n*milestone: lower case*', '*milestone: lower case*'],
      ['## A\n**Milestone:** bold', '**Milestone:** bold'],
      ['## A\nMilestone:', 'Milestone:'],
    ] as const) {
      expect(() => cardFromIdea(section), section).toThrow(BadChange);
      expect(() => cardFromIdea(section), section).toThrow(`"A" can't move to the board as it is: its line "${named}" would read as the card's milestone`);
    }
    // The same words anywhere the board won't read them as a note are just text, and move as they are.
    for (const section of ['## A\nWords first.\nMilestone: later\n', '## A\n_Added 2026-10-01 by Sam_\nMilestone: Q3 in the details\n', '## A\n\nMilestone: after a blank line, no _ _\n', '## A\n_Milestone is a word here_\n']) {
      expect(ideaFromCard(cardFromIdea(section)).section, section).toBe(section);
      expect(backThrough(section, 'M').section, section).toBe(section);
    }
  });

  it('a kept suggestion goes back to the owner\'s list; an unkept one to Claude\'s suggestions', () => {
    expect(ideaFromCard('## A\n_Suggested 2026-10-01 by Claude, kept 2026-10-02 · Milestone: M_').group).toBe('mine');
    expect(ideaFromCard('## A\n_Suggested 2026-10-01 by Claude · Milestone: M_')).toEqual({ section: '## A\n_Suggested 2026-10-01 by Claude_', group: 'suggested' });
  });

  it('ideas: insert puts a section back at a place in a list, verbatim; place moves an idea of the owner\'s', () => {
    const section = ideaSection(IDEAS, ideaAt(IDEAS, 'mine', 0));
    const without = changeIdeas(IDEAS, { op: 'remove', at: ideaAt(IDEAS, 'mine', 0) }, NOW);
    expect(changeIdeas(without, { op: 'insert', section, index: 0 }, NOW)).toBe(IDEAS);
    const end = changeIdeas(without, { op: 'insert', section, index: 9 }, NOW);
    expect(readIdeas(end).mine.map((i) => i.title)).toEqual(['Unwrapped note', 'Drag and drop tasks']);
    const sug = changeIdeas(IDEAS, { op: 'insert', section: '## Offline mode\n_Suggested 2026-10-30 by Claude_', index: 0, group: 'suggested' }, NOW);
    expect(readIdeas(sug).suggested.map((i) => i.title)).toEqual(['Offline mode', 'Keyboard shortcuts']);
    expect(() => changeIdeas(IDEAS, { op: 'insert', section: 'not an idea', index: 0 }, NOW)).toThrow(BadChange);
    expect(() => changeIdeas(IDEAS, { op: 'insert', section: '## A\n\n## B', index: 0 }, NOW)).toThrow(BadChange);
    // No suggestions section yet: one is made at the end.
    expect(changeIdeas('## Mine\n', { op: 'insert', section: '## S\n_Suggested 2026-10-30 by Claude_', index: 0, group: 'suggested' }, NOW)).toBe("## Mine\n\n# Claude's suggestions\n\n## S\n_Suggested 2026-10-30 by Claude_\n");
    const placed = changeIdeas(IDEAS, { op: 'place', at: ideaAt(IDEAS, 'mine', 0), index: 1 }, NOW);
    expect(readIdeas(placed).mine.map((i) => i.title)).toEqual(['Unwrapped note', 'Drag and drop tasks']);
    expect(changeIdeas(placed, { op: 'place', at: ideaAt(placed, 'mine', 1), index: 0 }, NOW)).toBe(IDEAS);
    expect(changeIdeas(IDEAS, { op: 'place', at: ideaAt(IDEAS, 'mine', 1), index: 1 }, NOW)).toBe(IDEAS);
    expect(() => changeIdeas(IDEAS, { op: 'place', at: ideaAt(IDEAS, 'suggested', 0), index: 0 }, NOW)).toThrow(BadChange);
    expect(() => changeIdeas(placed, { op: 'place', at: ideaAt(IDEAS, 'mine', 0), index: 1 }, NOW)).toThrow(StaleIdea);
  });

  it('a card section that is not one card is refused', () => {
    expect(() => board(BOARD, { op: 'card.insert', column: 'planned', index: 0, section: '# Planned\n## X' })).toThrow(BadChange);
    expect(() => board(BOARD, { op: 'card.insert', column: 'planned', index: 0, section: 'text' })).toThrow(BadChange);
  });
});
