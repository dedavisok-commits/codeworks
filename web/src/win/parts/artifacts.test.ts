import { describe, it, expect, beforeEach, vi } from 'vitest';

// The Artifacts window's data side: the address check, the cleaners, search, sort and the kept state.
// Run:  cd web && NODE_ENV=test npx vitest run src/win/parts/artifacts.test.ts
const calls: Array<{ path: string; body?: unknown }> = [];
const srv = vi.hoisted(() => ({ answer: {} as unknown, fail: false }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o?: { body?: unknown }) => {
      calls.push({ path: p, body: o?.body });
      if (srv.fail) throw new Error('nope');
      return srv.answer;
    }),
  };
});

const A = await import('./artifacts');

const sum = (id: string, over: Partial<import('./artifacts').ArtifactSummary> = {}): import('./artifacts').ArtifactSummary => ({
  id, url: `https://claude.ai/artifact/${id}`, title: `Title ${id}`, description: '', versions: 1, updatedAt: 1000, createdAt: 1000, isNew: false,
  latest: { n: 1, at: 1000, sessionName: 'Builder', version: '', linkOnly: false, source: 'publish' }, ...over,
});

beforeEach(() => { calls.length = 0; srv.answer = {}; srv.fail = false; try { sessionStorage.clear(); } catch { /* none */ } });

describe('isClaudeArtifactUrl: the server\'s rule, and nothing else is ever opened', () => {
  it.each([
    'https://claude.ai/artifact/abc123',
    'https://claude.ai/artifact/abc123/',
    'https://claude.ai/code/artifact/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab',
    'https://claude.ai/artifact/' + 'a'.repeat(64),
  ])('accepts %s', (u) => expect(A.isClaudeArtifactUrl(u)).toBe(true));
  it.each([
    'http://claude.ai/artifact/abc123', 'https://claude.ai.evil.com/artifact/abc123', 'https://evil.com/https://claude.ai/artifact/abc123',
    'https://claude.ai/artifact/abc12', 'https://claude.ai/artifact/' + 'a'.repeat(65), 'https://claude.ai/artifact/abc123?x=1', 'https://claude.ai/artifact/abc123#top',
    'https://claude.ai/artifact/abc/123', 'javascript:alert(1)', 'https://claude.ai/chat/abc123', 'https://user@claude.ai/artifact/abc123', ' https://claude.ai/artifact/abc123',
    '', 'https://claude.ai/artifact/abc123\n', 'data:text/html,hi',
  ])('refuses %j', (u) => expect(A.isClaudeArtifactUrl(u)).toBe(false));
  it('refuses a value that is not a string', () => { expect(A.isClaudeArtifactUrl(undefined)).toBe(false); expect(A.isClaudeArtifactUrl(5)).toBe(false); expect(A.isClaudeArtifactUrl(null)).toBe(false); });
});

