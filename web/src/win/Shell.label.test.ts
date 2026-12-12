import { describe, it, expect, afterEach } from 'vitest';
import type { ProjectInfo, SessionView } from '../lib/types';
import { bareLabel, labelFor, sessionLabel } from './Shell';
import { useApp } from '../store/app';

// "a session's label must say what it is (its folder when that differs from the project's,
// e.g. crm › inbox, not just 'crm-2')". Invented projects and sessions only.
// Run:  cd web && NODE_ENV=test npx vitest run src/win/Shell.label.test.ts
const PROJECTS = [
  { name: 'crm', path: '/srv/www/crm' },
  { name: 'shop', path: '/srv/www/shop' },
] as unknown as ProjectInfo[];

const sess = (extra: Partial<SessionView>): SessionView => ({
  id: 'abcdef123456', tmux: 'cw-crm-2', project: 'crm', cwd: '/srv/www/crm', status: 'idle', since: 1, activity: '',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...extra,
});

afterEach(() => useApp.setState({ projects: [] }));

describe('labelFor', () => {
  it("keeps today's label for a session started in its project's root", () => {
    expect(labelFor(sess({}), PROJECTS)).toBe('crm-2');
    expect(labelFor(sess({ taskFile: '/srv/www/crm/.codeworks/task-x1.md' }), PROJECTS)).toBe('crm-2');
  });

  it('keeps a custom name, and ignores a name that is only the tmux name', () => {
    expect(labelFor(sess({ name: 'Mail fix', cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('Mail fix');
    expect(labelFor(sess({ name: 'cw-crm-2', cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('crm › inbox-2');
  });

  it('says the folder for a session started inside a project, with its tmux number', () => {
    expect(labelFor(sess({ cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('crm › inbox-2');
    expect(labelFor(sess({ tmux: 'cw-crm-12', cwd: '/srv/www/crm/apps/phoneapp' }), PROJECTS)).toBe('crm › apps/phoneapp-12');
  });

  it('adds the tmux number only when it is above 1, reading the last "-<digits>" of the name', () => {
    expect(labelFor(sess({ tmux: 'cw-crm-1', cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('crm › inbox');
    const foo = [{ name: 'foo-2024', path: '/srv/www/foo-2024' }] as unknown as ProjectInfo[];
    expect(labelFor(sess({ tmux: 'cw-foo-2024-1', project: 'foo-2024', cwd: '/srv/www/foo-2024/api' }), foo)).toBe('foo-2024 › api');
    expect(labelFor(sess({ tmux: 'cw-foo-2024-3', project: 'foo-2024', cwd: '/srv/www/foo-2024/api' }), foo)).toBe('foo-2024 › api-3');
  });

  it('shows only the last 2 levels of a folder more than 2 levels below the project', () => {
    expect(labelFor(sess({ tmux: 'cw-crm-1', cwd: '/srv/www/crm/src/main/java' }), PROJECTS)).toBe('crm › …/main/java');
    expect(labelFor(sess({ cwd: '/srv/www/crm/src/main/java' }), PROJECTS)).toBe('crm › …/main/java-2');
    expect(labelFor(sess({ tmux: 'cw-crm-1', cwd: '/srv/www/crm/apps/phoneapp' }), PROJECTS)).toBe('crm › apps/phoneapp'); // exactly 2 levels: all of it
  });

  it('has no number when the tmux name has none, or there is no tmux session', () => {
    expect(labelFor(sess({ tmux: 'cw-crm', cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('crm › inbox');
    expect(labelFor(sess({ tmux: undefined, cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('crm › inbox');
  });

  it("uses the folder the session was launched in, not the folder Claude has since cd'd to", () => {
    const launched = sess({ taskFile: '/srv/www/crm/.codeworks/task-x1.md', cwd: '/srv/www/crm/inbox' });
    expect(labelFor(launched, PROJECTS)).toBe('crm-2');
    const inside = sess({ taskFile: '/srv/www/crm/inbox/.codeworks/task-x2.md', cwd: '/srv/www/crm' });
    expect(labelFor(inside, PROJECTS)).toBe('crm › inbox-2');
  });

  it('keeps the old label for a box session and for a folder outside every project', () => {
    expect(labelFor(sess({ host: 'pi', cwd: '/srv/www/crm/inbox' }), PROJECTS)).toBe('crm-2');
    expect(labelFor(sess({ cwd: '/home/owner/notes' }), PROJECTS)).toBe('crm-2');
    expect(labelFor(sess({ cwd: '/srv/www/crm/inbox' }), [])).toBe('crm-2');
  });

  it('falls back to the project, then the id, when there is no tmux name', () => {
    expect(labelFor(sess({ tmux: undefined }), PROJECTS)).toBe('crm');
    expect(labelFor(sess({ tmux: undefined, project: '' }), PROJECTS)).toBe('abcdef12');
  });
});

describe('sessionLabel and bareLabel', () => {
  it("sessionLabel reads the app's project list; bareLabel (the rename box's start) never says the folder", () => {
    const s = sess({ cwd: '/srv/www/crm/inbox' });
    expect(sessionLabel(s)).toBe('crm-2'); // projects not loaded yet
    useApp.setState({ projects: PROJECTS });
    expect(sessionLabel(s)).toBe('crm › inbox-2');
    expect(bareLabel(s)).toBe('crm-2');
    expect(bareLabel(sess({ name: 'Mail fix' }))).toBe('Mail fix');
  });
});
