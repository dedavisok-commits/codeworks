import { describe, it, expect } from 'vitest';
import { MAX_RECENT, recentAfterRun, recentList, type RecentFolder } from '../../e2e/recentFolders.ts';

// How an e2e run hands back the server's recent folders (e2e/recentFolders.ts, used by e2e/global-teardown.ts): the run's
// own entries go, and every other entry stays as it was. Made-up lists only: nothing here reads or writes a database.

const TEST = '/srv/projects/test';
const isTest = (p: string) => p === TEST || p.startsWith(`${TEST}/`);
/** Folders that are there now; anything else is gone. */
const there = (...paths: string[]) => (p: string) => paths.includes(p);
const root = (path: string, at: number): RecentFolder => ({ path, at, root: true });
const other = (path: string, at: number): RecentFolder => ({ path, at });

/** A made-up mixed list: 12 project folders and 3 others, 15 in all. */
function mixedList(): RecentFolder[] {
  const list: RecentFolder[] = [];
  for (let i = 0; i < 12; i++) list.push(root(i === 4 ? TEST : `/srv/projects/p${i}`, 900 - i * 20));
  list.splice(3, 0, other('/srv/projects', 845));
  list.splice(8, 0, other('/srv/projects/p3/docs', 765));
  list.splice(11, 0, other('/srv/projects/p7/app', 705));
  return list.sort((a, b) => b.at - a.at);
}

describe('recent folders after an e2e run', () => {
  it('a run that started sessions in the test project and made a throwaway project leaves the list exactly as it was', () => {
    const before = mixedList();
    expect(before).toHaveLength(15);
    // During the run the server put the run's starts first (the test project moves up; an app inside it and a throwaway
    // project outside it are new), and the throwaway project's folder is deleted before the run ends.
    const now: RecentFolder[] = [
      root('/srv/projects/cwnp-run1', 2_002), other(`${TEST}/droid/app1`, 2_001), root(TEST, 2_000),
      ...before.filter((r) => r.path !== TEST),
    ];
    const after = recentAfterRun(before, now, { exists: there(...before.map((r) => r.path), `${TEST}/droid/app1`), isTest });
    expect(after).toEqual(before);
  });

  it('entries the run pushed off the end come back, with their time, kind and place', () => {
    const before = Array.from({ length: MAX_RECENT }, (_, i) => root(`/srv/projects/p${i}`, 1_000 - i));
    // The server keeps MAX_RECENT project folders, so the run's new one pushed the oldest off.
    const now = [root('/srv/projects/cwnp-run2', 2_000), ...before.slice(0, MAX_RECENT - 1)];
    expect(recentAfterRun(before, now, { exists: there(...before.map((r) => r.path)), isTest })).toEqual(before);
  });

  it('an entry from before stays even when its folder is gone now: the run tidies nothing of anyone else', () => {
    const before = [root('/srv/projects/a', 30), other('/srv/gone', 20), root('/srv/projects/b', 10)];
    const now = [other(`${TEST}/x`, 40), ...before];
    expect(recentAfterRun(before, now, { exists: there('/srv/projects/a', '/srv/projects/b', `${TEST}/x`), isTest })).toEqual(before);
  });

  it('a start someone else made during the run stays first; one in a folder already listed replaces its old entry', () => {
    const before = [root('/srv/projects/a', 30), other('/srv/notes', 20), root('/srv/projects/b', 10)];
    const now = [root('/srv/projects/b', 60), other('/srv/new', 50), root(TEST, 45), ...before.filter((r) => r.path !== '/srv/projects/b')];
    const after = recentAfterRun(before, now, { exists: there('/srv/projects/a', '/srv/projects/b', '/srv/notes', '/srv/new', TEST), isTest });
    expect(after).toEqual([root('/srv/projects/b', 60), other('/srv/new', 50), root('/srv/projects/a', 30), other('/srv/notes', 20)]);
  });

  it('only when others started more than there is room for are the oldest dropped, by the server\'s own limits for each kind', () => {
    const before = [
      ...Array.from({ length: MAX_RECENT }, (_, i) => other(`/srv/f${i}`, 1_000 - i)),
      ...Array.from({ length: 3 }, (_, i) => root(`/srv/projects/p${i}`, 500 - i)),
    ];
    const now = [other('/srv/newer', 2_000), ...before.filter((r) => r.path !== `/srv/f${MAX_RECENT - 1}`)]; // as the server keeps it
    const after = recentAfterRun(before, now, { exists: () => true, isTest });
    expect(after.filter((r) => !r.root)).toHaveLength(MAX_RECENT);
    expect(after[0]).toEqual(other('/srv/newer', 2_000));
    expect(after.some((r) => r.path === `/srv/f${MAX_RECENT - 1}`)).toBe(false); // the oldest other folder
    expect(after.filter((r) => r.root)).toEqual(before.filter((r) => r.root)); // the project folders stay
  });

  it('reads a row as the server does: entries with a path and a time, nothing else; not a list is null', () => {
    expect(recentList(JSON.stringify([root('/a', 2), { path: 3 }, null, other('/b', 1)]))).toEqual([root('/a', 2), other('/b', 1)]);
    expect(recentList('{"path":"/a"}')).toBeNull();
    expect(recentList('not json')).toBeNull();
  });
});