describe('cleaners: whatever the server sends, the window gets sane shapes', () => {
  it('cleanList keeps well-formed rows and drops the rest', () => {
    const l = A.cleanList({ artifacts: [sum('a1'), { nope: 1 }, null, 'x', { id: 'a2', versions: 0 }], backfill: { state: 'running', found: 3 } });
    expect(l.artifacts.map((a) => a.id)).toEqual(['a1', 'a2']);
    expect(l.artifacts[1].versions).toBe(1);
    expect(l.artifacts[1].title).toBe('a2');
    expect(l.backfill).toEqual({ state: 'running', found: 3 });
    expect(A.cleanList(null)).toEqual({ artifacts: [], backfill: { state: 'never', found: 0 } });
    expect(A.cleanList({ artifacts: 'x', backfill: { state: 'weird' } }).backfill.state).toBe('never');
  });
  it('cleanRecord sorts versions newest first, marks a version with no page link-only, and accepts a numeric version label', () => {
    const r = A.cleanRecord({ id: 'r1', title: 'T', versions: [
      { n: 1, at: 10, page: { kind: 'html', from: 1, bytes: 5 }, files: [{}, {}] },
      { n: 3, at: 30, page: null, linkOnly: true, source: 'transcript', version: 7 },
      { n: 2, at: 20, page: { kind: 'md', bytes: 2 } },
      { n: 0 }, 'junk',
    ] });
    expect(r?.versions.map((v) => v.n)).toEqual([3, 2, 1]);
    expect(r?.versions[0]).toMatchObject({ linkOnly: true, page: null, source: 'transcript', version: '7' });
    expect(r?.versions[1]).toMatchObject({ linkOnly: false, page: { kind: 'md' } });
    expect(r?.versions[2].fileCount).toBe(2);
    expect(A.cleanRecord({ title: 'no id' })).toBeNull();
  });
  it('cleanPage: an unknown kind is "none" with no html', () => {
    expect(A.cleanPage({ kind: 'html', html: '<p>hi</p>', missing: ['a.png', 3], bytes: 9 })).toEqual({ kind: 'html', html: '<p>hi</p>', missing: ['a.png'], bytes: 9 });
    expect(A.cleanPage({ kind: 'exe', html: 'x' })).toEqual({ kind: 'none', html: '', missing: [], bytes: 0 });
  });
});

describe('fetchers', () => {
  it('ask the window routes with the project and id encoded, and post seen with both', async () => {
    srv.answer = { artifacts: [], backfill: { state: 'done', found: 0 } };
    await A.fetchArtifacts('/srv/www/my app');
    await A.fetchArtifact('/srv/www/my app', 'a&b');
    await A.fetchArtifactPage('/srv/www/my app', 'a1', 4);
    await A.postSeen('/srv/www/my app', 'a1');
    expect(calls.map((c) => c.path)).toEqual([
      '/api/artifacts?project=%2Fsrv%2Fwww%2Fmy%20app',
      '/api/artifacts/item?project=%2Fsrv%2Fwww%2Fmy%20app&id=a%26b',
      '/api/artifacts/page?project=%2Fsrv%2Fwww%2Fmy%20app&id=a1&n=4',
      '/api/artifacts/seen',
    ]);
    expect(calls[3].body).toEqual({ project: '/srv/www/my app', id: 'a1' });
  });
  it('a failed seen post is swallowed; a failed list propagates', async () => {
    srv.fail = true;
    await expect(A.postSeen('/p', 'a1')).resolves.toBeUndefined();
    await expect(A.fetchArtifacts('/p')).rejects.toThrow('nope');
  });
});

describe('search', () => {
  const list = [
    sum('a1', { title: 'Sales report', latest: { n: 1, at: 1, sessionName: 'Shop builder', version: 'draft', linkOnly: false, source: 'publish' } }),
    sum('a2', { title: 'Roadmap', url: 'https://claude.ai/artifact/zzz999' }),
    sum('a3', { title: 'Notes', description: 'meeting minutes' }),
  ];
  it('finds by title, session, link, version label and description, any case', () => {
    expect(A.filterArtifacts(list, 'SALES').map((a) => a.id)).toEqual(['a1']);
    expect(A.filterArtifacts(list, 'shop').map((a) => a.id)).toEqual(['a1']);
    expect(A.filterArtifacts(list, 'zzz999').map((a) => a.id)).toEqual(['a2']);
    expect(A.filterArtifacts(list, 'draft').map((a) => a.id)).toEqual(['a1']);
    expect(A.filterArtifacts(list, 'minutes').map((a) => a.id)).toEqual(['a3']);
  });
  it('every word must match; empty keeps everything; nothing found gives an empty list', () => {
    expect(A.filterArtifacts(list, 'sales shop')).toHaveLength(1);
    expect(A.filterArtifacts(list, 'sales roadmap')).toHaveLength(0);
    expect(A.filterArtifacts(list, '   ')).toBe(list);
    expect(A.filterArtifacts(list, 'qqq')).toEqual([]);
  });
});

