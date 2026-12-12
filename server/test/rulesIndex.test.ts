import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject, parseSections, type CreateRequest } from '../src/services/newProject.js';
import {
  indexForServer, pointerBlockOf, pointerOf, refreshIndexSoon, REFRESH_MS, rulesIndex, setRefreshRunnerForTests, setRulesIndexForTests, withoutPointer,
  withPointer, type RefreshRunner,
} from '../src/services/rulesIndex.js';
import { recipeClaudeMd } from '../src/features/recipes/apply.js';
import { DEFAULT_PORT } from '../src/services/hookInstaller.js';
import { profile, setEditionForTests } from '../src/profile/index.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// The rules index a new project points to (services/rulesIndex.ts, 2026-12-06): its pointer block near the top of the new
// CLAUDE.md, copied exactly from the index's own file, and the index's refresh started in the background. Everything here is
// made up: the index file is a temp file, the refresh a stand-in that never runs a program. The real index is never read or
// refreshed by a test (under the test runner there is no index unless a test gives one).

const MARKER = 'idxbox:pointer';
const BLOCK = [
  '<!-- idxbox:pointer:start (kept the same in every project) -->',
  'Rules: they live in the index, and the ones that match each message are added to it.',
  'Search them with `idx "words"`; record a new one with `idx add "rule"`.',
  '<!-- idxbox:pointer:end -->',
].join('\n');
const REFRESH = ['/opt/idxbox/bin/idx', 'refresh'];
// A main CLAUDE.md with a section that says it spreads to every folder: nothing of it is copied on its own any more.
const MAIN = '# Main\n\n## HARD RULE: Off limits\n\nNever touch the thing.\n\n**This rule spreads to every folder.** Every folder must carry this section in its\nCLAUDE.md, word for word.\n\n## Working style\n\n- Verify first.\n';

let tmp: string;
beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrulesidx-'))); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
afterEach(() => { setRulesIndexForTests(null); setRefreshRunnerForTests(null); vi.restoreAllMocks(); });

/** The index's own file: its title, the block, then text of its own that is never copied. */
const indexFile = (name: string, text = `# The index\n\n${BLOCK}\n\n## Its own rules\n\n- Not copied anywhere.\n`) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, text);
  return f;
};
const useIndex = (file: string) => setRulesIndexForTests({ pointerFile: file, marker: MARKER, refresh: REFRESH });
/** A stand-in refresh: records each start; `finish` decides what it reports, and when (never: it doesn't finish). */
function standIn(finish: { err?: Error; stdout?: string; stderr?: string } | 'never' = {}) {
  const calls: Array<{ file: string; args: string[]; timeout: number; cwd: string }> = [];
  const run: RefreshRunner = (file, args, o, done) => {
    calls.push({ file, args, timeout: o.timeout, cwd: o.cwd });
    if (finish !== 'never') setTimeout(() => done(finish.err ?? null, finish.stdout ?? '', finish.stderr ?? ''), 0);
  };
  setRefreshRunnerForTests(run);
  return calls;
}
let n = 0;
const newRoot = () => { const r = path.join(tmp, `root${++n}`); fs.mkdirSync(r); return r; };
const make = (root: string, name: string, optional: string[] = [], notes = '', more: Partial<CreateRequest> = {}) =>
  createProject({ root, name, optional, notes, memories: [], ...more }, parseSections(MAIN), path.join(tmp, `home${n}`));

