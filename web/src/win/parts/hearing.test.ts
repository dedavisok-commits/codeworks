import { describe, it, expect } from 'vitest';
import type { HearingState } from '../../lib/types';
import { ago, alertDetail, alertText, heardLine, isHearing, keyWords } from './hearing';

const T = Date.UTC(2026, 9, 15, 19, 5);
const ok: HearingState = {
  at: T, ok: true, problems: [], since: null, hooks: { found: 17, missing: [] }, settingsKey: 'match', fileKey: 'match', keyFile: '/home/dev/.codeworks/hook-auth-header',
  otherPorts: [], port: 7600, refused: { hooks: 0, bridge: 0, recent: 0, recentSince: null, lastAt: null, sessions: [] },
};
const at = () => '2:05 PM';

describe('the title bar alert', () => {
  it('no alert while CodeWorks hears Claude, or before the server has said', () => {
    expect(alertText(null)).toBeNull();
    expect(alertText(ok)).toBeNull();
  });
  it('says the first problem, since when, and where to fix it', () => {
    const h = { ...ok, ok: false, since: T, problems: [{ code: 'hooks-missing', text: '3 hooks missing' }] };
    expect(alertText(h, at)).toBe("CodeWorks can't hear Claude: 3 hooks missing since 2:05 PM · Fix in Settings");
  });
  it('counts the other problems', () => {
    const h = { ...ok, ok: false, since: T, problems: [{ code: 'file-key', text: "the key file the hooks send doesn't hold CodeWorks' key" }, { code: 'refused', text: '40 calls refused for a wrong key' }] };
    expect(alertText(h, at)).toBe("CodeWorks can't hear Claude: the key file the hooks send doesn't hold CodeWorks' key (+1 more) since 2:05 PM · Fix in Settings");
  });
  it('its pop-up lists every problem and how to fix it, and names no session (refused calls are counted for CodeWorks as a whole)', () => {
    // Even a stand-in or older server that still sends sessions gets none of them named: their names were only the calls' own word.
    const h = { ...ok, ok: false, since: T, problems: [{ code: 'refused', text: '2 calls refused for a wrong key' }], refused: { ...ok.refused, recent: 2, sessions: ['abc', 'def'] } };
    const d = alertDetail(h, (id) => (id === 'abc' ? 'webapp 1' : id));
    expect(d).not.toMatch(/came from|webapp 1/);
    expect(d.split('\n')).toEqual([
      '• 2 calls refused for a wrong key',
      'Settings › Claude Code hooks › Reinstall puts the hooks and keys right. A session that started with a wrong key keeps it until it is restarted.',
    ]);
  });
});

describe('a session\'s heard line', () => {
  it('"hooks heard 4 s ago · bridge 12 s ago", or not heard yet', () => {
    expect(heardLine({ hookAt: T - 4_000, bridgeAt: T - 12_000, hookRefusedAt: null, bridgeRefusedAt: null, flag: null }, T)).toBe('hooks heard 4 s ago · bridge 12 s ago');
    expect(heardLine({ hookAt: null, bridgeAt: null, hookRefusedAt: null, bridgeRefusedAt: null, flag: null }, T)).toBe('hooks not heard yet · bridge not heard yet');
  });
  it('seconds, minutes, hours', () => {
    expect(ago(T - 59_000, T)).toBe('59 s ago');
    expect(ago(T - 3 * 60_000 - 10_000, T)).toBe('3 min ago');
    expect(ago(T - 2 * 3600_000, T)).toBe('2 h ago');
    expect(ago(T + 1_000, T)).toBe('0 s ago');
  });
});

describe('Settings words', () => {
  it('each key state', () => {
    expect(keyWords('match')).toEqual({ text: "Matches CodeWorks' key", good: true });
    expect(keyWords('wrong')).toEqual({ text: "Doesn't match CodeWorks' key", good: false });
    expect(keyWords('missing').good).toBe(false);
    expect(keyWords('unreadable').good).toBe(false);
    expect(keyWords('none')).toEqual({ text: 'Not used', good: true });
  });
  it('only takes a real hearing state from the server', () => {
    expect(isHearing(ok)).toBe(true);
    expect(isHearing({ ok: true })).toBe(false);
    expect(isHearing(null)).toBe(false);
  });
});
