import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { NewSessionFill } from '../types';
import { browsableSkills, fillOf, missingSkills, skillMessage, type RoleBrief, type SkillBrief } from './roles';

// The Role box in New session. cd web && NODE_ENV=test npx vitest run src/features/session-roles
const role = (o: Partial<RoleBrief>): RoleBrief => ({ name: 'r', source: 'user', description: '', skills: [], message: '', usable: true, problems: [], ...o });
const SKILLS: SkillBrief[] = [
  { name: 'review', source: 'user', origin: '~/.claude/skills' },
  { name: 'mine', source: 'project', origin: '/p/a' },
  { name: 'theirs', source: 'project', origin: '/p/b' },
  { name: 'hookify:list', source: 'plugin', origin: 'hookify@x' },
  { name: 'writing-rules', title: 'writing-hookify-rules', source: 'plugin', origin: 'hookify@x' },
];

describe('what a role fills in', () => {
  it('fills only what the role names, always the first message and the name', () => {
    expect(fillOf(role({ name: 'rev', model: 'opus', mode: 'plan', message: 'Read.' }))).toEqual({ model: 'opus', mode: 'plan', prompt: 'Read.', name: 'rev' });
    expect(fillOf(role({ name: 'bare' }))).toEqual({ prompt: '', name: 'bare' });
  });
  it('makes a skill pick the command with a space after it', () => { expect(skillMessage('review')).toBe('/review '); });
});

describe('skills a role names', () => {
  it('counts a project skill only when it is this project\'s', () => {
    expect(missingSkills({ skills: ['review', 'mine', 'theirs', 'nope'] }, SKILLS, true, '/p/a')).toEqual(['theirs', 'nope']);
  });
  it('knows a skill by its folder name or its front-matter name', () => {
    expect(missingSkills({ skills: ['writing-rules', 'writing-hookify-rules'] }, SKILLS, true, null)).toEqual([]);
  });
  it('claims nothing missing while the list is unknown or incomplete', () => {
    expect(missingSkills({ skills: ['x'] }, null, true, null)).toBeNull();
    expect(missingSkills({ skills: ['x'] }, SKILLS, false, null)).toBeNull();
  });
  it('lists for browsing the person\'s, this project\'s and plugin skills', () => {
    expect(browsableSkills(SKILLS, '/p/a').map((s) => s.name)).toEqual(['review', 'mine', 'hookify:list', 'writing-rules']);
  });
});

