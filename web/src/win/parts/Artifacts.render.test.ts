import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The Artifacts window: the project's artifacts, search, sort, the "new" badge,
// the sealed frame for the chosen version, earlier versions, link-only versions, Copy link and Open on claude.ai.
// Against a stand-in server and a stand-in for the sealed frame (which has its own tests).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Artifacts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
const posted: Array<{ path: string; body: unknown }> = [];
const srv = vi.hoisted(() => ({
  list: { artifacts: [], backfill: { state: 'done', found: 0 } } as unknown,
  records: {} as Record<string, unknown>,
  pages: {} as Record<string, unknown>,
  fail: '',
}));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o?: { body?: unknown }) => {
      calls.push(p);
      if (o?.body !== undefined) { posted.push({ path: p, body: o.body }); return {}; }
      if (srv.fail && p.startsWith('/api/artifacts?')) throw new Error(srv.fail);
      if (p.startsWith('/api/artifacts?')) return srv.list;
      const id = /[?&]id=([^&]+)/.exec(p)?.[1] ?? '';
      if (p.startsWith('/api/artifacts/item?')) return srv.records[decodeURIComponent(id)];
      if (p.startsWith('/api/artifacts/page?')) return srv.pages[`${decodeURIComponent(id)}:${/[?&]n=(\d+)/.exec(p)?.[1]}`] ?? { kind: 'none', html: '', missing: [], bytes: 0 };
      return {};
    }),
  };
});

// The sealed frame is tested on its own: here it shows what it was given, and a button stands in for a page that navigated itself.
vi.mock('./SealedFrame', async () => {
  const { createElement: h } = await import('react');
  return {
    default: (p: { html: string; kind: string; title: string; onBlocked?: (reason: 'navigated' | 'focus') => void }) =>
      h('div', { 'data-testid': 'sealed-frame', 'data-kind': p.kind, 'data-title': p.title },
        h('span', { 'data-testid': 'sealed-html' }, p.html),
        h('button', { 'data-testid': 'sealed-block', onClick: () => p.onBlocked?.('navigated') }, 'blocked'),
        h('button', { 'data-testid': 'sealed-block-focus', onClick: () => p.onBlocked?.('focus') }, 'focus')),
  };
});

const { default: Artifacts } = await import('./Artifacts');
const { useApp } = await import('../../store/app');

const NOW = Date.now();
const PROJECT = '/srv/www/shop';
const id1 = 'aaaa1111', id2 = 'bbbb2222', id3 = 'cccc3333';
const session = () => ({ id: 'S1', tmux: 'cw-shop-1', name: 'Shop builder', project: 'shop', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as unknown as SessionView;
const summary = (id: string, over: Record<string, unknown> = {}, latest: Record<string, unknown> = {}) => ({
  id, url: `https://claude.ai/artifact/${id}`, title: `Title ${id}`, description: '', versions: 1, updatedAt: NOW - 1000, createdAt: NOW - 5000, isNew: false,
  latest: { n: 1, at: NOW - 1000, sessionName: 'Shop builder', version: '', linkOnly: false, source: 'publish', ...latest }, ...over,
});
const version = (n: number, over: Record<string, unknown> = {}) => ({
  n, at: NOW - 100_000 * (10 - n), sessionId: 'S1', sessionName: 'Shop builder', source: 'publish', linkOnly: false, page: { kind: 'html', from: n, bytes: 10 }, files: [], skipped: [], ...over,
});
const record = (id: string, versions: unknown[], over: Record<string, unknown> = {}) => ({
  id, url: `https://claude.ai/artifact/${id}`, title: `Title ${id}`, description: '', createdAt: NOW - 5000, updatedAt: NOW - 1000, versions: versions.slice().reverse(), ...over,
});
const page = (html: string, missing: string[] = []) => ({ kind: 'html', html, missing, bytes: html.length });

const seed = () => {
  srv.list = {
    artifacts: [
      summary(id1, { title: 'Sales report', updatedAt: NOW - 3000, versions: 2 }, { n: 2, sessionName: 'Shop builder' }),
      summary(id2, { title: 'Roadmap', updatedAt: NOW - 1000, isNew: true }, { sessionName: 'Planner' }),
      summary(id3, { title: 'Old notes', updatedAt: NOW - 9000, versions: 1 }, { linkOnly: true, source: 'transcript', sessionName: 'Planner' }),
    ],
    backfill: { state: 'done', found: 1 },
  };
  srv.records = {
    [id1]: record(id1, [version(1), version(2)], { title: 'Sales report' }),
    [id2]: record(id2, [version(1)], { title: 'Roadmap' }),
    [id3]: record(id3, [version(1, { linkOnly: true, page: null, source: 'transcript' })], { title: 'Old notes' }),
  };
  srv.pages = { [`${id1}:1`]: page('<p>sales v1</p>'), [`${id1}:2`]: page('<p>sales v2</p>', ['logo.png']), [`${id2}:1`]: page('<p>roadmap</p>') };
};

const show = (winId = 'w1') => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Artifacts, { session: session(), project: PROJECT, winId })));
const titles = () => screen.getAllByTestId('artifacts-row-title').map((t) => t.textContent);
const row = (id: string) => screen.getAllByTestId('artifacts-row').find((r) => r.getAttribute('data-id') === id)!;
const choose = async (id: string) => { fireEvent.click(row(id)); await screen.findByTestId('artifacts-head'); };
let openSpy: ReturnType<typeof vi.fn>;
let written: string[];

