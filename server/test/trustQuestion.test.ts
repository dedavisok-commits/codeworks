import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { isTrustPrompt, parsePrompt } from '../src/lib/prompt.js';
import { parsePrompt as webParsePrompt } from '../../web/src/win/parts/options.js';
import { Sessions, TRUST_NEEDS } from '../src/services/sessions.js';
import { resetFolderSafetyCache } from '../src/lib/folderSafety.js';
import { readyForInput, type Term } from '../src/services/submit.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Claude Code's folder-trust question (2.1.296): a session in a folder it doesn't trust yet (every session in the home
// folder, where it never saves the answer) opens on it. CodeWorks shows it and lets the owner answer with one click; it
// never answers it on its own.

const RULE = '─'.repeat(200);
const IDLE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'idle-screen.txt'), 'utf8');

/**
 * The question as tmux shows it in CodeWorks' 200-column pane, laid out the way Claude Code 2.1.296 draws it (read from
 * its TrustDialog): a rule with the title under it, then each part a blank line apart, the two answers unnumbered with
 * the ❯ on the highlighted one ("No, exit" at first), and the hint last.
 */
function trustScreen(o: { on?: 'no' | 'yes'; no?: string; folder?: string; hint?: string; rows?: string[] } = {}) {
  const no = o.no ?? 'No, exit';
  const rows = o.rows ?? (o.on === 'yes' ? [`   ${no}`, ' ❯ Yes, I trust this folder'] : [` ❯ ${no}`, '   Yes, I trust this folder']);
  return ['', RULE, ' Accessing workspace:', '', ` ${o.folder ?? '/home/owner/cwfs-abc'}`, '',
    " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this",
    ' folder first.', '', " Claude Code'll be able to read, edit, and execute files here.", '', ' Security guide', '', ...rows, '',
    ` ${o.hint ?? 'Enter to confirm · Esc to cancel'}`, ...Array<string>(30).fill('')].join('\n');
}
const CONTEXT = ['Accessing workspace:', '/home/owner/cwfs-abc',
  "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this",
  'folder first.', "Claude Code'll be able to read, edit, and execute files here.", 'Security guide'];