const hoisted = vi.hoisted(() => ({ roles: {} as unknown, skills: {} as unknown, calls: [] as Array<[string, unknown]>, copyError: '' }));
vi.mock('../../lib/api', () => ({
  api: async (p: string, o?: { body?: unknown }) => {
    hoisted.calls.push([p, o?.body]);
    if (p.startsWith('/api/session-roles/copy')) { if (hoisted.copyError) throw new Error(hoisted.copyError); return { ok: true }; }
    if (p.startsWith('/api/session-roles')) return hoisted.roles;
    if (p === '/api/control/claude/skills') return hoisted.skills;
    return {};
  },
}));
(window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
const { RoleRow } = await import('./RoleRow');

const answer = (roles: RoleBrief[], starters: RoleBrief[] = []) => ({ roles, starters, copyable: ['reviewer'], note: null });
const show = (fill: (f: NewSessionFill) => void, o: { coordinator?: boolean } = {}) =>
  render(<FluentProvider theme={webLightTheme}><RoleRow project="/p/a" folder="/p/a" fill={fill} coordinator={o.coordinator} /></FluentProvider>);
const pick = async (name: RegExp | string) => {
  fireEvent.click(await screen.findByTestId('role-pick'));
  fireEvent.click(await screen.findByRole('option', { name }));
};
beforeEach(() => { hoisted.calls = []; hoisted.copyError = ''; hoisted.skills = { skills: SKILLS, complete: true }; hoisted.roles = answer([]); });
afterEach(() => cleanup());

describe('the Role box', () => {
  it('asks for the roles of this folder and fills the dialog from the role picked', async () => {
    hoisted.roles = answer([role({ name: 'rev', description: 'Look it over', model: 'opus', mode: 'plan', effort: 'high', message: 'Read the diff.' })]);
    const fill = vi.fn();
    show(fill);
    await pick(/^rev/);
    expect(fill).toHaveBeenCalledWith({ model: 'opus', mode: 'plan', effort: 'high', prompt: 'Read the diff.', name: 'rev' });
    expect(hoisted.calls[0][0]).toBe('/api/session-roles?project=%2Fp%2Fa');
    expect((await screen.findByTestId('role-details')).textContent).toContain('Look it over');
  });
  it('says the session name is among what it filled in, since picking a role replaces it', async () => {
    hoisted.roles = answer([role({ name: 'rev', model: 'opus', message: 'Read the diff.' })]);
    show(vi.fn());
    await pick(/^rev/);
    expect((await screen.findByTestId('role-details')).textContent).toContain('Filled in: model opus, the first message, the session name.');
  });
  it('shows a red line for skills this machine does not have, and nothing when all are there', async () => {
    hoisted.roles = answer([role({ name: 'a', skills: ['review', 'gone'] }), role({ name: 'b', skills: ['review'] })]);
    show(vi.fn());
    await pick(/^a/);
    expect((await screen.findByTestId('role-missing')).textContent).toContain('gone');
    await pick(/^b/);
    await waitFor(() => expect(screen.queryByTestId('role-missing')).toBeNull());
  });
  it('warns about a project role\'s first message, but not about the person\'s own', async () => {
    hoisted.roles = answer([role({ name: 'pj', source: 'project', message: 'Do it' }), role({ name: 'mine' })]);
    show(vi.fn());
    await pick(/^pj/);
    expect(await screen.findByTestId('role-project-note')).toBeTruthy();
    await pick(/^mine/);
    await waitFor(() => expect(screen.queryByTestId('role-project-note')).toBeNull());
  });
  it('says what a project role sets, and that it replaces the person\'s own of the same name', async () => {
    hoisted.roles = answer([role({ name: 'pj', source: 'project', mode: 'acceptEdits', model: 'haiku', shadows: true })]);
    show(vi.fn());
    await pick(/^pj/);
    expect((await screen.findByTestId('role-project-note')).textContent).toMatch(/mode to Accept file edits, the model to haiku/);
    expect(screen.getByTestId('role-shadows').textContent).toContain('replaces your own role called pj');
  });
  it('asks the dialog to put back its fill when No role is picked', async () => {
    hoisted.roles = answer([role({ name: 'rev' })]);
    const fill = vi.fn();
    show(fill);
    await pick(/^rev/);
    await pick('No role');
    expect(fill).toHaveBeenLastCalledWith(null);
  });
  it('lists a role that cannot be used with the reason, and does not fill from it', async () => {
    hoisted.roles = answer([role({ name: 'bad', usable: false, problems: ['"tools" is not a role key'] })]);
    const fill = vi.fn();
    show(fill);
    expect((await screen.findByTestId('role-problems')).textContent).toContain('"tools" is not a role key');
    fireEvent.click(screen.getByTestId('role-pick'));
    const opt = await screen.findByRole('option', { name: /^bad/ });
    fireEvent.click(opt);
    expect(fill).not.toHaveBeenCalled();
  });
  it('makes the first message the command when a skill is picked', async () => {
    const fill = vi.fn();
    show(fill);
    await pick('/review');
    expect(fill).toHaveBeenCalledWith({ prompt: '/review ' });
  });
  it('says the model stays Opus while Coordinator is ticked', async () => {
    hoisted.roles = answer([role({ name: 'rev', model: 'haiku' })]);
    show(vi.fn(), { coordinator: true });
    await pick(/^rev/);
    expect(await screen.findByTestId('role-coordinator-note')).toBeTruthy();
  });
  it('copies a starter to the person\'s roles and then lists it as theirs', async () => {
    hoisted.roles = answer([], [role({ name: 'reviewer', description: 'Starter', model: 'opus' })]);
    show(vi.fn());
    await pick(/^reviewer/);
    fireEvent.click(await screen.findByTestId('role-copy'));
    await waitFor(() => expect(hoisted.calls.some(([p, b]) => p === '/api/session-roles/copy' && (b as { name: string }).name === 'reviewer')).toBe(true));
  });
  it('after a copy, picks the role now in use under that name (this project\'s, when it replaces yours) and fills from it', async () => {
    const proj = role({ name: 'reviewer', source: 'project', model: 'haiku', mode: 'acceptEdits', message: 'Project words.' });
    hoisted.roles = answer([proj], [role({ name: 'reviewer', description: 'Starter role', model: 'opus', message: 'Starter words.' })]);
    const fill = vi.fn();
    show(fill);
    await pick(/Starter role/);
    expect(fill).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'opus', prompt: 'Starter words.' }));
    // The server's list after the copy: the project's role replaces the new file of yours, and the starter is hidden.
    hoisted.roles = answer([{ ...proj, shadows: true }]);
    fireEvent.click(await screen.findByTestId('role-copy'));
    expect(await screen.findByTestId('role-project-note')).toBeTruthy();
    expect((screen.getByTestId('role-pick') as HTMLButtonElement).textContent).toContain('reviewer (this project)');
    expect(fill).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'haiku', mode: 'acceptEdits', prompt: 'Project words.' }));
  });
  it('shows the server\'s reason when a copy is refused', async () => {
    hoisted.roles = answer([], [role({ name: 'reviewer' })]);
    hoisted.copyError = 'reviewer.md is already in your roles folder; nothing was overwritten';
    show(vi.fn());
    await pick(/^reviewer/);
    fireEvent.click(await screen.findByTestId('role-copy'));
    expect((await screen.findByTestId('role-error')).textContent).toContain('already in your roles folder');
  });
});
