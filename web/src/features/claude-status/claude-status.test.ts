import { describe, expect, it } from 'vitest';
import { isClaudeStatus, lineFor, type ClaudeStatus } from './text';

// The words. They say what Anthropic's page reports; never that the person's own server is fine, never "caused by".

const problem = (o: Partial<ClaudeStatus['status'] & object> = {}): ClaudeStatus => ({ kind: 'service', status: { state: 'problem', title: 'Elevated errors on Claude Code', since: Date.UTC(2026, 10, 2, 14, 2), checkedAt: 1, ...o } });

describe('the line', () => {
  it('a problem names the incident and when it began, and says the failure matches the report', () => {
    const l = lineFor(problem())!;
    expect(l.tone).toBe('problem');
    expect(l.short).toBe('Anthropic reports a problem');
    expect(l.full).toMatch(/^Anthropic reports a problem right now: Elevated errors on Claude Code, since .*\.$/);
    expect(lineFor(problem({ since: null }))!.full).toBe('Anthropic reports a problem right now: Elevated errors on Claude Code.');
    expect(lineFor(problem({ title: '' }))!.full).toContain('a problem with Claude Code or the Claude API');
  });

  it('nothing reported: says so, and that a status page can lag', () => {
    const l = lineFor({ kind: 'service', status: { state: 'ok', title: '', since: null, checkedAt: 1 } })!;
    expect(l.tone).toBe('info');
    expect(l.full).toBe("Anthropic's status page reports no problem with Claude Code or the Claude API right now (a status page can lag a few minutes behind).");
  });

  it('the page could not be read: nothing can be said', () => {
    for (const status of [{ state: 'unknown' as const, title: '', since: null, checkedAt: 1 }, null]) {
      expect(lineFor({ kind: 'service', status })!.full).toBe("Anthropic's status page could not be reached, so nothing can be said about an outage.");
    }
  });

  it('an account matter is Claude Code\'s own naming of it, and usually not an outage', () => {
    expect(lineFor({ kind: 'account', status: null, errorType: 'rate_limit' })!.full).toBe("Claude Code named this an account error (rate limit); that usually isn't an outage.");
    expect(lineFor({ kind: 'account', status: null })!.full).toBe("Claude Code named this an account error; that usually isn't an outage.");
  });

  it('"matches that report" only when the incident began before the failure', () => {
    const began = Date.UTC(2026, 10, 2, 14, 2);
    const at = (failedAt: number | null | undefined) => lineFor({ ...problem({ since: began }), failedAt }, Date.UTC(2026, 10, 2, 16, 0))!.full;
    expect(at(began + 60_000)).toContain('A failed turn like this one matches that report.');
    expect(at(began)).toContain('matches that report');
    expect(at(began - 60_000)).not.toContain('matches');
    expect(at(null)).not.toContain('matches');
    expect(at(undefined)).not.toContain('matches');
    // no start time given: nothing to compare, so nothing is claimed
    expect(lineFor({ ...problem({ since: null }), failedAt: began }, began)!.full).not.toContain('matches');
  });

  it('an incident that did not begin today shows its date', () => {
    const now = Date.UTC(2026, 10, 2, 16, 0);
    const today = lineFor(problem({ since: Date.UTC(2026, 10, 2, 14, 2) }), now)!.full;
    const earlier = lineFor(problem({ since: Date.UTC(2026, 9, 30, 14, 2) }), now)!.full;
    expect(earlier).toMatch(/since [A-Z][a-z]{2} \d{1,2}, /);
    expect(today).not.toMatch(/since [A-Z][a-z]{2} \d{1,2}, /);
  });

  it('no failure, no line; and no line ever says the server is fine or that an incident caused the failure', () => {
    expect(lineFor(null)).toBeNull();
    expect(lineFor({ kind: 'none', status: null })).toBeNull();
    const all = [problem(), { kind: 'service', status: { state: 'ok', title: '', since: null, checkedAt: 1 } }, { kind: 'account', status: null }, { kind: 'service', status: null }] as ClaudeStatus[];
    for (const a of all) expect(lineFor(a)!.full).not.toMatch(/server is fine|caused by|your server/i);
  });

  it('only an answer shaped like one is drawn', () => {
    expect(isClaudeStatus({ kind: 'none', status: null })).toBe(true);
    expect(isClaudeStatus({ kind: 'account', status: null })).toBe(true);
    expect(isClaudeStatus(problem())).toBe(true);
    for (const bad of [null, 'x', {}, { kind: 'service' }, { kind: 'service', status: { state: 'maybe', title: '' } }, { kind: 'other', status: null }]) expect(isClaudeStatus(bad)).toBe(false);
  });
});