describe('parsePrompt: the folder-trust question', () => {
  it('reads its two answers in screen order, the highlighted one first, each with the keys that reach it', () => {
    const p = parsePrompt(trustScreen());
    expect(p.choices).toEqual([
      { key: 'trust-no', label: 'No, exit', selected: true, keys: ['Enter'] },
      { key: 'trust-yes', label: 'Yes, I trust this folder', selected: false, keys: ['Down', 'Enter'] },
    ]);
    expect(p.question).toBe('Do you trust this folder?'); // no line above it ends in "?"
    expect(p.context).toEqual(CONTEXT);
    expect(p.canCancel).toBe(true);
    expect(p.signature).toBe([CONTEXT.join('').replace(/\s+/g, ''), 'trust-no.No, exit', 'trust-yes.Yes, I trust this folder'].join('|'));
    expect(isTrustPrompt(p)).toBe(true);
  });

  it('follows the ❯: with Yes highlighted, Yes is Enter and No is Up then Enter', () => {
    const p = parsePrompt(trustScreen({ on: 'yes' }));
    expect(p.choices).toEqual([
      { key: 'trust-no', label: 'No, exit', selected: false, keys: ['Up', 'Enter'] },
      { key: 'trust-yes', label: 'Yes, I trust this folder', selected: true, keys: ['Enter'] },
    ]);
    // Which row is highlighted is not part of what identifies the question.
    expect(p.signature).toBe(parsePrompt(trustScreen()).signature);
  });

  it('the other wording of No (a folder that pre-approves permissions), and a question line when there is one', () => {
    const p = parsePrompt(trustScreen({ no: 'No, continue without these permissions' }));
    expect(p.choices.map((c) => [c.key, c.label])).toEqual([['trust-no', 'No, continue without these permissions'], ['trust-yes', 'Yes, I trust this folder']]);
    const asked = ['Is this a project you trust?', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'].join('\n');
    expect(parsePrompt(asked).question).toBe('Is this a project you trust?');
  });

  it('a different folder is a different question', () => {
    expect(parsePrompt(trustScreen({ folder: '/home/owner/a' })).signature).not.toBe(parsePrompt(trustScreen({ folder: '/home/owner/b' })).signature);
  });

  it('never a lookalike: no hint under it, two ❯ rows, a third row, other words, a numbered list', () => {
    const none = (screen: string) => expect(parsePrompt(screen).choices, screen.slice(-300)).toEqual([]);
    none(trustScreen({ hint: 'Press Ctrl-C again to exit' })); // the hint is what proves it is the dialog
    none(trustScreen({ rows: [' ❯ No, exit', ' ❯ Yes, I trust this folder'] })); // two highlighted rows (a hovered row)
    none(trustScreen({ rows: ['   No, exit', '   Yes, I trust this folder'] })); // none highlighted
    none(trustScreen({ rows: [' Security guide', ' ❯ No, exit', '   Yes, I trust this folder'] })); // a third row in the block
    none(trustScreen({ rows: [' ❯ No, exit', '   Yes, I trust this folder!'] }));
    none(trustScreen({ rows: [' ❯ No, exit', '   Yes, I trust this folder', '   Yes, I trust this folder'] }));
    none(trustScreen({ rows: [' ❯ Yes, I trust this folder', '   Yes, I trust this folder'] }));
    none(trustScreen({ rows: [' ❯ No, exit', '   No, continue without these permissions'] }));
    none(trustScreen({ rows: [' ❯ No, exit'] })); // a lone row is no list
    none(['❯ No, exit', 'Yes, I trust this folder', '', 'Enter to confirm'].join('\n')); // the other row isn't indented
    none(IDLE);
  });

  it('the real question is the bottom of the screen: a numbered lookalike above it never takes its buttons, and a copy with anything under it is no question', () => {
    // The question quotes a folder's own settings ("This folder pre-approves …"): text shaped like a numbered prompt there
    // used to win over the real rows, and its "No" button sent a digit to the trust question.
    const quoted = trustScreen().replace(' Security guide', " ⚠ This folder pre-approves 2 tool permissions in .claude/settings.json:\n ❯ 1. No, don't trust it\n   2. Cancel\n\n Security guide");
    const p = parsePrompt(quoted);
    expect(isTrustPrompt(p)).toBe(true);
    expect(p.choices.map((c) => [c.label, c.keys])).toEqual([['No, exit', ['Enter']], ['Yes, I trust this folder', ['Down', 'Enter']]]);
    expect(p).toEqual(webParsePrompt(quoted));
    // A copy of the question with Claude's input box under it (Claude's reply, a file it printed) is no question.
    const copy = trustScreen() + '\n' + RULE + '\n❯ \n' + RULE + '\n  ⏵⏵ accept edits on (shift+tab to cycle)';
    expect(parsePrompt(copy).choices).toEqual([]);
    expect(webParsePrompt(copy).choices).toEqual([]);
  });

  it("a real numbered prompt comes first, and the server's answer is the web's (the keys route re-checks with it)", () => {
    const numbered = ' Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n';
    expect(parsePrompt(trustScreen() + '\n' + numbered).choices.map((c) => c.key)).toEqual(['1', '2']);
    for (const s of [trustScreen(), trustScreen({ on: 'yes' }), trustScreen({ no: 'No, continue without these permissions' }), trustScreen({ hint: 'Press Ctrl-C again to exit' }),
      trustScreen({ rows: [' Security guide', ' ❯ No, exit', '   Yes, I trust this folder'] }), numbered, trustScreen() + '\n' + numbered, IDLE, '']) {
      expect(parsePrompt(s)).toEqual(webParsePrompt(s));
    }
  });
});

describe('answering it: the keys route sends only what the owner clicked, for the question he read', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let screen = trustScreen();
  const sent: string[][] = [];
  beforeAll(async () => {
    t = makeCtx();
    // Never the real tmux: the stand-in shows the question and records the keys.
    Object.assign(t.ctx.tmux, {
      has: async (n: string) => n === 'cw-home-1',
      screen: async () => screen,
      sendKeys: async (_n: string, keys: string[]) => { sent.push(keys); },
      list: async () => [],
    });
    app = await buildApp(t.ctx);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  const keys = (payload: object) => app.inject({ method: 'POST', url: '/api/sessions/cw-home-1/keys', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload });

  it('Yes: Down then Enter, checked against the question on screen', async () => {
    const p = parsePrompt(screen);
    const yes = p.choices.find((c) => c.key === 'trust-yes')!;
    const r = await keys({ keys: yes.keys, expect: p.signature });
    expect(r.statusCode, r.body).toBe(200);
    expect(sent).toEqual([['Down', 'Enter']]);
  });

  it('refused when the screen shows another question, or when Enter comes without the question it answers', async () => {
    sent.length = 0;
    const other = parsePrompt(trustScreen({ folder: '/home/owner/other' })).signature;
    expect((await keys({ keys: ['Down', 'Enter'], expect: other })).statusCode).toBe(409);
    expect((await keys({ keys: ['Enter'] })).statusCode).toBe(409);
    screen = IDLE;
    expect((await keys({ keys: ['Down', 'Enter'], expect: parsePrompt(trustScreen()).signature })).statusCode).toBe(409);
    expect(sent).toEqual([]);
  });

  it('a digit never reaches the question, even with a numbered lookalike above it', async () => {
    sent.length = 0;
    screen = trustScreen().replace(' Security guide', " ❯ 1. No, don't trust it\n   2. Cancel\n\n Security guide");
    const sig = parsePrompt(screen).signature;
    expect(isTrustPrompt(parsePrompt(screen))).toBe(true);
    for (const k of ['1', '2']) expect((await keys({ keys: [k], expect: sig })).statusCode, k).toBe(409);
    expect(sent).toEqual([]);
    screen = trustScreen();
  });

  it('the same question re-wrapped at another width is no other question: "No, exit" read at 200 columns goes at 137', async () => {
    sent.length = 0;
    const sig = parsePrompt(trustScreen()).signature; // read in the 200-column pane the session starts in
    // The worksheet's Terminal window then took the session to its own width, and Claude Code drew the question again.
    screen = trustScreen().replace(
      " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this\n folder first.",
      " Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from\n your team). If not, take a moment to review what's in this folder first.");
    expect(parsePrompt(screen).context).not.toEqual(CONTEXT);
    const r = await keys({ keys: ['Enter'], expect: sig });
    expect(r.statusCode, r.body).toBe(200);
    expect(sent).toEqual([['Enter']]);
    screen = trustScreen();
  });

  it('keys worked out from an older screen are refused: the list wraps, so Down from Yes would land on "No, exit"', async () => {
    sent.length = 0;
    screen = trustScreen({ on: 'yes' }); // the highlight was moved in the Terminal window after the card was read
    const sig = parsePrompt(screen).signature;
    expect(sig).toBe(parsePrompt(trustScreen()).signature); // same question, so the signature alone can't tell
    expect((await keys({ keys: ['Down', 'Enter'], expect: sig })).statusCode).toBe(409);
    expect(sent).toEqual([]);
    expect((await keys({ keys: ['Enter'], expect: sig })).statusCode).toBe(200); // Yes as the screen shows it now
    expect(sent).toEqual([['Enter']]);
    screen = trustScreen();
  });
});

describe("Send while the question shows: never Esc (that is its No, and \"No, exit\" closes Claude Code)", () => {
  it('nothing is typed and no key is pressed; the owner is told to answer it first', async () => {
    const keys: string[] = [];
    const t: Term = { screen: async () => trustScreen(), sendKeys: async (_i, k) => { keys.push(...k); } };
    const r = await readyForInput(t, 'cw-home-1', true, { sleep: async () => undefined });
    expect(r).toEqual({ ok: false, error: 'Claude Code is asking whether to trust this folder, so nothing was typed. Answer it in the Conversation window first.' });
    expect(keys).toEqual([]);
  });
});

describe('the watch after a start: needs the owner while the question is on screen', () => {
  let tmp: string;
  let shop: string;
  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwtrust-')));
    shop = path.join(tmp, 'projects', 'shop');
    fs.mkdirSync(shop, { recursive: true });
    resetFolderSafetyCache();
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Sessions on fakes: tmux shows `screen` and records every key or paste (there must be none). */
  const fake = () => {
    const f = { screen: trustScreen(), captures: 0, keys: [] as unknown[], pushes: [] as Array<{ t: string; sessions?: Array<{ id: string; needs?: { kind: string } }> }>, killed: [] as string[], dead: [] as string[] };
    const settings = { projectRoots: [path.join(tmp, 'projects')], allowBypass: false };
    let n = 0;
    const tmux = {
      nextName: async () => `cw-shop-${++n}`,
      create: async () => undefined,
      kill: async (name: string) => { f.killed.push(name); },
      list: async () => f.dead.map((name) => ({ name, dead: true })),
      screen: async () => { f.captures++; return f.screen; },
      sendKeys: async (...a: unknown[]) => { f.keys.push(a); },
      paste: async (...a: unknown[]) => { f.keys.push(a); },
    };
    const store = new Map<string, unknown>();
    const kv = { get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
    const bus = { emitEvent() {}, emit() {}, broadcast: (m: { t: string }) => { f.pushes.push(structuredClone(m)); } };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, bus as never, tmux as never, { get: () => settings } as never, path.join(tmp, 'state'));
    s.trustWatch = { everyMs: 5, forMs: 5000 };
    const hook = (id: string, kind: string, payload: Record<string, unknown> = {}) => s.ingest({ ts: Date.now(), session_id: id, project: 'shop', agent: 'main', kind, summary: kind, payload });
    return { f, s, hook, settings };
  };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('needs the owner (kind trust) while it shows, pushed to the web, then goes back to the status it had; no key is ever pressed', async () => {
    const { f, s } = fake();
    const r = await s.start({ project: shop });
    expect(s.get(r.sessionId)?.status).toBe('idle');
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs).toMatchObject({ kind: 'trust', message: TRUST_NEEDS }), { timeout: 3000, interval: 5 });
    expect(s.get(r.sessionId)?.status).toBe('needs_input');
    await vi.waitFor(() => expect(f.pushes.some((m) => m.t === 'sessions' && m.sessions?.some((x) => x.id === r.sessionId && x.needs?.kind === 'trust'))).toBe(true), { timeout: 3000, interval: 10 });
    f.screen = IDLE; // answered in the Terminal window
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs).toBeUndefined(), { timeout: 3000, interval: 5 });
    expect(s.get(r.sessionId)?.status).toBe('idle');
    expect(f.keys).toEqual([]);
  });

  it("stops at Claude's first hook event, which also clears the question", async () => {
    const { f, s, hook } = fake();
    const r = await s.start({ project: shop });
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs?.kind).toBe('trust'), { timeout: 3000, interval: 5 });
    hook(r.sessionId, 'session_start', { hook_event_name: 'SessionStart', cwd: shop, source: 'startup' });
    expect(s.get(r.sessionId)?.needs).toBeUndefined();
    expect(s.get(r.sessionId)?.status).toBe('idle');
    const seen = f.captures;
    await pause(60);
    expect(f.captures).toBe(seen); // no more captures: the watch has stopped
    expect(s.get(r.sessionId)?.needs).toBeUndefined();
  });

  it('a note or a launch is not a hook event; a session that ends stops the watch; a dead pane is no question', async () => {
    const { f, s, hook } = fake();
    const r = await s.start({ project: shop });
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs?.kind).toBe('trust'), { timeout: 3000, interval: 5 });
    hook(r.sessionId, 'note', { text: 'hi' });
    expect(s.get(r.sessionId)?.needs?.kind).toBe('trust');
    f.screen = trustScreen() + '\nPane is dead (status 0, Mon Oct 12 04:00:00 2026)';
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs).toBeUndefined(), { timeout: 3000, interval: 5 });
    f.screen = trustScreen();
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs?.kind).toBe('trust'), { timeout: 3000, interval: 5 });
    s.get(r.sessionId)!.status = 'failed'; // reconcile: Claude exited
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs).toBeUndefined(), { timeout: 3000, interval: 5 });
    const seen = f.captures;
    await pause(60);
    expect(f.captures).toBe(seen);
    expect(f.keys).toEqual([]);
  });

  it('after "No, exit" Claude Code closes: the session ends as done with a plain reason, not as a crash', async () => {
    const { f, s } = fake();
    const r = await s.start({ project: shop });
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs?.kind).toBe('trust'), { timeout: 3000, interval: 5 });
    s.noteTrustDeclined(r.tmux); // what the keys route does when the "No" answer is sent
    f.dead = [r.tmux]; // Claude Code exited
    await s.reconcile();
    expect(s.get(r.sessionId)?.status).toBe('done');
    expect(s.get(r.sessionId)?.activity).toMatch(/answered No when it asked whether to trust this folder/);
    // Without the No it is still reported as an unexpected exit.
    const other = await s.start({ project: shop });
    f.dead = [other.tmux];
    await s.reconcile();
    expect(s.get(other.sessionId)?.status).toBe('failed');
  });

  it('watches about a minute at most (here shortened), and a screen without the question changes nothing', async () => {
    const { f, s } = fake();
    f.screen = IDLE;
    s.trustWatch = { everyMs: 5, forMs: 40 };
    const r = await s.start({ project: shop });
    await vi.waitFor(() => expect(f.captures).toBeGreaterThan(1), { timeout: 3000, interval: 5 });
    await pause(100); // past the watch's 40 ms
    const seen = f.captures;
    await pause(60);
    expect(f.captures).toBe(seen);
    expect(s.get(r.sessionId)?.needs).toBeUndefined();
    expect(s.get(r.sessionId)?.status).toBe('idle');
  });

  it('Restart with Bypass watches the new pane', async () => {
    const { f, s } = fake();
    f.screen = IDLE;
    const r = await s.start({ project: shop });
    const again = await s.restartWithBypass(r.tmux);
    expect(f.killed).toEqual([r.tmux]);
    expect(again.tmux).not.toBe(r.tmux);
    f.screen = trustScreen(); // only the new pane's watch can see it: the old one stopped with its pane
    await vi.waitFor(() => expect(s.get(r.sessionId)?.needs?.kind).toBe('trust'), { timeout: 3000, interval: 5 });
    expect(s.get(r.sessionId)?.tmux).toBe(again.tmux);
    expect(f.keys).toEqual([]);
  });
});
