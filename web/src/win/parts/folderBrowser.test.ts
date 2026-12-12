import { describe, it, expect, beforeEach } from 'vitest';
import {
  BROWSE, NOT_A_PROJECT, ancestorsOf, defaultFolder, folderKind, folderOptions, kindLabel, kindLine, listUrl, notAllShown, parentOf, pickBlock,
  launchFolderOf, projectOfCwd, readHidden, recentOf, rowBlock, typedPath, writeHidden, HIDDEN_KEY,
} from './folderBrowser';

const PROJECTS = [
  { name: 'test', path: '/srv/www/test' },
  { name: 'apps', path: '/srv/www/apps' },
  { name: 'pantry', path: '/srv/www/apps/pantry' }, // an Android app inside another project folder
];

describe('the folder a session was started in', () => {
  it("the folder holding its .codeworks/task-<id>.md, whatever folder Claude has cd'd to; else its folder", () => {
    expect(launchFolderOf({ cwd: '/srv/www/apps/pantry/app', taskFile: '/srv/www/apps/.codeworks/task-1a2b3c4d.md' })).toBe('/srv/www/apps');
    expect(launchFolderOf({ cwd: '/srv/www/test/web' })).toBe('/srv/www/test/web');
    // A folder session's checklist lives in its own state folder, not a .codeworks folder: its folder counts.
    expect(launchFolderOf({ cwd: '/home/owner/x', taskFile: '/home/owner/.codeworks/folders/ab/task.md' })).toBe('/home/owner/x');
    expect(launchFolderOf({ cwd: '/a', taskFile: 'relative/.codeworks/task-1.md' })).toBe('/a');
    expect(projectOfCwd(PROJECTS, launchFolderOf({ cwd: '/srv/www/apps/pantry', taskFile: '/srv/www/apps/.codeworks/task-1.md' }))?.name).toBe('apps');
  });
});

describe('which project a folder belongs to', () => {
  it('the deepest project holding the folder; never a prefix that is only a longer name', () => {
    expect(projectOfCwd(PROJECTS, '/srv/www/test')?.name).toBe('test');
    expect(projectOfCwd(PROJECTS, '/srv/www/test/src/x')?.name).toBe('test');
    expect(projectOfCwd(PROJECTS, '/srv/www/apps/pantry/app')?.name).toBe('pantry');
    expect(projectOfCwd(PROJECTS, '/srv/www/apps/other')?.name).toBe('apps');
    expect(projectOfCwd(PROJECTS, '/srv/www/testing')).toBeNull();
    expect(projectOfCwd(PROJECTS, '/home/owner')).toBeNull();
    expect(projectOfCwd(PROJECTS, '/srv/www')).toBeNull(); // a root is not a project
    expect(projectOfCwd(PROJECTS, '')).toBeNull();
    expect(projectOfCwd([], '/srv/www/test')).toBeNull();
  });

  it('kind of folder: the project itself, inside one, or not a project (with the dialog and browser wording)', () => {
    expect(kindLine(folderKind(PROJECTS, '/srv/www/test'))).toBe('Project test');
    expect(kindLine(folderKind(PROJECTS, '/srv/www/test/server'))).toBe('Inside project test');
    expect(kindLine(folderKind(PROJECTS, '/home/owner'))).toBe(NOT_A_PROJECT);
    expect(NOT_A_PROJECT).toBe('Not a project: Claude works here, but Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Plan, Waiting On You, Dev Console, Artifacts, Mods and the Design board stay closed for this folder.');
    expect(kindLabel(folderKind(PROJECTS, '/srv/www/apps/pantry'))).toBe('Project pantry');
    expect(kindLabel(folderKind(PROJECTS, '/etc'))).toBe('Not a project');
    // The server knows a project the list here doesn't have yet.
    expect(kindLabel(folderKind([], '/srv/www/new'), 'Project new')).toBe('Project new');
  });
});

