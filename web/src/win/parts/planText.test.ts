import { describe, it, expect } from 'vitest';
import type { Card, PlanState, Requirement } from './plan';
import { checkAllText, checkOneText, handText, reqLabel, statusSummary, today } from './planText';

// The Plan window's Claude-button messages: exact text, and never the word "go".

const card = (over: Partial<Card> = {}): Card => ({
  key: 'k1', title: 'Sign-up form', note: '', by: null, added: null, kept: null, size: null, milestone: null, links: [], details: '', requirements: [], ...over,
});
const req = (over: Partial<Requirement> = {}): Requirement => ({
  key: 'r', id: 'R1', title: 'New users can make an account', status: null, checked: null, reason: '', features: [], details: '', missing: [], ...over,
});
const BOARD = '/srv/www/app/.codeworks/plan/board.md';
const REQS = '/srv/www/app/.codeworks/plan/requirements.md';
const plan = (items: Requirement[]): PlanState => ({ project: '/srv/www/app', hash: 'h', board: { path: BOARD }, requirements: { path: REQS, items } } as unknown as PlanState);

const STATUS = '_Status: met · checked 2026-10-30 · <one-line reason naming the file that shows it>_';
const KEEP = 'Keep the board current as you work: when you start, move its "## Sign-up form" section under "# Building"; when it is built and tested, move it under "# Done" (move the whole section, change nothing else).';