describe('the pointer block', () => {
  it('is the start marker line to the end marker line, exactly as written; none without both markers', () => {
    expect(pointerBlockOf(`# Index\n\n${BLOCK}\n\nMore.\n`, MARKER)).toBe(BLOCK);
    expect(pointerBlockOf(`${BLOCK.replace(/\n/g, '\r\n')}\r\n`, MARKER)).toBe(BLOCK); // line breaks as the new file has them
    const spaced = BLOCK.replace('added to it.', 'added to it.  '); // a Markdown line break: its two spaces stay
    expect(pointerBlockOf(`# Index\n\n${spaced}\n`, MARKER)).toBe(spaced);
    expect(pointerBlockOf(BLOCK.split('\n').slice(0, 3).join('\n'), MARKER)).toBeNull(); // no end marker
    expect(pointerBlockOf(BLOCK.split('\n').slice(1).join('\n'), MARKER)).toBeNull(); // no start marker
    expect(pointerBlockOf(BLOCK, 'other:pointer')).toBeNull();
  });

  it('goes right after the title line, or at the top when there is none', () => {
    expect(withPointer('# app\n\n## Notes\n\nN.\n', BLOCK)).toBe(`# app\n\n${BLOCK}\n\n## Notes\n\nN.\n`);
    expect(withPointer('# app\n', BLOCK)).toBe(`# app\n\n${BLOCK}\n`);
    expect(withPointer('No title.\n', BLOCK)).toBe(`${BLOCK}\n\nNo title.\n`);
  });

  it("withoutPointer: takes out the index's blocks, markers, text and the blank lines after them, and nothing else", () => {
    expect(withoutPointer(`# t\n\n${BLOCK}\n\n## Notes\n\n<!-- a comment -->\nN.\n`, MARKER)).toBe('# t\n\n## Notes\n\n<!-- a comment -->\nN.\n');
    expect(withoutPointer(`${BLOCK}\n\n# t\n`, MARKER)).toBe('# t\n');
    expect(withoutPointer(`# t\n\n${BLOCK}\n`, MARKER)).toBe('# t\n');
    // Only the index's own marker, and only with an index: another tool's block, or any block without an index, stays.
    const other = BLOCK.replace(/idxbox:pointer/g, 'elsewhere:pointer');
    expect(withoutPointer(`# t\n\n${other}\n\nN.\n`, MARKER)).toBe(`# t\n\n${other}\n\nN.\n`);
    expect(withoutPointer(`# t\n\n${BLOCK}\n\nN.\n`, undefined)).toBe(`# t\n\n${BLOCK}\n\nN.\n`);
    const own = '<!-- idx-block:start -->\nRules: in the index.\n<!-- idx-block:end -->';
    expect(withoutPointer(`# t\n\n${own}\n\nN.\n`, 'idx-block')).toBe('# t\n\nN.\n');
    // A start line with no end line before the next start line is left as it is, with what follows it.
    const open = BLOCK.split('\n').slice(0, 3).join('\n');
    expect(withoutPointer(`# t\n\n${open}\n`, MARKER)).toBe(`# t\n\n${open}\n`);
    expect(withoutPointer(`# t\n\n${open}\n\n## Keep me\n\nImportant.\n\n${BLOCK}\n\nB.\n`, MARKER))
      .toBe(`# t\n\n${open}\n\n## Keep me\n\nImportant.\n\nB.\n`);
  });

  it('a test copy (a data folder or a port of its own) has no index; the real server has its edition\'s', () => {
    const idx = { pointerFile: path.join(tmp, 'idx.md'), marker: MARKER, refresh: REFRESH };
    expect(indexForServer({ ownDataDir: false, port: DEFAULT_PORT, edition: idx })).toBe(idx);
    expect(indexForServer({ ownDataDir: true, port: DEFAULT_PORT, edition: idx })).toBeNull();
    expect(indexForServer({ ownDataDir: false, port: DEFAULT_PORT + 1, edition: idx })).toBeNull();
    expect(indexForServer({ ownDataDir: false, port: DEFAULT_PORT, edition: null })).toBeNull();
    // How a server reads its own data folder and port (no test runner in env): only the real one gets the index.
    const home = setEditionForTests('home');
    try {
      expect(rulesIndex({}, DEFAULT_PORT)).toEqual(profile().rulesIndex);
      expect(rulesIndex({ CODEWORKS_DATA_DIR: path.join(tmp, 'copydata') }, DEFAULT_PORT)).toBeNull();
      expect(rulesIndex({}, DEFAULT_PORT + 301)).toBeNull();
    } finally { home(); }
  });

  it('under the test runner the index is only the one a test gives: never the real file, never the real refresh', () => {
    expect(rulesIndex()).toBeNull();
    expect(pointerOf()).toBeNull();
    expect(refreshIndexSoon('a test')).toBe(false);
    const home = setEditionForTests('home');
    try { if (!IN_CLEAN_SOURCE) expect(profile().rulesIndex).not.toBeNull(); expect(rulesIndex()).toBeNull(); } finally { home(); }
    const clean = setEditionForTests('clean');
    try { expect(profile().rulesIndex).toBeNull(); } finally { clean(); }
  });
});

