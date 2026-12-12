import { describe, it, expect } from 'vitest';
import {
  DEFAULT_FILTER, baseName, dropIndex, fieldsOf, findCardAgain, findMilestoneAgain, findRequirementAgain, guessPlanFile, matchesFilter, milestoneStats, noticeLines, requirementOf, sameName, stepIndex,
  type Card, type PlanState,
} from './plan';

const card = (title: string, over: Partial<Card> = {}): Card => ({ key: `k-${title}`, title, note: '', by: null, added: null, kept: null, size: null, milestone: null, links: [], details: '', requirements: [], ...over });
const none = { loose: null, stray: null, other: [] };
const plan = (over: Partial<PlanState['board']> = {}): PlanState => ({
  project: '/p', hash: 'h', backup: null, links: {},
  ideas: { path: 'i', exists: true, hash: 'x', mine: [{ key: 'ki', title: 'Idea one', note: '', by: null, added: null, kept: null, size: null, details: '' }], suggested: [], notice: none },
  board: { path: 'b', exists: true, hash: 'y', milestones: [{ key: 'm1', title: 'First version', due: null, note: '', details: '' }], planned: [], building: [], done: [], notice: none, ...over },
  requirements: { path: 'r', exists: true, hash: 'z', items: [{ key: 'r1', id: 'R1', title: 'Sign up', status: 'met', checked: null, reason: '', features: [], details: '', missing: [] }, { key: 'r2', id: null, title: 'No number', status: null, checked: null, reason: '', features: [], details: '', missing: [] }], notice: none },
});

describe('matchesFilter', () => {
  it('a category filter is for ideas alone', () => {
    const i = { title: 'Safety · 4. Fuel', details: '' };
    expect(matchesFilter(i, { ...DEFAULT_FILTER, category: 'c:Safety' }, true)).toBe(true);
    expect(matchesFilter(i, { ...DEFAULT_FILTER, category: 'c:Education' }, true)).toBe(false);
    expect(matchesFilter(i, { ...DEFAULT_FILTER, category: 'none' }, true)).toBe(false);
    expect(matchesFilter(i, { ...DEFAULT_FILTER, category: 'c:Education' })).toBe(true); // a board card
  });
  const c = card('Sign-up form', { details: 'Email and password', milestone: 'First version' });
  it('searches titles and details, ignoring case', () => {
    expect(matchesFilter(c, { ...DEFAULT_FILTER, q: 'SIGN' })).toBe(true);
    expect(matchesFilter(c, { ...DEFAULT_FILTER, q: 'password' })).toBe(true);
    expect(matchesFilter(c, { ...DEFAULT_FILTER, q: 'login' })).toBe(false);
  });
  it('filters by milestone, "No milestone" and All; ideas are never hidden by a milestone', () => {
    expect(matchesFilter(c, { ...DEFAULT_FILTER, milestone: 'm:First version' })).toBe(true);
    expect(matchesFilter(c, { ...DEFAULT_FILTER, milestone: 'm:Second' })).toBe(false);
    expect(matchesFilter(c, { ...DEFAULT_FILTER, milestone: 'none' })).toBe(false);
    expect(matchesFilter(card('x'), { ...DEFAULT_FILTER, milestone: 'none' })).toBe(true);
    expect(matchesFilter(card('x'), { ...DEFAULT_FILTER, milestone: 'm:First version' }, true)).toBe(true);
    expect(matchesFilter(card('x'), { ...DEFAULT_FILTER, milestone: 'm:First version', q: 'nope' }, true)).toBe(false);
  });
});

describe('milestoneStats, requirementOf', () => {
  it('counts the cards of a milestone and those done', () => {
    const p = plan({ planned: [card('a', { milestone: 'First version' })], done: [card('b', { milestone: 'First version' }), card('c', { milestone: 'Other' })] });
    expect(milestoneStats(p).map((m) => [m.milestone.title, m.done, m.total])).toEqual([['First version', 1, 2]]);
  });
  it('finds a requirement by its id, or by its place for an unnumbered one', () => {
    const p = plan();
    expect(requirementOf(p, 'R1')?.title).toBe('Sign up');
    expect(requirementOf(p, '#2')?.title).toBe('No number');
    expect(requirementOf(p, 'R9')).toBeNull();
  });
});

