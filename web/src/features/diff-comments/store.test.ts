import { describe, it, expect, beforeEach, vi } from 'vitest';
import { diffHash, forServer, isOlder, KEEP_DAYS, load, MAX_TOTAL, save, sessionInProject, storageKey, viewKey, type DiffComment } from './store';

const NOW = Date.now();
// Line comments on the diff: the browser's list. cd web && NODE_ENV=test npx vitest run src/features/diff-comments/store.test.ts
const c = (over: Partial<DiffComment> = {}): DiffComment => ({
  id: 'x1', path: 'a.ts', side: 'new', line: 3, lineText: 'let a = 1;', note: 'rename it', view: 'u', diffHash: 'h1', ref: { kind: 'uncommitted', staged: false, at: NOW }, at: NOW, ...over,
});

beforeEach(() => localStorage.clear());

describe('the store', () => {
  it('keeps a project\'s comments across a reload, one list per project, and empties to nothing', () => {
    expect(save('/p/one', [c()])).toBe(true);
    expect(load('/p/one')).toEqual([c()]);
    expect(load('/p/two')).toEqual([]);
    save('/p/one', []);
    expect(localStorage.getItem(storageKey('/p/one'))).toBeNull();
  });

  it('drops what isn\'t a comment, and survives broken storage text', () => {
    localStorage.setItem(storageKey('/p'), JSON.stringify([c(), { id: 'bad' }, c({ id: 'x2', line: 0 }), null]));
    expect(load('/p').map((x) => x.id)).toEqual(['x1']);
    localStorage.setItem(storageKey('/p'), '{not json');
    expect(load('/p')).toEqual([]);
  });

  it('tells diffs apart by both texts, and views by commit, staged or not', () => {
    expect(diffHash('a', 'b')).toBe(diffHash('a', 'b'));
    expect(diffHash('a', 'b')).not.toBe(diffHash('a', 'c'));
    expect(diffHash('ab', '')).not.toBe(diffHash('a', 'b'));
    expect(viewKey({ hash: 'abc', staged: false })).toBe('c:abc');
    expect(viewKey({ staged: true })).toBe('s');
    expect(viewKey({ staged: false })).toBe('u');
  });

  it('a comment is older only against another diff of the same file and view, worked out, never stored', () => {
    const list = [c(), c({ id: 'x2', path: 'b.ts' }), c({ id: 'x3', view: 's' })];
    expect(list.map((x) => isOlder(x, { path: 'a.ts', view: 'u', hash: 'h2' }))).toEqual([true, false, false]);
    expect(list.map((x) => isOlder(x, { path: 'a.ts', view: 'u', hash: 'h1' }))).toEqual([false, false, false]);
    expect(isOlder(c(), undefined)).toBe(false);
  });

  it('drops comments older than the keeping time when read, and writes only when something went', () => {
    const old = c({ id: 'old', at: NOW - (KEEP_DAYS + 1) * 86_400_000 });
    localStorage.setItem(storageKey('/p'), JSON.stringify([old, c()]));
    expect(load('/p', NOW).map((x) => x.id)).toEqual(['x1']);
    expect(JSON.parse(localStorage.getItem(storageKey('/p'))!)).toHaveLength(1);
    localStorage.setItem(storageKey('/q'), JSON.stringify([old]));
    expect(load('/q', NOW)).toEqual([]);
    expect(localStorage.getItem(storageKey('/q'))).toBeNull();
    const set = vi.spyOn(Storage.prototype, 'setItem');
    load('/p', NOW);
    expect(set).not.toHaveBeenCalled();
    set.mockRestore();
  });

  it('holds at most MAX_TOTAL across projects: growing past it is refused, taking off always works', () => {
    const many = (p: string, n: number) => Array.from({ length: n }, (_, i) => c({ id: `${p}${i}` }));
    for (let i = 0; i < MAX_TOTAL / 50; i++) expect(save(`/p${i}`, many(`p${i}-`, 50), NOW)).toBe(true);
    expect(save('/extra', [c()], NOW)).toBe(false);
    expect(save('/p0', many('p0-', 49), NOW)).toBe(true);
    expect(save('/extra', [c()], NOW)).toBe(true);
  });

  it('a session works in a project when its folder is the project folder or inside it', () => {
    expect(sessionInProject('/srv/a', '/srv/a')).toBe(true);
    expect(sessionInProject('/srv/a/sub', '/srv/a/')).toBe(true);
    expect(sessionInProject('/srv/ab', '/srv/a')).toBe(false);
    expect(sessionInProject('/srv/b', '/srv/a')).toBe(false);
    expect(sessionInProject(undefined, '/srv/a')).toBe(false);
  });

  it('sends the server only what it reads', () => {
    expect(forServer(c({ id: 'other' }))).toEqual({ path: 'a.ts', line: 3, side: 'new', note: 'rename it', lineText: 'let a = 1;', ref: { kind: 'uncommitted', staged: false, at: NOW } });
    expect(forServer(c({ lineText: '', lineTooLong: true })).lineTooLong).toBe(true);
  });
});
