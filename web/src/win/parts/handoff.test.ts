import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SessionView } from '../../lib/types';

const calls: Array<{ path: string; body?: unknown }> = [];
let reply: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', () => ({ api: vi.fn(async (p: string, o: { body?: unknown } = {}) => { calls.push({ path: p, ...o }); return reply(p); }) }));
const { DEFAULT_HANDOFF_MODE, FRESH_NOTE_MS, HANDOFF_WATCH_MS, carriedOnNote, freshJustNow, fromHandoff, handoffFile, handoffPrompt, handoffStage, sendHandoff, startFromHandoff } = await import('./handoff');

beforeEach(() => { calls.length = 0; reply = () => ({}); });
afterEach(() => vi.restoreAllMocks());

describe('Handoff button prompt', () => {
  it('names a dated file and puts it next to the step checklist', () => {
    const at = new Date(2026, 9, 12, 7, 5); // local time, as a PC shows it
    expect(handoffFile(at)).toBe('handoff-2026-10-12-0705.md');
    const p = handoffPrompt(at);
    expect(p).toContain('Write handoff-2026-10-12-0705.md in the same folder as the step checklist file named in your system prompt');
    expect(p).toMatch(/^Handoff, please \(the owner pressed Handoff in CodeWorks\)/);
  });
  it('asks for a safe stopping point, the parts a new session needs, and its first prompt', () => {
    const p = handoffPrompt(new Date(2026, 0, 1, 23, 59));
    for (const part of ['Stop at a safe point', 'what is done', 'uncommitted', 'next steps', 'When / How / Who / ETA', 'open questions', 'how to check the work', 'first prompt for the new session']) {
      expect(p, part).toContain(part);
    }
    expect(handoffFile(new Date(2026, 0, 1, 23, 59))).toBe('handoff-2026-01-01-2359.md');
  });
});

const v = (extra: Partial<SessionView> = {}) => ({ id: 'S1', tmux: 'cw-shop-1', cwd: '/srv/www/shop', project: 'shop', status: 'idle', ...extra }) as SessionView;

describe('Handoff › continue here, fresh', () => {
  it('is the default way', () => {
    expect(DEFAULT_HANDOFF_MODE).toBe('fresh');
  });
  it('its request says the work carries on in this same session after a /clear, and wants no first prompt for a new one', () => {
    const at = new Date(2026, 9, 12, 7, 5);
    const p = handoffPrompt(at, 'fresh');
    expect(p).toMatch(/^Handoff, please \(the owner pressed Handoff in CodeWorks\)/);
    expect(p).toContain('Write handoff-2026-10-12-0705.md in the same folder as the step checklist file named in your system prompt');
    expect(p).toContain('clear it (/clear)');
    expect(p).toContain('continues here in this same session');
    expect(p).not.toContain('first prompt for the new session');
    for (const part of ['Stop at a safe point', 'what is done', 'uncommitted', 'next steps', 'When / How / Who / ETA', 'open questions', 'how to check the work']) expect(p, part).toContain(part);
  });
  it('once it went through, the cleared session shows "continued" for an hour', () => {
    const now = 10 * HANDOFF_WATCH_MS;
    const done = { file: '/f.md', askedAt: now - 9e5, writtenAt: now - 8e5, mode: 'fresh' as const, fresh: { state: 'done' as const, at: now - 60_000 } };
    expect(handoffStage(v({ handoff: done }), now)).toBe('continued');
    expect(handoffStage(v({ handoff: done }), now + FRESH_NOTE_MS)).toBeNull();
    // Still on its way, or failed: it is the written handoff (the failed one offers the new-session way).
    expect(handoffStage(v({ handoff: { ...done, fresh: undefined } }), now)).toBe('written');
    expect(handoffStage(v({ handoff: { ...done, fresh: { state: 'failed', at: now, why: 'x' } } }), now)).toBe('written');
  });
});

describe('Handoff › context alert after a fresh handoff', () => {
  const now = 10 * HANDOFF_WATCH_MS;
  const withFresh = (fresh: { state: 'waiting' | 'clearing' | 'done' | 'failed'; at: number }) => v({ handoff: { file: '/f.md', askedAt: 1, writtenAt: 2, mode: 'fresh', fresh } });
  it('leaves a session out while it is being cleared and for the hour after, then lets the alert work again', () => {
    expect(freshJustNow(v(), now)).toBe(false);
    expect(freshJustNow(withFresh({ state: 'clearing', at: now - 1000 }), now)).toBe(true);
    expect(freshJustNow(withFresh({ state: 'done', at: now - 1000 }), now)).toBe(true);
    expect(freshJustNow(withFresh({ state: 'done', at: now - FRESH_NOTE_MS - 1 }), now)).toBe(false);
    expect(freshJustNow(withFresh({ state: 'waiting', at: now }), now)).toBe(false);
    expect(freshJustNow(withFresh({ state: 'failed', at: now }), now)).toBe(false);
  });
});