describe('today', () => {
  it('is the local date as YYYY-MM-DD', () => {
    expect(today(new Date(2026, 9, 3, 23, 59))).toBe('2026-10-03');
    expect(today(new Date(2027, 0, 1, 0, 1))).toBe('2027-01-01');
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('handText', () => {
  it('a bare card: the title and how to keep the board current', () => {
    expect(handText(card(), plan([]))).toBe(`Let's build this feature from the Plan board (${BOARD}): Sign-up form\n\n${KEEP}`);
  });

  it('a full card: milestone, size, details, links and the requirements that point at it, then the board paragraph', () => {
    const c = card({
      milestone: 'First version', size: 'about 2 hours', details: '\nNew users make an account with an email and a password.\n\n',
      links: [
        { kind: 'diagram', target: 'docs/diagrams/signup.mmd' }, { kind: 'file', target: 'web/src/Signup.tsx' }, { kind: 'session', target: 'cw-app-2' },
        { kind: 'file', target: 'server/src/auth.ts' },
      ],
      requirements: ['R1', '#3'],
    });
    const p = plan([
      req({ id: 'R1', title: 'New users can make an account', features: ['Sign-up form', 'Login'] }),
      req({ key: 'x', id: 'R2', title: 'Unrelated', features: ['Login'] }),
      req({ key: 'y', id: null, title: 'Passwords are at least 8 characters', features: ['Sign-up form'] }),
    ]);
    expect(handText(c, p)).toBe([
      `Let's build this feature from the Plan board (${BOARD}): Sign-up form`,
      'Milestone: First version. Size: about 2 hours.',
      '',
      'New users make an account with an email and a password.',
      '',
      'Linked: diagram docs/diagrams/signup.mmd; file web/src/Signup.tsx; file server/src/auth.ts',
      `It has to meet these requirements (${REQS}):`,
      '- R1. New users can make an account',
      '- #3. Passwords are at least 8 characters',
      '',
      `${KEEP} Then check it against the requirements above.`,
    ].join('\n'));
  });

  it('each part is left out when it is not there: only a milestone, only a size, only links, no requirement line without a link to the card', () => {
    expect(handText(card({ milestone: 'First version' }), plan([]))).toContain('\nMilestone: First version.\n');
    expect(handText(card({ size: 'a day' }), plan([]))).toContain('\nSize: a day.\n');
    const linked = handText(card({ links: [{ kind: 'file', target: 'a/b.ts' }] }), plan([]));
    expect(linked).toContain('\n\nLinked: file a/b.ts\n\n');
    expect(linked).not.toContain('requirements:');
    expect(linked).not.toContain('Then check it against');
    const none = handText(card(), plan([req({ features: ['Something else'] })]));
    expect(none).not.toContain('It has to meet');
  });

  it('lists the requirements the card shows as chips, found by their ids, even when the Feature line differs in case or spacing; a chip with no requirement is left out', () => {
    // The server matches feature names ignoring case and spacing, so R1 is on the card though its Feature line reads "sign-up  FORM".
    const p = plan([req({ id: 'R1', title: 'Make an account', features: ['sign-up  FORM'] }), req({ key: 'z', id: 'R2', title: 'Unrelated', features: ['Login'] })]);
    const text = handText(card({ requirements: ['R1', 'R9'] }), p);
    expect(text).toContain(`It has to meet these requirements (${REQS}):\n- R1. Make an account\n`);
    expect(text).not.toContain('R2');
    expect(text).not.toContain('R9');
    expect(text).toContain('Then check it against the requirements above.');
  });

  it('names the files by the paths the server reports, so a session in a subfolder finds them', () => {
    const p = { ...plan([req()]), board: { path: '/srv/proj/.codeworks/plan/board.md' }, requirements: { path: '/srv/proj/.codeworks/plan/requirements.md', items: [req()] } } as unknown as PlanState;
    expect(handText(card({ requirements: ['R1'] }), p)).toContain('(/srv/proj/.codeworks/plan/board.md)');
    expect(handText(card({ requirements: ['R1'] }), p)).toContain('(/srv/proj/.codeworks/plan/requirements.md)');
    expect(checkAllText('2026-10-30', '/srv/proj/.codeworks/plan/requirements.md')).toContain('in /srv/proj/.codeworks/plan/requirements.md.');
    expect(checkOneText(req(), '2026-10-30', '/srv/proj/.codeworks/plan/requirements.md')).toContain('in /srv/proj/.codeworks/plan/requirements.md: R1.');
  });

  it('never ends with blank space', () => {
    for (const c of [card(), card({ details: '   ' }), card({ details: 'x\n\n\n' })]) expect(handText(c, plan([]))).toBe(handText(c, plan([])).trim());
  });
});

describe('checkAllText', () => {
  it('asks for a status line under every heading, nothing else changed, and the counts', () => {
    expect(checkAllText('2026-10-30', REQS)).toBe([
      `Please check the work against every requirement in ${REQS}.`,
      '',
      'For each requirement, look at the code and decide whether it is met, not met or unclear. Then write this line right under its "## " heading, replacing an earlier status line if it has one:',
      STATUS,
      'Write "met", "not met" or "unclear" in place of "met".',
      '',
      'Change nothing else in that file, and change no code while you are checking.',
      '',
      'When you are done, end with the counts: how many requirements are met, how many are not met and how many are unclear.',
    ].join('\n'));
  });
  it('dates the status line with the day given', () => { expect(checkAllText('2027-02-03', REQS)).toContain('checked 2027-02-03 ·'); });
});

describe('checkOneText', () => {
  it('names the requirement by number and title, and ends with the result', () => {
    expect(checkOneText(req({ id: 'R3', title: 'Passwords are at least 8 characters' }), '2026-10-30', REQS)).toBe([
      `Please check the work against this requirement in ${REQS}: R3. Passwords are at least 8 characters`,
      '',
      'Look at the code and decide whether it is met, not met or unclear. Then write this line right under its "## " heading, replacing an earlier status line if it has one:',
      STATUS,
      'Write "met", "not met" or "unclear" in place of "met".',
      '',
      'Change nothing else in that file, and change no code while you are checking.',
      '',
      'When you are done, end with the result: met, not met or unclear, and why.',
    ].join('\n'));
  });
  it('a requirement with no number is named by its title alone', () => {
    expect(checkOneText(req({ id: null, title: 'It works offline' }), '2026-10-30', REQS).split('\n')[0]).toBe(`Please check the work against this requirement in ${REQS}: It works offline`);
  });
});

describe('the word "go"', () => {
  it('is in none of the messages (the owner adds his own; an inserted text never counts as one)', () => {
    const c = card({ milestone: 'First version', size: 'about 2 hours', details: 'Do it.', links: [{ kind: 'file', target: 'a.ts' }], requirements: ['R1'] });
    const p = plan([req({ features: ['Sign-up form'] })]);
    const all = [handText(c, p), handText(card(), plan([])), checkAllText('2026-10-30', REQS), checkOneText(req(), '2026-10-30', REQS), checkOneText(req({ id: null }), '2026-10-30', REQS)];
    for (const m of all) expect(m).not.toMatch(/\bgo\b/i);
  });
});

describe('statusSummary', () => {
  const st = (...s: Array<Requirement['status']>) => s.map((status) => ({ status }));
  it('counts each status, in the order met, not met, unclear, not checked', () => {
    expect(statusSummary(st('met', 'met', 'met', 'met', 'not met', 'unclear', 'unclear', null, null, null))).toBe('4 met · 1 not met · 2 unclear · 3 not checked');
  });
  it('leaves out a part with none', () => {
    expect(statusSummary(st('met', 'met'))).toBe('2 met');
    expect(statusSummary(st(null))).toBe('1 not checked');
    expect(statusSummary(st('not met', null))).toBe('1 not met · 1 not checked');
  });
  it('says so when there are no requirements', () => { expect(statusSummary([])).toBe('No requirements yet'); });
});

describe('reqLabel', () => {
  it('is the number, or the place for an unnumbered requirement', () => {
    expect(reqLabel({ id: 'R4' }, 0)).toBe('R4');
    expect(reqLabel({ id: null }, 1)).toBe('#2');
  });
});
