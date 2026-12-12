import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import ReplayWindow, { filesWord, type Replay, type Tick } from './ReplayWindow';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Replay window. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/replay/ReplayWindow.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const H = 3_600_000;
const NOW = Date.now();
const REPLAY: Replay = {
  session: 'S1', source: 'log', folder: '/srv/p/demo', droppedTicks: 0, keepMs: 48 * H,
  notes: ["Built from Claude Code's own log of this session."],
  ticks: [
    { i: 0, kind: 'message', at: NOW - 3 * H, label: 'rewrite the login', text: 'rewrite the login', files: 'kept', point: '111', changed: 1 },
    { i: 1, kind: 'reply', at: NOW - 3 * H + 1000, label: 'On it.', text: 'On it.' },
    { i: 2, kind: 'step', at: NOW - 3 * H + 2000, label: 'Editing login.js', name: 'Edit', tool: 'toolu_1' },
    { i: 3, kind: 'message', at: NOW - 60 * H, label: 'old one', text: 'old one', files: 'gone' },
  ],
};
const session = { id: 'S1', cwd: '/srv/p/demo', project: 'demo' } as unknown as SessionView;
let calls: string[] = [];
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url.startsWith('/api/history?')) return json({ sessions: [{ id: 'S0', title: 'An earlier one', startedAt: NOW - 50 * H, lastActivity: NOW - 49 * H }] });
    if (url.startsWith('/api/replay?')) return json(REPLAY);
    if (url.startsWith('/api/replay/step')) return json({ name: 'Edit', fields: [{ label: 'File', value: 'login.js' }], output: 'The file was edited.', failed: false, cut: false, done: true, edit: { path: 'login.js', parts: [{ removed: 'old login', added: 'new login', cut: false }] } });
    if (url.startsWith('/api/replay/file-list')) return json({ changes: [{ path: 'login.js', status: 'changed' }] });
    if (url.startsWith('/api/replay/file')) return json({ path: 'login.js', text: 'old login', cut: false });
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('helpers', () => {
  it('says what there is of the files at a message', () => {
    const t = (x: Partial<Tick>): Tick => ({ i: 0, kind: 'message', at: 0, label: '', ...x });
    expect(filesWord(t({ files: 'kept', changed: 2 }), 48 * H)).toBe('Files: a copy from just before this message is kept (2 files differ from now).');
    expect(filesWord(t({ files: 'none', skipped: 'Skipped: the restore points store is full.' } as Partial<Tick>), 48 * H)).toBe('Files: no copy was taken for this message. Skipped: the restore points store is full.');
    expect(filesWord(t({ files: 'gone' }), 48 * H)).toBe('Files: no copy. Copies of the files are kept 48 hours, and this moment is older (whether or not restore points were on then).');
    expect(filesWord(t({ files: 'unread' }), 48 * H)).toMatch(/couldn't read/);
    expect(filesWord(t({ files: 'none' }), 48 * H)).toMatch(/^Files: no copy was taken/);
    expect(filesWord(t({ files: 'elsewhere' }), 48 * H)).toMatch(/keeps no copies/);
  });
  it('its header button is drawn only while the feature is on, and it brings its window', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'replay', title: 'Session replay', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'conversation.header')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'conversation.header')).toHaveLength(0);
    expect(Object.keys(feature.views ?? {})).toEqual(['replay']);
  });
});

describe.skipIf(!reactDevBuild)('ReplayWindow', () => {
  const show = () => render(createElement(ReplayWindow, { session, scale: 1, winId: 'w1' }));

  it('opens on the newest moment, says what it is built from, and steps with the bar, Back and Next', async () => {
    show();
    await waitFor(() => screen.getByTestId('replay-bar'));
    expect(screen.getByTestId('replay-note').textContent).toMatch(/Built from/);
    expect(screen.getByTestId('replay-where').textContent).toBe('4 of 4');
    expect(screen.getByTestId('replay-files').textContent).toMatch(/Files: no copy\. Copies/);
    fireEvent.click(screen.getByTestId('replay-back'));
    await waitFor(() => screen.getByTestId('replay-step'));
    expect(screen.getByTestId('replay-edit').textContent).toMatch(/- old login.*\+ new login/s);
    fireEvent.change(screen.getByTestId('replay-bar'), { target: { value: '0' } });
    expect(screen.getByTestId('replay-text').textContent).toBe('rewrite the login');
    expect(await scan(document.body)).toEqual([]);
  });

  it("shows the files just before a message from its own copy", async () => {
    show();
    await waitFor(() => screen.getByTestId('replay-bar'));
    fireEvent.click(screen.getByTestId('replay-tick-0'));
    fireEvent.click(screen.getByTestId('replay-show-files'));
    await waitFor(() => screen.getByText('login.js'));
    fireEvent.click(screen.getByText('login.js'));
    await waitFor(() => screen.getByTestId('replay-file'));
    expect(screen.getByTestId('replay-file').textContent).toMatch(/old login/);
    expect(calls).toContain('/api/replay/file?session=S1&point=111&path=login.js');
  });

  it('asks for a step once the bar stops, not for every moment it passes', async () => {
    show();
    await waitFor(() => screen.getByTestId('replay-bar'));
    const bar = screen.getByTestId('replay-bar');
    for (const v of ['2', '1', '2', '0', '2']) fireEvent.change(bar, { target: { value: v } });
    await waitFor(() => screen.getByTestId('replay-step'));
    await new Promise((r) => setTimeout(r, 400));
    expect(calls.filter((c) => c.startsWith('/api/replay/step')).length).toBe(1);
  });

  it('a listed file whose path masking changed is shown but not opened', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url.startsWith('/api/replay?')) return json(REPLAY);
      if (url.startsWith('/api/replay/file-list')) return json({ changes: [{ path: '[hidden: a very long line]', status: 'changed', open: false }] });
      return json({ sessions: [] });
    }));
    show();
    await waitFor(() => screen.getByTestId('replay-bar'));
    fireEvent.click(screen.getByTestId('replay-tick-0'));
    fireEvent.click(screen.getByTestId('replay-show-files'));
    await waitFor(() => screen.getByText('[hidden: a very long line]'));
    expect(screen.getByText('[hidden: a very long line]').tagName).toBe('SPAN');
  });

  it("replays another of the project's sessions when picked", async () => {
    show();
    await waitFor(() => screen.getByText(/An earlier one/));
    fireEvent.change(screen.getByTestId('replay-pick'), { target: { value: 'S0' } });
    await waitFor(() => expect(calls).toContain('/api/replay?session=S0'));
  });
});