describe('a new project and the rules index', () => {
  it('gets the block near its top, exactly as the index has it, and no section copied on its own (the off-limits one included)', async () => {
    useIndex(indexFile('index1.md'));
    const calls = standIn({ stdout: '{"rules":{"added":1}}' });
    const r = await make(newRoot(), 'idxapp', [], 'Notes.');
    const md = fs.readFileSync(path.join(r.dir, 'CLAUDE.md'), 'utf8');
    expect(md).toBe(`# idxapp\n\n${BLOCK}\n\n## Project notes\n\nNotes.\n`);
    expect(md).toBe(r.claudeMd);
    expect(md).not.toContain('HARD RULE');
    expect(md).not.toContain('Its own rules');
    expect(r.pointerNote).toBeNull();
    // The refresh: started once, with this server's node, at most REFRESH_MS.
    expect(calls).toEqual([{ file: process.execPath, args: REFRESH, timeout: REFRESH_MS, cwd: path.dirname(REFRESH[0]) }]);
  });

  it('a ticked section of the main CLAUDE.md still comes after the block', async () => {
    useIndex(indexFile('index2.md'));
    standIn();
    const r = await make(newRoot(), 'ticked', ['working-style']);
    expect(r.claudeMd).toBe(`# ticked\n\n${BLOCK}\n\n## Working style\n\n- Verify first.\n`);
  });

  it('reads the block when each project is made, so a changed block reaches the next project', async () => {
    const f = indexFile('index3.md');
    useIndex(f);
    standIn();
    const root = newRoot();
    expect((await make(root, 'first')).claudeMd).toContain('Search them with');
    fs.writeFileSync(f, BLOCK.replace('Search them with', 'Look them up with'));
    const second = await make(root, 'second');
    expect(second.claudeMd).toContain('Look them up with');
    expect(second.claudeMd).not.toContain('Search them with');
  });

  it('the refresh never holds up or fails the project: one that never finishes, one that fails, one that cannot start', async () => {
    useIndex(indexFile('index4.md'));
    const root = newRoot();
    const never = standIn('never');
    expect((await make(root, 'nofinish')).pointerNote).toBeNull();
    expect(never).toHaveLength(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    standIn({ err: new Error('exit 1'), stderr: 'locked' });
    const failed = await make(root, 'failedrefresh');
    expect(fs.existsSync(path.join(failed.dir, 'CLAUDE.md'))).toBe(true);
    await vi.waitFor(() => expect(warn.mock.calls.flat().join('\n')).toMatch(/refresh after the new project failedrefresh: failed \(locked\)/));
    setRefreshRunnerForTests(() => { throw new Error('no such program'); });
    const cannot = await make(root, 'cannotstart');
    expect(fs.existsSync(cannot.dir)).toBe(true);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/refresh after the new project cannotstart: could not start \(no such program\)/);
  });

  it("a missing index file or missing markers: the project is made without the block, and pointerNote says why", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const calls = standIn();
    useIndex(path.join(tmp, 'no-such-index.md'));
    const missing = await make(newRoot(), 'nofile', [], 'N.');
    expect(missing.claudeMd).toBe('# nofile\n\n## Project notes\n\nN.\n');
    expect(missing.pointerNote).toMatch(/not added: its file can't be read \(ENOENT\)/);
    useIndex(indexFile('index5.md', '# The index\n\nNo block here.\n'));
    const nomarkers = await make(newRoot(), 'nomarkers');
    expect(nomarkers.claudeMd).toBe('# nomarkers\n');
    expect(nomarkers.pointerNote).toMatch(/no start and end markers/);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/New project nomarkers: The rules pointer block was not added/);
    expect(calls).toHaveLength(2); // the project is still refreshed into the index
  });

  it("an e2e run's project (testRun) gets the block, but the index is not refreshed for it", async () => {
    useIndex(indexFile('index6.md'));
    const calls = standIn();
    const r = await make(newRoot(), 'testrunapp', [], '', { testRun: true });
    expect(r.claudeMd).toBe(`# testrunapp\n\n${BLOCK}\n`);
    expect(calls).toEqual([]);
  });

  it('a recipe or assignment that carries a block (saved from a project that has one) ends up with the current block, once', async () => {
    useIndex(indexFile('index7.md'));
    standIn();
    const saved = BLOCK.replace('Search them with', 'An older copy: search them with');
    const recipe = `# saved\n\n${saved}\n\n## Its notes\n\nKept.\n`;
    const r = await make(newRoot(), 'fromrecipe', [], '', { claudeMd: (name, chosen, notes) => recipeClaudeMd(recipe, name, chosen, notes) });
    expect(r.claudeMd).toBe(`# fromrecipe\n\n${BLOCK}\n\n## Its notes\n\nKept.\n`);
    expect(r.claudeMd).not.toContain('An older copy');
  });

  it('no index (the clean edition, or a test that gives none): no block, no note, nothing run', async () => {
    const calls = standIn();
    const r = await make(newRoot(), 'plainone', [], 'N.');
    expect(r.claudeMd).toBe('# plainone\n\n## Project notes\n\nN.\n');
    expect(r.pointerNote).toBeNull();
    expect(calls).toEqual([]);
  });
});