describe('paths in the browser', () => {
  it('parent of a folder; none above /', () => {
    expect(parentOf('/home/owner/wip')).toBe('/home/owner');
    expect(parentOf('/home')).toBe('/');
    expect(parentOf('/home/owner/')).toBe('/home');
    expect(parentOf('/')).toBeNull();
    expect(parentOf('relative/x')).toBeNull();
  });

  it('the tree opens / and every folder on the way down', () => {
    expect(ancestorsOf('/home/owner/wip')).toEqual(['/', '/home', '/home/owner', '/home/owner/wip']);
    expect(ancestorsOf('/')).toEqual(['/']);
  });

  it('a typed path: ~ is home, slashes tidied, plain mistakes refused before asking the server', () => {
    expect(typedPath('  /etc/apache2/  ', '/home/owner')).toEqual({ path: '/etc/apache2' });
    expect(typedPath('~', '/home/owner')).toEqual({ path: '/home/owner' });
    expect(typedPath('~/wip//a', '/home/owner')).toEqual({ path: '/home/owner/wip/a' });
    expect(typedPath('/', '/home/owner')).toEqual({ path: '/' });
    expect(typedPath('/srv/DOT Forms', '')).toEqual({ path: '/srv/DOT Forms' }); // spaces are fine
    expect(typedPath('/srv/../etc', '')).toEqual({ path: '/srv/../etc' }); // the server resolves ".."
    expect(typedPath('', '/home/owner')).toEqual({ error: 'Type a folder path.' });
    expect(typedPath('etc/apache2', '/home/owner')).toEqual({ error: 'Type the full path, starting with / (or ~ for your home folder).' });
    expect(typedPath('/tmp/a\u0007b', '')).toEqual({ error: 'That path has a control character in it.' });
    expect(typedPath(`/${'é'.repeat(2100)}`, '')).toEqual({ error: 'That path is too long.' }); // 4096 bytes, not characters
  });

  it('the listing address: the home folder when no path is given, hidden as 0/1', () => {
    expect(listUrl(null, false)).toBe('/api/folders?hidden=0');
    expect(listUrl('/srv/DOT Forms', true)).toBe('/api/folders?path=%2Fsrv%2FDOT%20Forms&hidden=1');
  });

  it("the note when not every subfolder is shown: never \"Showing N of N\" when reading stopped at the server's cap", () => {
    const shown = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}`, path: `/big/f${i}`, hidden: false, pickable: true }));
    const l = (n: number, more: { total?: number; truncated?: boolean; capped?: boolean; partial?: boolean }) =>
      ({ entries: shown(n), total: n, truncated: false, capped: false, partial: false, ...more });
    expect(notAllShown(l(3, {}))).toBeNull();
    expect(notAllShown(l(2000, { total: 9000, truncated: true }))).toBe("Showing 2000 of 9000 folders. To reach one that isn't shown, type its path above.");
    // Stopped at the cap with every folder found so far shown: the total is only what was found before it stopped.
    expect(notAllShown(l(20, { truncated: true, capped: true }))).toBe("This folder holds more than 50,000 items, so CodeWorks stopped reading it part way: some folders aren't shown. To reach one, type its path above.");
    expect(notAllShown(l(2000, { total: 2345, truncated: true, capped: true }))).toBe("This folder holds more than 50,000 items, so CodeWorks stopped reading it part way: some folders aren't shown (showing 2000 of at least 2345). To reach one, type its path above.");
    expect(notAllShown(l(20, { partial: true }))).toBe("This folder was slow to read, so only part of it is shown. To reach one that isn't shown, type its path above.");
    expect(notAllShown(l(20, { truncated: true, capped: true, partial: true }))).toMatch(/^This folder holds more than 50,000 items/);
  });
});

describe('the Folder box', () => {
  const recent = [
    { path: '/home/owner', at: 30, pickable: true },
    { path: '/srv/www/test', at: 50, pickable: true }, // a project path: only its project option shows
    { path: '/home/owner/wip', at: 40, pickable: true },
    { path: '/home/owner', at: 10, pickable: true }, // twice: once is enough
  ];

  it('recent folders leave out project paths and repeats, newest first; other folders get one option each', () => {
    const o = folderOptions(PROJECTS, recent, ['/etc/x', '/home/owner', null, '/srv/www/test', '/etc/x', '']);
    expect(o.recent.map((r) => r.path)).toEqual(['/home/owner/wip', '/home/owner']);
    expect(o.others).toEqual(['/etc/x']);
    expect(BROWSE.startsWith('/')).toBe(false); // can never be a folder's value
  });

  it('the default: the newest recent folder that can still be used, else the first project', () => {
    expect(defaultFolder(recent, PROJECTS)).toBe('/srv/www/test');
    expect(defaultFolder([{ path: '/home/owner/old', at: 99, pickable: false }, ...recent], PROJECTS)).toBe('/srv/www/test');
    expect(defaultFolder([], PROJECTS)).toBe('/srv/www/test');
    expect(defaultFolder([], [])).toBe('');
  });

  it('reads the recent list from either answer shape and drops rows that are not absolute paths', () => {
    const rows = [{ path: '/home/owner', at: 5, pickable: true }, { path: 'x', at: 1 }, null, { at: 2 }, { path: '/a', pickable: false }];
    expect(recentOf({ recent: rows }).map((r) => r.path)).toEqual(['/home/owner', '/a']);
    expect(recentOf(rows)[1]).toEqual({ path: '/a', at: 0, pickable: false });
    expect(recentOf({})).toEqual([]);
    expect(recentOf(null)).toEqual([]);
  });
});

describe('what can be opened and picked (the server decides; this only words it)', () => {
  it('a locked folder says why; no access names the owner; a folder the server says no to keeps its reason', () => {
    expect(rowBlock({ locked: 'holds logins or keys' })).toBe('holds logins or keys');
    expect(rowBlock({ noAccess: 'root' })).toBe("CodeWorks can't open this folder: it belongs to root.");
    expect(rowBlock({})).toBeNull();
    expect(pickBlock({ pickable: true })).toBeNull();
    expect(pickBlock({ pickable: false, pickWhy: '/etc/apache2 belongs to root: Claude would need sudo to write the required CLAUDE.md there' })).toMatch(/^\/etc\/apache2 belongs to root/);
    expect(pickBlock({ pickable: true, locked: 'a git repository\'s internals' })).toBe("a git repository's internals");
    expect(pickBlock({ pickable: false, locked: 'holds logins or keys', pickWhy: 'This folder is locked (holds logins or keys).' })).toBe('This folder is locked (holds logins or keys).');
    expect(pickBlock({ pickable: false })).toBe("A session can't be started in this folder.");
  });
});

describe('Show hidden folders is remembered in this browser', () => {
  beforeEach(() => localStorage.clear());
  it('off by default, on once switched on, off again', () => {
    expect(readHidden()).toBe(false);
    writeHidden(true);
    expect(localStorage.getItem(HIDDEN_KEY)).toBe('1');
    expect(readHidden()).toBe(true);
    writeHidden(false);
    expect(readHidden()).toBe(false);
  });
});
