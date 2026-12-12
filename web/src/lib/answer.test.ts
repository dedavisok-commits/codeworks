import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedPrompt } from '../win/parts/options';
import type { ScreenEntry } from '../win/screens/registry';
import { MS, type Extra, type ScreenNo } from '../win/screens/protocol';
import { fakeChannel, fakeLocks, installLocks, settle } from '../win/screens/testkit';

/*
 * The ribbon's Allow (main) answers what a Conversation window shows, also one on an extra screen:
 * each window tells the others what its Approval cards show (`prompt-shown`), and main keeps theirs.
 */

const prompt = (question: string, sig = question): ParsedPrompt => ({
  question, context: [], canCancel: true, signature: sig,
  choices: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }],
});

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
/** The registry of the window under test (the same module its answer.ts uses). */
let registry: typeof import('../win/screens/registry');
const stops: Array<() => void> = [];

/** A fresh window `screen` on the fake channel; `join` (default) makes it take part (main as the owner). */
async function boot(screen: ScreenNo, { join = true } = {}) {
  vi.resetModules();
  vi.doMock('../win/screens/protocol', async (orig) => ({ ...(await orig<typeof import('../win/screens/protocol')>()), SCREEN: screen }));
  const bus = await import('../win/screens/bus');
  registry = await import('../win/screens/registry');
  const answer = await import('./answer');
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  registry.useScreens.setState({ supported: true, joined: join, isOwner: join && screen === 1 });
  return answer;
}

/** These screens are open, as the registry (not running in most tests here) learns from their hello and state. */
function knownOpen(...ns: Extra[]) {
  const entries: Partial<Record<ScreenNo, ScreenEntry>> = {};
  for (const n of ns) entries[n] = { screen: n, sessionId: null, layout: null };
  registry.useScreens.setState({ entries });
}

beforeEach(() => { ch = fakeChannel(); locks = fakeLocks(); });
afterEach(() => { for (const s of stops.splice(0)) s(); vi.useRealTimers(); installLocks(null); vi.doUnmock('../win/screens/protocol'); });

describe('what the other windows show', () => {
  it('main keeps a screen\'s prompt for Allow, prefers its own, and forgets it when the card goes or the screen closes', async () => {
    const s2 = ch.window('s2'), s3 = ch.window('s3');
    const { shownPrompt, shownPrompts } = await boot(1);
    knownOpen(2, 3);
    expect(shownPrompt('cw-a')).toBeUndefined();

    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Run rm?') });
    s3.send({ t: 'prompt-shown', screen: 3, tmux: 'cw-b', prompt: prompt('Edit x?') });
    await settle();
    expect(shownPrompt('cw-a')?.question).toBe('Run rm?');
    expect(shownPrompt('cw-b')?.question).toBe('Edit x?');

    // Its own card wins (what the owner sees here).
    shownPrompts.set('cw-a', prompt('Here'));
    expect(shownPrompt('cw-a')?.question).toBe('Here');
    shownPrompts.delete('cw-a');

    // Screen 2's card went: forgotten. Screen 3 closing takes its prompts with it.
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: null });
    s3.send({ t: 'screen-bye', screen: 3 });
    await settle();
    expect(shownPrompt('cw-a')).toBeUndefined();
    expect(shownPrompt('cw-b')).toBeUndefined();
  });

  it('two screens showing the same session: one card going leaves the other\'s', async () => {
    const s2 = ch.window('s2'), s3 = ch.window('s3');
    const { shownPrompt } = await boot(1);
    knownOpen(2, 3);
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Run rm?') });
    s3.send({ t: 'prompt-shown', screen: 3, tmux: 'cw-a', prompt: prompt('Run rm?') });
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: null });
    await settle();
    expect(shownPrompt('cw-a')?.question).toBe('Run rm?');
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Run rm?') });
    s3.send({ t: 'screen-bye', screen: 3 });
    await settle();
    expect(shownPrompt('cw-a')?.question).toBe('Run rm?');
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: null });
    await settle();
    expect(shownPrompt('cw-a')).toBeUndefined();
  });

  it('ignores junk, its own screen number, an older build, and everything while it takes no part', async () => {
    const s2 = ch.window('s2');
    const { shownPrompt, remoteShown } = await boot(1);
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: { question: 'x', signature: 's', choices: [] } }); // nothing to answer
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: { signature: 's', choices: [{ key: 1 }] } });
    s2.send({ t: 'prompt-shown', screen: 1, tmux: 'cw-a', prompt: prompt('Me?') });
    s2.send({ t: 'prompt-shown', screen: 7, tmux: 'cw-a', prompt: prompt('Who?') });
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 42, prompt: prompt('Bad tmux') });
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Old'), v: 0 });
    await settle();
    expect(shownPrompt('cw-a')).toBeUndefined();
    expect(remoteShown.size).toBe(0);

    const second = await boot(1, { join: false }); // a second main window: not the owner
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Run rm?') });
    await settle();
    expect(second.shownPrompt('cw-a')).toBeUndefined();
    second.announceShown('cw-a', prompt('Mine'));
    await settle();
    expect(s2.heardOf('prompt-shown')).toEqual([]);
  });

  it('says what its cards show, and says it again to a main window that came back (a reload)', async () => {
    const main = ch.window('main');
    const { announceShown, shownPrompts } = await boot(2);
    announceShown('cw-a', prompt('Run rm?'));
    announceShown('cw-a', null);
    await settle();
    expect(main.heardOf('prompt-shown').map((m) => [m.screen, m.tmux, m.prompt?.question ?? null])).toEqual([[2, 'cw-a', 'Run rm?'], [2, 'cw-a', null]]);

    shownPrompts.set('cw-b', prompt('Edit x?'));
    main.send({ t: 'main-hello', owner: 'M' });
    await settle();
    expect(main.heardOf('prompt-shown').at(-1)).toMatchObject({ screen: 2, tmux: 'cw-b', prompt: { question: 'Edit x?' } });
  });
});

