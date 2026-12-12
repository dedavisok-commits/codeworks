import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionView } from '../../lib/types';

// Sessions on other boxes in the web app. Invented stand-ins only.
const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return { tmux: 'cw-x-1', sessionId: 'S1' }; }) };
});
vi.mock('../workbook', () => ({ useWorkbook: { getState: () => ({ open: async () => undefined }) } }));
vi.mock('../nav', () => ({ go: () => undefined }));

const { boxLabel, statusText, readyBoxes, boxProjectsOf, notOnBoxYet, BOX_BLOCKED_VIEWS } = await import('./boxes');
const { openOrContinue } = await import('./actions');
const { useApp } = await import('../../store/app');

describe('boxes', () => {
  it("boxLabel: the name from Settings, else the box's id", () => {
    expect(boxLabel([{ id: 'lamp2', label: 'Lamp two' }], 'lamp2')).toBe('Lamp two');
    expect(boxLabel([{ id: 'lamp2', label: '  ' }], 'lamp2')).toBe('lamp2');
    expect(boxLabel(undefined, 'den')).toBe('den');
  });

  it('statusText: "Box unreachable" only for a box session whose box is down', () => {
    expect(statusText({ status: 'working', host: 'lamp2', hostDown: true })).toBe('Box unreachable');
    expect(statusText({ status: 'working', host: 'lamp2' })).toBe('Working');
    expect(statusText({ status: 'needs_input', hostDown: true })).toBe('Needs you');
  });

  it('readyBoxes: only those both prepared and connected, in Settings order', () => {
    const boxes = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }, { id: 'd', label: 'D' }];
    const st = [{ id: 'd', connected: true, prepared: true }, { id: 'b', connected: false, prepared: true }, { id: 'c', connected: true, prepared: false }, { id: 'a', connected: true, prepared: true }];
    expect(readyBoxes(boxes, st).map((b) => b.id)).toEqual(['a', 'd']);
    expect(readyBoxes(boxes, undefined)).toEqual([]);
  });

  it('boxProjectsOf: a list or { projects }, absolute paths only, anything malformed left out', () => {
    expect(boxProjectsOf([{ name: 'a', path: '/p/a' }, { name: 'b', path: 'rel' }, { name: 3, path: '/x' }, null])).toEqual([{ name: 'a', path: '/p/a' }]);
    expect(boxProjectsOf({ projects: [{ name: 'a', path: '/p/a' }] })).toEqual([{ name: 'a', path: '/p/a' }]);
    expect(boxProjectsOf({ error: 'nope' })).toEqual([]);
  });

  it("names the windows that read the session's folder, and not the ones that don't", () => {
    for (const k of ['files', 'changes', 'notepad', 'ideas', 'waitingonyou', 'devconsole', 'artifacts', 'flowchart', 'plan', 'mods', 'style', 'design', 'rules', 'preview', 'browser']) expect(BOX_BLOCKED_VIEWS.has(k)).toBe(true);
    for (const k of ['conversation', 'status', 'todo', 'timeline', 'activity', 'askclaude', 'terminal']) expect(BOX_BLOCKED_VIEWS.has(k)).toBe(false);
    expect(notOnBoxYet('Lamp two')).toBe('Not available for sessions on Lamp two yet');
  });
});

describe('Resume of a session on another box', () => {
  const ended = (host?: string) => ({ id: 'S1', project: 'p', cwd: '/home/dev/work/p', status: 'done', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...(host ? { host } : {}) }) as unknown as SessionView;
  beforeEach(() => { calls.length = 0; useApp.setState({ settings: null }); });
  /** The start itself (Resume first asks which other sessions are in the folder: folderMates.ts). */
  const posted = () => calls.find((c) => c.path === '/api/sessions')!;

  it('resumes on its box, never at the same path on this server', async () => {
    useApp.setState({ sessions: [ended('lamp2')] });
    await openOrContinue({ id: 'S1', cwd: '/home/dev/work/p' });
    expect(posted()).toMatchObject({ path: '/api/sessions', body: { box: 'lamp2', project: '/home/dev/work/p', resume: 'S1' } });
  });

  it('a this server session resumes as before, with no box', async () => {
    useApp.setState({ sessions: [ended()] });
    await openOrContinue({ id: 'S1', cwd: '/home/dev/work/p' });
    expect('box' in (posted().body as object)).toBe(false);
  });
});
