import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePrompt } from '../src/lib/prompt.js';
import { promptKey, startScreenWatch, type ScreenPrompt, type ScreenWatchSession } from '../src/services/remote/screenWatch.js';
import { HostUnreachable } from '../src/services/remote/ssh.js';

// Needs-you for box sessions from their screens: stand-in boxes only, nothing is reached.
// The screens are the shapes parsePrompt's own tests use: an idle Claude (fixtures/idle-screen.txt), a permission
// question (numbered, ❯ on the highlighted answer) and the folder-trust question (two unnumbered rows, hint last).

const IDLE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'idle-screen.txt'), 'utf8');
const PERMISSION = IDLE.replace(/\n─+[^\n]*\n❯[^\n]*\n─+\n[^\n]*\n?$/, '\n' + [
  '────────────────────────────────────────', ' Bash command', '   rm -rf build', ' Do you want to proceed?',
  ' ❯ 1. Yes', "   2. Yes, and don't ask again", '   3. No', '', ' Esc to cancel · Tab to amend'].join('\n'));
const PERMISSION_ON_NO = PERMISSION.replace(' ❯ 1. Yes', '   1. Yes').replace('   3. No', ' ❯ 3. No');
const OTHER_PERMISSION = PERMISSION.replace('rm -rf build', 'npm publish');
const RULE = '─'.repeat(200);
const TRUST = ['', RULE, ' Accessing workspace:', '', ' /home/cwbox/projects/blog', '', " Claude Code'll be able to read, edit, and execute files here.",
  '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel', ...Array<string>(10).fill('')].join('\n');

const INTERVAL = 3000;

/** A stand-in for the boxes: each tmux name's screen, which hosts are down, and every read in order. */
function boxes() {
  const screens = new Map<string, string>();
  const down = new Set<string>();
  const hostOf = new Map<string, string>();
  const reads: string[] = [];
  let inFlight = 0, maxInFlight = 0;
  const inFlightBy = new Map<string, number>();
  let maxPerSession = 0;
  /** A read for this tmux name waits until released. */
  const held = new Map<string, Array<() => void>>();
  const hold = new Set<string>();
  const screen = vi.fn(async (tmux: string) => {
    reads.push(tmux);
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    inFlightBy.set(tmux, (inFlightBy.get(tmux) ?? 0) + 1); maxPerSession = Math.max(maxPerSession, inFlightBy.get(tmux)!);
    try {
      if (hold.has(tmux)) await new Promise<void>((r) => held.set(tmux, [...(held.get(tmux) ?? []), r]));
      const host = hostOf.get(tmux)!;
      if (down.has(host)) throw new HostUnreachable(host, 'Connection timed out');
      const s = screens.get(tmux);
      if (s === undefined) throw new Error("can't find session");
      return s;
    } finally {
      inFlight--; inFlightBy.set(tmux, inFlightBy.get(tmux)! - 1);
    }
  });
  const release = (tmux: string) => { hold.delete(tmux); for (const r of held.get(tmux) ?? []) r(); held.delete(tmux); };
  return { screens, down, hostOf, reads, screen, hold, release, stats: () => ({ maxInFlight, maxPerSession }) };
}

function watch(sessions: ScreenWatchSession[], b: ReturnType<typeof boxes>) {
  for (const s of sessions) b.hostOf.set(s.tmux, s.host);
  const calls: Array<[string, ScreenPrompt | null]> = [];
  const onChange = vi.fn((id: string, p: ScreenPrompt | null) => { calls.push([id, p]); });
  const current = { sessions };
  const stop = startScreenWatch({ list: () => current.sessions, screen: b.screen, onChange, intervalMs: INTERVAL });
  return { calls, onChange, stop, current };
}

