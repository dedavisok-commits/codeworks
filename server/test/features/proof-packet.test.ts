import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import type { Page } from 'playwright-core';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { lastWholeLines, maskedTail, readRuns, resultOf } from '../../src/features/proof-packet/runs.js';
import { notVerified } from '../../src/features/proof-packet/rules.js';
import { INCLUDE_ALL, makePacket } from '../../src/features/proof-packet/packet.js';
import { CHECK_GAP_MS, CHECK_TIMEOUT_MS, FRAME_GAP_MS, MAX_FRAMES, MAX_PICTURES, forgetRecordingsForTests, gathered, onFrame, recordingOf, setRecording, takePictures, watchPage } from '../../src/features/proof-packet/recorder.js';
import { PENDING_KEEP_MS, capPackets, pendingFolders, prunePending, proofRoot, writeMeta } from '../../src/features/proof-packet/store.js';
import { NAMES_MAX, changesSince, checkedNames, screenPatch } from '../../src/features/proof-packet/changes.js';
import { noteStart, startHeadOf } from '../../src/features/proof-packet/starts.js';
import { asstLine, line, makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// Proof packet: reading a session's test and build runs from its log (last run per command, stale before the last
// edit, a result it can't read never counted as a pass, output masked before it leaves), the rules for what was not
// verified, the patch screen, the recorder (no frame while a page has a password field;
// addresses without queries; caps), and end to end: the preview, making a packet (person only), its self-contained page and
// files, deleting it, and the gates.

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const iso = (ms: number) => new Date(ms).toISOString();
const toolResult = (id: string, text: string, isError = false, ts = iso(Date.now())) =>
  line({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }] } });
const bash = (id: string, command: string, ts: number) => asstLine(`m-${id}`, [{ type: 'tool_use', id, name: 'Bash', input: { command } }], undefined, iso(ts));
const edit = (id: string, ts: number) => asstLine(`m-${id}`, [{ type: 'tool_use', id, name: 'Edit', input: { file_path: '/srv/p/a.ts', old_string: 'a', new_string: 'b' } }], undefined, iso(ts));

/**
 * A stand-in page: its address, its frames (how many password fields Playwright's locator finds in each; -1 is an iframe that
 * went away during the check), how often it was asked, and three kinds of navigation: pushState (same document), a new
 * document, and Back or Forward from the browser's cache (no new document). `failing` (or `fail`, set later): every locator
 * fails; `hang`: no check answers; `defer`: checks answer only when `release()` is called; `watched: false`: the Browser hub
 * made it before the recorder was there.
 */
interface FakePage extends Page { asked: number; fields: number[]; hang: boolean; fail: boolean; defer: boolean; release(): void; pushState(url: string): void; newDocument(url: string, fields: number[]): void; restore(url: string, fields: number[]): void }
function fakePage(url: string, secret: boolean | number[], failing = false, opts: { watched?: boolean } = {}): FakePage {
  const on: Record<string, Array<(f?: unknown) => void>> = {};
  const main = { name: 'main' };
  const p = {
    asked: 0,
    hang: false,
    fail: false,
    defer: false,
    held: [] as Array<() => void>,
    release: () => { const h = p.held; p.held = []; for (const r of h) r(); },
    fields: Array.isArray(secret) ? secret : [secret ? 1 : 0],
    url: () => url,
    isClosed: () => false,
    mainFrame: () => main,
    on: (ev: string, fn: (f?: unknown) => void) => { (on[ev] ??= []).push(fn); },
    frames: () => p.fields.map((n) => ({
      isDetached: () => n < 0,
      locator: () => ({ count: async () => {
        p.asked++;
        if (p.hang) return new Promise<number>(() => undefined);
        if (p.defer) await new Promise<void>((r) => { p.held.push(r); });
        if (failing || p.fail || n < 0) throw new Error('gone');
        return n;
      } }),
    })),
    pushState: (to: string) => { url = to; for (const fn of on.framenavigated ?? []) fn(main); },
    newDocument: (to: string, fields: number[]) => { url = to; p.fields = fields; for (const fn of on.framenavigated ?? []) fn(main); for (const fn of on.domcontentloaded ?? []) fn(); },
    restore: (to: string, fields: number[]) => { url = to; p.fields = fields; for (const fn of on.framenavigated ?? []) fn(main); },
  };
  if (opts.watched !== false) watchPage(p as unknown as Page);
  return p as unknown as FakePage;
}