describe('dropIndex, stepIndex', () => {
  it('lands before the card in the gap, as an index after the card is taken out', () => {
    expect(dropIndex([0, 1, 2], 0, 3, null)).toBe(0);
    expect(dropIndex([0, 1, 2], 2, 3, null)).toBe(2);
    expect(dropIndex([0, 1, 2], 3, 3, null)).toBe(3); // the end
    expect(dropIndex([0, 1, 2], 3, 3, 0)).toBe(2); // from the top to the end: it leaves a gap above
    expect(dropIndex([0, 1, 2], 1, 3, 2)).toBe(1);
  });
  it('uses real places when filters hide cards', () => {
    expect(dropIndex([1, 4], 1, 6, null)).toBe(4);
    expect(dropIndex([1, 4], 2, 6, null)).toBe(6);
  });
  it('steps to the neighbouring shown card', () => {
    expect(stepIndex([0, 1, 2], 1, 'up')).toBe(0);
    expect(stepIndex([0, 1, 2], 1, 'down')).toBe(2);
    expect(stepIndex([0, 1, 2], 0, 'up')).toBeNull();
    expect(stepIndex([0, 1, 2], 2, 'down')).toBeNull();
    expect(stepIndex([0, 3, 5], 3, 'down')).toBe(5);
    expect(stepIndex([0, 3, 5], 3, 'up')).toBe(0);
  });
});

describe('sameName', () => {
  it('matches names as the server does: case and runs of spaces do not matter, empty names match nothing', () => {
    expect(sameName('First  Version', ' first version')).toBe(true);
    expect(sameName('First', 'Second')).toBe(false);
    expect(sameName(null, 'x')).toBe(false);
    expect(sameName('', '')).toBe(false);
  });
  it('a milestone filter and the milestone strip count a card whose milestone differs only in case or spacing', () => {
    const c = card('x', { milestone: 'first   VERSION' });
    expect(matchesFilter(c, { ...DEFAULT_FILTER, milestone: 'm:First version' })).toBe(true);
    const p = plan({ planned: [c] });
    expect(milestoneStats(p)[0].total).toBe(1);
  });
});

