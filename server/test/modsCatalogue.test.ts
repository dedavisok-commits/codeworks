import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Catalogue, anthropicPin, normalisePath, parseAnthropic, parseCommunity, type MarketplaceInfo } from '../src/services/mods/catalogue.js';

// Nothing here reaches the network or runs claude: fetch, runClaude and the marketplaces reader are all pretend.

const made: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwmodscat-'));
  made.push(d);
  return d;
}
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const sha = (c: string) => c.repeat(40).slice(0, 40);
const HOUR = 3600_000;

interface Rec { [k: string]: unknown }
const rec = (over: Rec): Rec => ({
  id: 'x', repo: 'foo/alpha', path: '.', sourceCommit: sha('a'), name: 'alpha', description: 'd', author: 'Ann', homepage: 'https://example.test/',
  kind: 'mod', calls: ['$.clock.now'], validate: { status: 'passed' }, reach: { level: 1, name: 'reads', labels: ['reads mod state'] },
  draws: [], stars: 10, pushedAt: '2026-10-01T00:00:00Z', license: 'MIT', archived: false, ...over,
});

const COMMUNITY: Rec[] = [
  rec({ repo: 'Foo/Alpha', path: '.', name: 'alpha', stars: 50, author: 'Ann Smith', draws: ['Pane'], reach: { level: 0, name: 'draws', labels: [] }, pushedAt: '2026-10-01T00:00:00Z' }),
  rec({ repo: 'foo/bravo', path: './sub/', sourceCommit: sha('b'), name: 'bravo', stars: 200, validate: { status: 'warnings' }, reach: { level: 2, name: 'writes', labels: ['writes'] }, pushedAt: '2026-10-20T00:00:00Z' }),
  rec({ repo: 'foo/charlie', sourceCommit: sha('c'), name: 'charlie', stars: null, reach: undefined, validate: { status: 'failed' }, pushedAt: undefined }),
  rec({ repo: 'foo/delta', sourceCommit: sha('d'), name: 'delta', stars: 200, validate: undefined, reach: { level: 3, name: 'network', labels: ['network'] }, pushedAt: '2026-09-01T00:00:00Z', description: 'Talks to the network' }),
  rec({ repo: 'foo/echo', sourceCommit: sha('e'), name: 'echo', kind: 'builtin', archived: true, reach: { level: null, name: 'unknown', labels: [] }, stars: 5, pushedAt: '2026-10-25T00:00:00Z' }),
  rec({ repo: 'foo/fixture', sourceCommit: sha('f'), name: 'fixture-thing', kind: 'fixture' }),
  rec({ repo: 'foo/dup', sourceCommit: sha('1'), name: 'dup', kind: 'duplicate' }),
  rec({ repo: 'foo/bad', sourceCommit: 'short', name: 'bad-commit' }),
  'not an object' as unknown as Rec,
];
const communityText = (mods: unknown[] = COMMUNITY) => JSON.stringify({ generated: 'x', mods });

const ANTHROPIC = {
  installed: [],
  available: [
    { pluginId: 'alpha@mk', name: 'alpha', description: 'Anthropic text', marketplaceName: 'mk', installCount: 500, source: { source: 'url', url: 'https://github.com/foo/alpha.git', sha: sha('9') } },
    { pluginId: 'zulu@mk', name: 'zulu', description: 'Zulu', marketplaceName: 'mk', installCount: 10, source: { source: 'git-subdir', url: 'https://github.com/zed/zulu.git', path: 'plugins/zulu', ref: 'v1', sha: sha('2') } },
    { pluginId: 'yankee@claude-plugins-official', name: 'yankee', description: 'Yankee', marketplaceName: 'claude-plugins-official', installCount: null, source: './plugins/yankee' },
    { pluginId: 'xray@mk', name: 'xray', description: 'Xray', marketplaceName: 'mk', installCount: 3, source: { source: 'url', url: 'https://gitlab.com/x/y.git', sha: sha('3') } },
    { pluginId: 'whiskey@other', name: 'whiskey', description: 'Whiskey', marketplaceName: 'other', installCount: 1, source: './plugins/w' },
  ],
};
const anthropicText = JSON.stringify(ANTHROPIC);
const MK: MarketplaceInfo = { 'claude-plugins-official': { repo: 'anthropics/claude-plugins-official', head: sha('7') } };