describe('the runs, the rules and the patch', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx(); });
  afterAll(async () => { await t.cleanup(); });

  it('keeps each command\'s last run, its result and masked tail, and the last edit', async () => {
    const T = Date.UTC(2026, 10, 2, 10);
    const f = path.join(t.transcripts, 'runs.jsonl');
    fs.writeFileSync(f, [
      bash('t1', 'npx vitest run', T), toolResult('t1', 'FAIL a.test.ts\n1 failed', true),
      edit('e1', T + 1000),
      bash('t2', 'npx vitest run', T + 2000), toolResult('t2', `ok\nTests 3 passed\nkey ${KEY}`),
      bash('b1', 'npx tsc --noEmit', T + 3000), toolResult('b1', 'src/a.ts(1,1): error TS2322: bad', true),
      bash('u1', 'npx jest', T + 4000), toolResult('u1', 'all good, I think'),
      edit('e2', T + 5000),
      bash('x1', 'ls', T + 6000), toolResult('x1', 'a b c'),
    ].join(''));
    const r = await readRuns(f);
    expect(r).toMatchObject({ read: true, edits: 2, lastEditAt: T + 5000 });
    expect(r.runs.map((x) => [x.label, x.kind, x.result, x.times])).toEqual([
      ['Running: npx vitest run', 'test', 'passed', 2],
      ['Running: npx tsc --noEmit', 'build', 'failed', 1],
      ['Running: npx jest', 'test', 'unknown', 1],
    ]);
    expect(r.runs[0].tail).toContain('Tests 3 passed');
    expect(r.runs[0].tail).not.toContain(KEY.slice(14, 40));
    expect(await readRuns(null)).toMatchObject({ read: false });
    expect(await readRuns(path.join(t.transcripts, 'gone.jsonl'))).toMatchObject({ read: false });
    const nv = notVerified({ runs: r, pictures: 0, frames: 0, changed: 2, uncommitted: 1 });
    expect(nv).toEqual([
      'The tests last ran before the last edit, so they did not run on the final code.',
      'The last build run of "Running: npx tsc --noEmit" failed.',
      '"Running: npx jest" finished, but CodeWorks couldn\'t read whether its tests passed (a test runner it doesn\'t know).',
      'No page was looked at: there is no recording and no picture.',
      '1 changed file is not committed yet.',
    ]);
    expect(notVerified({ runs: { runs: [], lastEditAt: 1, edits: 1, read: true }, pictures: 1, frames: 0, changed: 0, uncommitted: 0 }))
      .toEqual(['No tests were run in this session.', 'No build or type check was run.']);
    expect(notVerified({ runs: { runs: [], lastEditAt: null, edits: 0, read: false }, pictures: 1, frames: 0, changed: 0, uncommitted: 0 })[0]).toMatch(/log of this session is gone/);
  });

  it('never runs a pattern over a long text: 1 MB outputs and patches are read in well under a second', () => {
    const MB = 1024 * 1024;
    const started = Date.now();
    expect(resultOf('test', `${'a'.repeat(MB)}\n3 passed`, false)).toBe('passed');
    expect(resultOf('build', 'b'.repeat(MB), false)).toBe('passed');
    expect(maskedTail('c'.repeat(MB))).toBe('');
    expect(maskedTail(`${'d'.repeat(MB)}\nlast line`)).toBe('last line');
    expect(screenPatch(`diff --git a/x b/${'e'.repeat(MB)}\n+${'f'.repeat(MB)}`).length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lastWholeLines('one\ntwo\nthree', 8)).toBe('three');
  });

  it('checks each changed file name once, after cutting the list: 100,000 names in well under a second', () => {
    const names = Array.from({ length: 100_000 }, (_, i) => (i % 7 === 0 ? `conf/${i}/.env` : `src/file${i}.ts`));
    const started = Date.now();
    const c = checkedNames(names);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(c.leftOut).toBe(true);
    expect(c.shown.length).toBe(500);
    expect(c.hidden).toBe(Math.ceil(NAMES_MAX / 7));
  });

  it("the patch leaves out .codeworks and hides a key file's changes", () => {
    const p = screenPatch(['diff --git a/a.ts b/a.ts', '+ok', 'diff --git a/.codeworks/x b/.codeworks/x', '+notes', 'diff --git a/.env b/.env', '+A=secret'].join('\n'));
    expect(p).toContain('+ok');
    expect(p).not.toContain('notes');
    expect(p).not.toContain('A=secret');
    expect(p).toContain('(hidden: a file whose name says it can hold keys or passwords)');
    // A header git quoted (an unusual character in the name) can't be read plainly: that file's changes are hidden.
    const q = screenPatch(['diff --git "a/conf/caf\\303\\251/.env" "b/conf/caf\\303\\251/.env"', '+B=secret'].join('\n'));
    expect(q).not.toContain('B=secret');
  });
});