describe('findCardAgain, fieldsOf', () => {
  it('finds the same card moved, nearest to where it was, else the one card with its title and author, else nothing', () => {
    const p = plan({ planned: [card('a')], done: [card('b'), card('b2', { key: 'other' })] });
    expect(findCardAgain(p, { title: 'a', key: 'k-a' })).toMatchObject({ column: 'planned', index: 0 });
    expect(findCardAgain(p, { title: 'b', key: 'stale' })).toMatchObject({ column: 'done', index: 0 });
    expect(findCardAgain(p, { title: 'zzz', key: 'stale' })).toBeNull();
    const twice = plan({ planned: [card('a'), card('a')] });
    expect(findCardAgain(twice, { title: 'a', key: 'k-a' }, { column: 'planned', index: 1 })).toMatchObject({ index: 1 }); // two identical: the nearer
    expect(findCardAgain(twice, { title: 'a', key: 'stale' })).toBeNull();
  });
  it('a card with the same title by someone else or from another day is not the same card', () => {
    const p = plan({ planned: [card('a', { key: 'x', by: 'Claude', added: '2026-10-30' })] });
    expect(findCardAgain(p, { title: 'a', key: 'stale', by: 'the owner', added: '2026-10-30' })).toBeNull();
    expect(findCardAgain(p, { title: 'a', key: 'stale', by: 'Claude', added: '2026-10-29' })).toBeNull();
    expect(findCardAgain(p, { title: 'a', key: 'stale', by: 'Claude', added: '2026-10-30' })).toMatchObject({ column: 'planned' });
  });
  it('looks in every column, ideas included, so a card that moved reads as moved (with where) and not as gone', () => {
    // Claude moved "Idea one" from the list to Planned: its key is the same.
    const moved = plan({ planned: [card('Idea one', { key: 'ki' })] });
    moved.ideas.mine = [];
    expect(findCardAgain(moved, { title: 'Idea one', key: 'ki' }, { column: 'idea', index: 0 })).toMatchObject({ column: 'planned', group: null, index: 0 });
    // And a board card sent back to the ideas list.
    const back = plan();
    expect(findCardAgain(back, { title: 'Idea one', key: 'ki' })).toMatchObject({ column: 'idea', group: 'mine', index: 0 });
    expect(findCardAgain(back, { title: 'gone', key: 'stale' })).toBeNull();
  });
  it('finds a requirement by key, else by number, else by title; a milestone by key, else by name', () => {
    const items = plan().requirements.items;
    expect(findRequirementAgain(items, { key: 'r2', id: null, title: 'No number' }, 5)).toBe(1);
    expect(findRequirementAgain(items, { key: 'old', id: 'R1', title: 'changed words' }, 0)).toBe(0); // a check changes the key
    expect(findRequirementAgain(items, { key: 'old', id: null, title: 'No number' }, 0)).toBe(1);
    expect(findRequirementAgain(items, { key: 'old', id: 'R9', title: 'nothing' }, 0)).toBeNull();
    const list = plan().board.milestones;
    expect(findMilestoneAgain(list, { key: 'm1', title: 'x' }, 3)).toBe(0);
    expect(findMilestoneAgain(list, { key: 'old', title: 'first  VERSION' }, 0)).toBe(0);
    expect(findMilestoneAgain(list, { key: 'old', title: 'Gone' }, 0)).toBeNull();
  });
  it('sends milestone "" for none and every link', () => {
    expect(fieldsOf(card('a', { size: '1 h', links: [{ kind: 'file', target: 'x.ts' }] }))).toEqual({ title: 'a', details: '', size: '1 h', milestone: '', links: [{ kind: 'file', target: 'x.ts' }] });
  });
});

describe('guessPlanFile', () => {
  it('reads a board by its sections and a requirements file by its heading', () => {
    expect(guessPlanFile('# Milestones\n\n## One\n\n# Planned\n')).toBe('board');
    expect(guessPlanFile('# Planned:\n## a\n')).toBe('board');
    expect(guessPlanFile('# Building (now)\n')).toBe('board');
    expect(guessPlanFile('﻿# Requirements\r\n\r\n## R1. a\r\n')).toBe('requirements');
  });
  it('is unsure of both, neither, and headings inside code or comments', () => {
    expect(guessPlanFile('# Planned\n# Requirements\n')).toBeNull();
    expect(guessPlanFile('# Notes\nhello')).toBeNull();
    expect(guessPlanFile('<!--\n# Planned\n-->\n# Requirements\n')).toBe('requirements');
    expect(guessPlanFile('```\n# Requirements\n```\n# Done\n')).toBe('board');
  });
});

describe('noticeLines, baseName', () => {
  it('words loose text, a block never closed and sections it does not show', () => {
    const l = noticeLines({
      loose: { lines: 2, where: 'under Planned', first: '- a bullet' }, stray: { line: 7, kind: 'code', text: '```js', count: 1, where: 'Sign-up form' }, other: ['Notes'],
    }, 'the board');
    expect(l).toHaveLength(3);
    expect(l[0]).toContain('2 lines in the board aren\'t items');
    expect(l[0]).toContain('"- a bullet"');
    expect(l[1]).toContain('a code block opened at line 7 (Sign-up form) and never closed');
    expect(l[2]).toBe("The board also has a section this window doesn't show (Notes); it stays as written.");
    expect(noticeLines({ loose: null, stray: null, other: [] }, 'x')).toEqual([]);
  });
  it('shortens a path to its last part', () => {
    expect(baseName('docs/diagrams/login.mmd')).toBe('login.mmd');
    expect(baseName('a')).toBe('a');
  });
});
