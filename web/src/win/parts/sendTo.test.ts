import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet, ViewKind } from '../workbook';

// Every request is recorded; the layouts reply gives a project layout with a Conversation window (or without one).
const calls: Array<{ path: string; body?: unknown }> = [];
let projectLayout: Layout | null = null;
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  api: vi.fn(async (path: string, opts: { body?: unknown } = {}) => {
    calls.push({ path, ...opts });
    if (path.startsWith('/api/layouts')) return { layout: projectLayout, templates: {}, defaultName: null };
    return {};
  }),
}));
const opened: string[] = [];
vi.mock('../../layout/dock', () => ({ openTerminal: (tmux: string) => { opened.push(tmux); } }));
vi.mock('../screens/route', () => ({ insertElsewhere: async () => null }));

const { sendBlock, sendTargets } = await import('./sendTo');
const { useWorkbook } = await import('../workbook');
const { useScreens } = await import('../screens/registry');

const S = (id: string, over: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, project: 'webapp', cwd: '/srv/www/webapp', name: id, status: 'idle', since: 0, activity: '', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...over,
});
const L = (views: ViewKind[]): Layout => ({ cols: [{ id: 'c0', size: 100, windows: views.map((v, i) => ({ id: `${v}${i}`, view: v, size: 100 / views.length, scale: 1 })) }] });
const sheet = (sessionId: string, layout: Layout): Sheet => ({ sessionId, tmux: `cw-${sessionId}`, cwd: '/srv/www/webapp', layout });

beforeEach(() => {
  calls.length = 0; opened.length = 0; projectLayout = null;
  useWorkbook.setState({ sheets: [], active: null });
  useScreens.setState({ entries: {}, follow: null });
  localStorage.clear();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('sendTargets: who a block can go to', () => {
  it('every session running in CodeWorks but this one, by project: this project first, then the others A to Z', () => {
    const groups = sendTargets([
      S('here'), S('zeta', { project: 'zoo' }), S('beta'), S('alpha'), S('apple', { project: 'notes' }),
      S('ended', { status: 'done' }), S('elsewhere', { tmux: undefined, source: 'external' }), S('asks', { project: 'notes', status: 'needs_input' }),
    ], { id: 'here', project: 'webapp' });
    expect(groups.map((g) => [g.project, g.sessions.map((x) => x.id)])).toEqual([
      ['webapp', ['alpha', 'beta']], ['notes', ['apple', 'asks']], ['zoo', ['zeta']],
    ]);
  });

  it('nothing else running: an empty list', () => {
    expect(sendTargets([S('here'), S('old', { status: 'done' })], { id: 'here', project: 'webapp' })).toEqual([]);
  });
});

describe('sendBlock', () => {
  it('a tab of it here that is not showing: into its saved draft (its message box), unsent, then switches to it', async () => {
    useWorkbook.setState({ sheets: [sheet('here', L(['conversation'])), sheet('B', L(['conversation', 'terminal']))], active: 'here' });
    localStorage.setItem('cw-draft:B', 'Before');
    const r = await sendBlock(S('B'), 'git status');
    expect(r).toEqual({ ok: true, text: "In B's message box, not sent. Read it there and press Send." });
    expect(localStorage.getItem('cw-draft:B')).toBe('Before git status');
    expect(opened).toEqual(['cw-B']);
    expect(calls.filter((c) => c.path.includes('/input'))).toEqual([]); // nothing typed into its terminal
  });

  it('no tab of it here yet: one is added first (without switching), so the block still lands in its message box', async () => {
    projectLayout = L(['conversation', 'terminal']);
    useWorkbook.setState({ sheets: [sheet('here', L(['conversation']))], active: 'here' });
    const r = await sendBlock(S('B'), 'npm test');
    expect(r.ok).toBe(true);
    expect(useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['here', 'B']);
    expect(localStorage.getItem('cw-draft:B')).toBe('npm test');
    expect(opened).toEqual(['cw-B']);
    expect(calls.filter((c) => c.path.includes('/input'))).toEqual([]);
  });

  it('its worksheet has no Conversation window: typed into its input line (never sent), and it says so', async () => {
    useWorkbook.setState({ sheets: [sheet('here', L(['conversation'])), sheet('B', L(['terminal']))], active: 'here' });
    const r = await sendBlock(S('B'), 'ls');
    expect(r).toEqual({ ok: true, text: "Typed into B's input line in its terminal (not sent). Press Enter there to send." });
    expect(calls).toEqual([{ path: '/api/sessions/cw-B/input', body: { text: 'ls', submit: false } }]);
    expect(opened).toEqual(['cw-B']);
  });

  it('waiting on a question: says so, and leaves the text alone (nothing typed, no draft, no switch)', async () => {
    useWorkbook.setState({ sheets: [sheet('here', L(['conversation'])), sheet('B', L(['conversation']))], active: 'here' });
    const r = await sendBlock(S('B', { status: 'needs_input' }), 'x');
    expect(r).toEqual({ ok: false, text: 'B is waiting for your answer. Answer it first, then send this.' });
    expect(localStorage.getItem('cw-draft:B')).toBeNull();
    expect(calls).toEqual([]);
    expect(opened).toEqual([]);
  });

  it('ended, or on a box that can\'t be reached: nothing is put anywhere', async () => {
    expect((await sendBlock(S('B', { status: 'done' }), 'x')).ok).toBe(false);
    expect((await sendBlock(S('B', { tmux: undefined }), 'x')).ok).toBe(false);
    const box = await sendBlock(S('B', { host: 'lab', hostDown: true }), 'x');
    expect(box).toEqual({ ok: false, text: "B's box can't be reached right now, so nothing was put there." });
    expect(calls).toEqual([]);
    expect(opened).toEqual([]);
    expect(useWorkbook.getState().sheets).toEqual([]);
  });

  it('the message box helper refuses: its reason is shown and nothing switches', async () => {
    useWorkbook.setState({ sheets: [sheet('here', L(['conversation'])), sheet('B', L(['terminal']))], active: 'here' });
    const { api } = await import('../../lib/api');
    vi.mocked(api).mockRejectedValueOnce(new Error('Claude is asking something in that session.'));
    const r = await sendBlock(S('B'), 'x');
    expect(r).toEqual({ ok: false, text: 'Claude is asking something in that session.' });
    expect(opened).toEqual([]);
  });
});

describe('Send to never passes on control characters (review 2026-10-16)', () => {
  it('a code block holding ESC[201~ and hidden keys goes in as plain text; one that is nothing else puts nothing anywhere', async () => {
    useWorkbook.setState({ sheets: [sheet('here', L(['conversation'])), sheet('B', L(['terminal']))], active: 'here' });
    expect((await sendBlock(S('B'), 'foo\x1b[201~\x1b[Z\x1b[Z\r')).ok).toBe(true);
    expect(calls.filter((c) => c.path.includes('/input'))).toEqual([{ path: '/api/sessions/cw-B/input', body: { text: 'foo[201~[Z[Z\n', submit: false } }]);
    calls.length = 0; opened.length = 0;
    expect(await sendBlock(S('B'), '\x1b\u009b\x07')).toEqual({ ok: false, text: 'That block holds nothing that can be typed, so nothing was put in B.' });
    expect(calls.filter((c) => c.path.includes('/input'))).toEqual([]);
    expect(opened).toEqual([]);
  });
});