describe('the recorder', () => {
  let t: TestCtx;
  let root: string;
  beforeAll(() => {
    t = makeCtx();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwproofrec-'));
    proofRoot.dir = path.join(root, 'proof');
  });
  afterAll(async () => { await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const written = (S: string) => gathered(S).frames.map((f) => fs.readFileSync(f.file, 'utf8'));

  it('keeps a frame only once a check that started after it came back clean, with addresses masked', async () => {
    const S = crypto.randomUUID();
    const key = `${S}:w1`;
    const page = fakePage('https://example.com/app?token=abc123secret#frag', false);
    setRecording(S, true);
    let now = 1_000_000;
    await onFrame(t.ctx, key, Buffer.from('f1'), page, now); // a check starts with it: f1 was taken before it started
    expect(written(S)).toEqual(['f1']);
    expect(onFrame(t.ctx, key, Buffer.from('f2'), page, (now += FRAME_GAP_MS))).toBeNull(); // no check due: f2 waits in memory
    expect(written(S)).toEqual(['f1']);
    await onFrame(t.ctx, key, Buffer.from('f3'), page, (now += FRAME_GAP_MS)); // the next check clears f2 and f3
    expect(written(S)).toEqual(['f1', 'f2', 'f3']);
    expect(gathered(S).frames[0].url).toBe('https://example.com/app');
    expect(await takePictures(t.ctx, S, '/srv/p', now)).toMatchObject({ taken: 1 });
    expect(gathered(S).pictures[0].url).toBe('https://example.com/app');
  });

  it('keeps nothing from a page with a password field (in any frame), a key console, a failing check', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const now = 2_000_000;
    for (const [w, page] of [
      ['w1', fakePage('https://example.com/login', true)],
      ['w2', fakePage('https://shop.example/pay', [0, 0, 1])], // a payment frame inside the page
      ['w4', fakePage('https://console.cloud.google.com/apis/credentials', false)],
      ['w5', fakePage('https://github.com./settings/tokens', false)], // a trailing dot changes nothing
      ['w6', fakePage('about:blank', false)],
      ['w7', fakePage('https://example.org/', false, true)],
    ] as const) await onFrame(t.ctx, `${S}:${w}`, Buffer.from('x'), page, now);
    expect(written(S)).toEqual([]);
    // A field found (or a check that couldn't be sure) drops the window's newest picture too: none is offered.
    expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: [] });
  });

  it('a page that showed a password field stays marked (a "show password" toggle, a pushState route change) until a new document', async () => {
    const S = crypto.randomUUID();
    const page = fakePage('https://example.com/login', true);
    let now = 3_000_000;
    await onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now); // not recording: the check runs all the same, and marks it
    setRecording(S, true);
    page.fields = [0]; // the field became plain text
    await onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, (now += 2000));
    page.pushState('https://example.com/login#step2'); // same document
    await onFrame(t.ctx, `${S}:w`, Buffer.from('c'), page, (now += 2000));
    expect(written(S)).toEqual([]);
    expect((await takePictures(t.ctx, S, '/srv/p', now)).taken).toBe(0);
    page.newDocument('https://example.com/home', [0]);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('d'), page, (now += 2000)); // its check (after the load) clears the mark; d isn't kept
    await onFrame(t.ctx, `${S}:w`, Buffer.from('e'), page, now + 2000);
    expect(written(S)).toEqual(['e']);
  });

  it('a navigation throws away the frames waiting and the check under way; a field that appears later throws away the frames before it', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://example.com/', false);
    let now = 4_000_000;
    const pending = onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now);
    page.pushState('https://example.com/next'); // before the check answers
    await pending;
    expect(written(S)).toEqual([]);
    onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, (now += FRAME_GAP_MS)); // waits (no check due)
    page.fields = [1]; // a sign-in box opens in the same document
    await onFrame(t.ctx, `${S}:w`, Buffer.from('c'), page, now + FRAME_GAP_MS);
    expect(written(S)).toEqual([]);
  });

  it('pictures: the newest frame, checked when the button is pressed; never after a field or a navigation; at most MAX_PICTURES', async () => {
    const S = crypto.randomUUID();
    const page = fakePage('https://example.com/', false);
    const now = 5_000_000;
    await onFrame(t.ctx, `${S}:w`, Buffer.from('p'), page, now);
    const asked = page.asked;
    expect(await takePictures(t.ctx, S, '/srv/p', now + 600_000)).toEqual({ taken: 1, refused: [] }); // a still page, minutes later
    expect(page.asked).toBe(asked + 1); // the press ran its own check
    page.pushState('https://example.com/other');
    expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: ['the page changed since: try again'] });
    await onFrame(t.ctx, `${S}:w`, Buffer.from('q'), page, now + CHECK_GAP_MS);
    for (let i = 1; i < MAX_PICTURES; i++) expect((await takePictures(t.ctx, S, '/srv/p', now + i)).taken).toBe(1);
    expect((await takePictures(t.ctx, S, '/srv/p', now + 60)).refused).toEqual([`a packet holds at most ${MAX_PICTURES} pictures`]);
    const S2 = crypto.randomUUID();
    const p2 = fakePage('https://example.com/', false);
    await onFrame(t.ctx, `${S2}:w`, Buffer.from('r'), p2, now);
    p2.fields = [1]; // a sign-in box opened after the frame
    expect(await takePictures(t.ctx, S2, '/srv/p', now)).toEqual({ taken: 0, refused: ['the page has shown a password field'] });
  });

  it('Back or Forward from the browser\'s cache to an address where a field was seen is marked again (no new document needed)', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://example.com/login?next=1', true);
    let now = 8_000_000;
    await onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now); // marks it, and its address
    page.newDocument('https://example.com/home', [0]);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('x'), page, (now += CHECK_GAP_MS)); // clears the mark
    await onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, (now += CHECK_GAP_MS));
    expect(written(S)).toEqual(['b']);
    page.restore('https://example.com/login#top', [0]); // Back: restored from the cache, its field covered for now
    expect(onFrame(t.ctx, `${S}:w`, Buffer.from('c'), page, (now += CHECK_GAP_MS))).toBeNull();
    expect(recordingOf(S).skipped).toBe('a password field was seen at this address');
    expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: [] }); // its frame was never offered
    page.restore('https://example.com/home', [0]); // Forward: still marked (no new document since)
    await onFrame(t.ctx, `${S}:w`, Buffer.from('d'), page, now + CHECK_GAP_MS);
    expect(written(S)).toEqual(['b']);
  });

  it('a page first seen part-way through its life is marked until it loads a new document', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://example.com/', false, false, { watched: false });
    const now = 9_000_000;
    expect(onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now)).toBeNull();
    expect(recordingOf(S).skipped).toMatch(/reload it/);
    page.newDocument('https://example.com/', [0]);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('x'), page, now + CHECK_GAP_MS); // clears the mark
    await onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, now + 2 * CHECK_GAP_MS);
    expect(written(S)).toEqual(['b']);
  });

  // A check that can't be sure counts exactly like a field found: each kind of "not sure" goes through the same path.
  const kinds = {
    'a failed count': { unsure: (p: FakePage) => { p.fail = true; }, sure: (p: FakePage) => { p.fail = false; }, clean: [0] },
    'a detached frame': { unsure: (p: FakePage) => { p.fields = [0, -1]; }, sure: (p: FakePage) => { p.fields = [0]; }, clean: [0] },
    'no answer in time': { unsure: (p: FakePage) => { p.hang = true; }, sure: (p: FakePage) => { p.hang = false; }, clean: [0] },
  } as const;
  const UNSURE = 'the page could not be checked for a password field, so it counts as having shown one';
  for (const [kind, k] of Object.entries(kinds)) {
    it(`an unsure check (${kind}) marks the page like a field: frames and picture dropped, kept marked until a new document and a clean check after it`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      // Every check is given its full time (a hanging one answers "not sure" after CHECK_TIMEOUT_MS).
      const settle = async (c: Promise<void> | null) => { expect(c).not.toBeNull(); await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS); await c; };
      try {
        const S = crypto.randomUUID();
        setRecording(S, true);
        const page = fakePage('https://example.com/app', false);
        let now = 12_000_000;
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now));
        expect(written(S)).toEqual(['a']);
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, (now += FRAME_GAP_MS))).toBeNull(); // b waits, and is the newest picture
        k.unsure(page);
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('c'), page, (now += FRAME_GAP_MS)));
        expect(written(S)).toEqual(['a']); // b and c dropped
        expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: [] }); // the newest picture dropped
        // Clean answers on the same document change nothing: no check even runs while it is marked.
        k.sure(page);
        const asked = page.asked;
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('d'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(recordingOf(S).skipped).toBe(UNSURE);
        page.pushState('https://example.com/app#next'); // a same-document navigation doesn't clear it
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('e'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(page.asked).toBe(asked);
        expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: [] });
        // A new document, but the clean check under way started before the next navigation: it clears nothing.
        page.newDocument('https://example.com/two', [...k.clean]);
        page.defer = true;
        const early = onFrame(t.ctx, `${S}:w`, Buffer.from('f'), page, (now += CHECK_GAP_MS));
        expect(early).not.toBeNull();
        page.newDocument('https://example.com/three', [...k.clean]);
        page.defer = false;
        page.release();
        await settle(early);
        // Still marked: g, taken now, would be kept by its own clean check if the early answer had cleared the mark.
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('g'), page, (now += CHECK_GAP_MS))); // this check started after the load: it clears
        expect(written(S)).toEqual(['a']);
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('h'), page, (now += CHECK_GAP_MS)));
        expect(written(S)).toEqual(['a', 'h']);
        expect(recordingOf(S).skipped).toBeUndefined();
        // Unsure again on this document: marked again, and only a new document and a clean check after it clear it.
        k.unsure(page);
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('i'), page, (now += CHECK_GAP_MS)));
        k.sure(page);
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('j'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(written(S)).toEqual(['a', 'h']);
        page.newDocument('https://example.com/four', [...k.clean]);
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('k'), page, (now += CHECK_GAP_MS))); // the clearing check; k isn't kept
        await settle(onFrame(t.ctx, `${S}:w`, Buffer.from('l'), page, (now += CHECK_GAP_MS)));
        expect(written(S)).toEqual(['a', 'h', 'l']);
        // Back to an address where the unsure check ran marks it again, as a field seen there would.
        page.restore('https://example.com/app', [...k.clean]);
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('m'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(recordingOf(S).skipped).toBe('a password field was seen at this address');
      } finally { vi.useRealTimers(); }
    });

    it(`a picture press whose check is unsure (${kind}) is refused and marks the page`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const S = crypto.randomUUID();
        const page = fakePage('https://example.com/', false);
        const now = 13_000_000;
        await onFrame(t.ctx, `${S}:w`, Buffer.from('p'), page, now);
        k.unsure(page);
        const press = takePictures(t.ctx, S, '/srv/p', now);
        await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
        expect(await press).toEqual({ taken: 0, refused: [UNSURE] });
        k.sure(page);
        expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: [] }); // its picture went
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('q'), page, now + CHECK_GAP_MS)).toBeNull(); // still marked
      } finally { vi.useRealTimers(); }
    });
  }

  // A field seen, or a check that wasn't sure, counts even when the page changed route (or loaded) while it was checked.
  const during = {
    'a field': { set: (p: FakePage) => { p.fields = [1]; }, why: 'the page has shown a password field' },
    'a failed count': { set: (p: FakePage) => { p.fail = true; }, why: UNSURE },
    'a detached frame': { set: (p: FakePage) => { p.fields = [0, -1]; }, why: UNSURE },
    'no answer in time': { set: (p: FakePage) => { p.hang = true; }, why: UNSURE },
  } as const;
  for (const [kind, k] of Object.entries(during)) {
    it(`${kind} answered after a pushState during the check still marks the page (a "show password" toggle later keeps nothing)`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const S = crypto.randomUUID();
        setRecording(S, true);
        const page = fakePage('https://spa.example/login', false);
        let now = 14_000_000;
        const first = onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now);
        await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS); await first;
        expect(written(S)).toEqual(['a']);
        k.set(page);
        page.defer = true;
        const check = onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, (now += CHECK_GAP_MS));
        expect(check).not.toBeNull();
        page.pushState('https://spa.example/login/step2'); // the route changes while the check is out
        page.defer = false;
        page.release();
        await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS); await check;
        // Show password: the field becomes plain text, the page answers clean on the same document.
        page.fields = [0]; page.fail = false; page.hang = false;
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('c'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('d'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(recordingOf(S).skipped).toBe(k.why);
        expect(written(S)).toEqual(['a']);
        // The address the check started at is remembered: back to it from the cache marks it again.
        page.newDocument('https://spa.example/home', [0]);
        await onFrame(t.ctx, `${S}:w`, Buffer.from('e'), page, (now += CHECK_GAP_MS));
        page.restore('https://spa.example/login', [0]);
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('f'), page, (now += CHECK_GAP_MS))).toBeNull();
        expect(recordingOf(S).skipped).toBe('a password field was seen at this address');
      } finally { vi.useRealTimers(); }
    });

    it(`a picture press answered with ${kind} after a pushState during it is refused and marks the page`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const S = crypto.randomUUID();
        const page = fakePage('https://spa.example/login', false);
        const now = 15_000_000;
        await onFrame(t.ctx, `${S}:w`, Buffer.from('p'), page, now);
        k.set(page);
        page.defer = true;
        const press = takePictures(t.ctx, S, '/srv/p', now);
        await Promise.resolve();
        page.pushState('https://spa.example/login/step2');
        page.defer = false;
        page.release();
        await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
        expect(await press).toEqual({ taken: 0, refused: [k.why] });
        page.fields = [0]; page.fail = false; page.hang = false;
        expect(onFrame(t.ctx, `${S}:w`, Buffer.from('q'), page, now + CHECK_GAP_MS)).toBeNull(); // still marked
      } finally { vi.useRealTimers(); }
    });
  }

  it('every address a marked page was at is remembered: Back or Forward to one from the cache marks it again', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://spa.example/login', false);
    let now = 18_000_000;
    await onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now);
    page.fields = [1];
    page.defer = true;
    const check = onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, (now += CHECK_GAP_MS));
    page.pushState('https://spa.example/login/step2'); // reached while the check was out
    page.defer = false;
    page.release();
    await check;
    page.pushState('https://spa.example/login/step3'); // reached while marked
    page.newDocument('https://spa.example/home', [0]);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('c'), page, (now += CHECK_GAP_MS)); // clears the mark
    await onFrame(t.ctx, `${S}:w`, Buffer.from('d'), page, (now += CHECK_GAP_MS));
    expect(written(S)).toEqual(['a', 'd']);
    for (const back of ['https://spa.example/login/step2', 'https://spa.example/login/step3']) {
      page.restore(back, [0]); // from the cache, the field shown as plain text now
      expect(onFrame(t.ctx, `${S}:w`, Buffer.from('x'), page, (now += CHECK_GAP_MS))).toBeNull();
      expect(recordingOf(S).skipped).toBe('a password field was seen at this address');
      page.newDocument('https://spa.example/home', [0]);
      await onFrame(t.ctx, `${S}:w`, Buffer.from('y'), page, (now += CHECK_GAP_MS));
    }
    expect(written(S)).toEqual(['a', 'd']);
  });

  it('a navigation to an address too long to check marks the page with that reason', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://example.com/', false);
    const now = 19_000_000;
    await onFrame(t.ctx, `${S}:w`, Buffer.from('a'), page, now);
    page.pushState(`https://example.com/${'a'.repeat(17 * 1024)}`);
    page.pushState('https://example.com/short'); // same document: still marked, for the long address's reason
    expect(onFrame(t.ctx, `${S}:w`, Buffer.from('b'), page, now + CHECK_GAP_MS)).toBeNull();
    expect(recordingOf(S).skipped).toBe('the page\'s address is too long to check');
    expect(written(S)).toEqual(['a']);
  });

  it("marking a page drops every window's newest picture of it, another window's included", async () => {
    const S = crypto.randomUUID();
    const page = fakePage('https://example.com/shared', false);
    const now = 16_000_000;
    await onFrame(t.ctx, `${S}:w1`, Buffer.from('one'), page, now);
    onFrame(t.ctx, `${S}:w2`, Buffer.from('two'), page, now + 1); // no check due: w2's newest picture stands
    page.fields = [1];
    await onFrame(t.ctx, `${S}:w1`, Buffer.from('three'), page, now + CHECK_GAP_MS); // finds the field
    expect(await takePictures(t.ctx, S, '/srv/p', now)).toEqual({ taken: 0, refused: [] }); // neither window offers one
  });

  it('when the remembered addresses are full, every change of address marks the page until a new document and a clean check', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://many.example/0', true);
    let now = 17_000_000;
    for (let i = 0; i <= 500; i++) {
      page.newDocument(`https://many.example/${i}`, [1]);
      await onFrame(t.ctx, `${S}:w`, Buffer.from('x'), page, (now += CHECK_GAP_MS));
    }
    page.newDocument('https://many.example/clean', [0]);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('y'), page, (now += CHECK_GAP_MS)); // clears the mark
    await onFrame(t.ctx, `${S}:w`, Buffer.from('z'), page, (now += CHECK_GAP_MS));
    expect(written(S)).toEqual(['z']);
    page.pushState('https://many.example/never-seen'); // same document, an address never marked: marked all the same
    expect(onFrame(t.ctx, `${S}:w`, Buffer.from('n'), page, (now += CHECK_GAP_MS))).toBeNull();
    expect(recordingOf(S).skipped).toMatch(/too many addresses/);
    page.newDocument('https://many.example/next', [0]);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('o'), page, (now += CHECK_GAP_MS));
    await onFrame(t.ctx, `${S}:w`, Buffer.from('r'), page, now + CHECK_GAP_MS);
    expect(written(S)).toEqual(['z', 'r']);
  });

  it('after a restart, counts what the folder already holds and goes on from there', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true, '/srv/p');
    const page = fakePage('https://example.com/', false);
    let now = 6_000_000;
    await onFrame(t.ctx, `${S}:w`, Buffer.from('b1'), page, now);
    await onFrame(t.ctx, `${S}:w`, Buffer.from('b2'), page, (now += CHECK_GAP_MS));
    forgetRecordingsForTests(); // as a CodeWorks restart leaves it: nothing in memory, the folder as it was
    expect(setRecording(S, true)).toMatchObject({ on: true, frames: 2, bytes: 4 });
    await onFrame(t.ctx, `${S}:w`, Buffer.from('b3'), page, now + 2 * CHECK_GAP_MS);
    expect(gathered(S).frames.map((f) => path.basename(f.file))).toEqual(['000001.jpg', '000002.jpg', '000003.jpg']);
    expect(recordingOf(S)).toMatchObject({ on: true, frames: 3 });
  });

  it('stops at its limit', async () => {
    const S = crypto.randomUUID();
    setRecording(S, true);
    const page = fakePage('https://example.com/', false);
    let now = 7_000_000;
    for (let i = 0; i < MAX_FRAMES + 3; i++) await onFrame(t.ctx, `${S}:w`, Buffer.from('f'), page, (now += CHECK_GAP_MS));
    expect(recordingOf(S)).toMatchObject({ on: false, frames: MAX_FRAMES, full: expect.stringMatching(/limit/) });
  });
});

