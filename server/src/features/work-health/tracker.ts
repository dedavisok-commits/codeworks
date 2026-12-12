import { ActivityClock, sessionKey } from '../../lib/activity.js';
import type { CwEvent } from '../../lib/events.js';
import { commandKind, testsPassed } from '../../lib/errorParse.js';
import { MAX_WAIT_MS, type Sample } from './calc.js';

/**
 * Work health: turns the hook events CodeWorks already gets into small samples, as they come (and again from the stored
 * events when it starts). Per session it remembers when the turn began, when Claude last stopped, and whether the last test
 * command of the turn passed. Nothing about a prompt, a command or a file is kept: a sample is a kind, a time, a number and the id
 * of the event it came from. Working time is lib/activity.ts's own, the same rules the To-do & plan window uses (time waiting
 * for the owner, and nights nobody worked, do not count).
 */

export interface SessionInfo {
  /** The project folder (real path) the session was started in, or null when it is in none. */
  project: string | null;
  /** Left out of the figures: a test session, a helper, an interview, a session on another box. */
  skip: boolean;
}

interface Turn { promptAt: number; test: 'pass' | 'fail' | null }
interface Mem { turn: Turn | null; stopAt: number | null }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export class Tracker {
  private clock = new ActivityClock();
  private mem = new Map<string, Mem>();
  private seen = 0;

  /** `info`: what is known of a session (where it works, and whether it counts). */
  constructor(private info: (e: CwEvent) => SessionInfo) {}

  /** Folds in one event; returns the samples it completes, each with its project. */
  note(e: CwEvent): Array<{ project: string; sample: Sample }> {
    if (!e.session_id || e.host) return [];
    this.clock.note(e); // working time needs every hook event, counted or not
    if (++this.seen % 2000 === 0) this.clock.prune(e.ts);
    const out: Array<{ project: string; sample: Sample }> = [];
    if (e.agent !== 'main') return out;
    const m = this.mem.get(e.session_id) ?? { turn: null, stopAt: null };
    this.mem.set(e.session_id, m);
    const p = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Record<string, unknown>;
    const put = (project: string | null, sample: Sample) => { if (project) out.push({ project, sample }); };

    switch (e.kind) {
      case 'prompt': {
        const prompt = str(p.prompt);
        if (prompt.startsWith('<task-notification>')) break; // a background task's note is not the owner speaking
        const i = this.info(e);
        if (!i.skip) {
          // The time since Claude stopped, until the owner spoke again (lunch included: it is time waiting on him, not review in the pull request sense).
          if (m.stopAt !== null && e.ts > m.stopAt && e.ts - m.stopAt <= MAX_WAIT_MS) put(i.project, { kind: 'wait', at: e.ts, value: e.ts - m.stopAt, ref: String(e.id) });
          // The Before and after comparison asks Claude to fix what the owner said was not right with a prompt starting "Not yet:".
          if (prompt.startsWith('Not yet:')) put(i.project, { kind: 'not-yet', at: e.ts, value: 1, ref: String(e.id) });
        }
        m.turn = { promptAt: e.ts, test: null };
        m.stopAt = null;
        break;
      }
      case 'post_tool_use':
      case 'tool_failure': {
        if (!m.turn || str(p.tool_name) !== 'Bash') break;
        const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
        if (input.run_in_background === true) break; // its "result" only says it started: the tests' outcome is not known here
        if (commandKind(str(input.command)) !== 'test') break;
        if (e.kind === 'post_tool_use') m.turn.test = 'pass';
        else {
          // Only a real failure of the tests: an exit code (a denied call, or a command that failed for another reason, is not one), and not
          // a run whose own summary says it passed (a `git stash pop` after a green run exits non-zero).
          const err = str(p.error);
          if (/^Exit code \d+/.test(err) && !testsPassed(err)) m.turn.test = 'fail';
        }
        break;
      }
      case 'stop': {
        m.stopAt = e.ts;
        const t = m.turn;
        m.turn = null;
        if (!t) break;
        const i = this.info(e);
        if (i.skip) break;
        const work = this.clock.workMs(sessionKey(e.session_id), t.promptAt, e.ts, e.ts);
        if (work > 0) put(i.project, { kind: 'done', at: e.ts, value: work, ref: String(e.id) });
        put(i.project, { kind: t.test === 'pass' ? 'tests-pass' : t.test === 'fail' ? 'tests-fail' : 'tests-none', at: e.ts, value: 1, ref: String(e.id) });
        break;
      }
      case 'session_start': {
        if (str(p.source) !== 'compact') { m.turn = null; m.stopAt = null; }
        break;
      }
      case 'session_end': case 'cw_session_failed': {
        this.mem.delete(e.session_id); // nothing more to remember of a session that ended (a resumed one starts afresh)
        break;
      }
    }
    return out;
  }
}
