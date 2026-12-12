import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { grew, parse } from './ratchet';
import { readBaseline, REPO_ROOT } from './baselineFile';

/**
 * A branch may only shrink the saved list. The ratchet in a normal run only compares with the branch's own file, so
 * the file itself could be edited, deleted and re-taken to grow. This reads main's copy (`git show main:e2e/a11y/baseline.json`)
 * and fails on any problem line the branch's file has that main's doesn't. It does nothing on main itself, when main has no
 * list yet, when there is no main branch to read (a copy without git), and across a new axe-core version (a re-take).
 */
function mainsCopy(): string | null {
  try {
    return execFileSync('git', ['show', 'main:e2e/a11y/baseline.json'], { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return null; }
}

describe('the saved list against main', () => {
  it('has no problem line main\'s copy lacks', () => {
    const text = mainsCopy();
    const mine = readBaseline();
    if (text === null || mine === null) return;
    let main;
    try { main = parse(text); } catch { return; } // main's list is in an older format: nothing to compare yet
    const added = grew(main, mine);
    expect(added.map((a) => `${a.key}: ${a.problem}`), 'a branch may only shrink e2e/a11y/baseline.json; these lines are not on main').toEqual([]);
  });
});
