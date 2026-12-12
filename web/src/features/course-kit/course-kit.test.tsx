import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { addsLine, dayOf, kb, type AssignmentView } from './course';

// Course kit: the New project row and the Assignment tab.
// cd web && NODE_ENV=test npx vitest run src/features/course-kit
const view = (over: Partial<AssignmentView> = {}): AssignmentView => ({
  id: 'hello', title: 'Hello', due: 'Friday', points: 10, level: null, permissionMode: 'default', digest: 'd'.repeat(64), starterFiles: 2, testFiles: 1, hasBoard: true, hasRequirements: true,
  claudeMd: '# Hello', done: 'test: sh t.sh', doneTest: 'sh t.sh', skills: [{ path: '.claude/skills/h/SKILL.md', text: 'hint' }], left: [], unused: [], ...over,
});
const hoisted = vi.hoisted(() => ({ calls: [] as string[], project: { course: null } as unknown, preview: {} as unknown }));
vi.mock('../../lib/api', () => ({
  api: async (p: string, o?: { body?: { assignment?: string } }) => {
    hoisted.calls.push(`${p}${o?.body?.assignment ? ` ${o.body.assignment}` : ''}`);
    if (p === '/api/course-kit/preview' && !o?.body?.assignment) return { commit: 'c'.repeat(40), course: { name: 'Intro', version: '1', assignments: ['hello'] }, assignments: [{ id: 'hello', title: 'Hello', due: 'Friday', points: 10 }], problems: [], warnings: [] };
    if (p === '/api/course-kit/preview') return { commit: 'c'.repeat(40), course: { name: 'Intro', version: '1', assignments: ['hello'] }, assignment: view(), prepared: 'tok', problems: [], warnings: [] };
    if (p.startsWith('/api/course-kit/project')) return hoisted.project;
    if (p.startsWith('/api/course-kit/hand-in/preview')) return hoisted.preview;
    return {};
  },
}));
// The Skill lab panel has its own tests (skill-lab.test.tsx); here it only stands in.
vi.mock('./SkillLabPanel', () => ({ SkillLabPanel: () => null }));
const { CourseRow } = await import('./CourseRow');
const { AssignmentTab } = await import('./AssignmentTab');
afterEach(() => { cleanup(); hoisted.calls = []; hoisted.project = { course: null }; hoisted.preview = {}; });

describe('words', () => {
  it('dates things by the local day, not the UTC day (an evening hand-in keeps its own date)', () => {
    expect(dayOf(new Date(2026, 10, 13, 20, 30).getTime())).toBe('2026-11-13');
    expect(dayOf(new Date(2026, 10, 13, 0, 5).getTime())).toBe('2026-11-13');
  });
  it('says what Get adds, and skills only when ticked', () => {
    expect(addsLine(view(), false)).toBe('Adds 2 starter files, 1 test file, its CLAUDE.md, the Plan, a done.md to approve.');
    expect(addsLine(view(), true)).toContain('1 skill file');
    expect(kb(500)).toBe('500 bytes'); expect(kb(2048)).toBe('2 KB');
  });
});

describe('CourseRow', () => {
  it('sends nothing until an assignment was read, then the token and digest; skills only when ticked', async () => {
    const set = vi.fn();
    render(<CourseRow root="/r" name="x" value={undefined} setValue={set} />);
    expect(set).toHaveBeenLastCalledWith(undefined);
    fireEvent.change(screen.getByRole('textbox', { name: 'Course address' }), { target: { value: 'https://example.invalid/course' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    const dd = await screen.findByRole('combobox', { name: 'Assignment' });
    fireEvent.click(dd);
    fireEvent.click(await screen.findByRole('option', { name: /Hello/ }));
    await screen.findByTestId('course-details');
    expect(set).toHaveBeenLastCalledWith({ prepared: 'tok', digest: 'd'.repeat(64) });
    fireEvent.click(screen.getByRole('checkbox', { name: /Add the teacher's 1 skill file/ }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ prepared: 'tok', digest: 'd'.repeat(64), skills: true }));
    expect(screen.getByText(/The assignment's CLAUDE.md/)).toBeTruthy();
  });
});

describe('AssignmentTab', () => {
  it('says so in a project that was not made from a course', async () => {
    render(<AssignmentTab session={{} as never} project="/p" />);
    expect(await screen.findByTestId('assignment-none')).toBeTruthy();
  });
  it('shows the assignment and the hand-in files of a course project', async () => {
    hoisted.project = { course: { source: 's', commit: 'c'.repeat(40), courseName: 'Intro', courseVersion: '1', id: 'hello', assignment: { title: 'Hello', due: 'Friday', points: 10, level: null, permissionMode: 'default' }, skills: false, at: Date.UTC(2026, 10, 1) }, words: 'Result as run on your server.', handIns: [{ name: 'hello-1.zip', bytes: 2048, at: Date.UTC(2026, 10, 2) }] };
    render(<AssignmentTab session={{} as never} project="/p" />);
    expect(await screen.findByTestId('assignment-tab')).toBeTruthy();
    expect(screen.getByText(/Intro \(version 1\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download hello-1.zip' })).toBeTruthy();
  });
  const labRecord = (kind: 'standard' | 'skill-lab') => ({ course: { source: 's', commit: 'c'.repeat(40), courseName: 'Intro', courseVersion: '1', id: 'hello', assignment: { title: 'Hello', due: null, points: null, level: null, permissionMode: 'default', kind }, skills: false, at: Date.UTC(2026, 10, 1) }, words: 'w', handIns: [] });
  const noTest = { assignment: { id: 'hello', title: 'Hello', course: 'Intro', due: null, points: null }, files: [{ path: 'skill-lab/skills/s/SKILL.md', bytes: 10 }], moreFiles: 0, uncommitted: [], blocked: [], head: 'h', test: { command: null, why: 'Approve the commands in the Done tab first' }, words: 'w' };
  it('lets a skill lab be handed in with no test command, as the server and Help say', async () => {
    hoisted.project = labRecord('skill-lab'); hoisted.preview = noTest;
    render(<AssignmentTab session={{} as never} project="/p" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check what goes in' }));
    await screen.findByTestId('handin-preview');
    expect((screen.getByRole('button', { name: 'Hand in' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/Approve the commands in the Done tab first/)).toBeNull(); // no warning about a test it does not need
  });
  it('still needs a test command for an ordinary assignment', async () => {
    hoisted.project = labRecord('standard'); hoisted.preview = noTest;
    render(<AssignmentTab session={{} as never} project="/p" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check what goes in' }));
    await screen.findByTestId('handin-preview');
    expect((screen.getByRole('button', { name: 'Hand in' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Approve the commands in the Done tab first/)).toBeTruthy();
  });
});