beforeEach(() => {
  calls.length = 0; posted.length = 0; srv.fail = ''; seed();
  try { sessionStorage.clear(); } catch { /* none */ }
  useApp.setState({ sessions: [session()], artifactsVersion: 0 });
  openSpy = vi.fn();
  vi.stubGlobal('open', openSpy);
  written = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (t: string) => { written.push(t); }) } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('the Artifacts window', () => {
  it('lists the project\'s artifacts newest first, each with versions, session and date, asking the server for this project only', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    expect(titles()).toEqual(['Roadmap', 'Sales report', 'Old notes']);
    expect(calls[0]).toBe('/api/artifacts?project=%2Fsrv%2Fwww%2Fshop');
    const notes = screen.getAllByTestId('artifacts-row-note').map((n) => n.textContent ?? '');
    expect(notes[0]).toMatch(/^v1 · Planner · /);
    expect(notes[1]).toMatch(/^v2 · Shop builder · /);
    expect(notes[2]).toMatch(/^v1 · Planner · .* · link only$/);
    expect(screen.getByTestId('artifacts-none').textContent).toContain('Pick an artifact');
  });

  it('empty project: says what will appear here', async () => {
    srv.list = { artifacts: [], backfill: { state: 'done', found: 0 } };
    show();
    expect((await screen.findByTestId('artifacts-empty')).textContent).toBe("No artifacts yet. When a session in this project publishes one, its page and link are saved here, every version.");
  });

  it('a list that cannot be loaded says why', async () => {
    srv.fail = 'Server down';
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the artifacts: Server down');
  });

  it('shows the one-time look through earlier sessions while it runs', async () => {
    srv.list = { artifacts: [], backfill: { state: 'running', found: 0 } };
    show();
    expect((await screen.findByTestId('artifacts-backfill')).textContent).toContain('Looking through earlier sessions');
  });

  it('search narrows the list by title, session or link, and says when nothing matches', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    const box = screen.getByLabelText('Search artifacts');
    fireEvent.change(box, { target: { value: 'sales' } });
    expect(titles()).toEqual(['Sales report']);
    fireEvent.change(box, { target: { value: 'planner' } });
    expect(titles()).toEqual(['Roadmap', 'Old notes']);
    fireEvent.change(box, { target: { value: id3 } });
    expect(titles()).toEqual(['Old notes']);
    fireEvent.change(box, { target: { value: 'zzzz' } });
    expect(screen.queryAllByTestId('artifacts-row')).toEqual([]);
    expect(screen.getByTestId('artifacts-nomatch').textContent).toBe('Nothing matches that search.');
  });

  it('sort: newest first, oldest first, title A-Z, most versions', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    const sort = screen.getByLabelText('Sort artifacts') as HTMLSelectElement;
    expect(Array.from(sort.options).map((o) => o.textContent)).toEqual(['Newest first', 'Oldest first', 'Title A–Z', 'Most versions']);
    fireEvent.change(sort, { target: { value: 'oldest' } });
    expect(titles()).toEqual(['Old notes', 'Sales report', 'Roadmap']);
    fireEvent.change(sort, { target: { value: 'title' } });
    expect(titles()).toEqual(['Old notes', 'Roadmap', 'Sales report']);
    fireEvent.change(sort, { target: { value: 'versions' } });
    expect(titles()[0]).toBe('Sales report');
  });

  it('the "new" badge marks a publish not yet opened, and goes quietly: opening it posts seen', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    expect(within(row(id2)).getByTestId('artifacts-new').textContent).toBe('new');
    expect(within(row(id1)).queryByTestId('artifacts-new')).toBeNull();
    await choose(id2);
    await waitFor(() => expect(posted).toContainEqual({ path: '/api/artifacts/seen', body: { project: PROJECT, id: id2 } }));
  });

  it('choosing an artifact shows its latest version in the sealed frame, with the title, "Version N of M", the saved-copy note and the missing-files note', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    const frame = await screen.findByTestId('sealed-frame');
    expect(within(frame).getByTestId('sealed-html').textContent).toBe('<p>sales v2</p>');
    expect(frame.getAttribute('data-kind')).toBe('html');
    expect(screen.getByTestId('artifacts-title').textContent).toBe('Sales report');
    expect(screen.getByTestId('artifacts-meta').textContent).toMatch(/^Version 2 of 2 · .* · Shop builder$/);
    expect(screen.getByTestId('artifacts-copy-note').textContent).toBe("A saved copy: claude.ai's live features (shared data, connectors, comments, downloads) don't run here. Open on claude.ai for the live page.");
    expect(screen.getByTestId('artifacts-missing').textContent).toContain('1 file this page refers to was not kept');
    expect(calls).toContain(`/api/artifacts/page?project=%2Fsrv%2Fwww%2Fshop&id=${id1}&n=2`);
    expect(row(id1).getAttribute('aria-current')).toBe('true');
  });

  it('earlier versions: the button lists every version; picking one shows that page, picking the newest follows the latest again', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    await screen.findByTestId('sealed-frame');
    expect(screen.queryByTestId('artifacts-versions')).toBeNull();
    fireEvent.click(screen.getByText('Earlier versions'));
    const items = await screen.findAllByTestId('artifacts-version');
    expect(items.map((i) => i.getAttribute('data-n'))).toEqual(['2', '1']);
    fireEvent.click(items[1]);
    await waitFor(() => expect(screen.getByTestId('sealed-html').textContent).toBe('<p>sales v1</p>'));
    expect(screen.getByTestId('artifacts-meta').textContent).toMatch(/^Version 1 of 2/);
    expect(screen.queryByTestId('artifacts-missing')).toBeNull();
    fireEvent.click(screen.getAllByTestId('artifacts-version')[0]);
    await waitFor(() => expect(screen.getByTestId('sealed-html').textContent).toBe('<p>sales v2</p>'));
    fireEvent.click(screen.getByText('Earlier versions'));
    expect(screen.queryByTestId('artifacts-versions')).toBeNull();
  });

  it('a link-only version says so, shows no frame, asks for no page and still opens on claude.ai', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id3);
    const note = await screen.findByTestId('artifacts-linkonly');
    expect(note.textContent).toContain('Only the link was kept for this one (published before CodeWorks kept copies).');
    expect(screen.queryByTestId('sealed-frame')).toBeNull();
    expect(screen.queryByTestId('artifacts-copy-note')).toBeNull();
    expect(calls.some((c) => c.startsWith('/api/artifacts/page?'))).toBe(false);
    fireEvent.click(within(note).getByRole('button', { name: 'Open on claude.ai' }));
    expect(openSpy).toHaveBeenCalledWith(`https://claude.ai/artifact/${id3}`, '_blank', 'noopener,noreferrer');
  });

  it('Open on claude.ai opens the artifact\'s address in a new tab with no opener', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    fireEvent.click(screen.getByTestId('artifacts-open'));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(`https://claude.ai/artifact/${id1}`, '_blank', 'noopener,noreferrer');
  });

  it('Open on claude.ai refuses an address that is not a claude.ai artifact link, and Copy link is not offered for it', async () => {
    srv.list = { artifacts: [summary(id1, { url: 'https://evil.example/artifact/aaaa1111', title: 'Odd' })], backfill: { state: 'done', found: 0 } };
    srv.records = { [id1]: record(id1, [version(1)], { url: 'https://evil.example/artifact/aaaa1111' }) };
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    const open = screen.getByTestId('artifacts-open') as HTMLButtonElement;
    expect(open.disabled).toBe(true);
    fireEvent.click(open);
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('copy-button')).toBeNull();
  });

  it('Copy link puts the claude.ai address on the clipboard', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(written).toEqual([`https://claude.ai/artifact/${id1}`]));
    await screen.findByText('Copied');
  });

  it('a page that navigated itself is replaced and the window says so', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id2);
    await screen.findByTestId('sealed-frame');
    expect(screen.queryByTestId('artifacts-blocked')).toBeNull();
    fireEvent.click(screen.getByTestId('sealed-block'));
    expect(screen.getByTestId('artifacts-blocked').textContent).toBe('This page tried to open another address, so CodeWorks stopped showing it.');
    // Another artifact starts clean.
    await choose(id1);
    await screen.findByTestId('sealed-frame');
    expect(screen.queryByTestId('artifacts-blocked')).toBeNull();
  });

  it('versions go by when they were published: a link found later in an old transcript (higher n, older date) is not shown as the newest', async () => {
    srv.records[id1] = record(id1, [version(2, { at: NOW - 900_000, linkOnly: true, page: null, source: 'transcript' }), version(1, { at: NOW - 1000 })], { title: 'Sales report' });
    srv.pages[`${id1}:1`] = page('<p>caught copy</p>');
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    await waitFor(() => expect(screen.getByTestId('sealed-html').textContent).toBe('<p>caught copy</p>'));
    expect(screen.getByTestId('artifacts-meta').textContent).toMatch(/^Version 2 of 2/);
    fireEvent.click(screen.getByText('Earlier versions'));
    expect(screen.getAllByTestId('artifacts-version').map((b) => b.textContent?.split(' · ')[0])).toEqual(['Version 2', 'Version 1']);
    expect(screen.getAllByTestId('artifacts-version').map((b) => b.getAttribute('data-n'))).toEqual(['1', '2']);
  });

  it('a version whose page could not be kept says so and names what was not kept', async () => {
    srv.records[id1] = record(id1, [version(1), version(2, { linkOnly: true, page: null, skipped: [{ path: 'page.html', why: 'over 4 MiB' }] })], { title: 'Sales report' });
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    expect((await screen.findByTestId('artifacts-linkonly')).textContent).toContain("its page couldn't be kept: see below");
    expect(screen.getByTestId('artifacts-skipped').textContent).toBe('Not kept with this version: page.html (over 4 MiB).');
  });

  it('a typed artifact says it is made from a ready-made type, even with its data file in the skipped list', async () => {
    srv.records[id2] = record(id2, [version(1, { linkOnly: true, page: null, typed: true, skipped: [{ path: 'slides.json', why: 'data file of a typed artifact' }] })], { title: 'Roadmap' });
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id2);
    expect((await screen.findByTestId('artifacts-linkonly')).textContent).toContain("ready-made types");
  });

  it('a publish that changed only its files shows the page it had, with no note', async () => {
    srv.records[id1] = record(id1, [version(1), version(2, { page: { kind: 'html', from: 1, bytes: 10 } })], { title: 'Sales report' });
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id1);
    await screen.findByTestId('sealed-frame');
    expect(screen.queryByTestId('artifacts-skipped')).toBeNull();
  });

  it('a link-only publish of today says why, not "published before"', async () => {
    srv.records[id2] = record(id2, [version(1, { linkOnly: true, page: null, skipped: [{ path: '*', why: 'project artifact space full' }] })], { title: 'Roadmap' });
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id2);
    expect((await screen.findByTestId('artifacts-linkonly')).textContent).toContain("this project's space for saved copies is full");
  });

  it('a page that kept taking the keyboard is replaced and the window says why', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id2);
    await screen.findByTestId('sealed-frame');
    fireEvent.click(screen.getByTestId('sealed-block-focus'));
    expect(screen.getByTestId('artifacts-blocked').textContent).toBe('This page kept taking the keyboard away from CodeWorks, so CodeWorks stopped showing it.');
  });

  it('a version whose page cannot be loaded says so instead of showing a frame', async () => {
    srv.pages = {};
    show();
    await screen.findAllByTestId('artifacts-row');
    await choose(id2);
    expect(await screen.findByTestId('artifacts-nopage')).toBeTruthy();
    expect(screen.queryByTestId('sealed-frame')).toBeNull();
  });

  it('reloads the list when an artifacts event arrives (a new publish shows at once, with its badge)', async () => {
    show();
    await screen.findAllByTestId('artifacts-row');
    srv.list = { artifacts: [summary('dddd4444', { title: 'Fresh', isNew: true, updatedAt: NOW })], backfill: { state: 'done', found: 0 } };
    act(() => useApp.setState({ artifactsVersion: useApp.getState().artifactsVersion + 1 }));
    await waitFor(() => expect(titles()).toEqual(['Fresh']));
    expect(screen.getByTestId('artifacts-new')).toBeTruthy();
  });

  it('keeps the choice, version, search, sort and earlier-versions panel through a remount, under its window id', async () => {
    const first = show('wA');
    await screen.findAllByTestId('artifacts-row');
    fireEvent.change(screen.getByLabelText('Sort artifacts'), { target: { value: 'title' } });
    fireEvent.change(screen.getByLabelText('Search artifacts'), { target: { value: 'report' } });
    await choose(id1);
    await screen.findByTestId('sealed-frame');
    fireEvent.click(screen.getByText('Earlier versions'));
    fireEvent.click((await screen.findAllByTestId('artifacts-version'))[1]);
    await waitFor(() => expect(screen.getByTestId('sealed-html').textContent).toBe('<p>sales v1</p>'));
    first.unmount();
    const kept = JSON.parse(sessionStorage.getItem('cw-artifacts:wA') ?? '{}');
    expect(kept).toMatchObject({ id: id1, n: 1, q: 'report', sort: 'title', earlier: true });
    expect(typeof kept.split).toBe('number');

    show('wA');
    await screen.findAllByTestId('artifacts-row');
    expect((screen.getByLabelText('Search artifacts') as HTMLInputElement).value).toBe('report');
    expect((screen.getByLabelText('Sort artifacts') as HTMLSelectElement).value).toBe('title');
    expect(titles()).toEqual(['Sales report']);
    await waitFor(() => expect(screen.getByTestId('sealed-html').textContent).toBe('<p>sales v1</p>'));
    expect(screen.getByTestId('artifacts-meta').textContent).toMatch(/^Version 1 of 2/);
    expect((await screen.findAllByTestId('artifacts-version')).length).toBe(2);
    cleanup();
    // Another window starts with nothing chosen.
    show('wB');
    await screen.findAllByTestId('artifacts-row');
    expect(screen.getByTestId('artifacts-none')).toBeTruthy();
    expect(titles()).toHaveLength(3);
  });

  it('long titles are cut with an ellipsis rather than widening the list', async () => {
    srv.list = { artifacts: [summary(id1, { title: 'A very long title '.repeat(20) })], backfill: { state: 'done', found: 0 } };
    show();
    const t = await screen.findByTestId('artifacts-row-title');
    expect(t.getAttribute('title')).toContain('A very long title');
    expect(getComputedStyle(t).textOverflow).toBe('ellipsis');
    expect(getComputedStyle(t).whiteSpace).toBe('nowrap');
  });
});
