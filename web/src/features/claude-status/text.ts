/**
 * The words of "Is it me or the service?", built from the server's answer (server/src/features/claude-status). It says
 * what Anthropic's page reports and since when; it never says the person's own server is fine (CodeWorks cannot know that)
 * and never says an incident "caused" a failure.
 */
export interface StatusAnswer { state: 'ok' | 'problem' | 'unknown'; title: string; since: number | null; checkedAt: number }
export interface ClaudeStatus {
  kind: 'none' | 'account' | 'service';
  status: StatusAnswer | null;
  /** When the failure the line is about happened. */
  failedAt?: number | null;
  /** account: Claude Code's own name for the error. */
  errorType?: string | null;
}

/** The server's answer, when it is shaped like one (anything else is not drawn). */
export function isClaudeStatus(v: unknown): v is ClaudeStatus {
  const a = v as Partial<ClaudeStatus> | null;
  if (!a || typeof a !== 'object' || (a.kind !== 'none' && a.kind !== 'account' && a.kind !== 'service')) return false;
  if (a.kind !== 'service') return true;
  const s = a.status as Partial<StatusAnswer> | null | undefined;
  return !!s && typeof s === 'object' && (s.state === 'ok' || s.state === 'problem' || s.state === 'unknown') && typeof s.title === 'string';
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** A time of day, with the date when it is not from today (an incident that began yesterday must not read as this afternoon). */
export function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  const n = new Date(now);
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return today ? clock(t) : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(t)}`;
}

export interface Line {
  /** A few words, for the top bar's button. */
  short: string;
  /** The whole sentence. */
  full: string;
  /** 'problem': the page reports one; the rest are plain information. */
  tone: 'problem' | 'info';
}

/** The line for an answer, or null when there is nothing to say (no failure points at the service or the account). */
export function lineFor(a: ClaudeStatus | null, now = Date.now()): Line | null {
  if (!a || a.kind === 'none') return null;
  if (a.kind === 'account') {
    const named = a.errorType ? ` (${a.errorType.replace(/_/g, ' ')})` : '';
    return { short: 'This looks like an account matter', full: `Claude Code named this an account error${named}; that usually isn't an outage.`, tone: 'info' };
  }
  const s = a.status;
  if (!s || s.state === 'unknown') {
    return { short: "Anthropic's status page can't be reached", full: "Anthropic's status page could not be reached, so nothing can be said about an outage.", tone: 'info' };
  }
  if (s.state === 'problem') {
    const since = s.since !== null ? `, since ${when(s.since, now)}` : '';
    // "Matches that report" only when the incident began before the failure: one that began after it can't be what failed it.
    const matches = s.since !== null && typeof a.failedAt === 'number' && a.failedAt >= s.since ? ' A failed turn like this one matches that report.' : '';
    return {
      short: 'Anthropic reports a problem',
      full: `Anthropic reports a problem right now: ${s.title || 'a problem with Claude Code or the Claude API'}${since}.${matches}`,
      tone: 'problem',
    };
  }
  return {
    short: 'Anthropic reports no problem',
    full: "Anthropic's status page reports no problem with Claude Code or the Claude API right now (a status page can lag a few minutes behind).",
    tone: 'info',
  };
}
