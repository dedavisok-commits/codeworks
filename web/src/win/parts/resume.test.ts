import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionView, Settings } from '../../lib/types';

// Home › Resume and Continue last bring a session back with the effort and Remote Control it last ran with, the way
// Restart with Bypass does; the Settings defaults are only for what isn't known. Invented stand-ins only.
const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return { tmux: 'cw-x-1', sessionId: 'S1' }; }) };
});
vi.mock('../workbook', () => ({ useWorkbook: { getState: () => ({ open: async () => undefined }) } }));
vi.mock('../nav', () => ({ go: () => undefined }));

const { carrySettings, coordinatorOf, openOrContinue, resumeSettings } = await import('./actions');
const { useApp } = await import('../../store/app');
const featureState = await import('../../features/state');
const { setFeatures } = featureState;
/** Back to "not loaded yet" (null), as the other tests here expect. */
const resetFeatures = () => setFeatures(null as never);

const ended = (extra: Partial<SessionView> = {}) => ({ id: 'S1', project: 'p', cwd: '/srv/www/p', status: 'done', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra }) as SessionView;
const DEFAULTS = { defaultEffort: 'high', remoteControl: false } as Settings;
/** The start itself (Resume first asks which other sessions are in the folder: folderMates.ts). */
const post = () => calls.find((c) => c.path === '/api/sessions')!;

describe('resumeSettings', () => {
  it('effort: the level it last ran at, else the one it was launched with, else the Settings default', () => {
    expect(resumeSettings(ended({ effortNow: 'max', launch: { effort: 'low', remoteControl: false }, effortAtStart: 'low' }), DEFAULTS).effort).toBe('max');
    expect(resumeSettings(ended({ launch: { effort: 'xhigh', remoteControl: false }, effortAtStart: 'xhigh' }), DEFAULTS).effort).toBe('xhigh');
    expect(resumeSettings(ended({ effortAtStart: 'medium' }), DEFAULTS).effort).toBe('medium'); // a view saved before launch records
    expect(resumeSettings(ended({ launch: { remoteControl: false } }), DEFAULTS).effort).toBe('high'); // launched with no level
    expect(resumeSettings(ended({ effortNow: 'ultra', launch: { effort: 'turbo', remoteControl: false } }), DEFAULTS).effort).toBe('high'); // nonsense is ignored
  });

  it('Remote Control: on or off as CodeWorks last launched it, whatever Settings says', () => {
    expect(resumeSettings(ended({ launch: { remoteControl: true } }), DEFAULTS).remoteControl).toBe(true);
    expect(resumeSettings(ended({ launch: { remoteControl: false } }), { ...DEFAULTS, remoteControl: true }).remoteControl).toBe(false);
  });

  it("a session CodeWorks doesn't remember (or never launched) takes the Settings defaults", () => {
    expect(resumeSettings(undefined, { defaultEffort: 'max', remoteControl: true } as Settings)).toEqual({ effort: 'max', remoteControl: true });
    expect(resumeSettings(ended({ source: 'external' }), { defaultEffort: 'low', remoteControl: true } as Settings)).toEqual({ effort: 'low', remoteControl: true });
    expect(resumeSettings(undefined, null)).toEqual({ effort: 'high', remoteControl: false });
  });
});

describe('Resume (openOrContinue)', () => {
  beforeEach(() => { calls.length = 0; useApp.setState({ settings: DEFAULTS, sessions: [] }); });

  it('a session last run at Max with Remote Control comes back at Max with Remote Control, not at the defaults', async () => {
    useApp.setState({ sessions: [ended({ effortNow: 'max', effortAtStart: 'high', launch: { effort: 'high', remoteControl: true } })] });
    await openOrContinue({ id: 'S1', cwd: '/srv/www/p' });
    expect(post()).toMatchObject({ path: '/api/sessions', body: { resume: 'S1', effort: 'max', remoteControl: true } });
  });

  it('one launched without Remote Control stays without it when Settings has it on', async () => {
    useApp.setState({ settings: { ...DEFAULTS, remoteControl: true }, sessions: [ended({ launch: { effort: 'low', remoteControl: false } })] });
    await openOrContinue({ id: 'S1', cwd: '/srv/www/p' });
    expect(post().body).toMatchObject({ effort: 'low', remoteControl: false });
  });

  it("one CodeWorks no longer remembers resumes with the Settings defaults, as before", async () => {
    useApp.setState({ settings: { ...DEFAULTS, defaultEffort: 'medium', remoteControl: true } });
    await openOrContinue({ id: 'S9', cwd: '/srv/www/p' });
    expect(post().body).toMatchObject({ resume: 'S9', effort: 'medium', remoteControl: true });
  });
});

