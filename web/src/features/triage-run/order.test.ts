import { describe, expect, it } from 'vitest';
import type { SessionView } from '../../lib/types';
import type { WaitingItem } from '../../win/parts/waiting';

const { useApp } = await import('../../store/app');
const O = await import('./order');

const sess = (id: string, at: number, extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, name: `cw-${id}`, project: 'alpha', cwd: '/home/dev/projects/alpha', status: 'needs_input', since: at, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: at, source: 'codeworks',
  needs: { kind: 'permission_request', message: 'Allow: Bash(npm install)', tool: 'Bash', at }, ...extra,
} as SessionView);
const item = (key: string, since: number, kind: WaitingItem['kind'] = 'answer'): WaitingItem => ({ key, kind, text: key, project: 'alpha', since, basis: 'added' });

describe('the order of a walk', () => {
  it('the longest wait first, sessions and other items together; ties are stable', () => {
    useApp.setState({ showHidden: false });
    const stops = O.buildStops([sess('late', 500), sess('old', 100)], [item('mid', 300), item('tie', 100)], {});
    expect(stops.map((s) => s.key)).toEqual([
      'session:old:100', 'item:tie', 'item:mid', 'session:late:500',
    ]);
    // the same input in another order gives the same walk
    expect(O.buildStops([sess('old', 100), sess('late', 500)], [item('tie', 100), item('mid', 300)], {}).map((s) => s.key)).toEqual(stops.map((s) => s.key));
  });

  it('leaves out what Home leaves out: hidden and test sessions (until Show them), cleared ones, sessions that do not wait, an unreachable box', () => {
    useApp.setState({ showHidden: false });
    const all = [
      sess('ok', 10), sess('hid', 20, { hidden: true }), sess('test', 30, { test: true }), sess('cleared', 40), sess('working', 50, { status: 'working' }),
      sess('box', 60, { host: 'b1', hostDown: true }), sess('boxup', 70, { host: 'b1' }),
    ];
    expect(O.buildStops(all, [], { cleared: 100 }).map((s) => s.key)).toEqual(['session:ok:10', 'session:boxup:70']);
    useApp.setState({ showHidden: true });
    expect(O.buildStops(all, [], { cleared: 100 }).map((s) => s.key)).toEqual(['session:ok:10', 'session:hid:20', 'session:boxup:70']);
    useApp.setState({ showHidden: false });
  });

  it('a permission is told from a question, and a console job counts as a permission', () => {
    const q = sess('q', 1, { needs: { kind: 'permission_request', message: 'Claude is asking you a question', tool: 'AskUserQuestion', at: 1 } as never });
    const stops = O.buildStops([sess('p', 2), q], [item('c', 3, 'console'), item('a', 4)], {});
    const by = Object.fromEntries(stops.map((s) => [s.key, s.permission]));
    expect(by).toEqual({ 'session:q:1': false, 'session:p:2': true, 'item:c': true, 'item:a': false });
  });

  it('a stop is dealt with when its session ends, stops waiting, or waits for something new', () => {
    const [stop] = O.buildStops([sess('s', 100)], [], {});
    expect(O.resolved(stop, [sess('s', 100)], new Set())).toBe(false);
    expect(O.resolved(stop, [sess('s', 100, { status: 'working' })], new Set())).toBe(true);
    expect(O.resolved(stop, [], new Set())).toBe(true);
    expect(O.resolved(stop, [sess('s', 900)], new Set())).toBe(true); // a NEW question from the same session is a new stop
    const [it] = O.buildStops([], [item('x', 1)], {});
    expect(O.resolved(it, [], new Set())).toBe(false);
    expect(O.resolved(it, [], new Set([it.key]))).toBe(true);
  });

  it('arrivals counts sessions that began waiting after the walk was frozen, nothing else', () => {
    const stops = O.buildStops([sess('a', 1)], [], {});
    expect(O.arrivals(stops, [sess('a', 1), sess('b', 2)], {})).toBe(1);
    expect(O.arrivals(stops, [sess('a', 1)], {})).toBe(0);
  });

  it('nextOpen finds the next stop that still waits', () => {
    const stops = O.buildStops([sess('a', 1), sess('b', 2), sess('c', 3)], [], {});
    expect(O.nextOpen(stops, 0, (s) => s.key.includes(':b:'))).toBe(2);
    expect(O.nextOpen(stops, 2, () => false)).toBe(-1);
  });

  it('only a CLEAR question is a question; everything CodeWorks cannot name is drawn as a permission', () => {
    const wait = (needs: object, extra: Partial<SessionView> = {}) => sess('x', 1, { needs: needs as never, ...extra });
    const q = (v: Pick<SessionView, 'needs' | 'running'>) => O.clearlyQuestion(v);
    expect(q(wait({ kind: 'permission_request', tool: 'AskUserQuestion', message: 'x', at: 1 }))).toBe(true);
    expect(q(wait({ kind: 'permission_request', message: 'Claude asks: which one? (AskUserQuestion)', at: 1 }))).toBe(true);
    expect(q(wait({ kind: 'elicitation', message: 'A server asks', at: 1 }))).toBe(true);
    expect(q(wait({ kind: 'ask_screen', message: 'Claude is asking you a question', at: 1 }))).toBe(true);
    expect(q(wait({ kind: 'permission_request', message: 'Claude needs input', at: 1 }, { running: { question: 'Which database?' } as never }))).toBe(true);
    // permissions, and what can't be told
    expect(q(wait({ kind: 'permission_request', tool: 'Bash', message: 'Allow: Bash(rm -rf build)', at: 1 }))).toBe(false);
    expect(q(wait({ kind: 'permission_request', message: 'Allow: AskUserQuestion-tool-looking text (AskUserQuestion)', at: 1 }))).toBe(false); // an "Allow:" is a permission even when its words name the tool
    expect(q(wait({ kind: 'permission_request', tool: 'Bash', message: 'Allow: Bash', at: 1 }, { running: { question: 'x' } as never }))).toBe(false); // a tool named: not a question
    expect(q(wait({ kind: 'screen_prompt', message: 'Allow: Bash(npm i)', at: 1 }, { running: { question: 'x' } as never }))).toBe(false);
    expect(q(wait({ kind: 'permission_prompt', message: 'Claude needs your permission to use Bash', at: 1 }))).toBe(false); // the Notification hook's
    expect(q(wait({ kind: 'trust', message: 'Do you trust the files in this folder?', at: 1 }))).toBe(false); // the folder-trust question
    expect(q(wait({ kind: 'blocked', message: 'Background session is waiting for you', at: 1 }))).toBe(false);
    expect(q(wait({ kind: 'something_new', message: '', at: 1 }))).toBe(false);
    expect(q({ needs: undefined, running: undefined })).toBe(false);
    const stops = O.buildStops([wait({ kind: 'permission_prompt', message: 'm', at: 5 })], [], {});
    expect(stops[0].permission).toBe(true);
  });

  it('a session Home would not list as live (finished, or outside CodeWorks and quiet for an hour) is not in the walk; liveOnes is win/Shell liveSessions', async () => {
    useApp.setState({ showHidden: false });
    const now = Date.now();
    const stale = sess('stale', 10, { tmux: undefined, lastEventAt: now - 2 * 3600_000 });
    const recentOutside = sess('recent', 20, { tmux: undefined, lastEventAt: now - 60_000 });
    const done = sess('done', 30, { status: 'done' });
    expect(O.buildStops([stale, recentOutside, sess('ok', 40), done], [], {}).map((s) => s.key)).toEqual(['session:recent:20', 'session:ok:40']);
    const { liveSessions } = await import('../../win/Shell');
    const all = [stale, recentOutside, sess('ok', 40), done, sess('w', 50, { status: 'working' }), sess('wo', 60, { status: 'working', tmux: undefined, lastEventAt: now - 5 * 3600_000 })];
    expect(O.liveOnes(all, now).map((v) => v.id)).toEqual(liveSessions(all).map((v) => v.id));
  });
});
