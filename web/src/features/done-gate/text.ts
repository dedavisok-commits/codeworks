import type { CheckResult, DoneSpec, DoneStatus, Report } from './types';

/** The words the Done gate's screens use (pure, so the tests can read them). */

export function agoText(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** How long something has been going, for "(… so far)": seconds under a minute, never "just now". */
export function forText(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  return s < 60 ? `${s} s` : agoText(ts, now).replace(' ago', '');
}

export const STATE_WORD: Record<Report['state'], string> = { running: 'running', passed: 'passed', failed: 'failed', incomplete: "didn't finish" };
export const CHECK_WORD: Record<CheckResult['state'], string> = { passed: 'passed', failed: 'failed', skipped: 'skipped', incomplete: "didn't finish" };
export const OUTCOME_WORD: Record<NonNullable<Report['outcome']>, string> = {
  blocked: 'Claude was sent back', 'handed-back': 'handed back to you', passed: 'the turn ended', 'not-finished': 'the turn ended (checks not finished)', accepted: 'accepted anyway',
};

/** What the file asks for, one line per item, as the Done tab shows it. */
export function specLines(s: DoneSpec): Array<{ label: string; value: string; byClaude?: boolean }> {
  return [
    { label: 'Tests', value: s.test ?? 'none' },
    { label: 'Lint', value: s.lint ?? 'none' },
    { label: 'Style guide check', value: s.style ? 'yes' : 'no' },
    { label: 'Requirements marked met', value: s.requirements ? 'yes (marked by Claude, not checked by CodeWorks)' : 'no', byClaude: true },
    { label: 'Commands may write in the project', value: s.writable ? 'yes' : 'no (the project is read-only to them)' },
    { label: 'Send-backs before it is handed to you', value: String(s.tries) },
    { label: 'Minutes for all the checks', value: String(s.minutes) },
  ];
}

/** The one line of the To-do & plan window's Done row. */
export function rowText(d: DoneStatus, now = Date.now()): string {
  if (!d.approved) return d.file.exists ? 'not set up: approve done.md in the Plan window, Done tab' : 'not set up: no done.md yet (Plan window, Done tab)';
  const state = d.enabled ? 'on' : 'off';
  if (d.running) return `${state}, checking now`;
  if (d.handBack) {
    const k = d.handBack.kind;
    return `${state}, ${k === 'needs-approval' ? 'needs your approval again' : k === 'did-not-finish' ? "the checks didn't finish" : 'handed back to you'}: ${d.handBack.failing.join('; ')}`;
  }
  const last = d.reports[0];
  if (!last) return `${state}, no check yet`;
  const outcome = last.outcome ? `, ${OUTCOME_WORD[last.outcome]}` : '';
  return `${state}, last check ${STATE_WORD[last.state]} ${agoText(last.endedAt ?? last.at, now)}${outcome}`;
}

/** What an approval covers, in plain words (the Done tab shows this beside its Approve button). */
export function coverText(files: string[], capped = false): string {
  const list = files.length ? `: ${files.join(', ')}` : ' (none of these files exist in the project)';
  return `Approving covers the command text above and the files it runs${list}.${capped ? ' There are more such files than the gate can pin, so some are not covered.' : ''} If one of those changes (a package.json script, a Makefile, a script the command names, a test runner's config), the gate stops running and asks you again. It does not cover the code being tested, the tests, or the packages installed: Claude can change what a run does by editing any of those, or a script the command calls. The sandbox is the real limit: the commands run with no network, with the project read-only unless writable is yes, and with none of CodeWorks' keys.`;
}

/** The line that says the hand-back is about an approval, not about failing checks. */
export const DID_NOT_FINISH_WORD = "The checks did not finish, so nothing was checked this turn:";
export const NEEDS_APPROVAL_WORD = 'The checks did not run: a file their commands depend on changed since you approved.';

export function errorText(e: unknown): string { return e instanceof Error ? e.message : String(e); }
