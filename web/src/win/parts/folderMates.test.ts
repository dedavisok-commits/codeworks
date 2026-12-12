import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SessionView } from '../../lib/types';

// Two sessions in one folder: the wording, the question asked before a Resume, and Resume itself stopping or going on.
// Invented stand-ins only; nothing reaches a server.
const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let answer: (p: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return answer(p); }) };
});
vi.mock('../workbook', () => ({ useWorkbook: { getState: () => ({ open: async () => undefined }) } }));
vi.mock('../nav', () => ({ go: () => undefined }));

const { agoText, confirmMates, answerMates, mateLine, mateName, matesInFolder, matesOf, resumeCheck, useMatesConfirm } = await import('./folderMates');
const { openOrContinue } = await import('./actions');
const { useApp } = await import('../../store/app');
type FolderMate = import('./folderMates').FolderMate;

const NOW = 1_800_000_000_000;
const mate = (extra: Partial<FolderMate> = {}): FolderMate => ({
  id: 'abcdef1234', tmux: 'cw-webapp-3', project: 'webapp', cwd: '/srv/www/webapp', status: 'working', activity: '', lastEventAt: NOW, outside: false,
  files: [{ path: '/srv/www/webapp/server/src/x.ts', shown: 'server/src/x.ts', at: NOW - 2 * 60_000 }], fileCount: 1, ...extra,
});
const posts = () => calls.filter((c) => c.path === '/api/sessions');
const asks = () => calls.filter((c) => c.path.startsWith('/api/sessions-in-folder'));

beforeEach(() => { calls.length = 0; answer = () => ({}); useMatesConfirm.setState({ ask: null, hosts: 0 }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the wording', () => {
  it('names a session by its tmux name, with its own name when it has one, and says when it runs outside CodeWorks', () => {
    expect(mateName(mate())).toBe('cw-webapp-3');
    expect(mateName(mate({ name: 'Invoice fix' }))).toBe('Invoice fix (cw-webapp-3)');
    expect(mateName(mate({ name: 'cw-webapp-3' }))).toBe('cw-webapp-3');
    expect(mateName(mate({ tmux: undefined, outside: true }))).toBe('session abcdef12 (outside CodeWorks)');
  });
  it('one line per session: its state and its last change', () => {
    expect(mateLine(mate(), NOW)).toBe('cw-webapp-3 is running here (working; last change 2 min ago: server/src/x.ts)');
    expect(mateLine(mate({ status: 'needs_input', files: [], fileCount: 0 }), NOW)).toBe('cw-webapp-3 is running here (needs you; no file changes in the last hour)');
    expect(agoText(NOW - 10_000, NOW)).toBe('just now');
    expect(agoText(NOW - 3 * 3600_000, NOW)).toBe('3 hr ago');
  });
  it('reads the mates out of an answer, and none out of anything else', () => {
    expect(matesOf({ mates: [mate()] })).toHaveLength(1);
    expect(matesOf({})).toEqual([]);
    expect(matesOf(null)).toEqual([]);
  });
});

describe('asking the server', () => {
  it('sends the folder, the box and the conversation left out', async () => {
    answer = () => ({ mates: [mate()] });
    expect(await matesInFolder('/srv/www/webapp', 'pi', 'S1')).toHaveLength(1);
    expect(calls[0].path).toBe('/api/sessions-in-folder?folder=%2Fsrv%2Fwww%2Fwebapp&box=pi&except=S1');
    expect(await matesInFolder('')).toEqual([]);
    expect(calls).toHaveLength(1);
  });
  it('a failed call counts as nobody there', async () => {
    answer = () => { throw new Error('down'); };
    expect(await matesInFolder('/srv/www/webapp')).toEqual([]);
  });
});

describe('the question before a Resume', () => {
  it('with the dialog mounted, it waits for an answer there', async () => {
    useMatesConfirm.setState({ hosts: 1 });
    const p = confirmMates([mate()]);
    expect(useMatesConfirm.getState().ask?.mates).toHaveLength(1);
    answerMates(true);
    expect(await p).toBe(true);
    expect(useMatesConfirm.getState().ask).toBeNull();
  });
  it("without it (the phone layout, an extra screen), the browser's confirm box asks", async () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    expect(await confirmMates([mate()])).toBe(false);
    expect(String((ask.mock.calls[0] as unknown[])[0])).toContain('cw-webapp-3 is running here');
  });
  it('nobody there: nothing is asked', async () => {
    const ask = vi.fn(async () => false);
    expect(await resumeCheck('/srv/www/webapp', undefined, 'S1', ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('Resume (openOrContinue) with another session in the folder', () => {
  const ended = { id: 'S1', project: 'webapp', cwd: '/srv/www/webapp', status: 'done', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', host: 'pi' } as SessionView;
  beforeEach(() => {
    useApp.setState({ settings: { defaultEffort: 'high', remoteControl: false } as never, sessions: [ended] });
    answer = (p) => (p.startsWith('/api/sessions-in-folder') ? { mates: [mate()] } : { tmux: 'cw-x-1', sessionId: 'S1' });
  });
  it('asks first, on the same box, leaving the conversation itself out; Cancel starts nothing', async () => {
    const ask = vi.fn(async () => false);
    await openOrContinue({ id: 'S1', cwd: '/srv/www/webapp' }, { confirmMates: ask });
    expect(asks()[0].path).toBe('/api/sessions-in-folder?folder=%2Fsrv%2Fwww%2Fwebapp&box=pi&except=S1');
    expect((ask.mock.calls[0] as unknown[])[0]).toEqual([mate()]);
    expect(posts()).toEqual([]);
  });
  it('Resume anyway resumes it', async () => {
    await openOrContinue({ id: 'S1', cwd: '/srv/www/webapp' }, { confirmMates: async () => true });
    expect(posts()[0].body).toMatchObject({ resume: 'S1', project: '/srv/www/webapp', box: 'pi' });
  });
  it('alone in its folder: resumes without asking', async () => {
    answer = (p) => (p.startsWith('/api/sessions-in-folder') ? { mates: [] } : { tmux: 'cw-x-1', sessionId: 'S1' });
    const ask = vi.fn(async () => false);
    await openOrContinue({ id: 'S1', cwd: '/srv/www/webapp' }, { confirmMates: ask });
    expect(ask).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(1);
  });
});