describe('sort', () => {
  const list = [
    sum('a', { title: 'banana', updatedAt: 200, versions: 2 }),
    sum('b', { title: 'Apple', updatedAt: 300, versions: 1 }),
    sum('c', { title: 'cherry', updatedAt: 100, versions: 5 }),
    sum('d', { title: 'Date', updatedAt: 200, versions: 5 }),
  ];
  const ids = (m: import('./artifacts').SortMode) => A.sortArtifacts(list, m).map((a) => a.id);
  it('newest first, oldest first, title A-Z (case ignored), most versions (ties: newest)', () => {
    expect(ids('newest')).toEqual(['b', 'a', 'd', 'c']);
    expect(ids('oldest')).toEqual(['c', 'a', 'd', 'b']);
    expect(ids('title')).toEqual(['b', 'a', 'c', 'd']);
    expect(ids('versions')).toEqual(['d', 'c', 'a', 'b']);
  });
  it('does not change the list it was given', () => { const before = list.map((a) => a.id); A.sortArtifacts(list, 'title'); expect(list.map((a) => a.id)).toEqual(before); });
  it('the labels are the contract\'s', () => { expect(A.SORT_MODES.map((m) => A.SORT_LABELS[m])).toEqual(['Newest first', 'Oldest first', 'Title A–Z', 'Most versions']); });
});

describe('kept state', () => {
  it('round-trips under the window id and starts fresh for another window', () => {
    const k = { id: 'a1', n: 3, q: 'sales', sort: 'title' as const, earlier: true, split: 44.5 };
    A.saveKept('w1', k);
    expect(A.loadKept('w1')).toEqual(k);
    expect(A.loadKept('w2')).toEqual(A.DEFAULT_KEPT);
    expect(sessionStorage.getItem('cw-artifacts:w1')).toContain('sales');
  });
  it('bad or hostile stored values fall back one by one', () => {
    sessionStorage.setItem(A.keptKey('w1'), JSON.stringify({ id: 5, n: -2, q: 'x'.repeat(500), sort: 'sideways', earlier: 'yes', split: 99 }));
    const k = A.loadKept('w1');
    expect(k).toMatchObject({ id: '', n: null, sort: 'newest', earlier: false, split: A.DEFAULT_KEPT.split });
    expect(k.q).toHaveLength(200);
    sessionStorage.setItem(A.keptKey('w1'), '{not json');
    expect(A.loadKept('w1')).toEqual(A.DEFAULT_KEPT);
  });
  it('blocked storage never throws', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(A.loadKept('w1')).toEqual(A.DEFAULT_KEPT);
    expect(() => A.saveKept('w1', A.DEFAULT_KEPT)).not.toThrow();
    get.mockRestore(); set.mockRestore();
  });
});

describe('link-only and not-kept wording', () => {
  it('says why a version kept only its link', () => {
    expect(A.linkOnlyText({ source: 'transcript', skipped: [] })).toContain('published before CodeWorks kept copies');
    expect(A.linkOnlyText({ source: 'publish', skipped: [{ path: '*', why: 'project artifact space full' }] })).toContain('space for saved copies is full');
    expect(A.linkOnlyText({ source: 'publish', skipped: [{ path: 'a.html', why: 'over 4 MiB' }] })).toContain("couldn't be kept");
    expect(A.linkOnlyText({ source: 'publish', skipped: [] })).toContain('ready-made types');
  });
  it('names the first three files not kept, then how many more', () => {
    expect(A.skippedText([])).toBe('');
    expect(A.skippedText([{ path: '*', why: 'x' }])).toBe('');
    const five = ['a', 'b', 'c', 'd', 'e'].map((p) => ({ path: p, why: 'over 4 MiB' }));
    expect(A.skippedText(five)).toBe('Not kept with this version: a (over 4 MiB), b (over 4 MiB), c (over 4 MiB), and 2 more.');
  });
});
