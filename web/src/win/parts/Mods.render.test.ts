import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act, within, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { CataloguePage, CheckDetail, Job, ListedRow, MineState, LanguageState, ModSummary, ShelfState, ProjectState, SessionMods, Verdict } from './mods';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Mods.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
// Fluent hides the rest of the page from screen readers while a dialog is open; under jsdom that can outlast the dialog.
configure({ defaultHidden: true });

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});

const { ApiError } = await import('../../lib/api');
const { default: ModsView } = await import('./Mods');
const mods = await import('./mods');

const PROJECT = '/srv/www/test';
const SESSION = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const TAB_KEY = 'cw-mods-tab:S1';

const reach = (uses = false): Verdict['reaches']['files'] => ({ uses, what: uses ? 'reads the project files' : '', why: uses ? 'to draw the pane' : '' });
const verdict = (over: Partial<Verdict> = {}): Verdict => ({
  summary: 'Draws a small clock above the prompt.', recommendation: 'ok',
  reaches: { files: reach(true), programs: reach(), network: reach(), environment: reach() },
  dataGoesTo: 'Nowhere off this computer', secrets: { touches: false, what: '' }, offLimits: { touches: false, what: '' },
  changesClaude: 'It does not change what Claude sees or does.', concerns: [], filesRead: 4, needsColumns: null, ...over,
});
const row = (name: string, over: Partial<ListedRow> = {}): ListedRow => ({
  id: `gh:o/${name}:.`, name, description: `${name} does a useful thing`, author: 'someone', homepage: null, pin: { repo: `o/${name}`, commit: 'a'.repeat(40), path: '.' },
  stars: 1234, installs: null, updatedAt: new Date(Date.now() - 3 * 86400_000).toISOString(), reach: { level: 1, name: 'Reads', labels: ['reads files'] }, check: 'passed', draws: [],
  calls: [], community: true, anthropic: null, license: null, archived: false, installable: true, installedKey: null, ...over,
});
const sourcesOk = { community: { ok: true, count: 3, fetchedAt: 1 }, anthropic: { ok: true, count: 1, fetchedAt: 1 } };
const page = (rows: ListedRow[], over: Partial<CataloguePage> = {}): CataloguePage => ({ total: rows.length, offset: 0, rows, sources: sourcesOk, ...over });
const job = (over: Partial<Job> = {}): Job => ({
  id: 'j1', kind: 'install', rowId: 'gh:o/clock:.', name: 'clock', project: PROJECT, pin: { repo: 'o/clock', commit: 'b'.repeat(40), path: '.' }, stage: 'reviewing', startedAt: 1, stageAt: 1, ...over,
});
const summary = (name: string, over: Partial<ModSummary> = {}): ModSummary => ({
  key: `${name}-111111111111-22222222`, rowId: `gh:o/${name}:.`, name, description: '', pin: { repo: `o/${name}`, commit: 'c'.repeat(40), path: '.' }, status: 'approved', frozenAt: 1,
  recommendation: 'ok', summary: `${name} shows a clock.`, turnOn: { allowed: true }, draws: [], needsColumns: null, onIn: [], ...over,
});
const sess = (name: string, tmux: string, loaded: string[] = []): SessionMods => ({ tmux, sessionId: `id-${tmux}`, name, loaded });
const projectState = (over: Partial<ProjectState> = {}): ProjectState => ({ project: PROJECT, on: [], available: [], sessions: [], history: [], jobs: [], ...over });

let find: (q: URLSearchParams) => CataloguePage;
let disk: ProjectState;
let mine: MineState;
let shelf: ShelfState;
let langs: LanguageState;
let evalSt: import('./mods').EvalStatus;
let detail: CheckDetail;
let onPost: (path: string, body: Record<string, unknown>) => unknown;

const wrap = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(ModsView, { session: SESSION, project: PROJECT }));
const view = () => render(wrap());
const posts = () => calls.filter((c) => c.body !== undefined);
const postTo = (suffix: string) => posts().filter((c) => c.path === `/api/mods/${suffix}`);
const gets = (prefix: string) => calls.filter((c) => c.body === undefined && c.path.startsWith(prefix));
const lastCatalogue = () => new URLSearchParams(gets('/api/mods/catalogue').at(-1)!.path.split('?')[1] ?? '');
const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole('button', { name }) as HTMLButtonElement;
const tab = (name: string) => screen.getByRole('tab', { name });
const rowsShown = () => screen.queryAllByTestId('mods-row').map((r) => within(r).getByTestId('mods-row-name').textContent);
const card = () => screen.getByTestId('mods-job');
const FLOCK = row('flock'), CLOCK = row('clock', { installs: 50 }), PANE = row('flightdeck', { draws: ['Pane'], archived: true, installedKey: 'flightdeck-1' });