describe('Coordinator sessions are carried (docs/specs/coordinator-sessions.md)', () => {
  beforeEach(() => { calls.length = 0; useApp.setState({ settings: DEFAULTS, sessions: [] }); });
  it('coordinatorOf: kept as launched; no record asks the server for its own record or the Settings default; never a helper, a box or claude2', () => {
    const on = { coordinator: true } as never;
    expect(coordinatorOf(ended({ launch: { remoteControl: false, coordinator: true } }), null)).toEqual({ coordinator: true });
    expect(coordinatorOf(ended({ launch: { remoteControl: false, coordinator: false } }), on)).toEqual({});
    expect(coordinatorOf(ended({ launch: { remoteControl: false } }), on)).toEqual({ coordinator: 'settings' });
    expect(coordinatorOf(ended(), on)).toEqual({ coordinator: 'settings' });
    expect(coordinatorOf(undefined, on)).toEqual({ coordinator: 'settings' }); // a conversation the window has no view of
    expect(coordinatorOf(ended(), { coordinator: false } as never)).toEqual({});
    expect(coordinatorOf(ended(), null)).toEqual({});
    expect(coordinatorOf(ended({ helper: { of: 'x' } }), on)).toEqual({});
    expect(coordinatorOf(undefined, on, { of: 'x' })).toEqual({}); // a past helper, as Home's row says
    expect(coordinatorOf(ended({ host: 'box1' }), on)).toEqual({});
    expect(coordinatorOf(ended({ account: '2' }), on)).toEqual({});
    // Only a recorded Coordinator session is sent as Opus here; for 'settings' the server picks the model when it decides.
    expect(carrySettings(ended({ model: 'claude-sonnet-4-6', launch: { remoteControl: false, coordinator: true } }), DEFAULTS)).toMatchObject({ model: 'opus', coordinator: true });
    expect(carrySettings(ended({ model: 'claude-sonnet-4-6', launch: { remoteControl: false } }), { ...DEFAULTS, coordinator: true } as never)).toMatchObject({ model: 'sonnet', coordinator: 'settings' });
  });

  it('carrySettings: coordinator: true only for a session launched as one', () => {
    expect(carrySettings(ended({ model: 'claude-opus-4-7', launch: { remoteControl: false, coordinator: true } }), DEFAULTS)).toMatchObject({ model: 'opus', coordinator: true });
    expect(carrySettings(ended({ launch: { remoteControl: false, coordinator: false } }), DEFAULTS)).not.toHaveProperty('coordinator');
    expect(carrySettings(ended(), DEFAULTS)).not.toHaveProperty('coordinator');
  });
  it('Resume sends coordinator: true for one, and nothing for an ordinary session', async () => {
    useApp.setState({ sessions: [ended({ launch: { remoteControl: false, coordinator: true } })] });
    await openOrContinue({ id: 'S1', cwd: '/srv/www/p' });
    expect(post().body).toMatchObject({ resume: 'S1', coordinator: true });
    calls.length = 0;
    useApp.setState({ sessions: [ended({ launch: { remoteControl: false } })] });
    await openOrContinue({ id: 'S1', cwd: '/srv/www/p' });
    expect(post().body).not.toHaveProperty('coordinator');
  });
});

describe('carrySettings (Resume, and a new session started from a handoff)', () => {
  const st = { defaultEffort: 'high', remoteControl: false, defaultModel: 'haiku', defaultMode: 'plan' } as Settings;
  it('model and mode as it runs now, with its effort and Remote Control', () => {
    expect(carrySettings(ended({ model: 'claude-sonnet-4-6', permissionMode: 'acceptEdits', effortNow: 'max', launch: { remoteControl: true } }), st))
      .toEqual({ model: 'sonnet', permissionMode: 'acceptEdits', effort: 'max', remoteControl: true });
    expect(carrySettings(ended({ model: 'claude-opus-4-7', permissionMode: 'default' }), st)).toMatchObject({ model: 'opus', permissionMode: 'manual' });
  });
  it('the Settings defaults for what isn\'t known', () => {
    expect(carrySettings(ended(), st)).toEqual({ model: 'haiku', permissionMode: 'plan', effort: 'high', remoteControl: false });
    expect(carrySettings(undefined, null)).toEqual({ model: 'opus', permissionMode: 'auto', effort: 'high', remoteControl: false });
  });
});

describe('feature launch parts (server features/launch.ts)', () => {
  beforeEach(() => { calls.length = 0; useApp.setState({ settings: DEFAULTS, sessions: [] }); });
  const launched = { remoteControl: false, parts: { walls: { options: { level: 'standard' }, carry: { x: 1 } }, quiet: { carry: 'only carry' } } };
  it('leaves out the value of a feature that is off now (once the list of features has loaded)', () => {
    setFeatures([{ id: 'walls', title: 'W', description: '', group: 'safety', edition: 'both', on: false, switchable: true }]);
    try {
      expect(carrySettings(ended({ launch: launched }), DEFAULTS)).not.toHaveProperty('parts');
      setFeatures([{ id: 'walls', title: 'W', description: '', group: 'safety', edition: 'both', on: true, switchable: true }]);
      expect(carrySettings(ended({ launch: launched }), DEFAULTS).parts).toEqual({ walls: { level: 'standard' } });
    } finally { resetFeatures(); }
  });
  it('carrySettings carries each part\'s New session value (never its carry), and nothing when there is none', () => {
    expect(carrySettings(ended({ launch: launched }), DEFAULTS).parts).toEqual({ walls: { level: 'standard' } });
    expect(carrySettings(ended({ launch: { remoteControl: false, parts: { quiet: { carry: 1 } } } }), DEFAULTS)).not.toHaveProperty('parts');
    expect(carrySettings(ended(), DEFAULTS)).not.toHaveProperty('parts');
  });
  it('Resume sends them; a session on another box (which gets no launch parts) does not', async () => {
    useApp.setState({ sessions: [ended({ launch: launched })] });
    await openOrContinue({ id: 'S1', cwd: '/srv/www/p' });
    expect(post().body).toMatchObject({ resume: 'S1', parts: { walls: { level: 'standard' } } });
    calls.length = 0;
    useApp.setState({ sessions: [ended({ launch: launched, host: 'box1' })] });
    await openOrContinue({ id: 'S1', cwd: '/srv/www/p' });
    expect(post().body).not.toHaveProperty('parts');
  });
});
