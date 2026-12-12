import type { SessionRuns } from './runs.js';

/**
 * What a proof packet did NOT verify, worked out by rules from the evidence itself, never from what Claude said:
 * no tests, tests older than the last edit, a run that failed or whose result couldn't be read, no page looked at, changes not
 * committed, and the log being gone. A packet never grades the work.
 */
export interface Evidence {
  runs: SessionRuns;
  /** Pictures taken and recording frames kept for the packet. */
  pictures: number;
  frames: number;
  /** Files that differ from the session's starting commit, and how many of them aren't committed. */
  changed: number;
  uncommitted: number;
}

export function notVerified(e: Evidence): string[] {
  const out: string[] = [];
  if (!e.runs.read) out.push("Claude Code's log of this session is gone or couldn't be read, so its test and build runs aren't known.");
  const tests = e.runs.runs.filter((r) => r.kind === 'test');
  const builds = e.runs.runs.filter((r) => r.kind === 'build');
  if (e.runs.read && !tests.length) out.push('No tests were run in this session.');
  const lastTest = tests.reduce((m, r) => Math.max(m, r.at), 0);
  if (tests.length && e.runs.lastEditAt !== null && lastTest < e.runs.lastEditAt) out.push('The tests last ran before the last edit, so they did not run on the final code.');
  for (const r of e.runs.runs) {
    if (r.result === 'failed') out.push(`The last ${r.kind === 'test' ? 'test' : 'build'} run of "${r.label}" failed.`);
    else if (r.result === 'unknown') out.push(`"${r.label}" finished, but CodeWorks couldn't read whether its tests passed (a test runner it doesn't know).`);
  }
  if (e.runs.read && !builds.length && e.runs.edits > 0) out.push('No build or type check was run.');
  if (!e.pictures && !e.frames) out.push('No page was looked at: there is no recording and no picture.');
  if (e.uncommitted) out.push(`${e.uncommitted} changed file${e.uncommitted === 1 ? ' is' : 's are'} not committed yet.`);
  return out;
}