/** Pretend world: counters for the three outside doors and switches to make them fail. */
function world(dir = tmp()) {
  const w = {
    dir, t: 10 * HOUR,
    cText: communityText(), aText: anthropicText,
    cFail: null as null | (() => Response | Promise<Response>), aFail: null as null | (() => Promise<{ code: number; stdout: string }>),
    fetchCalls: 0, claudeCalls: 0, claudeArgs: [] as string[][],
    cat: null as unknown as Catalogue,
  };
  const fetchFn = (async () => {
    w.fetchCalls++;
    if (w.cFail) return w.cFail();
    return new Response(w.cText, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const runClaude = async (args: string[]) => {
    w.claudeCalls++; w.claudeArgs.push(args);
    if (w.aFail) return w.aFail();
    return { code: 0, stdout: w.aText, stderr: '' };
  };
  const make = () => new Catalogue({ dir, fetch: fetchFn, runClaude, now: () => w.t, marketplaces: async () => MK });
  w.cat = make();
  return Object.assign(w, { make });
}

const names = (p: { rows: { name: string }[] }) => p.rows.map((r) => r.name);
const NONE = new Map<string, string>();

describe('parseCommunity', () => {
  it('keeps mods and builtins, skips bad records, counts both', () => {
    const p = parseCommunity(communityText())!;
    expect(p.rows.map((r) => r.name).sort()).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo']);
    expect(p.skipped).toBe(2); // the short commit and the non-object
    expect(p.ignored).toBe(2); // fixture and duplicate
  });

  it('normalises id, path, pin and fields', () => {
    const p = parseCommunity(communityText())!;
    const a = p.rows.find((r) => r.name === 'alpha')!;
    expect(a.id).toBe('gh:foo/alpha:.');
    expect(a.pin).toEqual({ repo: 'Foo/Alpha', commit: sha('a'), path: '.' });
    expect(a).toMatchObject({ community: true, anthropic: null, installable: true, stars: 50, check: 'passed', author: 'Ann Smith' });
    expect(a.reach).toEqual({ level: 0, name: 'draws', labels: [] });
    const b = p.rows.find((r) => r.name === 'bravo')!;
    expect(b.id).toBe('gh:foo/bravo:sub');
    expect(b.pin?.path).toBe('sub');
    expect(p.rows.find((r) => r.name === 'charlie')).toMatchObject({ reach: null, stars: null, updatedAt: null, check: 'failed' });
    expect(p.rows.find((r) => r.name === 'delta')?.check).toBe('unknown');
    expect(p.rows.find((r) => r.name === 'echo')).toMatchObject({ archived: true, installable: true, reach: { level: null } });
  });

  it('cuts descriptions to 400 characters and drops links that are not web addresses', () => {
    const p = parseCommunity(communityText([rec({ description: 'x'.repeat(900), homepage: 'javascript:alert(1)' })]))!;
    expect(p.rows[0].description.length).toBe(400);
    expect(p.rows[0].homepage).toBeNull();
  });

  it('rejects a wrong shape', () => {
    expect(parseCommunity('nope')).toBeNull();
    expect(parseCommunity('[]')).toBeNull();
    expect(parseCommunity('{"mods":"x"}')).toBeNull();
    expect(parseCommunity('{"list":[]}')).toBeNull();
    expect(parseCommunity('{"mods":[]}')).toBeNull();
    expect(parseCommunity(communityText([{ repo: 1 }, rec({ path: '../up' }), rec({ repo: 'a/../b' })]))).toBeNull();
  });

  it('keeps one row when two spellings of a repo meet, the one with more stars', () => {
    const p = parseCommunity(communityText([rec({ repo: 'Foo/Alpha', stars: 1 }), rec({ repo: 'foo/alpha', stars: 9 })]))!;
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0].stars).toBe(9);
  });
});

describe('normalisePath', () => {
  it('cleans the folder', () => {
    expect(normalisePath('')).toBe('.');
    expect(normalisePath('.')).toBe('.');
    expect(normalisePath('./a/b/')).toBe('a/b');
    expect(normalisePath('a//b')).toBe('a/b');
    expect(normalisePath('../a')).toBeNull();
    expect(normalisePath('a/../b')).toBeNull();
    expect(normalisePath('a\\b')).toBeNull();
    expect(normalisePath(5)).toBeNull();
  });
});

describe('Anthropic sources', () => {
  it('url form (strips .git and trailing slashes)', () => {
    const r = anthropicPin({ source: 'url', url: 'https://github.com/O/N.git', sha: sha('A') }, 'mk', {});
    expect(r).toEqual({ pin: { repo: 'O/N', commit: sha('a'), path: '.' } });
    expect(anthropicPin({ source: 'url', url: 'https://github.com/o/n/', sha: sha('a') }, 'mk', {})).toEqual({ pin: { repo: 'o/n', commit: sha('a'), path: '.' } });
  });

  it('git-subdir form', () => {
    expect(anthropicPin({ source: 'git-subdir', url: 'https://github.com/o/n.git', path: './plugins/x/', ref: 'v1', sha: sha('b') }, 'mk', {}))
      .toEqual({ pin: { repo: 'o/n', commit: sha('b'), path: 'plugins/x' } });
  });

  it("string form uses the marketplace's own repo and clone head", () => {
    expect(anthropicPin('./external_plugins/asana', 'claude-plugins-official', MK)).toEqual({ pin: { repo: 'anthropics/claude-plugins-official', commit: sha('7'), path: 'external_plugins/asana' } });
  });

  it("string form without a head says Anthropic's list doesn't say which version", () => {
    for (const mk of [{}, { 'claude-plugins-official': { repo: 'anthropics/claude-plugins-official', head: null } }, { other: { repo: 'o/n', head: 'zz' } }]) {
      const r = anthropicPin('./plugins/x', Object.keys(mk)[0] ?? 'claude-plugins-official', mk as MarketplaceInfo);
      expect(r).toEqual({ whyNot: "Anthropic's list doesn't say which exact version this is" });
    }
  });

  it('refuses a host that is not GitHub, a bad commit and odd folders', () => {
    expect(anthropicPin({ source: 'url', url: 'https://gitlab.com/o/n.git', sha: sha('a') }, 'mk', {})).toEqual({ whyNot: expect.stringContaining("isn't on GitHub") });
    expect(anthropicPin({ source: 'url', url: 'git@github.com:o/n.git', sha: sha('a') }, 'mk', {})).toHaveProperty('whyNot');
    expect(anthropicPin({ source: 'url', url: 'https://github.com/o/n.git' }, 'mk', {})).toEqual({ whyNot: expect.stringContaining('exact version') });
    expect(anthropicPin({ source: 'url', url: 'https://github.com/o/n.git', sha: 'abc' }, 'mk', {})).toHaveProperty('whyNot');
    expect(anthropicPin({ source: 'git-subdir', url: 'https://github.com/o/n.git', path: '../x', sha: sha('a') }, 'mk', {})).toHaveProperty('whyNot');
    expect(anthropicPin({ source: 'npm', package: 'x' }, 'mk', {})).toHaveProperty('whyNot');
    expect(anthropicPin(null, 'mk', {})).toHaveProperty('whyNot');
  });

  it('parseAnthropic reads available[] and tolerates a notice before the JSON', () => {
    expect(parseAnthropic(anthropicText)).toHaveLength(5);
    expect(parseAnthropic(`Checking...\n${anthropicText}\n`)).toHaveLength(5);
    expect(parseAnthropic('{"installed":[]}')).toBeNull();
    expect(parseAnthropic('garbage')).toBeNull();
    expect(parseAnthropic('[]')).toBeNull();
  });
});

describe('Catalogue: first load, merge, saved files', () => {
  it('fetches both, merges, saves the raw bytes and meta, and runs claude with the right arguments', async () => {
    const w = world();
    const { rows, sources } = await w.cat.rows();
    expect(w.fetchCalls).toBe(1);
    expect(w.claudeArgs).toEqual([['plugin', 'list', '--available', '--json']]);
    expect(sources.community).toMatchObject({ ok: true, count: 5, fetchedAt: w.t });
    expect(sources.anthropic).toMatchObject({ ok: true, count: 5, fetchedAt: w.t });
    expect(sources.community.stale).toBeUndefined();
    // 5 community + zulu + yankee + xray + whiskey; alpha is in both
    expect(rows).toHaveLength(9);
    expect(fs.readFileSync(path.join(w.dir, 'community.json'), 'utf8')).toBe(w.cText);
    expect(fs.readFileSync(path.join(w.dir, 'anthropic.json'), 'utf8')).toBe(w.aText);
    expect(JSON.parse(fs.readFileSync(path.join(w.dir, 'community.meta.json'), 'utf8'))).toEqual({ fetchedAt: w.t, bytes: Buffer.byteLength(w.cText) });
    expect(JSON.parse(fs.readFileSync(path.join(w.dir, 'anthropic.meta.json'), 'utf8'))).toEqual({ fetchedAt: w.t, bytes: Buffer.byteLength(w.aText) });
    expect(fs.readdirSync(w.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('makes a missing cache folder 0700', () => {
    const parent = tmp();
    const d = path.join(parent, 'a', 'cache');
    new Catalogue({ dir: d });
    expect(fs.statSync(d).mode & 0o777).toBe(0o700);
  });

  it("merges a row in both: community fields, Anthropic id and installs, and Anthropic's pin", async () => {
    const w = world();
    const a = (await w.cat.row('gh:foo/alpha:.'))!;
    expect(a).toMatchObject({ name: 'alpha', description: 'd', stars: 50, community: true, installs: 500, anthropic: { pluginId: 'alpha@mk', marketplace: 'mk' }, installable: true });
    // Anthropic's sha('9') and its spelling of the repo, never the community's sha('a'): a third-party list must not be
    // able to point a listed plugin at a commit that may exist only in someone's fork.
    expect(a.pin).toEqual({ repo: 'foo/alpha', commit: sha('9'), path: '.' });
    expect(w.cat.defaultBranchOf('gh:foo/alpha:.')).toBeNull();
  });

  it("Anthropic's pin wins for a git-subdir and an official './x' row too; community-only rows keep their commit", async () => {
    const w = world();
    w.cText = communityText([
      ...COMMUNITY,
      rec({ repo: 'zed/zulu', path: 'plugins/zulu', sourceCommit: sha('e'), name: 'zulu-c', defaultBranch: 'main' }),
      rec({ repo: 'anthropics/claude-plugins-official', path: 'plugins/yankee', sourceCommit: sha('e'), name: 'yankee-c' }),
    ]);
    const { rows } = await w.cat.rows();
    expect(rows).toHaveLength(9); // both new community rows merged into Anthropic's
    const z = (await w.cat.row('gh:zed/zulu:plugins/zulu'))!;
    expect(z).toMatchObject({ name: 'zulu-c', community: true, anthropic: { pluginId: 'zulu@mk' }, pin: { repo: 'zed/zulu', commit: sha('2'), path: 'plugins/zulu' } });
    expect(w.cat.defaultBranchOf(z.id)).toBeNull();
    const y = (await w.cat.row('gh:anthropics/claude-plugins-official:plugins/yankee'))!;
    expect(y.pin).toEqual({ repo: 'anthropics/claude-plugins-official', commit: sha('7'), path: 'plugins/yankee' });
    const b = (await w.cat.row('gh:foo/bravo:sub'))!;
    expect(b).toMatchObject({ anthropic: null, pin: { repo: 'foo/bravo', commit: sha('b'), path: 'sub' } });
  });

  it('pinnedByAnthropic: only a pin from Anthropic\'s own directory', async () => {
    const w = world();
    await w.cat.rows();
    expect(w.cat.pinnedByAnthropic('gh:anthropics/claude-plugins-official:plugins/yankee')).toBe(true);
    expect(w.cat.pinnedByAnthropic('gh:foo/alpha:.')).toBe(false); // marketplace 'mk', not Anthropic's own
    expect(w.cat.pinnedByAnthropic('gh:foo/bravo:sub')).toBe(false); // community only
    expect(w.cat.pinnedByAnthropic('plugin:xray@mk')).toBe(false); // no pin at all
    expect(w.cat.pinnedByAnthropic('gh:nobody/nothing:.')).toBe(false);
  });

  it("one folder in two marketplaces: Anthropic's own directory wins over more installs elsewhere", async () => {
    const w = world();
    w.aText = JSON.stringify({ installed: [], available: [
      { pluginId: 'q@mk', name: 'q', marketplaceName: 'mk', installCount: 9999, source: { source: 'url', url: 'https://github.com/foo/alpha', sha: sha('5') } },
      { pluginId: 'q@claude-plugins-official', name: 'q', marketplaceName: 'claude-plugins-official', installCount: 1, source: { source: 'url', url: 'https://github.com/foo/alpha', sha: sha('6') } },
    ] });
    const a = (await w.cat.row('gh:foo/alpha:.'))!;
    expect(a.anthropic).toEqual({ pluginId: 'q@claude-plugins-official', marketplace: 'claude-plugins-official' });
    expect(a.pin?.commit).toBe(sha('6'));
    expect(w.cat.pinnedByAnthropic(a.id)).toBe(true);
  });

  it('defaultBranchOf: the community default branch for community-only rows, kept across a reload from cache', async () => {
    const w = world();
    w.cText = communityText([
      rec({ repo: 'foo/one', name: 'one', defaultBranch: 'trunk' }),
      rec({ repo: 'foo/two', name: 'two' }),
      rec({ repo: 'foo/three', name: 'three', defaultBranch: 'attacker:main' }),
      rec({ repo: 'foo/four', name: 'four', defaultBranch: sha('c') }),
      rec({ repo: 'foo/five', name: 'five', defaultBranch: 'release/v2' }),
    ]);
    await w.cat.rows();
    expect(w.cat.defaultBranchOf('gh:foo/one:.')).toBe('trunk');
    expect(w.cat.defaultBranchOf('gh:foo/two:.')).toBeNull();
    expect(w.cat.defaultBranchOf('gh:foo/three:.')).toBeNull(); // names another repo: never passed on
    expect(w.cat.defaultBranchOf('gh:foo/four:.')).toBeNull(); // a commit, not a branch
    expect(w.cat.defaultBranchOf('gh:foo/five:.')).toBe('release/v2');
    expect(w.cat.defaultBranchOf('gh:nobody/nothing:.')).toBeNull();
    const again = w.make();
    await again.rows();
    expect(w.fetchCalls).toBe(1);
    expect(again.defaultBranchOf('gh:foo/one:.')).toBe('trunk');
  });

  it('parseCommunity keeps the branch of the record it keeps', () => {
    const p = parseCommunity(communityText([rec({ repo: 'Foo/Alpha', stars: 1, defaultBranch: 'a' }), rec({ repo: 'foo/alpha', stars: 9, defaultBranch: 'b' })]))!;
    expect([...p.branches]).toEqual([['gh:foo/alpha:.', 'b']]);
  });

  it('maps Anthropic-only rows: git-subdir, string, non-GitHub, unknown marketplace', async () => {
    const w = world();
    const z = (await w.cat.row('gh:zed/zulu:plugins/zulu'))!;
    expect(z).toMatchObject({ name: 'zulu', community: false, check: 'unknown', reach: null, stars: null, installs: 10, installable: true, pin: { repo: 'zed/zulu', commit: sha('2'), path: 'plugins/zulu' } });
    const y = (await w.cat.row('gh:anthropics/claude-plugins-official:plugins/yankee'))!;
    expect(y).toMatchObject({ installable: true, installs: null, pin: { repo: 'anthropics/claude-plugins-official', commit: sha('7'), path: 'plugins/yankee' } });
    const x = (await w.cat.row('plugin:xray@mk'))!;
    expect(x).toMatchObject({ installable: false, pin: null });
    expect(x.whyNot).toContain("isn't on GitHub");
    const wh = (await w.cat.row('plugin:whiskey@other'))!;
    expect(wh).toMatchObject({ installable: false, whyNot: "Anthropic's list doesn't say which exact version this is" });
    expect(await w.cat.row('gh:nobody/nothing:.')).toBeNull();
  });
});

describe('Catalogue: cache and refresh', () => {
  it('a new instance reads the saved files and does not fetch within the max age', async () => {
    const w = world();
    await w.cat.rows();
    const c2 = w.make();
    w.t += 30 * 60_000;
    const { rows } = await c2.rows();
    expect(rows).toHaveLength(9);
    expect(w.fetchCalls).toBe(1);
    expect(w.claudeCalls).toBe(1);
    // within the age again on the same instance
    await c2.rows();
    expect(w.fetchCalls).toBe(1);
  });

  it('refreshes Anthropic after 1 h and the community list after 6 h, in the background', async () => {
    const w = world();
    await w.cat.rows();
    w.t += 1 * HOUR + 1;
    w.aText = JSON.stringify({ available: [{ pluginId: 'new@mk', name: 'new', description: '', marketplaceName: 'mk', installCount: 1, source: { source: 'url', url: 'https://github.com/n/new', sha: sha('5') } }] });
    const first = await w.cat.rows();
    // served from the copy it had; the refresh runs behind
    expect(first.rows).toHaveLength(9);
    await w.cat.whenIdle();
    expect(w.claudeCalls).toBe(2);
    expect(w.fetchCalls).toBe(1);
    const second = await w.cat.rows();
    expect(second.rows.map((r) => r.name)).toContain('new');
    expect(second.rows.map((r) => r.name)).not.toContain('zulu');
    expect(second.sources.anthropic.fetchedAt).toBe(w.t);

    w.t += 6 * HOUR + 1;
    w.cText = communityText([rec({ repo: 'q/q', name: 'qq', sourceCommit: sha('4') })]);
    await w.cat.rows();
    await w.cat.whenIdle();
    expect(w.fetchCalls).toBe(2);
    const third = await w.cat.rows();
    expect(third.rows.map((r) => r.name)).toContain('qq');
    expect(third.sources.community.count).toBe(1);
  });

  it('never runs two refreshes of one source at once', async () => {
    const w = world();
    const [a, b] = await Promise.all([w.cat.rows(), w.cat.rows()]);
    expect(a.rows).toHaveLength(9);
    expect(b.rows).toHaveLength(9);
    expect(w.fetchCalls).toBe(1);
    expect(w.claudeCalls).toBe(1);
    const [c, d] = await Promise.all([w.cat.rows(true), w.cat.rows(true)]);
    expect(c.rows.length).toBe(d.rows.length);
    expect(w.fetchCalls).toBe(2);
    expect(w.claudeCalls).toBe(2);
  });

  it('force refreshes now and waits for it', async () => {
    const w = world();
    await w.cat.rows();
    w.cText = communityText([rec({ repo: 'only/one', name: 'only', sourceCommit: sha('6') })]);
    const r = await w.cat.rows(true);
    expect(w.fetchCalls).toBe(2);
    expect(r.rows.map((x) => x.name)).toContain('only');
    expect(r.rows.map((x) => x.name)).not.toContain('bravo');
  });

  it('a failed refresh keeps the last good copy, marked stale with the reason', async () => {
    const w = world();
    await w.cat.rows();
    w.cFail = async () => { throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' }); };
    w.aFail = async () => ({ code: 2, stdout: '' });
    const r = await w.cat.rows(true);
    expect(r.rows).toHaveLength(9);
    expect(r.sources.community).toMatchObject({ ok: true, stale: true, count: 5, fetchedAt: 10 * HOUR });
    expect(r.sources.community.why).toBe("The community list at mods.aidojo.si couldn't be read (timed out after 60 s); showing the older copy");
    expect(r.sources.anthropic).toMatchObject({ ok: true, stale: true });
    expect(r.sources.anthropic.why).toContain('exited with code 2');
    // the saved files are untouched
    expect(fs.readFileSync(path.join(w.dir, 'community.json'), 'utf8')).toBe(w.cText);
  });

  it('with no copy at all: ok false and a plain reason; the other source still shows', async () => {
    const w = world();
    w.cFail = async () => new Response('nope', { status: 503 });
    const r = await w.cat.rows();
    expect(r.sources.community).toMatchObject({ ok: false, count: 0, fetchedAt: null });
    expect(r.sources.community.why).toBe("The community list at mods.aidojo.si couldn't be read (the server answered 503)");
    expect(r.sources.anthropic.ok).toBe(true);
    expect(r.rows).toHaveLength(5); // Anthropic's rows only
    expect(r.rows.every((x) => !x.community)).toBe(true);
  });

  it('a community file with the wrong shape is refused and the old copy kept', async () => {
    const w = world();
    w.cText = '{"hello":"world"}';
    const none = await w.cat.rows();
    expect(none.sources.community).toMatchObject({ ok: false });
    expect(none.sources.community.why).toBe("The community list changed shape, so it can't be read; showing Anthropic's list only");
    expect(fs.existsSync(path.join(w.dir, 'community.json'))).toBe(false);

    const w2 = world();
    await w2.cat.rows();
    w2.cText = '{"hello":"world"}';
    const kept = await w2.cat.rows(true);
    expect(kept.sources.community).toMatchObject({ ok: true, stale: true, count: 5 });
    expect(kept.sources.community.why).toContain('changed shape');
    expect(fs.readFileSync(path.join(w2.dir, 'community.json'), 'utf8')).toContain('"bravo"');
  });

  it('an Anthropic reply of the wrong shape, or a claude that cannot run, is a plain failure', async () => {
    const w = world();
    w.aText = '{"nothing":1}';
    expect((await w.cat.rows()).sources.anthropic.why).toBe("Anthropic's list changed shape, so it can't be read");
    const w2 = world();
    w2.aFail = async () => { throw Object.assign(new Error('timed out'), { timedOut: true }); };
    expect((await w2.cat.rows()).sources.anthropic.why).toBe("Anthropic's list couldn't be read (timed out after 90 s)");
    const w3 = world();
    w3.aFail = async () => { throw new Error('spawn claude ENOENT'); };
    expect((await w3.cat.rows()).sources.anthropic.why).toContain('ENOENT');
  });

  it('refuses a community reply that says it is over 64 MB', async () => {
    const w = world();
    w.cFail = async () => new Response('x', { status: 200, headers: { 'content-length': String(65 * 1024 * 1024) } });
    const r = await w.cat.rows();
    expect(r.sources.community.why).toContain('bigger than 64 MB');
  });

  it('after a failure waits a minute before trying again by itself, but force tries at once', async () => {
    const w = world();
    w.cFail = async () => new Response('', { status: 500 });
    await w.cat.rows();
    expect(w.fetchCalls).toBe(1);
    await w.cat.rows();
    expect(w.fetchCalls).toBe(1);
    w.t += 61_000;
    w.cFail = null;
    const r = await w.cat.rows();
    expect(w.fetchCalls).toBe(2);
    expect(r.sources.community).toMatchObject({ ok: true, count: 5 });
    expect(r.sources.community.why).toBeUndefined();
    w.cFail = async () => new Response('', { status: 500 });
    await w.cat.rows(true);
    expect(w.fetchCalls).toBe(3);
  });

  it('ignores a damaged cache file and fetches again', async () => {
    const w = world();
    fs.writeFileSync(path.join(w.dir, 'community.json'), '{{{');
    fs.writeFileSync(path.join(w.dir, 'community.meta.json'), JSON.stringify({ fetchedAt: w.t, bytes: 3 }));
    const r = await w.cat.rows();
    expect(w.fetchCalls).toBe(1);
    expect(r.sources.community.ok).toBe(true);
  });

  it('uses the file time when the meta file is missing', async () => {
    const w = world();
    await w.cat.rows();
    fs.rmSync(path.join(w.dir, 'community.meta.json'));
    const c2 = w.make();
    w.t = Date.now(); // the file was just written, so it is fresh
    const r = await c2.rows();
    expect(w.fetchCalls).toBe(1);
    expect(r.sources.community.ok).toBe(true);
  });
});

describe('Catalogue.page: filters, sorts, paging', () => {
  it('sorts by name (asc default), and desc', async () => {
    const w = world();
    const asc = await w.cat.page({}, NONE);
    expect(names(asc)).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo', 'whiskey', 'xray', 'yankee', 'zulu']);
    expect(asc.total).toBe(9);
    expect(names(await w.cat.page({ sort: 'name', dir: 'desc' }, NONE))).toEqual([...names(asc)].reverse());
  });

  it('sorts by stars: desc default, empty values last in both directions, ties by name', async () => {
    const w = world();
    const desc = names(await w.cat.page({ sort: 'stars' }, NONE));
    expect(desc.slice(0, 4)).toEqual(['bravo', 'delta', 'alpha', 'echo']);
    expect(desc.slice(4)).toEqual(['charlie', 'whiskey', 'xray', 'yankee', 'zulu']);
    const asc = names(await w.cat.page({ sort: 'stars', dir: 'asc' }, NONE));
    expect(asc.slice(0, 4)).toEqual(['echo', 'alpha', 'bravo', 'delta']);
    expect(asc.slice(4)).toEqual(['charlie', 'whiskey', 'xray', 'yankee', 'zulu']);
  });

  it('sorts by installs', async () => {
    const w = world();
    const desc = names(await w.cat.page({ sort: 'installs' }, NONE));
    expect(desc.slice(0, 4)).toEqual(['alpha', 'zulu', 'xray', 'whiskey']);
    expect(desc.slice(4)).toEqual(['bravo', 'charlie', 'delta', 'echo', 'yankee'].sort());
    expect(names(await w.cat.page({ sort: 'installs', dir: 'asc' }, NONE)).slice(0, 4)).toEqual(['whiskey', 'xray', 'zulu', 'alpha']);
  });

  it('sorts by updated (newest first by default), rows with no date last', async () => {
    const w = world();
    const desc = names(await w.cat.page({ sort: 'updated' }, NONE));
    expect(desc.slice(0, 4)).toEqual(['echo', 'bravo', 'alpha', 'delta']);
    expect(desc.slice(4)).toEqual(['charlie', 'whiskey', 'xray', 'yankee', 'zulu']);
    expect(names(await w.cat.page({ sort: 'updated', dir: 'asc' }, NONE)).slice(0, 4)).toEqual(['delta', 'alpha', 'bravo', 'echo']);
  });

  it('sorts by reach level, unknown last', async () => {
    const w = world();
    const desc = names(await w.cat.page({ sort: 'reach' }, NONE));
    expect(desc.slice(0, 3)).toEqual(['delta', 'bravo', 'alpha']);
    expect(desc.slice(3)).toEqual(['charlie', 'echo', 'whiskey', 'xray', 'yankee', 'zulu']);
    const asc = names(await w.cat.page({ sort: 'reach', dir: 'asc' }, NONE));
    expect(asc.slice(0, 3)).toEqual(['alpha', 'bravo', 'delta']);
    expect(asc.slice(3)).toEqual(['charlie', 'echo', 'whiskey', 'xray', 'yankee', 'zulu']);
  });

  it('sorts by check: passed, warnings, unknown, failed', async () => {
    const w = world();
    const asc = names(await w.cat.page({ sort: 'check', dir: 'asc' }, NONE));
    // alpha passed, echo passed; bravo warnings; delta + Anthropic-only unknown; charlie failed
    expect(asc).toEqual(['alpha', 'echo', 'bravo', 'delta', 'whiskey', 'xray', 'yankee', 'zulu', 'charlie']);
    expect(names(await w.cat.page({ sort: 'check', dir: 'desc' }, NONE))[0]).toBe('charlie');
  });

  it('filters by text over name, description, author and repo, case-insensitively', async () => {
    const w = world();
    expect(names(await w.cat.page({ text: 'BRAV' }, NONE))).toEqual(['bravo']);
    expect(names(await w.cat.page({ text: 'the network' }, NONE))).toEqual(['delta']);
    expect(names(await w.cat.page({ text: 'ann smith' }, NONE))).toEqual(['alpha']);
    expect(names(await w.cat.page({ text: 'zed/zul' }, NONE))).toEqual(['zulu']);
    expect(names(await w.cat.page({ text: '  ' }, NONE))).toHaveLength(9);
    expect((await w.cat.page({ text: 'no such thing' }, NONE)).total).toBe(0);
  });

  it('filters by reach level and unknown', async () => {
    const w = world();
    expect(names(await w.cat.page({ reach: ['0'] }, NONE))).toEqual(['alpha']);
    expect(names(await w.cat.page({ reach: ['2', '3'] }, NONE))).toEqual(['bravo', 'delta']);
    expect(names(await w.cat.page({ reach: ['unknown'] }, NONE))).toEqual(['charlie', 'echo', 'whiskey', 'xray', 'yankee', 'zulu']);
    expect(names(await w.cat.page({ reach: [] }, NONE))).toHaveLength(9);
  });

  it('filters by check state', async () => {
    const w = world();
    expect(names(await w.cat.page({ check: ['failed'] }, NONE))).toEqual(['charlie']);
    expect(names(await w.cat.page({ check: ['passed', 'warnings'] }, NONE))).toEqual(['alpha', 'bravo', 'echo']);
    expect(names(await w.cat.page({ check: ['unknown'] }, NONE))).toEqual(['delta', 'whiskey', 'xray', 'yankee', 'zulu']);
  });

  it('filters by source', async () => {
    const w = world();
    expect(names(await w.cat.page({ source: 'community' }, NONE))).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo']);
    expect(names(await w.cat.page({ source: 'anthropic' }, NONE))).toEqual(['alpha', 'whiskey', 'xray', 'yankee', 'zulu']);
    expect(names(await w.cat.page({ source: 'all' }, NONE))).toHaveLength(9);
  });

  it('filters side panes only', async () => {
    const w = world();
    expect(names(await w.cat.page({ pane: true }, NONE))).toEqual(['alpha']);
  });

  it('installed only, and installedKey on every returned row', async () => {
    const w = world();
    const inst = new Map([['gh:foo/bravo:sub', 'bravo-bbbbbbbbbbbb-12345678'], ['gh:zed/zulu:plugins/zulu', 'zulu-222222222222-87654321']]);
    const all = await w.cat.page({}, inst);
    expect(Object.fromEntries(all.rows.map((r) => [r.name, r.installedKey]))).toMatchObject({ bravo: 'bravo-bbbbbbbbbbbb-12345678', zulu: 'zulu-222222222222-87654321', alpha: null });
    const only = await w.cat.page({ installed: true }, inst);
    expect(names(only)).toEqual(['bravo', 'zulu']);
    expect(only.total).toBe(2);
    expect((await w.cat.page({ installed: true }, NONE)).total).toBe(0);
  });

  it('combines filters', async () => {
    const w = world();
    expect(names(await w.cat.page({ source: 'community', check: ['passed', 'unknown'], reach: ['0', '3'], sort: 'stars' }, NONE))).toEqual(['delta', 'alpha']);
  });

  it('pages: offset, limit, default 100, max 200, total counts all matches', async () => {
    const mods = Array.from({ length: 250 }, (_, i) => rec({ repo: `bulk/r${String(i).padStart(3, '0')}`, name: `n${String(i).padStart(3, '0')}`, sourceCommit: sha('a'), stars: i }));
    const w = world();
    w.cText = communityText(mods);
    w.aText = JSON.stringify({ available: [] });
    const first = await w.cat.page({}, NONE);
    expect(first.total).toBe(250);
    expect(first.rows).toHaveLength(100);
    expect(first.offset).toBe(0);
    expect(first.rows[0].name).toBe('n000');
    const second = await w.cat.page({ offset: 100, limit: 50 }, NONE);
    expect(names(second)[0]).toBe('n100');
    expect(second.rows).toHaveLength(50);
    expect((await w.cat.page({ limit: 5000 }, NONE)).rows).toHaveLength(200);
    expect((await w.cat.page({ offset: 240 }, NONE)).rows).toHaveLength(10);
    expect((await w.cat.page({ offset: 900 }, NONE)).rows).toEqual([]);
    expect((await w.cat.page({ offset: -5, limit: 0 }, NONE)).offset).toBe(0);
  });

  it('carries the sources state with the page', async () => {
    const w = world();
    const p = await w.cat.page({ limit: 1 }, NONE);
    expect(p.sources.community.ok).toBe(true);
    expect(p.sources.anthropic.count).toBe(5);
  });
});

describe('Catalogue.skippedCommunity', () => {
  it('counts the malformed records of the last read', async () => {
    const w = world();
    await w.cat.rows();
    expect(w.cat.skippedCommunity).toBe(2);
  });
});
