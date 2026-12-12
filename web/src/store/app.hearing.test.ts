import { describe, it, expect } from 'vitest';
import { useApp } from './app';

const state = { at: 1, ok: false, problems: [{ code: 'hooks-missing', text: '3 hooks missing' }], since: 1, hooks: { found: 14, missing: ['Stop', 'Notification', 'PreCompact'] }, settingsKey: 'match', fileKey: 'match', keyFile: null, otherPorts: [], port: 7600, refused: { hooks: 0, bridge: 0, recent: 0, recentSince: null, lastAt: null, sessions: [] } };

describe('the store keeps "Can CodeWorks hear Claude?"', () => {
  it('from the hello, from each update, and keeps it over a hello that has none', () => {
    useApp.getState().onMessage({ t: 'hello', sessions: [], hearing: state });
    expect(useApp.getState().hearing).toEqual(state);
    useApp.getState().onMessage({ t: 'hello', sessions: [] });
    expect(useApp.getState().hearing).toEqual(state);
    const fixed = { ...state, ok: true, problems: [], since: null };
    useApp.getState().onMessage({ t: 'hearing', hearing: fixed });
    expect(useApp.getState().hearing).toEqual(fixed);
  });
});