describe('Handoff in one flow', () => {
  it('where a handoff stands: asked (for a day), written (for a day), carried on, or nothing', () => {
    const now = 10 * HANDOFF_WATCH_MS;
    expect(handoffStage(v(), now)).toBeNull();
    expect(handoffStage(v({ handoff: { file: '/f.md', askedAt: now - 60_000 } }), now)).toBe('asked');
    expect(handoffStage(v({ handoff: { file: '/f.md', askedAt: now - HANDOFF_WATCH_MS - 1 } }), now)).toBeNull(); // no longer watched
    expect(handoffStage(v({ handoff: { file: '/f.md', askedAt: now - HANDOFF_WATCH_MS - 60_000, writtenAt: now - HANDOFF_WATCH_MS } }), now)).toBe('written');
    // A file written a day ago that no session was started from is stale: no "Handoff written" line or Start any more.
    expect(handoffStage(v({ handoff: { file: '/f.md', askedAt: 1, writtenAt: now - HANDOFF_WATCH_MS - 1 } }), now)).toBeNull();
    expect(handoffStage(v({ handoff: { file: '/f.md', askedAt: 1, writtenAt: 2, next: 'S2' } }), now)).toBe('continued');
  });

  it('the alert menu\'s Handoff sends the same request as the button, then names its file for CodeWorks to watch', async () => {
    const at = new Date(2026, 9, 13, 9, 12);
    reply = () => ({ ok: true });
    expect(await sendHandoff(v(), at)).toBe('');
    // The file and way are noted first, so a refusal stops the request before it is typed.
    expect(calls.map((c) => c.path)).toEqual(['/api/sessions/S1/handoff', '/api/sessions/cw-shop-1/input']);
    // One click is "continue here, fresh": the request says the work goes on in this session, and the server is told the way.
    expect(calls[1].body).toEqual({ text: handoffPrompt(at, 'fresh'), submit: true, auto: true });
    expect(calls[0].body).toEqual({ file: 'handoff-2026-10-13-0912.md', mode: 'fresh' });
  });

  it('the other way, a new session, sends the older request unchanged and tells the server', async () => {
    const at = new Date(2026, 9, 13, 9, 12);
    reply = () => ({ ok: true });
    await sendHandoff(v(), at, 'new');
    expect(calls[1].body).toEqual({ text: handoffPrompt(at), submit: true, auto: true });
    expect(handoffPrompt(at, 'new')).toBe(handoffPrompt(at));
    expect(calls[0].body).toEqual({ file: 'handoff-2026-10-13-0912.md', mode: 'new' });
  });

  it('a handoff CodeWorks refuses types nothing: the server\'s words come back as the error', async () => {
    reply = (p) => { if (p.endsWith('/handoff')) throw Object.assign(new Error('This session has no step checklist (CodeWorks didn\'t start it).'), { status: 400 }); return { ok: true }; };
    await expect(sendHandoff(v())).rejects.toThrow(/no step checklist/);
    expect(calls.map((c) => c.path)).toEqual(['/api/sessions/S1/handoff']); // the request was never sent
  });

  it('a request that failed to send forgets the handoff just noted (that very one), so nothing waits a day for it', async () => {
    reply = (p) => {
      if (p.endsWith('/handoff')) return { handoff: { file: '/p/.codeworks/handoff-x.md', askedAt: 1234, mode: 'fresh' } };
      if (p.endsWith('/input')) throw Object.assign(new Error('CodeWorks is busy typing in this session.'), { status: 409 });
      return {};
    };
    await expect(sendHandoff(v())).rejects.toThrow(/busy typing/);
    expect(calls.map((c) => c.path)).toEqual(['/api/sessions/S1/handoff', '/api/sessions/cw-shop-1/input', '/api/sessions/S1/handoff?askedAt=1234']);
    expect(calls[2]).toMatchObject({ method: 'DELETE' });
    // A forget that fails itself never hides the send's own error.
    calls.length = 0;
    reply = (p) => { if (p.endsWith('/handoff')) return { handoff: { askedAt: 5 } }; throw new Error(p.includes('askedAt') ? 'forget failed' : 'send failed'); };
    await expect(sendHandoff(v())).rejects.toThrow('send failed');
  });

  it('a request that is in the input line but did not go keeps its handoff (Enter there still sends it)', async () => {
    reply = (p) => (p.endsWith('/handoff') ? { handoff: { askedAt: 77 } } : { ok: true, sent: false, warning: 'Look at the Terminal window.' });
    expect(await sendHandoff(v())).toBe('Look at the Terminal window.');
    expect(calls.some((c) => c.path.includes('askedAt'))).toBe(false);
  });

  it('says so when the request stayed in Claude\'s input line, and refuses a session not running in CodeWorks', async () => {
    reply = (p) => (p.endsWith('/input') ? { ok: true, sent: false, warning: 'Look at the Terminal window.' } : {});
    expect(await sendHandoff(v())).toBe('Look at the Terminal window.');
    calls.length = 0;
    expect(await sendHandoff(v({ tmux: undefined }))).toMatch(/only for sessions running in CodeWorks/);
    expect(calls).toEqual([]);
  });

  it('Start the new session opens New session over Home with the folder, the first message, the file and the old session', () => {
    const seen: unknown[] = [];
    const h = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('cw-new-session', h);
    startFromHandoff(v({ handoff: { file: '/srv/www/shop/.codeworks/handoff-x.md', askedAt: 1, writtenAt: 2 } }));
    startFromHandoff(v()); // nothing asked: nothing opens
    window.removeEventListener('cw-new-session', h);
    expect(seen).toEqual([{ home: true, folder: '/srv/www/shop', handoff: '/srv/www/shop/.codeworks/handoff-x.md', from: 'S1', prompt: expect.stringMatching(/^Read \/srv\/www\/shop\/\.codeworks\/handoff-x\.md first/) }]);
    expect(fromHandoff('/a/handoff-y.md', '/a')).toEqual({ folder: '/a', handoff: '/a/handoff-y.md', prompt: expect.any(String) }); // no session known
  });
});