beforeEach(() => {
  calls.length = 0;
  sessionStorage.clear();
  find = () => page([FLOCK, CLOCK, PANE]);
  disk = projectState();
  mine = { mods: [], jobs: [] };
  evalSt = { running: null, last: null };
  langs = { project: PROJECT, truncated: false, toolsDir: '/x', languages: [] };
  shelf = { checkedOn: '2026-11-09', entries: [
    { id: 'code-review', rowId: 'shelf:code-review', stack: 'Any code', name: 'code-review', why: 'Reviews a pull request.', pin: { repo: 'o/r', commit: 'd'.repeat(40), path: 'plugins/code-review' }, checkedOn: '2026-11-09', kind: 'general', license: 'Apache-2.0', licenseChecked: '2026-11-09', note: '', installedKey: null, installing: false },
    { id: 'finance', rowId: 'shelf:finance', stack: 'Role packs: workflows for a job', name: 'finance', why: 'Journal entries, reconciliation, financial statements, variance analysis and month-end close.', pin: { repo: 'anthropics/knowledge-work-plugins', commit: 'e605d8ddbfb688da57dfaaceebd93f12a64ef1d3', path: 'finance' }, checkedOn: '2026-11-09', kind: 'role', license: 'Apache-2.0', licenseChecked: '2026-11-09', note: 'When it is on, each session connects to the services it names (chat, files, data and so on, depending on the pack), with your own accounts. Some connector addresses in it are empty and need filling in. What it writes is a draft for a qualified person to check, and it can be wrong.', installedKey: 'k1', installing: false },
  ] };
  detail = {
    record: { ...summary('clock'), rootRel: '', source: 'community', fingerprint: 'f', files: 2, bytes: 10, verdict: verdict(), draws: [], needsColumns: null } as unknown as CheckDetail['record'],
    scan: { files: [{ path: 'index.ts', bytes: 9, text: true }], textBytes: 9, hits: { files: [{ file: 'index.ts', line: 12, text: 'readFile(x)' }], programs: [], network: [{ file: 'net.ts', line: 3, text: 'fetch(u)' }], environment: [], secrets: [], offLimits: [], obscure: [] } },
    validate: { ok: true, errors: [], warnings: ['a warning'], notes: ['uses $.fs.read'] }, raw: 'RAW TEXT OF THE CHECK',
  };
  onPost = () => ({});
  handler = (p, o) => {
    if (o.body !== undefined) return onPost(p, o.body as Record<string, unknown>);
    if (p.startsWith('/api/mods/catalogue')) return find(new URLSearchParams(p.split('?')[1] ?? ''));
    if (p.startsWith('/api/mods/project')) return structuredClone(disk);
    if (p.startsWith('/api/mods/eval')) return structuredClone(evalSt);
    if (p.startsWith('/api/mods/languages')) return structuredClone(langs);
    if (p === '/api/mods/shelf') return structuredClone(shelf);
    if (p === '/api/mods/mine') return structuredClone(mine);
    if (p.startsWith('/api/mods/check')) return structuredClone(detail);
    return {};
  };
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('mods.ts helpers', () => {
  it('turns a query into a catalogue address: arrays repeated, flags as 1, defaults left out', () => {
    expect(mods.catalogueUrl({})).toBe('/api/mods/catalogue');
    const q = new URLSearchParams(mods.catalogueUrl({ text: 'a b', sort: 'stars', dir: 'desc', reach: ['1', '2'], check: ['passed', 'failed'], source: 'all', installed: true, pane: false, offset: 100, limit: 100 }).split('?')[1]);
    expect(q.getAll('reach')).toEqual(['1', '2']);
    expect(q.getAll('check')).toEqual(['passed', 'failed']);
    expect(q.get('text')).toBe('a b');
    expect(q.get('installed')).toBe('1');
    expect(q.has('pane')).toBe(false);
    expect(q.has('source')).toBe(false);
    expect(q.get('offset')).toBe('100');
  });
  it('sorting: the same header flips, a new one starts with names A to Z and the rest biggest first', () => {
    expect(mods.nextSort({ sort: 'stars', dir: 'desc' }, 'stars')).toEqual({ sort: 'stars', dir: 'asc' });
    expect(mods.nextSort({ sort: 'stars', dir: 'desc' }, 'name')).toEqual({ sort: 'name', dir: 'asc' });
    expect(mods.nextSort({ sort: 'name', dir: 'asc' }, 'updated')).toEqual({ sort: 'updated', dir: 'desc' });
  });
  it('words and small helpers', () => {
    expect(mods.stageWord('queued')).toBe('Waiting for another check to finish');
    expect(mods.stageWord('reviewing')).toBe('Opus is reading every file (this can take several minutes)');
    expect(mods.reachBadge({ level: 3, name: '', labels: [] })).toEqual({ label: 'Network', color: 'danger' });
    expect(mods.reachBadge(null).label).toBe('Not graded');
    expect(mods.shortCommit('abcdef0123456789')).toBe('abcdef0');
    expect(mods.githubUrl({ repo: 'o/n', commit: 'c'.repeat(40), path: 'a/b' })).toBe(`https://github.com/o/n/tree/${'c'.repeat(40)}/a/b`);
    expect(mods.githubUrl({ repo: 'o/n', commit: 'c'.repeat(40), path: '.' })).toBe(`https://github.com/o/n/tree/${'c'.repeat(40)}`);
    expect(mods.folderName('/srv/www/test/')).toBe('test');
    expect(mods.relTime(1000, 1000 + 3 * 86400_000)).toBe('3 days ago');
    expect(mods.relTime(1000, 1000 + 61_000)).toBe('1 minute ago');
    expect(mods.relTime(null)).toBe('');
    expect(mods.paneNote(['Pane'], 120)).toBe('Draws a side pane in the Terminal window (needs at least 120 columns)');
    expect(mods.paneNote(['Pane'], null)).toBe('Draws a side pane in the Terminal window');
    expect(mods.paneNote([], null)).toBe('');
    expect(mods.pollMs([job({ stage: 'queued' })])).toBe(2000);
    expect(mods.pollMs([job({ stage: 'ready' })])).toBe(10000);
    expect(mods.pollMs(undefined)).toBe(10000);
  });
});

describe.skipIf(!reactDevBuild)('Mods window', () => {
  it('has four tabs, Find more first, and remembers the chosen tab for this window', async () => {
    view();
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('value'))).toEqual(['find', 'recommended', 'mine', 'project']);
    expect(screen.getAllByRole('tab').map((t) => t.textContent!.slice(0, 5))).toEqual(['Find ', 'Recom', 'My mo', 'This ']);
    expect(tab('Find more').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tab('My mods'));
    await screen.findByTestId('mods-mine-empty');
    expect(sessionStorage.getItem(TAB_KEY)).toBe('mine');
    fireEvent.click(tab('This project'));
    await screen.findByTestId('mods-project-empty');
    cleanup();
    view();
    await screen.findByTestId('mods-project-empty');
    expect(tab('This project').getAttribute('aria-selected')).toBe('true');
  });

  it('Find more lists the rows with count, badges, archived tag and what each action cell says', async () => {
    find = () => page([FLOCK, CLOCK, PANE, row('gone', { installable: false, whyNot: 'Not hosted on GitHub' })], { total: 6784 });
    view();
    await waitFor(() => expect(rowsShown()).toEqual(['flock', 'clock', 'flightdeck', 'gone']));
    expect(screen.getByTestId('mods-total').textContent).toBe('6,784 mods');
    const r = screen.getAllByTestId('mods-row');
    expect(r[0].textContent).toContain('1,234');
    expect(r[0].textContent).toContain('3 days ago');
    expect(r[0].textContent).toContain('Reads');
    expect(r[0].textContent).toContain('Passed');
    expect(r[0].textContent).toContain('Community');
    expect(within(r[0]).getByRole('button', { name: 'Install flock' })).toBeTruthy();
    expect(r[2].textContent).toContain('Archived');
    expect(r[2].textContent).toContain('In My mods');
    expect(within(r[2]).queryByRole('button', { name: /Install/ })).toBeNull();
    expect(r[3].textContent).toContain('Not hosted on GitHub');
    expect(within(r[3]).queryByRole('button', { name: /Install/ })).toBeNull();
    // The description has the full text on hover.
    expect(within(r[0]).getByTitle('flock does a useful thing')).toBeTruthy();
    expect(gets('/api/mods/catalogue')).toHaveLength(1);
    expect(lastCatalogue().get('sort')).toBe('stars');
  });

  it('Recommended lists the shipped shelf by stack and Install posts the shelf row, like any install', async () => {
    onPost = (p) => (p === '/api/mods/install' ? job({ stage: 'queued', rowId: 'shelf:code-review', name: 'code-review' }) : {});
    view();
    fireEvent.click(tab('Recommended'));
    await screen.findByTestId('mods-recommended');
    expect(screen.getAllByTestId('mods-shelf-stack').map((e) => e.textContent!.slice(0, 8))).toEqual(['Any code', 'Role pac']);
    const items = screen.getAllByTestId('mods-shelf-item');
    expect(within(items[0]!).getByTestId('mods-shelf-name').textContent).toBe('code-review');
    expect(items[0]!.textContent).toContain('version ddddddd');
    expect(items[1]!.textContent).toContain('In My mods');
    expect(within(items[0]!).queryByTestId('mods-shelf-note')).toBeNull();
    expect(within(items[0]!).getByTestId('mods-shelf-licence').textContent).toBe('Licence Apache-2.0, read on 2026-11-09');
    expect(within(items[1]!).getByTestId('mods-shelf-note').textContent).toMatch(/qualified person to check, and it can be wrong\.$/);
    expect(within(items[1]!).queryByRole('button', { name: 'Install frontend-design' })).toBeNull();
    fireEvent.click(within(items[0]!).getByRole('button', { name: 'Install code-review' }));
    await waitFor(() => expect(postTo('install')).toHaveLength(1));
    expect(postTo('install')[0].body).toEqual({ rowId: 'shelf:code-review', project: PROJECT });
    await screen.findByTestId('mods-notice');
    expect(tab('Recommended').getAttribute('aria-selected')).toBe('true');
  });

  it('a shelf line with no licence shows no licence line', async () => {
    shelf.entries[0] = { ...shelf.entries[0]!, license: '', licenseChecked: '' };
    view();
    fireEvent.click(tab('Recommended'));
    const items = await screen.findAllByTestId('mods-shelf-item');
    expect(within(items[0]!).queryByTestId('mods-shelf-licence')).toBeNull();
    expect(within(items[1]!).getByTestId('mods-shelf-licence')).toBeTruthy();
  });

  it('Recommended never throws on a partial answer', async () => {
    shelf = {} as ShelfState;
    view();
    fireEvent.click(tab('Recommended'));
    await screen.findByTestId('mods-recommended');
    expect(screen.queryAllByTestId('mods-shelf-item')).toHaveLength(0);
  });

  it('Recommended says how the list was chosen, and Check for updates on a shelf mod names the Recommended pin', async () => {
    mine = { jobs: [], mods: [summary('code-review', { rowId: 'shelf:code-review' })] };
    onPost = (p) => (p === '/api/mods/updates' ? { upToDate: true, shelf: true } : {});
    view();
    fireEvent.click(tab('Recommended'));
    const box = await screen.findByTestId('mods-recommended');
    expect(box.textContent).toContain("chosen on 2026-11-09 after CodeWorks' file scan and Claude Code's own check; the full Opus check runs when you install");
    fireEvent.click(tab('My mods'));
    const item = await screen.findByTestId('mods-mine-item');
    fireEvent.click(within(item).getByRole('button', { name: 'Check for updates of code-review' }));
    await waitFor(() => expect(within(item).getByTestId('mods-newest').textContent).toBe('This is the version the Recommended list pins; a newer one may be in Find more'));
  });

  it('clicking a header sorts by it and clicking again reverses it, with an arrow on the sorted one', async () => {
    view();
    await waitFor(() => expect(rowsShown()).toHaveLength(3));
    fireEvent.click(screen.getByTestId('mods-sort-updated'));
    await waitFor(() => expect(lastCatalogue().get('sort')).toBe('updated'));
    expect(lastCatalogue().get('dir')).toBe('desc');
    await waitFor(() => expect(screen.getByTestId('mods-sort-updated').closest('th')!.getAttribute('aria-sort')).toBe('descending'));
    fireEvent.click(screen.getByTestId('mods-sort-updated'));
    await waitFor(() => expect(lastCatalogue().get('dir')).toBe('asc'));
    expect(screen.getByTestId('mods-sort-updated').closest('th')!.getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getByTestId('mods-sort-stars').closest('th')!.getAttribute('aria-sort')).toBe('none');
    fireEvent.click(screen.getByTestId('mods-sort-name'));
    await waitFor(() => expect(lastCatalogue().get('sort')).toBe('name'));
    expect(lastCatalogue().get('dir')).toBe('asc');
  });

  it('the filters go to the server: search (after a short wait), reach, check, source, installed only, side panes only', async () => {
    view();
    await waitFor(() => expect(rowsShown()).toHaveLength(3));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the mods' }), { target: { value: 'clock' } });
    expect(lastCatalogue().has('text')).toBe(false); // not yet: it waits for the typing to stop
    await waitFor(() => expect(lastCatalogue().get('text')).toBe('clock'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), { target: { value: 'anthropic' } });
    await waitFor(() => expect(lastCatalogue().get('source')).toBe('anthropic'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Installed only' }));
    await waitFor(() => expect(lastCatalogue().get('installed')).toBe('1'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Side panes only' }));
    await waitFor(() => expect(lastCatalogue().get('pane')).toBe('1'));
    // A multi-select's choices are check items.
    fireEvent.click(screen.getAllByRole('combobox', { name: 'Reach' })[0]);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Reads' }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Network' }));
    await waitFor(() => expect(lastCatalogue().getAll('reach')).toEqual(['1', '3']));
    fireEvent.click(screen.getAllByRole('combobox', { name: 'Check' })[0]);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Failed' }));
    await waitFor(() => expect(lastCatalogue().getAll('check')).toEqual(['failed']));
    const q = lastCatalogue();
    expect(q.get('text')).toBe('clock');
    expect(q.get('source')).toBe('anthropic');
    expect(q.get('installed')).toBe('1');
  });

  it('Load more asks for the next page by offset and adds it to the list; Refresh the list asks the server to read again', async () => {
    find = (q) => (q.get('offset') === '3' ? page([row('more')], { total: 4, offset: 3 }) : page([FLOCK, CLOCK, PANE], { total: 4 }));
    view();
    await waitFor(() => expect(rowsShown()).toHaveLength(3));
    fireEvent.click(button('Load more'));
    await waitFor(() => expect(rowsShown()).toEqual(['flock', 'clock', 'flightdeck', 'more']));
    expect(lastCatalogue().get('offset')).toBe('3');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    fireEvent.click(button('Refresh the list'));
    await waitFor(() => expect(postTo('catalogue/refresh')).toHaveLength(1));
    await waitFor(() => expect(gets('/api/mods/catalogue').length).toBeGreaterThan(2));
  });

  it("a list that couldn't be read is said so above the table, in plain words", async () => {
    find = () => page([row('a')], { sources: { community: { ok: false, count: 0, fetchedAt: null, why: 'the server did not answer' }, anthropic: sourcesOk.anthropic } });
    view();
    const note = await screen.findByTestId('mods-source-note');
    expect(note.textContent).toBe("The community list couldn't be read: the server did not answer. Showing Anthropic's only.");
    cleanup();
    find = () => page([row('a')], { sources: { community: { ok: true, count: 1, fetchedAt: 1, stale: true, why: 'Showing a copy from yesterday.' }, anthropic: sourcesOk.anthropic } });
    view();
    expect((await screen.findByTestId('mods-source-note')).textContent).toBe('The community list is from an older copy: Showing a copy from yesterday.');
  });

  it('an error reading the list shows inline with Try again', async () => {
    let fail = true;
    find = () => { if (fail) throw new ApiError(500, 'The list is down'); return page([FLOCK]); };
    view();
    expect((await screen.findByTestId('mods-find-error')).textContent).toContain('The list is down');
    fail = false;
    fireEvent.click(button('Try again'));
    await waitFor(() => expect(rowsShown()).toEqual(['flock']));
  });

  it('Install posts the row and the project, then says where the card is', async () => {
    onPost = (p) => { if (p === '/api/mods/install') { disk = projectState({ jobs: [job({ stage: 'queued', rowId: FLOCK.id, name: 'flock' })] }); return disk.jobs[0]; } return {}; };
    view();
    await waitFor(() => expect(rowsShown()).toHaveLength(3));
    fireEvent.click(button('Install flock'));
    await waitFor(() => expect(postTo('install')).toHaveLength(1));
    expect(postTo('install')[0].body).toEqual({ rowId: FLOCK.id, project: PROJECT });
    expect((await screen.findByTestId('mods-notice')).textContent).toContain('Its card is at the top');
    await waitFor(() => expect(screen.getByTestId('mods-stage').textContent).toBe('Waiting for another check to finish'));
    // The row no longer offers Install while its job is on.
    expect(within(screen.getAllByTestId('mods-row')[0]).queryByRole('button', { name: /Install/ })).toBeNull();
  });

  it('a job card says each stage in plain words, and Cancel stops a running one', async () => {
    const words: Record<string, string> = {
      queued: 'Waiting for another check to finish', downloading: 'Downloading the frozen copy (one exact version)',
      checking: "Claude Code's own check of the files", reviewing: 'Opus is reading every file (this can take several minutes)',
    };
    for (const [stage, text] of Object.entries(words)) {
      disk = projectState({ jobs: [job({ stage: stage as Job['stage'] })] });
      view();
      await waitFor(() => expect(screen.getByTestId('mods-stage').textContent).toBe(text));
      expect(card().dataset.stage).toBe(stage);
      cleanup();
    }
    disk = projectState({ jobs: [job()] });
    onPost = (p) => { if (p === '/api/mods/jobs/cancel') { disk = projectState(); return job({ stage: 'cancelled' }); } return {}; };
    view();
    await screen.findByTestId('mods-job');
    fireEvent.click(button('Cancel', card()));
    await waitFor(() => expect(postTo('jobs/cancel')).toHaveLength(1));
    expect(postTo('jobs/cancel')[0].body).toEqual({ id: 'j1' });
    await waitFor(() => expect(screen.queryByTestId('mods-job')).toBeNull());
  });

  it('a finished check shows the verdict, the yellow warning and Turn on for this project, which posts approve', async () => {
    const v = verdict({
      recommendation: 'caution', concerns: ['Starts a program'], disagreements: ['The scan found a network call at net.ts:3, the check said no'], needsColumns: 120,
      reaches: { files: reach(true), programs: { uses: true, what: 'runs git', why: 'to show the branch' }, network: reach(), environment: reach() },
      secrets: { touches: true, what: 'reads ~/.ssh' },
    });
    disk = projectState({ jobs: [job({ stage: 'ready', key: 'clock-1', verdict: v, turnOn: { allowed: true, warning: 'It starts programs on your computer.' } })] });
    onPost = (p) => { if (p === '/api/mods/approve') { disk = projectState({ on: [{ ...summary('clock'), onIn: [PROJECT], loadedIn: [], notLoadedIn: [] }] }); return disk; } return {}; };
    view();
    await screen.findByTestId('mods-verdict');
    expect(screen.getByTestId('mods-verdict-summary').textContent).toBe('Draws a small clock above the prompt.');
    // Every verdict says plainly what the check is and isn't.
    expect(screen.getByTestId('mods-check-limits').textContent).toMatch(/Opus read every file.*main check.*hard backstop.*Neither is a guarantee/);
    const reaches = screen.getByTestId('mods-reaches').textContent!;
    expect(reaches).toContain('Files: Uses it: reads the project files — why: to draw the pane');
    expect(reaches).toContain('Programs: Uses it: runs git — why: to show the branch');
    expect(reaches).toContain("Network: Doesn't use it");
    expect(reaches).toContain("Environment: Doesn't use it");
    expect(card().textContent).toContain('Where data goes: Nowhere off this computer');
    expect(card().textContent).toContain('Changes what Claude does: It does not change what Claude sees or does.');
    expect(screen.getByTestId('mods-secrets').dataset.red).toBe('1');
    expect(screen.getByTestId('mods-offlimits').dataset.red).toBe('0');
    expect(screen.getByTestId('mods-concerns').textContent).toBe('Starts a program');
    expect(screen.getByTestId('mods-disagreements').textContent).toContain('The scan found a network call at net.ts:3, the check said no');
    expect(screen.getByTestId('mods-pane').textContent).toBe('Draws a side pane in the Terminal window (needs at least 120 columns)');
    expect(screen.getByTestId('mods-warning').textContent).toContain('It starts programs on your computer.');
    expect(within(card()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Turn on for this project', "Don't add"]);
    fireEvent.click(button('Turn on for this project', card()));
    await waitFor(() => expect(postTo('approve')).toHaveLength(1));
    expect(postTo('approve')[0].body).toEqual({ jobId: 'j1', project: PROJECT });
    await screen.findByTestId('mods-on-item');
    expect(screen.queryByTestId('mods-job')).toBeNull();
    expect(tab('This project').getAttribute('aria-selected')).toBe('true');
  });

  it("Don't add posts decline", async () => {
    disk = projectState({ jobs: [job({ stage: 'ready', key: 'clock-1', verdict: verdict(), turnOn: { allowed: true } })] });
    onPost = (p) => { if (p === '/api/mods/decline') { disk = projectState(); return mine; } return {}; };
    view();
    await screen.findByTestId('mods-verdict');
    expect(screen.queryByTestId('mods-warning')).toBeNull();
    fireEvent.click(button("Don't add", card()));
    await waitFor(() => expect(postTo('decline')).toHaveLength(1));
    expect(postTo('decline')[0].body).toEqual({ jobId: 'j1' });
    await waitFor(() => expect(screen.queryByTestId('mods-job')).toBeNull());
  });

  it("a mod that can't be turned on shows why in red and only offers Don't add", async () => {
    disk = projectState({ jobs: [job({ stage: 'ready', key: 'clock-1', verdict: verdict({ recommendation: 'dont' }), turnOn: { allowed: false, why: 'It reaches for your secrets.' } })] });
    view();
    const box = await screen.findByTestId('mods-notallowed');
    expect(box.textContent).toContain('It reaches for your secrets.');
    expect(within(card()).queryByRole('button', { name: 'Turn on for this project' })).toBeNull();
    expect(within(card()).getAllByRole('button').map((b) => b.textContent)).toEqual(["Don't add"]);
  });

  it('an update card lists what changed and offers Use the new version / Keep this version', async () => {
    disk = projectState({ jobs: [job({ kind: 'update', stage: 'ready', fromKey: 'clock-0', key: 'clock-2', verdict: verdict(), turnOn: { allowed: true }, changed: { added: ['new.ts'], removed: ['old.ts'], changed: ['index.ts'] } })] });
    onPost = (p) => { if (p === '/api/mods/approve') { disk = projectState(); return disk; } if (p === '/api/mods/decline') { disk = projectState(); return mine; } return {}; };
    view();
    const changed = await screen.findByTestId('mods-changed');
    expect(changed.textContent).toContain('new.ts');
    expect(changed.textContent).toContain('old.ts');
    expect(changed.textContent).toContain('index.ts');
    expect(within(card()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Use the new version', 'Keep this version']);
    fireEvent.click(button('Keep this version', card()));
    await waitFor(() => expect(postTo('decline')).toHaveLength(1));
    cleanup();
    disk = projectState({ jobs: [job({ kind: 'update', stage: 'ready', verdict: verdict(), turnOn: { allowed: true } })] });
    view();
    await screen.findByTestId('mods-verdict');
    fireEvent.click(button('Use the new version', card()));
    await waitFor(() => expect(postTo('approve')).toHaveLength(1));
    expect(postTo('approve')[0].body).toEqual({ jobId: 'j1', project: PROJECT });
  });

  it('a failed job shows its reason and Dismiss', async () => {
    disk = projectState({ jobs: [job({ stage: 'failed', error: 'Too big to check (over 2000 files)' })] });
    onPost = (p) => { if (p === '/api/mods/decline') { disk = projectState(); return mine; } return {}; };
    view();
    expect((await screen.findByTestId('mods-job-error')).textContent).toBe('Too big to check (over 2000 files)');
    fireEvent.click(button('Dismiss', card()));
    await waitFor(() => expect(postTo('decline')[0].body).toEqual({ jobId: 'j1' }));
    await waitFor(() => expect(screen.queryByTestId('mods-job')).toBeNull());
  });

  it('My mods lists each mod with its frozen version, status and where it is on; Remove is only offered when it is on nowhere', async () => {
    mine = { jobs: [], mods: [summary('clock', { onIn: ['/srv/www/test', '/srv/www/other'] }), summary('spare', { status: 'pending' }), summary('free')] };
    view();
    fireEvent.click(tab('My mods'));
    await waitFor(() => expect(screen.getAllByTestId('mods-mine-item')).toHaveLength(3));
    const [clock, spare, free] = screen.getAllByTestId('mods-mine-item');
    const link = within(clock).getByRole('link') as HTMLAnchorElement;
    expect(link.textContent).toBe(`o/clock @ ${'c'.repeat(7)}`);
    expect(link.href).toBe(`https://github.com/o/clock/tree/${'c'.repeat(40)}`);
    expect(link.target).toBe('_blank');
    expect(clock.textContent).toContain('Approved');
    expect(clock.textContent).toContain('clock shows a clock.');
    expect(within(clock).getByTestId('mods-mine-where').textContent).toBe('On for: test, other');
    expect(spare.textContent).toContain('Waiting for your decision');
    expect(within(clock).queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(within(clock).queryByRole('button', { name: /Turn on/ })).toBeNull(); // already on here
    expect(within(spare).queryByRole('button', { name: /Turn on/ })).toBeNull(); // not approved yet
    expect(within(free).getByRole('button', { name: 'Turn on free for this project' })).toBeTruthy();
    // Remove asks first.
    onPost = (p) => { if (p === '/api/mods/remove') return { jobs: [], mods: mine.mods.filter((m) => m.name !== 'free') }; return {}; };
    fireEvent.click(within(free).getByRole('button', { name: 'Remove free' }));
    const dlg = await screen.findByRole('dialog', { name: 'Remove free' });
    expect(postTo('remove')).toHaveLength(0);
    fireEvent.click(button('Remove it', dlg));
    await waitFor(() => expect(postTo('remove')[0].body).toEqual({ key: free.dataset.key }));
    await waitFor(() => expect(screen.getAllByTestId('mods-mine-item')).toHaveLength(2));
  });

  it('the card says what the mod costs and what its calls mean, in plain words', async () => {
    const cost = { parsed: true, alwaysOn: 146, qualifier: '~' as const, inventory: null, components: [], claudeVersion: '2.1.321', line: 'About 146 tokens added to every session. An estimate that counts names and descriptions only.', chip: 'about 146 tokens a session' };
    const calls = { found: true, lines: [{ kind: 'reach' as const, text: 'Can read and write files anywhere you can' }, { kind: 'spends' as const, text: 'Can use your Claude plan for its own questions' }, { kind: 'unknown' as const, text: '$.x.y (CodeWorks has no plain words for this yet)' }] };
    disk = projectState({ jobs: [job({ stage: 'ready', key: 'clock-1', verdict: verdict(), turnOn: { allowed: true }, cost, calls })] });
    view();
    const block = await screen.findByTestId('mods-cost-calls');
    expect(screen.getByTestId('mods-cost').textContent).toBe(cost.line);
    expect(block.textContent).toContain('Not a bill');
    expect(block.textContent).toContain('Estimated by Claude Code 2.1.321');
    expect(within(screen.getByTestId('mods-calls')).getAllByRole('listitem').map((l) => l.textContent)).toEqual(calls.lines.map((l) => l.text));
    expect(screen.getByTestId('mods-calls').querySelector('[data-kind="spends"]')).not.toBeNull();
  });

  it('a mod with no cost says why, and a mod with no calls says Claude Code listed none; never a made-up number', async () => {
    disk = projectState({ jobs: [job({ stage: 'ready', key: 'clock-1', verdict: verdict(), turnOn: { allowed: true }, calls: { found: false, lines: [] }, cost: { parsed: false, alwaysOn: null, qualifier: '~', inventory: null, components: [], claudeVersion: null, line: 'Cost not available: x', chip: 'cost not available', why: 'x' } })] });
    view();
    await screen.findByTestId('mods-cost-calls');
    expect(screen.getByTestId('mods-cost').textContent).toBe('Cost not available: x');
    expect(screen.getByTestId('mods-cost').dataset.parsed).toBe('0');
    expect(screen.getByTestId('mods-calls-none').textContent).toMatch(/found no calls list/);
    expect(screen.queryByTestId('mods-calls')).toBeNull();
  });

  it('My mods shows a short cost chip, and the check dialog says an old mod was added before costs were shown', async () => {
    mine = { jobs: [], mods: [summary('free', { cost: { parsed: true, alwaysOn: 0, qualifier: '~', inventory: null, components: [], claudeVersion: null, line: 'Nothing added', chip: 'adds nothing to the conversation' } }), summary('old')] };
    detail = { ...detail, record: { ...detail.record, cost: undefined, calls: { found: true, lines: [{ kind: 'reach', text: 'Can make network requests' }] } } };
    view();
    fireEvent.click(tab('My mods'));
    const items = await screen.findAllByTestId('mods-mine-item');
    expect(within(items[0]!).getByTestId('mods-cost-chip').textContent).toBe('Cost: adds nothing to the conversation');
    expect(within(items[1]!).queryByTestId('mods-cost-chip')).toBeNull();
    fireEvent.click(within(items[1]!).getByRole('button', { name: 'Read the check of old' }));
    const dlg = await screen.findByRole('dialog', { name: 'The check of old' });
    await within(dlg).findByTestId('mods-cost');
    expect(within(dlg).getByTestId('mods-cost').textContent).toMatch(/added before CodeWorks showed costs/);
    expect(within(dlg).getByTestId('mods-calls').textContent).toBe('Can make network requests');
  });

  it('My mods: Turn on posts on, Check for updates says when it is the newest, and Read the check opens the whole check', async () => {
    mine = { jobs: [], mods: [summary('free')] };
    onPost = (p) => {
      if (p === '/api/mods/on') { disk = projectState({ on: [{ ...summary('free'), onIn: [PROJECT], loadedIn: [], notLoadedIn: [] }] }); return disk; }
      if (p === '/api/mods/updates') return { upToDate: true };
      return {};
    };
    view();
    fireEvent.click(tab('My mods'));
    const item = await screen.findByTestId('mods-mine-item');
    fireEvent.click(within(item).getByRole('button', { name: 'Check for updates of free' }));
    await waitFor(() => expect(within(item).getByTestId('mods-newest').textContent).toBe('This is the newest version'));
    expect(postTo('updates')[0].body).toEqual({ key: summary('free').key, project: PROJECT });
    fireEvent.click(within(item).getByRole('button', { name: 'Read the check of free' }));
    const dlg = await screen.findByRole('dialog', { name: 'The check of free' });
    await within(dlg).findByTestId('mods-raw');
    expect(gets('/api/mods/check')[0].path).toBe(`/api/mods/check?key=${encodeURIComponent(summary('free').key)}`);
    expect(within(dlg).getByTestId('mods-raw').textContent).toBe('RAW TEXT OF THE CHECK');
    expect(within(dlg).getByTestId('mods-scan-files').textContent).toContain('index.ts:12');
    expect(within(dlg).getByTestId('mods-scan-network').textContent).toContain('net.ts:3');
    expect(dlg.textContent).toContain('Claude Code would load it.');
    expect(dlg.textContent).toContain('uses $.fs.read');
    fireEvent.click(button('Close', dlg));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'The check of free' })).toBeNull());
    fireEvent.click(within(item).getByRole('button', { name: 'Turn on free for this project' }));
    await waitFor(() => expect(postTo('on')[0].body).toEqual({ project: PROJECT, key: summary('free').key }));
  });

  it('a Check for updates that finds a newer version puts its card at the top', async () => {
    mine = { jobs: [], mods: [summary('free')] };
    onPost = (p) => { if (p === '/api/mods/updates') { disk = projectState({ jobs: [job({ kind: 'update', stage: 'downloading' })] }); return disk.jobs[0]; } return {}; };
    view();
    fireEvent.click(tab('My mods'));
    fireEvent.click(await screen.findByRole('button', { name: 'Check for updates of free' }));
    await waitFor(() => expect(card().dataset.kind).toBe('update'));
  });

  it('This project shows where each mod is loaded and not yet, with the side-pane note and a red note when it was refused', async () => {
    const A = sess('main', 'cw-test-1'), B = sess('second', 'cw-test-2');
    disk = projectState({
      sessions: [A, B],
      on: [
        { ...summary('clock', { onIn: [PROJECT] }), loadedIn: [A], notLoadedIn: [B] },
        { ...summary('flightdeck', { onIn: [PROJECT], draws: ['Pane'], needsColumns: 140 }), loadedIn: [], notLoadedIn: [], refused: 'its files changed since it was checked' },
      ],
    });
    view();
    fireEvent.click(tab('This project'));
    await waitFor(() => expect(screen.getAllByTestId('mods-on-item')).toHaveLength(2));
    const [clock, fd] = screen.getAllByTestId('mods-on-item');
    expect(clock.textContent).toContain('Loaded in: main');
    expect(clock.textContent).toContain('Not loaded yet in: second');
    expect(within(clock).queryByRole('button', { name: 'Restart session main' })).toBeNull();
    expect(within(fd).getByTestId('mods-refused').textContent).toBe('Not loaded: its files changed since it was checked');
    expect(fd.textContent).toContain('Draws a side pane in the Terminal window (needs at least 140 columns)');
    onPost = (p) => (p === '/api/mods/restart' ? { tmux: 'cw-test-2', sessionId: 'id-cw-test-2' } : {});
    fireEvent.click(within(clock).getByRole('button', { name: 'Restart session second' }));
    await waitFor(() => expect(postTo('restart')).toHaveLength(1));
    expect(postTo('restart')[0].body).toEqual({ tmux: 'cw-test-2' });
  });

  it('This project shows language help: what was found, whether the program is there, the command to run, and nothing is run for you', async () => {
    langs = { project: PROJECT, truncated: false, toolsDir: '/x', languages: [
      { id: 'python', label: 'Python', files: 3, program: 'basedpyright-langserver', foundAt: null, pinned: 'absent', command: 'npm install --ignore-scripts basedpyright@1.40.2', plugin: 'pyright-lsp', otherWay: '', blocked: null, memory: 'not measured' },
      { id: 'typescript', label: 'TypeScript and JavaScript', files: 9, program: 'typescript-language-server', foundAt: '/usr/bin/typescript-language-server', pinned: 'none', command: null, plugin: 'typescript-lsp', otherWay: '', blocked: 'Its pinned version needs Node.js 22.22.2 or newer; this server runs 22.22.1.', memory: 'not measured' },
    ] };
    view();
    fireEvent.click(tab('This project'));
    await screen.findByTestId('mods-lang');
    const items = await screen.findAllByTestId('mods-lang-item');
    expect(within(items[0]!).getByTestId('mods-lang-state').textContent).toBe('Not on PATH');
    expect(within(items[0]!).getByTestId('mods-lang-command').textContent).toBe('npm install --ignore-scripts basedpyright@1.40.2');
    expect(items[0]!.textContent).toContain('Memory use of a running server: not measured');
    expect(within(items[1]!).getByTestId('mods-lang-state').textContent).toBe('Name found on PATH');
    expect(within(items[1]!).getByTestId('mods-lang-blocked').textContent).toMatch(/needs Node\.js 22\.22\.2/);
    expect(within(items[1]!).queryByTestId('mods-lang-command')).toBeNull();
    expect(screen.getByTestId('mods-lang').textContent).toContain("tools folder is not on a session's PATH yet");
    expect(Array.from(screen.getByTestId('mods-lang').querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Check again', 'Copy']);
    fireEvent.click(screen.getByTestId('mods-lang-again'));
    await waitFor(() => expect(gets('/api/mods/languages').at(-1)!.path).toContain('fresh=1'));
  });

  it('Test its behaviour: add a case, see the count first, Run posts that exact count, and the scores show with and without the mod', async () => {
    mine = { jobs: [], mods: [summary('free')] };
    onPost = (p, b) => {
      if (p === '/api/mods/eval/plan') return { plan: { cases: 1, runs: Number(b.runs), agentRunsWith: Number(b.runs), agentRunsWithout: Number(b.runs), agentRuns: 2 * Number(b.runs), judgeCalls: 0 } };
      if (p === '/api/mods/eval/run') { evalSt = { running: { startedAt: 1, plan: { cases: 1, runs: 2, agentRunsWith: 2, agentRunsWithout: 2, agentRuns: 4, judgeCalls: 0 } }, last: null }; return { running: true }; }
      return {};
    };
    view();
    fireEvent.click(tab('My mods'));
    const item = await screen.findByTestId('mods-mine-item');
    fireEvent.click(within(item).getByRole('button', { name: 'Read the check of free' }));
    const dlg = await screen.findByRole('dialog', { name: 'The check of free' });
    const box = await within(dlg).findByTestId('mods-eval');
    expect(box.textContent).toContain('only when you press Run');
    expect(box.textContent).toContain("cannot test a project's rules");
    expect(within(box).getByRole('button', { name: 'Show what it will use' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(box).getByRole('button', { name: 'Add an example case' }));
    expect(within(box).queryByTestId('mods-eval-plan')).toBeNull();
    fireEvent.change(within(box).getAllByRole('combobox')[1]!, { target: { value: '2' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Show what it will use' }));
    const plan = await within(box).findByTestId('mods-eval-plan');
    expect(plan.textContent).toContain('4 runs of Claude on your plan: 2 with the mod and 2 without it');
    expect(plan.textContent).toContain('No other model calls');
    expect(postTo('eval/run')).toHaveLength(0);
    fireEvent.click(within(plan).getByRole('button', { name: 'Run 4 runs' }));
    await waitFor(() => expect(postTo('eval/run')).toHaveLength(1));
    expect(postTo('eval/run')[0].body).toMatchObject({ key: detail.record.key, runs: 2, confirmRuns: 4 });
    expect((postTo('eval/run')[0].body as { cases: unknown[] }).cases).toEqual([{ id: 'greets', prompt: 'Say hello to me in one short sentence.', graders: [{ type: 'regex', pattern: '[Hh]ello', mustContain: true }] }]);
    await within(box).findByTestId('mods-eval-running');
    expect(within(box).getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('Test its behaviour shows the last result and a failed one in plain words', async () => {
    mine = { jobs: [], mods: [summary('free')] };
    evalSt = { running: null, last: { at: 1, plan: { cases: 1, runs: 1, agentRunsWith: 1, agentRunsWithout: 1, agentRuns: 2, judgeCalls: 0 }, outcome: { ok: true, plan: { cases: 1, runs: 1, agentRunsWith: 1, agentRunsWithout: 1, agentRuns: 2, judgeCalls: 0 }, summary: { partial: false, partialReason: null, claudeVersion: '2.1.321', costUsd: 0.3, durationSeconds: 5, overallScore: 1, meanDelta: 0.5, casesPassed: 1, casesTotal: 1, cases: [{ name: 'greets', score: 1, delta: 0.5 }, { name: 'quiet', score: 0.5, delta: null }] } } } };
    view();
    fireEvent.click(tab('My mods'));
    fireEvent.click(await within(await screen.findByTestId('mods-mine-item')).findByRole('button', { name: 'Read the check of free' }));
    const res = await screen.findByTestId('mods-eval-result');
    expect(res.textContent).toContain('the mod changed the score by +0.50 on average');
    expect(within(res).getAllByTestId('mods-eval-row').map((r) => r.textContent)).toEqual(['greets1.00+0.50', 'quiet0.50not available']);
    expect(res.textContent).toContain('Run by Claude Code 2.1.321');
    expect(res.textContent).toContain('a sample, not proof');
    cleanup();
    evalSt = { running: null, last: { at: 1, plan: evalSt.last!.plan, outcome: { ok: false, why: "Claude Code's answer has a layout CodeWorks doesn't know (it may have changed)." } } };
    view();
    fireEvent.click(tab('My mods'));
    fireEvent.click(await within(await screen.findByTestId('mods-mine-item')).findByRole('button', { name: 'Read the check of free' }));
    expect((await screen.findByTestId('mods-eval-failed')).textContent).toContain('did not finish');
  });

  it('Test its behaviour is not offered for a mod that is waiting for a decision or is refused', async () => {
    mine = { jobs: [], mods: [summary('free', { status: 'pending' })] };
    detail = { ...detail, record: { ...detail.record, status: 'pending' } };
    view();
    fireEvent.click(tab('My mods'));
    fireEvent.click(await within(await screen.findByTestId('mods-mine-item')).findByRole('button', { name: 'Read the check of free' }));
    await screen.findByTestId('mods-raw');
    expect(screen.queryByTestId('mods-eval')).toBeNull();
  });

  it('Turn off posts off, then offers Restart session for the sessions that had it loaded', async () => {
    const A = sess('main', 'cw-test-1');
    disk = projectState({ sessions: [A], on: [{ ...summary('clock', { onIn: [PROJECT] }), loadedIn: [A], notLoadedIn: [] }], available: [] });
    // The server lists it as still loaded (lingering), so the box is there after the window is reopened too.
    onPost = (p) => { if (p === '/api/mods/off') { disk = { ...projectState({ sessions: [A], available: [summary('clock')] }), lingering: [{ ...summary('clock'), loadedIn: [A] }] }; return disk; } return {}; };
    view();
    fireEvent.click(tab('This project'));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off clock' }));
    await waitFor(() => expect(postTo('off')).toHaveLength(1));
    expect(postTo('off')[0].body).toEqual({ project: PROJECT, key: summary('clock').key });
    const off = await screen.findByTestId('mods-off-item');
    expect(off.textContent).toContain('Restart them to take it out, or use Emergency off');
    expect(within(off).getByRole('button', { name: 'Emergency off clock' })).toBeTruthy();
    fireEvent.click(within(off).getByRole('button', { name: 'Restart session main' }));
    await waitFor(() => expect(postTo('restart')[0].body).toEqual({ tmux: 'cw-test-1' }));
    // And it is listed among the approved mods not on here, with Turn on.
    expect(screen.getByText('Approved mods not on here')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn on clock' })).toBeTruthy();
  });

  it('Emergency off confirms first, then posts emergency true and names the sessions it restarted', async () => {
    const A = sess('main', 'cw-test-1');
    disk = projectState({ sessions: [A], on: [{ ...summary('clock', { onIn: [PROJECT] }), loadedIn: [A], notLoadedIn: [] }] });
    onPost = (p) => { if (p === '/api/mods/off') { disk = projectState({ sessions: [A] }); return { ...disk, restarted: ['main'] }; } return {}; };
    view();
    fireEvent.click(tab('This project'));
    fireEvent.click(await screen.findByRole('button', { name: 'Emergency off clock' }));
    const dlg = await screen.findByRole('dialog', { name: 'Emergency off clock' });
    expect(dlg.textContent).toContain('Turns it off and restarts every session of this project that loaded it, right now. The conversations are kept.');
    expect(postTo('off')).toHaveLength(0);
    fireEvent.click(button('Cancel', dlg));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Emergency off clock' })).toBeNull());
    expect(postTo('off')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Emergency off clock' }));
    fireEvent.click(button('Emergency off', await screen.findByRole('dialog', { name: 'Emergency off clock' })));
    await waitFor(() => expect(postTo('off')).toHaveLength(1));
    expect(postTo('off')[0].body).toEqual({ project: PROJECT, key: summary('clock').key, emergency: true });
    expect((await screen.findByTestId('mods-notice')).textContent).toContain('Restarted: main');
  });

  it('the history reads newest first in words', async () => {
    disk = projectState({
      history: [
        { at: Date.now() - 2 * 86400_000, what: 'installed', key: 'a', name: 'clock' },
        { at: Date.now() - 3600_000, what: 'emergency-off', key: 'a', name: 'clock', detail: 'restarted main' },
        { at: Date.now() - 86400_000, what: 'on', key: 'a', name: 'clock' },
      ],
    });
    view();
    fireEvent.click(tab('This project'));
    await waitFor(() => expect(screen.getAllByTestId('mods-history-item')).toHaveLength(3));
    const lines = screen.getAllByTestId('mods-history-item').map((l) => l.textContent);
    expect(lines[0]).toContain('Emergency off');
    expect(lines[0]).toContain('restarted main');
    expect(lines[1]).toContain('Turned on for this project');
    expect(lines[2]).toContain('Added to My mods');
  });

  it('an error reading the project shows inline with Try again', async () => {
    let fail = true;
    const base = handler;
    handler = (p, o) => { if (p.startsWith('/api/mods/project') && fail) throw new ApiError(500, 'Mods are not reachable'); return base(p, o); };
    view();
    fireEvent.click(tab('This project'));
    expect(await screen.findByText('Mods are not reachable')).toBeTruthy();
    fail = false;
    fireEvent.click(button('Try again'));
    await screen.findByTestId('mods-project-empty');
  });

  it('asks about the project every 2 seconds while a job works, every 10 otherwise, and stops when the window closes', async () => {
    vi.useFakeTimers();
    disk = projectState({ jobs: [job({ stage: 'reviewing' })] });
    const { unmount } = view();
    const count = () => gets('/api/mods/project').length;
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(count()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(count()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(count()).toBe(4);
    // No job working any more: the pace drops to 10 seconds.
    disk = projectState({ jobs: [job({ stage: 'ready', verdict: verdict(), turnOn: { allowed: true } })] });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(count()).toBe(5);
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(count()).toBe(5);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(count()).toBe(6);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(count()).toBe(6);
  });
});
