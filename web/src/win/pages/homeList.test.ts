import { describe, it, expect } from 'vitest';
import { isRunning, keepRow, rowState, sortRows, type RowState } from './Home';
import type { SessionView } from '../../lib/types';

const rows = [
  { id: 'a', project: 'zeta', name: 'Bravo', at: 50, st: 'ended' as RowState },
  { id: 'b', project: 'alpha', name: 'alpha', at: 10, st: 'open' as RowState },
  { id: 'c', project: 'alpha', name: 'Charlie', at: 40, st: 'needs' as RowState },
  { id: 'd', project: 'mid', name: 'delta', at: 30, st: 'open' as RowState },
];
const st = (r: (typeof rows)[number]) => r.st;
const ids = (x: typeof rows) => x.map((r) => r.id).join('');

describe('Home session list: Show and Sort', () => {
  it('Show: Open includes the ones that need you; Needs you and Ended are only those', () => {
    expect(rows.filter((r) => keepRow('all', r.st)).length).toBe(4);
    expect(ids(rows.filter((r) => keepRow('open', r.st)))).toBe('bcd');
    expect(ids(rows.filter((r) => keepRow('needs', r.st)))).toBe('c');
    expect(ids(rows.filter((r) => keepRow('ended', r.st)))).toBe('a');
  });
  it('Sort: Open first (needs you, open, ended; newest first in each), newest, project, name', () => {
    const sort = (o: Parameters<typeof sortRows>[1]) => ids(sortRows(rows, o, st, (r) => r.name, (r) => r.at));
    expect(sort('open')).toBe('cdba');
    expect(sort('recent')).toBe('acdb');
    expect(sort('project')).toBe('cbda');
    expect(sort('name')).toBe('bacd');
  });
  it("a session in a CodeWorks pane is open however long it has been idle; one elsewhere only for 3 hours", () => {
    const now = 1_000_000_000;
    const view = (x: Partial<SessionView>) => ({ id: 's', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: now, source: 'codeworks', ...x }) as SessionView;
    const overnight = now - 10 * 3600_000;
    expect(rowState(view({ tmux: 'cw-p-1', lastEventAt: overnight }), now)).toBe('open');
    expect(rowState(view({ tmux: 'cw-p-1', lastEventAt: overnight, status: 'needs_input' }), now)).toBe('needs');
    expect(rowState(view({ lastEventAt: overnight }), now)).toBe('ended'); // elsewhere, silent for hours
    expect(rowState(view({ lastEventAt: now - 3600_000 }), now)).toBe('open');
    expect(rowState(view({ tmux: 'cw-p-1', status: 'done' }), now)).toBe('ended');
    expect(rowState(undefined, now)).toBe('ended');
    expect(isRunning(view({ tmux: 'cw-p-1', lastEventAt: overnight }), now)).toBe(true);
  });
});