describe('a screen that went away without a goodbye', () => {
  it('its renderer crashed: once its lock is found gone, Allow no longer answers what it showed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { shownPrompt } = await boot(1);
    stops.push(registry.startRegistry());
    const s2 = ch.window('s2');
    await locks.hold('s2', 'cw-screen-2');
    s2.send({ t: 'screen-state', screen: 2, sessionId: 'A', layout: null });
    s2.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Run rm?') });
    await settle();
    expect(shownPrompt('cw-a')?.question).toBe('Run rm?');

    locks.close('s2'); s2.close(); // its lock is let go, but no pagehide, so no screen-bye
    await vi.advanceTimersByTimeAsync(MS.liveness * 2 + 10);
    await settle();
    expect(registry.useScreens.getState().entries[2]).toBeUndefined();
    expect(shownPrompt('cw-a')).toBeUndefined(); // "Open the Conversation window…" instead of pressing Yes unseen
  });

  it('a new copy of that screen (reopened, sooner than the lock check noticed) offers only what it shows itself', async () => {
    const { shownPrompt, shownPrompts } = await boot(1);
    stops.push(registry.startRegistry());
    const old = ch.window('s2');
    await locks.hold('s2', 'cw-screen-2');
    old.send({ t: 'screen-hello', screen: 2 });
    old.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Run rm?') });
    await settle();
    locks.close('s2'); old.close();

    shownPrompts.set('cw-m', prompt('Edit y?')); // main's own card
    const again = ch.window('s2-again');
    await locks.hold('s2-again', 'cw-screen-2');
    again.send({ t: 'screen-hello', screen: 2 });
    await settle();
    expect(registry.useScreens.getState().entries[2]).toBeDefined();
    expect(shownPrompt('cw-a')).toBeUndefined(); // the dead copy's card is gone with it
    expect(again.heardOf('prompt-shown')).toContainEqual(expect.objectContaining({ screen: 1, tmux: 'cw-m', prompt: expect.objectContaining({ question: 'Edit y?' }) }));

    again.send({ t: 'prompt-shown', screen: 2, tmux: 'cw-a', prompt: prompt('Edit x?') });
    await settle();
    expect(shownPrompt('cw-a')?.question).toBe('Edit x?');
  });
});