describe('The note after carrying on from a handoff', () => {
  it('is null when everything moved, or the answer has no counts (a server from before jobs moved)', () => {
    expect(carriedOnNote({ moved: 3, left: 0, jobs: { moved: 5, left: 0 } })).toBeNull();
    expect(carriedOnNote({ moved: 1, left: 0 })).toBeNull();
    expect(carriedOnNote(null)).toBeNull();
    expect(carriedOnNote({ left: -1, jobs: { left: Number.NaN } })).toBeNull();
  });
  it('names the questions and the Up next jobs that stayed with the old session', () => {
    expect(carriedOnNote({ left: 3 })).toBe("The new session started. 3 of the old session's Ask AI questions didn't fit in the new list (20 can wait at once) and stayed with the old session.");
    // An answer without a cause (a server from before causes were given) names none: never the limit by default.
    expect(carriedOnNote({ left: 0, jobs: { moved: 50, left: 4 } })).toBe("The new session started. 4 of the old session's Up next jobs didn't move to the new session and stayed with the old session. Look at them in the old session's Up next window.");
    const both = carriedOnNote({ left: 2, jobs: { left: 1 } })!;
    expect(both).toContain('2 of the old session\'s Ask AI questions');
    expect(both).toContain("1 of the old session's Up next jobs didn't move");
    expect(both).toContain('Look at it in');
    expect(both.match(/The new session started\./g)).toHaveLength(1);
  });
  it("names the real cause for the Up next jobs that stayed: the limit, a save that failed, or one that began to go", () => {
    expect(carriedOnNote({ jobs: { moved: 1, left: 2, full: 2 } })).toBe("The new session started. 2 of the old session's Up next jobs didn't fit in the new session's Up next list (50 can wait at once) and stayed with the old session. Look at them in the old session's Up next window.");
    const unsaved = carriedOnNote({ jobs: { moved: 1, left: 2, unsaved: 2 } })!;
    expect(unsaved).toBe("The new session started. 2 of the old session's Up next jobs couldn't be moved (CodeWorks couldn't save the Up next lists) and stayed with the old session. Look at them in the old session's Up next window.");
    expect(unsaved).not.toMatch(/50/);
    expect(carriedOnNote({ jobs: { moved: 1, left: 1, began: 1 } })).toBe("The new session started. 1 of the old session's Up next jobs began to go in the old session as the others moved, so it stays there. Look at it in the old session's Up next window.");
    const mixed = carriedOnNote({ jobs: { left: 3, full: 2, began: 1 } })!;
    expect(mixed).toContain("2 of the old session's Up next jobs didn't fit");
    expect(mixed).toContain("1 of the old session's Up next jobs began to go");
    expect(mixed).toContain('Look at them in');
    // Causes adding up to more than stayed never overcount.
    expect(carriedOnNote({ jobs: { left: 1, full: 5, unsaved: 3 } })).toBe("The new session started. 1 of the old session's Up next jobs didn't fit in the new session's Up next list (50 can wait at once) and stayed with the old session. Look at it in the old session's Up next window.");
  });
  it("says plainly when the Up next jobs couldn't be moved at all, or the new session runs on another box", () => {
    expect(carriedOnNote({ moved: 2, left: 0, jobs: { moved: 0, left: 3, error: "The Up next jobs couldn't be moved; they stayed with the old session." } }))
      .toBe("The new session started. The Up next jobs couldn't be moved; they stayed with the old session. Look at them in the old session's Up next window.");
    expect(carriedOnNote({ jobs: { moved: 0, left: 0, error: "The Up next jobs couldn't be moved; they stayed with the old session." } }))
      .toBe("The new session started. The Up next jobs couldn't be moved; they stayed with the old session. Look in the old session's Up next window.");
    expect(carriedOnNote({ moved: 0, left: 0, jobs: { moved: 0, left: 0 }, elsewhere: true }))
      .toBe("The new session started. It runs on another box, so the old session's open Ask AI questions and Up next jobs stayed with the old session.");
  });
});
