import type { KV } from '../lib/db.js';
import type { SessionView } from '../lib/state.js';
import { trackerFor, type Progress } from './todo.js';

export type { Meter, Progress } from './todo.js';

/**
 * Progress meters (SPEC-2.0): current task (Claude's step checklist, or its own to-do list) and whole plan (PLAN.md), each
 * with an estimate that says how it was worked out (etaBasis). The To-do & plan tracker (services/todo.ts) does the work;
 * this stays the /progress route's way in.
 */
export class ProgressTracker {
  constructor(private kv: KV) {}

  compute(v: SessionView, planFile: string | null, now = Date.now(), projectRoot?: string): Progress {
    return trackerFor(this.kv).meters(v, planFile, now, projectRoot);
  }
}