const round = () => vi.advanceTimersByTimeAsync(INTERVAL);
const S = (id: string, host = 'lamp2'): ScreenWatchSession => ({ id, tmux: `cw-${id}`, host });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the fixtures are what parsePrompt says they are', () => {
  it('idle has no question; the permission and trust screens do', () => {
    expect(parsePrompt(IDLE).choices).toEqual([]);
    expect(parsePrompt(PERMISSION).choices.map((c) => c.label)).toEqual(['Yes', "Yes, and don't ask again", 'No']);
    expect(parsePrompt(TRUST).choices.map((c) => c.key)).toEqual(['trust-no', 'trust-yes']);
    expect(promptKey(parsePrompt(IDLE))).toBe('');
    expect(promptKey(null)).toBe('');
  });
});

describe('startScreenWatch', () => {
  it('a question appears (once), stays (no repeat), goes (null)', async () => {
    const b = boxes();
    b.screens.set('cw-a', IDLE);
    const w = watch([S('a')], b);
    await round();
    expect(w.calls).toEqual([]); // idle from the start: nothing to say
    b.screens.set('cw-a', PERMISSION);
    await round();
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0][0]).toBe('a');
    expect(w.calls[0][1]?.question).toBe('Do you want to proceed?');
    expect(w.calls[0][1]?.choices.map((c) => c.key)).toEqual(['1', '2', '3']);
    await round(); await round();
    expect(w.calls).toHaveLength(1); // still there: no repeat
    b.screens.set('cw-a', PERMISSION_ON_NO);
    await round();
    expect(w.calls).toHaveLength(1); // The owner moved the highlight: the same question
    b.screens.set('cw-a', IDLE);
    await round();
    expect(w.calls).toEqual([w.calls[0], ['a', null]]);
    await round();
    expect(w.calls).toHaveLength(2);
    w.stop();
  });

  it("an earlier message of the owner's echoed as '❯ 1. …' is not an open question: no needs-you", async () => {
    // The owner's own message that began with a numbered list, echoed in the conversation above Claude's input line.
    const echoed = IDLE.replace(/(● You picked Red\.)/, '❯ 1. Make the header sticky\n  2. Fix the footer colour\n$1');
    expect(echoed).not.toBe(IDLE);
    expect(parsePrompt(echoed).choices.length).toBe(2); // parsePrompt alone finds a choice block in it
    const b = boxes();
    b.screens.set('cw-a', echoed);
    const w = watch([S('a')], b);
    await round(); await round();
    expect(w.calls).toEqual([]);
    // A real question below it is still reported, and the echo going back to the top is the change back to null.
    b.screens.set('cw-a', PERMISSION.replace(/(● You picked Red\.)/, '❯ 1. Make the header sticky\n  2. Fix the footer colour\n$1'));
    await round();
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0][1]?.question).toBe('Do you want to proceed?');
    b.screens.set('cw-a', echoed);
    await round();
    expect(w.calls[1]).toEqual(['a', null]);
    w.stop();
  });

  it('one question replaced by another is a change; the folder-trust question counts', async () => {
    const b = boxes();
    b.screens.set('cw-a', PERMISSION);
    b.screens.set('cw-t', TRUST);
    const w = watch([S('a'), S('t')], b);
    await round();
    expect(w.calls.map(([id, p]) => [id, p?.choices.length])).toEqual([['a', 3], ['t', 2]]);
    b.screens.set('cw-a', OTHER_PERMISSION);
    await round();
    expect(w.calls).toHaveLength(3);
    expect(w.calls[2][0]).toBe('a');
    expect(w.calls[2][1]?.context).toContain('npm publish');
    w.stop();
  });

  it('forgets a session that leaves the list: no call for it, and it starts fresh if it comes back', async () => {
    const b = boxes();
    b.screens.set('cw-a', PERMISSION);
    b.screens.set('cw-b', IDLE);
    const w = watch([S('a'), S('b')], b);
    await round();
    expect(w.calls.map((c) => c[0])).toEqual(['a']);
    w.current.sessions = [S('b')];
    b.reads.length = 0;
    await round();
    expect(b.reads).toEqual(['cw-b']); // a is no longer read
    expect(w.calls).toHaveLength(1);
    w.current.sessions = [S('a'), S('b')];
    await round();
    expect(w.calls.map((c) => c[0])).toEqual(['a', 'a']); // forgotten, so its question is news again
    w.stop();
  });

  it('a read that finishes after its session left the list is dropped', async () => {
    const b = boxes();
    b.screens.set('cw-a', PERMISSION);
    b.hold.add('cw-a');
    const w = watch([S('a')], b);
    await round();
    w.current.sessions = [];
    await round();
    b.release('cw-a');
    await vi.advanceTimersByTimeAsync(0);
    expect(w.calls).toEqual([]);
    w.stop();
  });

  it('a box that throws HostUnreachable is skipped this round, after one read; the other boxes go on', async () => {
    const b = boxes();
    for (const id of ['d1', 'd2', 'd3']) b.screens.set(`cw-${id}`, PERMISSION);
    b.screens.set('cw-u', TRUST);
    b.down.add('dead');
    const w = watch([S('d1', 'dead'), S('d2', 'dead'), S('d3', 'dead'), S('u', 'lamp2')], b);
    await round();
    expect(b.reads.filter((r) => r.startsWith('cw-d'))).toEqual(['cw-d1']); // one timeout per round for the dead box
    expect(w.calls.map((c) => c[0])).toEqual(['u']);
    b.down.delete('dead');
    await round();
    expect(w.calls.map((c) => c[0]).sort()).toEqual(['d1', 'd2', 'd3', 'u']);
    w.stop();
  });

  it('any other read failure skips only that session; the rest of its box is still read', async () => {
    const b = boxes();
    b.screens.set('cw-b', PERMISSION); // cw-a has no screen: its read throws a plain error
    const w = watch([S('a'), S('b')], b);
    await round();
    expect(b.reads).toEqual(['cw-a', 'cw-b']);
    expect(w.calls.map((c) => c[0])).toEqual(['b']);
    w.stop();
  });

  it('never overlaps reads: one box reads its sessions one after another, and a slow round is not doubled', async () => {
    const b = boxes();
    for (const id of ['a', 'b', 'c']) b.screens.set(`cw-${id}`, IDLE);
    b.screens.set('cw-x', IDLE);
    b.hold.add('cw-a');
    const w = watch([S('a'), S('b'), S('c'), S('x', 'other')], b);
    await round(); await round(); await round(); // cw-a hangs through three rounds
    expect(b.reads.filter((r) => r === 'cw-a')).toHaveLength(1);
    expect(b.reads.filter((r) => r === 'cw-b')).toHaveLength(0); // b waits behind a on the same box
    expect(b.reads.filter((r) => r === 'cw-x')).toHaveLength(3); // the other box isn't held up
    b.release('cw-a');
    await vi.advanceTimersByTimeAsync(0);
    expect(b.reads.filter((r) => r === 'cw-b' || r === 'cw-c')).toEqual(['cw-b', 'cw-c']);
    await round();
    expect(b.stats().maxPerSession).toBe(1);
    expect(b.stats().maxInFlight).toBeLessThanOrEqual(2); // at most one read per box at a time
    w.stop();
  });

  it('never throws out of the timer: list, screen and onChange failures are all swallowed', async () => {
    const b = boxes();
    b.screens.set('cw-a', PERMISSION);
    b.hostOf.set('cw-a', 'lamp2');
    let listFails = true;
    const onChange = vi.fn(() => { throw new Error('listener broke'); });
    const stop = startScreenWatch({
      list: () => { if (listFails) throw new Error('list broke'); return [S('a')]; },
      screen: b.screen, onChange, intervalMs: INTERVAL,
    });
    await round();
    expect(b.reads).toEqual([]);
    listFails = false;
    await round();
    expect(onChange).toHaveBeenCalledTimes(1);
    await round();
    expect(onChange).toHaveBeenCalledTimes(1); // the throw didn't undo what was seen
    stop();
  });

  it('stop ends the rounds and drops a read still in flight', async () => {
    const b = boxes();
    b.screens.set('cw-a', PERMISSION);
    b.hold.add('cw-a');
    const w = watch([S('a')], b);
    await round();
    w.stop();
    b.release('cw-a');
    await round(); await round();
    expect(b.reads).toEqual(['cw-a']);
    expect(w.calls).toEqual([]);
  });

  it('reads each screen with its own box: screen gets the session\'s host', async () => {
    const b = boxes();
    b.screens.set('cw-a', IDLE);
    b.screens.set('cw-x', IDLE);
    const w = watch([S('a'), S('x', 'other')], b);
    await round();
    expect(b.screen.mock.calls.map((c) => [...c]).sort()).toEqual([['cw-a', 'lamp2'], ['cw-x', 'other']]);
    w.stop();
  });

  describe('with shown (what the worksheet shows)', () => {
    function watchShown(sessions: ScreenWatchSession[], b: ReturnType<typeof boxes>, sheet: Set<string>) {
      for (const s of sessions) b.hostOf.set(s.tmux, s.host);
      const calls: Array<[string, ScreenPrompt | null]> = [];
      const stop = startScreenWatch({
        list: () => sessions, screen: b.screen, intervalMs: INTERVAL, shown: (id) => sheet.has(id),
        onChange: (id, p) => { calls.push([id, p]); if (p) sheet.add(id); else sheet.delete(id); },
      });
      return { calls, stop };
    }

    it('a session never seen whose worksheet still shows a screen question (a restart) gets null when its screen has none', async () => {
      const b = boxes();
      b.screens.set('cw-a', IDLE);
      b.screens.set('cw-b', IDLE);
      const sheet = new Set(['a']); // a carried its needs-you over the restart; b shows none
      const w = watchShown([S('a'), S('b')], b, sheet);
      await round();
      expect(w.calls).toEqual([['a', null]]);
      await round();
      expect(w.calls).toHaveLength(1);
      w.stop();
    });

    it('a question that stands while the worksheet does not show it is sent again each round until it does', async () => {
      const b = boxes();
      b.screens.set('cw-a', PERMISSION);
      const sheet = new Set<string>();
      let held = true; // another need (a blocked agent) keeps the worksheet from taking it
      const calls: string[] = [];
      b.hostOf.set('cw-a', 'lamp2');
      const stop = startScreenWatch({
        list: () => [S('a')], screen: b.screen, intervalMs: INTERVAL, shown: (id) => sheet.has(id),
        onChange: (id, p) => { calls.push(p ? 'q' : 'null'); if (p && !held) sheet.add(id); },
      });
      await round(); await round(); await round();
      expect(calls).toEqual(['q', 'q', 'q']);
      held = false; // the other need cleared: the next round raises it
      await round();
      expect(calls).toEqual(['q', 'q', 'q', 'q']);
      expect(sheet.has('a')).toBe(true);
      await round(); await round();
      expect(calls).toHaveLength(4); // shown now: no repeat
      stop();
    });

    it('a screen-raised needs-you whose question is gone is cleared even when the last read already had none', async () => {
      const b = boxes();
      b.screens.set('cw-a', IDLE);
      const sheet = new Set<string>();
      const w = watchShown([S('a')], b, sheet);
      await round();
      expect(w.calls).toEqual([]);
      sheet.add('a'); // raised by a read a moment ago, or left over
      await round();
      expect(w.calls).toEqual([['a', null]]);
      w.stop();
    });

    it('a shown that throws is treated as not given', async () => {
      const b = boxes();
      b.screens.set('cw-a', PERMISSION);
      b.hostOf.set('cw-a', 'lamp2');
      const calls: unknown[] = [];
      const stop = startScreenWatch({
        list: () => [S('a')], screen: b.screen, intervalMs: INTERVAL, shown: () => { throw new Error('no view'); },
        onChange: (id, p) => { calls.push([id, !!p]); },
      });
      await round(); await round();
      expect(calls).toEqual([['a', true]]);
      stop();
    });
  });

  it('defaults to a 3-second round', async () => {
    const b = boxes();
    b.screens.set('cw-a', IDLE);
    b.hostOf.set('cw-a', 'lamp2');
    const stop = startScreenWatch({ list: () => [S('a')], screen: b.screen, onChange: () => undefined });
    await vi.advanceTimersByTimeAsync(2999);
    expect(b.reads).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(b.reads).toEqual(['cw-a']);
    stop();
  });
});