describe('the changes, the start of the session, and the gathered folders', () => {
  let t: TestCtx;
  let tmp: string;
  beforeAll(() => { t = makeCtx(); tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwproofch-'))); });
  afterAll(async () => { await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const git = (cwd: string, env: Record<string, string>, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...env },
  });

  it("a key file whose name git would quote (conf/café/.env) is never in the patch; the start's HEAD wins over backdated commits", async () => {
    const p = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(p, 'conf', 'café'), { recursive: true });
    git(p, {}, 'init', '-q');
    fs.writeFileSync(path.join(p, 'conf', 'café', '.env'), 'A=old\n');
    fs.writeFileSync(path.join(p, 'a.ts'), 'one\n');
    git(p, {}, 'add', '.'); git(p, {}, 'commit', '-qm', 'start');
    const startHead = git(p, {}, 'rev-parse', 'HEAD').trim();
    const startedAt = Date.now();
    fs.writeFileSync(path.join(p, 'conf', 'café', '.env'), 'A=topsecretvalue\n');
    fs.writeFileSync(path.join(p, 'a.ts'), 'two\n');
    // A commit made in the session but dated years back: by dates it would count as before the session.
    git(p, { GIT_COMMITTER_DATE: '@1000000000 +0000', GIT_AUTHOR_DATE: '@1000000000 +0000' }, 'commit', '-qam', 'backdated');
    const c = await changesSince(p, startedAt, startHead);
    expect(c.base).toBe('start');
    expect(c.patch).not.toContain('topsecretvalue');
    expect(c.patch).toContain('+two');
    expect(c.files.map((f) => f.path).sort()).toEqual(['(hidden: a file whose name says it can hold keys or passwords)', 'a.ts']);
    expect(c.commits.map((x) => x.subject)).toEqual(['backdated']);
    const byDates = await changesSince(p, startedAt);
    expect(byDates.base).toBe('dates');
    expect(byDates.commits).toEqual([]); // the backdated commit hides from the dates: why the start's HEAD is kept
  });

  it('notes HEAD when a session starts, once', async () => {
    const root = path.join(tmp, 'www');
    const proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    git(proj, {}, 'init', '-q');
    fs.writeFileSync(path.join(proj, 'x'), 'x\n');
    git(proj, {}, 'add', '.'); git(proj, {}, 'commit', '-qm', 'x');
    const t2 = makeCtx([root]);
    const S = crypto.randomUUID();
    const e = t2.ctx.sessions.ingest({ ts: Date.now(), session_id: S, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    await noteStart(t2.ctx, e);
    const head = git(proj, {}, 'rev-parse', 'HEAD').trim();
    expect(startHeadOf(t2.ctx, S)).toBe(head);
    fs.writeFileSync(path.join(proj, 'x'), 'y\n');
    git(proj, {}, 'commit', '-qam', 'y');
    await noteStart(t2.ctx, e); // a resume keeps the first
    expect(startHeadOf(t2.ctx, S)).toBe(head);
    await t2.cleanup();
  });

  it('gathered folders: known by project for Delete project, thrown away after 48 hours untouched (not while running), counted in the cap', () => {
    proofRoot.dir = path.join(tmp, 'state');
    const A = crypto.randomUUID(), B = crypto.randomUUID();
    writeMeta(A, '/srv/projects/one');
    writeMeta(B, '/srv/projects/two');
    expect(pendingFolders().map((x) => x.project).sort()).toEqual(['/srv/projects/one', '/srv/projects/two']);
    const later = Date.now() + PENDING_KEEP_MS + 60_000;
    expect(prunePending(later, (s) => s === B)).toBe(1);
    expect(pendingFolders().map((x) => x.session)).toEqual([B]);
    expect(capPackets(0)).toEqual([]); // nothing to remove but packets; the gathered bytes still count
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  const sid = crypto.randomUUID();
  const person = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
  const post = (url: string, payload: unknown, headers = person()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_COMMITTER_DATE: '@1700000000 +0000', GIT_AUTHOR_DATE: '@1700000000 +0000' },
  });

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwproof-')));
    proofRoot.dir = path.join(tmp, 'state', 'proof');
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    git(proj, 'init', '-q');
    fs.writeFileSync(path.join(proj, 'a.ts'), 'one\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'before the session');
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    fs.writeFileSync(path.join(proj, 'a.ts'), `const key = "${KEY}";\n`);
    fs.writeFileSync(path.join(proj, '.env'), 'A=secret\n');
    const now = Date.now();
    putTranscript(t, '-tmp-demo', sid, userLine('make it work', { cwd: proj, sessionId: sid }, iso(now))
      + edit('e1', now + 1000) + bash('t1', 'npm test', now + 2000) + toolResult('t1', 'Tests 4 passed', false, iso(now + 2500)));
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is on at home and in clean', () => { expect(featureOn('proof-packet')).toBe(true); });

  it('previews what a packet would hold: the tests, what was not verified, the changes (masked)', async () => {
    const r = await get(`/api/proof-packet?session=${sid}`);
    expect(r.statusCode).toBe(200);
    const { preview, packets } = r.json();
    expect(packets).toEqual([]);
    expect(preview.runs.runs).toMatchObject([{ label: 'Running: npm test', kind: 'test', result: 'passed' }]);
    expect(preview.notVerified).toContain('No page was looked at: there is no recording and no picture.');
    expect(preview.changes.files.map((f: { path: string }) => f.path).sort()).toEqual(['(hidden: a file whose name says it can hold keys or passwords)', 'a.ts']);
    expect(preview.changes.uncommitted).toBe(2);
    expect(preview.changes.patch).not.toContain(KEY.slice(14, 40));
    expect(preview.changes.patch).not.toContain('A=secret');
  });

  it('makes a packet (the person only): a self-contained page that runs nothing, its files, listed and deletable', async () => {
    const S = sid;
    // Two real frames from ffmpeg itself, recorded as the Browser window showed them.
    const frames = path.join(tmp, 'frames');
    fs.mkdirSync(frames);
    const jpgs = ((): Buffer[] => {
      try {
        execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '3', path.join(frames, '%02d.jpg')]);
        return fs.readdirSync(frames).sort().map((n) => fs.readFileSync(path.join(frames, n)));
      } catch { return [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]; } // no ffmpeg here: the packet falls back to a strip
    })();
    setRecording(S, true);
    const page = fakePage('https://example.com/done?session=zz', false);
    let now = Date.now();
    for (const j of jpgs) await onFrame(t.ctx, `${S}:w1`, j, page, (now += CHECK_GAP_MS));
    expect((await post('/api/proof-packet/picture', { session: S })).json()).toMatchObject({ taken: 1, refused: [] });

    expect((await post('/api/proof-packet', { session: S }, { cookie: t.cookie, 'x-csrf-token': t.csrf } as never)).statusCode).toBe(403);
    const made = await post('/api/proof-packet', { session: S });
    expect(made.statusCode).toBe(200);
    const s = made.json();
    expect(s).toMatchObject({ session: S, project: proj, pictures: 1, frames: 3 });
    expect(s.files).toEqual(expect.arrayContaining(['index.html', 'diff.patch', 'tests.txt', 'summary.json']));
    const page1 = await get(`/api/proof-packet/files/${s.id}/index.html`);
    expect(page1.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
    expect(page1.body).not.toMatch(/<script/i);
    expect(page1.body).toContain('What was not verified');
    expect(page1.body).toContain('Running: npm test');
    expect(page1.body).toContain('data:image/jpeg;base64,');
    expect(page1.body).toContain('https://example.com/done');
    expect(page1.body).not.toContain('session=zz');
    expect(page1.body).not.toContain('<video');
    expect(page1.body.includes('The video is the file <code>video.mp4</code>') || page1.body.includes('No video could be made')).toBe(true);
    // A recording still running when the packet is made stops first, and the answer says so.
    expect(s.recordingStopped).toBe(true);
    if (s.video) expect((await get(`/api/proof-packet/files/${s.id}/video.mp4`)).headers['content-type']).toBe('video/mp4');
    expect((await get(`/api/proof-packet/files/${s.id}/diff.patch`)).body).not.toContain(KEY.slice(14, 40));
    expect((await get(`/api/proof-packet/files/${s.id}/../../x`)).statusCode).toBe(404);
    expect((await get(`/api/proof-packet/files/${s.id}/other.txt`)).statusCode).toBe(404);
    // The gathered pictures and recording are used up.
    expect(recordingOf(S)).toMatchObject({ on: false, frames: 0 });
    expect((await get(`/api/proof-packet?session=${S}`)).json().packets.map((p: { id: string }) => p.id)).toEqual([s.id]);
    expect((await app.inject({ method: 'DELETE', url: `/api/proof-packet/${s.id}`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/proof-packet/${s.id}`, headers: person() })).json()).toEqual({ deleted: s.id });
    expect((await get(`/api/proof-packet/files/${s.id}/index.html`)).statusCode).toBe(404);
  });

  it('while a packet is being made, recording and pictures are refused, so nothing gathered meanwhile is thrown away', async () => {
    const making = makePacket({ session: sid, project: proj, startedAt: Date.now() - 60_000, runs: { runs: [], lastEditAt: null, edits: 0, read: false }, include: INCLUDE_ALL });
    const rec = await post('/api/proof-packet/record', { session: sid, on: true });
    const pic = await post('/api/proof-packet/picture', { session: sid });
    const made = await making;
    expect(rec.statusCode, rec.body).toBe(409);
    expect(rec.json().error).toMatch(/being made/);
    expect(pic.statusCode, pic.body).toBe(409);
    expect(pic.json().error).toMatch(/being made/);
    expect(recordingOf(sid).on).toBe(false);
    // Once it is made, recording starts again as usual.
    expect((await post('/api/proof-packet/record', { session: sid, on: true })).json()).toMatchObject({ on: true });
    expect((await post('/api/proof-packet/record', { session: sid, on: false })).json()).toMatchObject({ on: false });
    expect((await app.inject({ method: 'DELETE', url: `/api/proof-packet/${made.id}`, headers: person() })).statusCode).toBe(200);
  });

  it('puts every gathered picture in the packet: none is lost when the pictures are used up', async () => {
    const page = fakePage('https://example.com/pics', false);
    await onFrame(t.ctx, `${sid}:w1`, Buffer.from('pic'), page, Date.now());
    for (let i = 0; i < MAX_PICTURES; i++) expect((await post('/api/proof-packet/picture', { session: sid })).json()).toMatchObject({ taken: 1 });
    expect(gathered(sid).pictures.length).toBe(MAX_PICTURES);
    const s = (await post('/api/proof-packet', { session: sid, include: { tests: false, changes: false, pictures: true, recording: false } })).json();
    expect(s.pictures).toBe(MAX_PICTURES);
    expect((await get(`/api/proof-packet/files/${s.id}/index.html`)).body.split('data:image/jpeg;base64,').length - 1).toBe(MAX_PICTURES);
    expect((await app.inject({ method: 'DELETE', url: `/api/proof-packet/${s.id}`, headers: person() })).json()).toEqual({ deleted: s.id });
  });

  it('leaves out the parts unticked; recording and pictures are the person\'s only; the gates', async () => {
    const s = (await post('/api/proof-packet', { session: sid, include: { tests: false, changes: false, pictures: false, recording: false } })).json();
    expect(s.files).toEqual(['index.html', 'summary.json']);
    expect(s.runs).toEqual([]);
    expect((await post('/api/proof-packet', { session: sid, include: { tests: 'yes' } })).statusCode).toBe(400);
    expect((await post('/api/proof-packet/record', { session: sid, on: true }, { cookie: t.cookie, 'x-csrf-token': t.csrf } as never)).statusCode).toBe(403);
    const fresh = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: fresh, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    expect((await post('/api/proof-packet/picture', { session: fresh })).statusCode).toBe(409);
    expect((await get(`/api/proof-packet?session=${crypto.randomUUID()}`)).json()).toEqual({ error: 'No proof packet for that session' });
    expect((await get('/api/proof-packet?session=nope')).statusCode).toBe(400);
  });
});
