import { describe, it, expect } from 'vitest';
import { parsePlan, parseStatus } from '../src/lib/plan.js';

describe('parsePlan', () => {
  it('counts checkboxes per section', () => {
    const p = parsePlan('# Plan\n## M0\n- [x] a\n- [ ] b\n## M1\n* [X] c\n  - [ ] nested d\ntext - [x] not an item\n');
    expect(p).toMatchObject({ done: 2, total: 4, percent: 50 });
    expect(p.sections).toEqual([{ name: 'M0', done: 1, total: 2 }, { name: 'M1', done: 1, total: 2 }]);
  });
  it('handles no checklist', () => { expect(parsePlan('hello').percent).toBe(0); });
});

describe('parseStatus', () => {
  it('reads key: value lines', () => {
    expect(parseStatus('Phase: Build\n**Focus**: API\nBlockers: none')).toEqual({ phase: 'Build', focus: 'API', blockers: 'none' });
    expect(parseStatus('# Status\nJust a line')).toEqual({ phase: 'Just a line' });
  });
});

import { isAllowedRoot } from '../src/routes/projects.js';
describe('isAllowedRoot', () => {
  it('allows data areas and rejects system folders', () => {
    const H = { home: '/home/owner' }; // the home these mean, whatever HOME the run has
    expect(isAllowedRoot('/srv/www', H)).toBe(true);
    expect(isAllowedRoot('/home/owner/projects', H)).toBe(true);
    for (const bad of ['/', '/etc', '/root', '/home/owner', '/home/owner/', '/home/owner/.ssh', '/home/owner/.claude/projects', '/srv/../etc', 'relative', '/home/owner/.codeworks']) expect(isAllowedRoot(bad, H)).toBe(false);
  });
});

import fsx from 'node:fs';
import osx from 'node:os';
import pathx from 'node:path';
import { safeUploadDir } from '../src/routes/v2.js';
describe('safeUploadDir', () => {
  it('creates the folder normally and refuses a symlinked .codeworks', () => {
    const proj = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'cwproj-'));
    expect(safeUploadDir(proj)).toBe(pathx.join(fsx.realpathSync(proj), '.codeworks', 'uploads'));
    const proj2 = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'cwproj-'));
    fsx.symlinkSync(osx.tmpdir(), pathx.join(proj2, '.codeworks'));
    expect(() => safeUploadDir(proj2)).toThrow(/symlink/);
  });
});

import { ProgressTracker } from '../src/services/progress.js';
import { newSession } from '../src/lib/state.js';
describe('ProgressTracker source choice', () => {
  it('shows the step checklist when it is newer than an old finished to-do list', () => {
    const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'cwprog-'));
    fsx.mkdirSync(pathx.join(dir, '.codeworks'));
    const file = pathx.join(dir, '.codeworks', 'task-abcdef12.md');
    const v = newSession('abcdef12-0000-0000-0000-000000000000', { cwd: dir, startedAt: Date.now() - 60_000 });
    v.tasks = [{ id: '1', subject: 'old', status: 'completed' }];
    v.tasksAt = Date.now() - 30_000;
    v.taskFile = file;
    fsx.writeFileSync(file, '- [x] a\n- [ ] b\n- [ ] c\n');
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const p = new ProgressTracker(kv as never).compute(v, null, Date.now(), dir);
    expect(p.task).toMatchObject({ done: 1, total: 3, source: 'step checklist' });
    v.tasksAt = Date.now() + 1000; // Claude's list changed after the file → it wins
    const q = new ProgressTracker(kv as never).compute(v, null, Date.now(), dir);
    expect(q.task?.source).toBe("Claude's to-do list");
  });
});
