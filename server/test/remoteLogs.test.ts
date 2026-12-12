import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewCwEvent } from '../src/lib/events.js';
import type { SessionView } from '../src/lib/state.js';
import {
  LogCopier, lineStartBefore, safeFolderName, startLogCopy, type LogBox, type LogCopyLimits,
  MAX_LOG_COPY_BYTES, MAX_SUBAGENT_FILES_PER_SESSION, MAX_BOX_COPY_BYTES, MAX_RESTARTS_PER_HOUR,
} from '../src/services/remote/logs.js';
import { shJoin } from '../src/services/remote/quote.js';
import { HostUnreachable, RemoteCommandError } from '../src/services/remote/ssh.js';

/**
 * Nothing here reaches a machine over SSH. The stand-in box runs each command the way sshd hands it to the box user's
 * shell (`sh -c <the shJoin'd command line>`), on this machine, with HOME pointed at a temp folder that plays the box
 * user's home. So the scripts and their quoting are the real ones; only the network hop is missing.
 */
class FakeBox implements LogBox {
  calls: string[][] = [];
  unreachable = false;
  /** Answer a command with this text instead of running it (null: run it). */
  answer: ((argv: string[]) => string | null) | null = null;
  /** Wait this long before running a command (to test that copies don't overlap). */
  delayMs = 0;
  running = 0;
  maxRunning = 0;
  constructor(private home: string) {}
  async run(argv: string[]): Promise<string> {
    this.calls.push(argv);
    if (this.unreachable) throw new HostUnreachable('lamp2', 'Connection refused');
    const canned = this.answer?.(argv);
    if (canned !== null && canned !== undefined) return canned;
    this.running++;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      return await new Promise((resolve, reject) => {
        execFile('sh', ['-c', shJoin(argv)], { env: { PATH: process.env.PATH, HOME: this.home }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
          if (err) reject(new RemoteCommandError('lamp2', typeof err.code === 'number' ? err.code : 1, stderr, stdout));
          else resolve(stdout);
        });
      });
    } finally { this.running--; }
  }
}

const ID = '0f6c3a2e-1b2c-4d5e-8f90-123456789abc';
const ID2 = '1a2b3c4d-5e6f-4a1b-9c2d-abcdefabcdef';
const FOLDER = '-home-cwbox-projects-blog';

let tmp: string;
let home: string;
let state: string;
let box: FakeBox;
let views: SessionView[];

const view = (o: Partial<SessionView> & { hostDown?: boolean }): SessionView => ({
  id: ID, project: 'lamp2:blog', cwd: '/home/cwbox/projects/blog', status: 'working', since: 0, activity: '', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', host: 'lamp2', tmux: 'cw-lamp2-blog-1', ...o,
} as SessionView);
const remoteLog = (folder = FOLDER, id = ID) => path.join(home, '.claude', 'projects', folder, `${id}.jsonl`);
const copyOf = (folder = FOLDER, id = ID) => path.join(state, 'remote', 'lamp2', 'projects', folder, `${id}.jsonl`);
const write = (f: string, data: string | Buffer, append = false) => { fs.mkdirSync(path.dirname(f), { recursive: true }); (append ? fs.appendFileSync : fs.writeFileSync)(f, data); };
let now = 1_000_000;
const copier = (o: { max?: number; boxes?: Record<string, LogBox> } = {}) => new LogCopier({
  sessions: { list: () => views },
  connections: { get: (id) => (o.boxes ?? { lamp2: box })[id] },
  stateDir: state,
  maxBytesPerTick: o.max,
  retryFindMs: 0,
  clock: () => now,
});
const subLog = (rel: string, folder = FOLDER, id = ID) => path.join(home, '.claude', 'projects', folder, id, 'subagents', ...rel.split('/'));
const subCopy = (rel: string, folder = FOLDER, id = ID) => path.join(state, 'remote', 'lamp2', 'projects', folder, id, 'subagents', ...rel.split('/'));
const same = (a: string, b: string) => fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b));
const isCopyCall = (a: string[]) => a[2].includes('stat -c');

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwlogs-'));
  home = path.join(tmp, 'home');
  state = path.join(tmp, 'state');
  fs.mkdirSync(home);
  fs.mkdirSync(state);
  box = new FakeBox(home);
  views = [view({})];
  now = 1_000_000;
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('LogCopier (copies of box sessions\' Claude logs)', () => {
  it('finds the log once, copies it whole the first time, then only what was added', async () => {
    write(remoteLog(), '{"type":"user","n":1}\n');
    write(remoteLog('-home-cwbox-other', ID2), 'another session\n'); // another session's log in another folder
    const c = copier();
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('{"type":"user","n":1}\n');
    expect(fs.statSync(copyOf()).mode & 0o777).toBe(0o600);
    for (const d of [path.join(state, 'remote'), path.join(state, 'remote', 'lamp2'), path.join(state, 'remote', 'lamp2', 'projects'), path.dirname(copyOf())]) {
      expect(fs.statSync(d).mode & 0o777).toBe(0o700);
    }
    // Growth, including a line cut in the middle of a UTF-8 character: the bytes must come through exactly.
    const more = Buffer.from('{"type":"assistant","text":"héllo ✓"}\n{"partial":"é', 'utf8');
    write(remoteLog(), more.subarray(0, more.length - 1), true);
    box.calls = [];
    await c.tick();
    write(remoteLog(), more.subarray(more.length - 1), true);
    await c.tick();
    expect(fs.readFileSync(copyOf()).equals(fs.readFileSync(remoteLog()))).toBe(true);
    // Found once: later rounds only ask for size and bytes, never search again.
    expect(box.calls.every((a) => a[2].includes('stat -c'))).toBe(true);
    // The size the copy has is what is asked from: the second call started at the first call's end.
    expect(box.calls[0][6]).toBe(String(Buffer.byteLength('{"type":"user","n":1}\n')));
    // Nothing new: nothing written.
    const before = fs.statSync(copyOf()).mtimeMs;
    await c.tick();
    expect(fs.statSync(copyOf()).mtimeMs).toBe(before);
  });

  it('copies a log that got smaller again from the start', async () => {
    write(remoteLog(), 'a long first version of the log\n');
    const c = copier();
    await c.tick();
    write(remoteLog(), 'new\n');
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('new\n');
  });

  it('copies at most the cap per round, and catches up over the next rounds', async () => {
    const data = Buffer.from(Array.from({ length: 2500 }, (_, i) => String.fromCharCode(97 + (i % 26))).join(''));
    write(remoteLog(), data);
    const c = copier({ max: 1000 });
    await c.tick();
    expect(fs.statSync(copyOf()).size).toBe(1000);
    await c.tick();
    expect(fs.statSync(copyOf()).size).toBe(2000);
    await c.tick();
    expect(fs.readFileSync(copyOf()).equals(data)).toBe(true);
    // The cap reached the box as the most to send ($4), so the box never sent more.
    expect(box.calls.filter((a) => a[2].includes('stat -c')).every((a) => a[7] === '1000')).toBe(true);
  });

  it('refuses a folder name from the box that would lead out of the copy folder', async () => {
    for (const bad of ['..', '.', 'a/b', '../../etc', 'x\ny', '']) expect(safeFolderName(bad)).toBe(false);
    expect(safeFolderName(FOLDER)).toBe(true);
    // A box that answers the search with a way out: nothing is written anywhere.
    box.answer = (argv) => (argv[2].includes('for f in') ? '..\n../../escape\n' : null);
    await copier().tick();
    expect(fs.existsSync(path.join(state, 'remote'))).toBe(false);
    expect(fs.readdirSync(tmp).sort()).toEqual(['home', 'state']);
    expect(box.calls.some((a) => a[2].includes('stat -c'))).toBe(false);
  });

  it('refuses an answer that is not a size line and base64', async () => {
    write(remoteLog(), 'hello\n');
    box.answer = (argv) => (argv[2].includes('stat -c') ? '6 0\n<not base64>' : null);
    await copier().tick();
    expect(fs.existsSync(copyOf()) ? fs.statSync(copyOf()).size : 0).toBe(0);
  });

  it('skips a box that can\'t be reached and keeps the copy it has', async () => {
    write(remoteLog(), 'line one\n');
    const c = copier();
    await c.tick();
    write(remoteLog(), 'line two\n', true);
    box.unreachable = true;
    views = [view({}), view({ id: ID2, tmux: 'cw-lamp2-blog-2' })];
    box.calls = [];
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('line one\n');
    box.unreachable = false;
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('line one\nline two\n');
  });

  it('copies only live box sessions whose box is not marked down, and nothing at all with no box sessions', async () => {
    write(remoteLog(), 'x\n');
    views = [
      view({ host: undefined }), // a this server session
      view({ tmux: undefined }), // no live pane
      view({ hostDown: true }), // box marked unreachable
      view({ host: '../x' }), // not a box id
    ];
    await copier().tick();
    expect(box.calls).toEqual([]);
    expect(fs.existsSync(path.join(state, 'remote'))).toBe(false);
    // A session whose box isn't in the registry is skipped too.
    views = [view({ host: 'other' })];
    await copier().tick();
    expect(box.calls).toEqual([]);
  });

  it('never runs two copies of one session at once', async () => {
    write(remoteLog(), 'x\n');
    box.delayMs = 150;
    const c = copier();
    await Promise.all([c.tick(), c.tick(), c.tick()]);
    expect(box.maxRunning).toBe(1);
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('x\n');
  });

  it('looks for a log that is not written yet again later, and again after it went away', async () => {
    const c = copier();
    await c.tick();
    expect(fs.existsSync(copyOf())).toBe(false);
    write(remoteLog(), 'first\n');
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('first\n');
    // Moved to another folder (exit 3 on the old place): found again in its new folder.
    fs.rmSync(remoteLog());
    write(remoteLog('-home-cwbox-moved'), 'moved\n');
    await c.tick();
    await c.tick();
    expect(fs.readFileSync(copyOf('-home-cwbox-moved'), 'utf8')).toBe('moved\n');
  });

  it('removes the copy in the old folder when a log moved to another folder on the box: only one copy is left', async () => {
    write(remoteLog(), 'first\n');
    write(subLog('agent-a1.jsonl'), 'sub\n');
    const c = copier();
    await c.tick();
    expect(same(subLog('agent-a1.jsonl'), subCopy('agent-a1.jsonl'))).toBe(true);
    // Another session's copy in the old folder is left alone.
    write(copyOf(FOLDER, ID2), 'someone else\n');
    fs.rmSync(path.join(home, '.claude', 'projects', FOLDER), { recursive: true });
    write(remoteLog('-home-cwbox-moved'), 'first\nmoved\n');
    await c.tick();
    await c.tick();
    expect(fs.readFileSync(copyOf('-home-cwbox-moved'), 'utf8')).toBe('first\nmoved\n');
    expect(fs.existsSync(copyOf())).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(copyOf()), ID))).toBe(false);
    expect(fs.readFileSync(copyOf(FOLDER, ID2), 'utf8')).toBe('someone else\n');
    const all = (fs.readdirSync(path.join(state, 'remote', 'lamp2', 'projects'), { recursive: true }) as string[]).filter((f) => f.endsWith(`${ID}.jsonl`));
    expect(all).toEqual([path.join('-home-cwbox-moved', `${ID}.jsonl`)]);
  });

  it('gives a session that left final rounds: its copy is caught up, then it is left alone', async () => {
    write(remoteLog(), 'one\n');
    const c = copier();
    await c.tick();
    write(remoteLog(), 'two\n', true);
    views = [view({ tmux: undefined, status: 'done' })]; // its pane cleared before the next round
    await c.tick();
    expect(same(remoteLog(), copyOf())).toBe(true);
    // Two rounds in a row with nothing new, then it is no longer asked.
    await c.tick();
    await c.tick();
    box.calls = [];
    write(remoteLog(), 'three\n', true);
    await c.tick();
    expect(box.calls).toEqual([]);
  });

  it('final rounds keep going while bytes still come, but stop 60 s after the box first answered', async () => {
    const data = Buffer.from('x'.repeat(5000));
    write(remoteLog(), data);
    const c = copier({ max: 1000 });
    await c.tick();
    views = []; // reaped
    await c.tick(); now += 30_000;
    await c.tick();
    expect(fs.statSync(copyOf()).size).toBe(3000);
    now += 31_000;
    box.calls = [];
    await c.tick();
    expect(box.calls).toEqual([]);
    expect(fs.statSync(copyOf()).size).toBe(3000);
  });

  it('catches up a session that ended while its box was down, once the box answers again', async () => {
    write(remoteLog(), 'one\n');
    const c = copier();
    await c.tick();
    write(remoteLog(), 'two\n', true);
    box.unreachable = true;
    await c.tick(); // the box went away
    views = [view({ hostDown: true })]; // marked unreachable
    now += 3_600_000;
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('one\n');
    // The box answers again, and the session turns out to have ended there.
    box.unreachable = false;
    views = [view({ tmux: undefined, status: 'done' })];
    await c.tick();
    expect(same(remoteLog(), copyOf())).toBe(true);
  });

  it('catches up a session that ended while its box was down, however long the box stayed away', async () => {
    write(remoteLog(), 'one\n');
    const c = copier();
    await c.tick();
    write(remoteLog(), 'two\n', true);
    box.unreachable = true;
    views = [view({ tmux: undefined, status: 'done' })];
    await c.tick();
    now += 25 * 3_600_000; // more than a day
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('one\n');
    box.unreachable = false;
    await c.tick();
    expect(same(remoteLog(), copyOf())).toBe(true);
  });

  it('lets go of a session that left once its box is taken off the list', async () => {
    write(remoteLog(), 'one\n');
    const boxes: Record<string, LogBox> = { lamp2: box };
    const c = new LogCopier({ sessions: { list: () => views }, connections: { get: (id) => boxes[id] }, stateDir: state, retryFindMs: 0, clock: () => now });
    await c.tick();
    box.unreachable = true;
    views = [];
    await c.tick(); // left while its box can't be reached: waits for it
    delete boxes.lamp2; // taken off the list
    await c.tick();
    boxes.lamp2 = box; // a box of the same id added again later starts afresh: the old session isn't asked about
    box.unreachable = false;
    write(remoteLog(), 'two\n', true);
    box.calls = [];
    await c.tick();
    expect(box.calls).toEqual([]);
  });

  it('a session that leaves before its log is found counts only the rounds that asked the box as quiet', async () => {
    const c = new LogCopier({ sessions: { list: () => views }, connections: { get: () => box }, stateDir: state, retryFindMs: 10_000, clock: () => now });
    await c.tick(); // looked for, not there yet: looked for again in 10 s
    views = []; // it left
    for (let i = 0; i < 4; i++) { now += 2000; await c.tick(); } // rounds that don't ask the box
    write(remoteLog(), 'its last words\n');
    now += 3000;
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('its last words\n');
  });

  it('refuses a log or a folder that is a link, in the search and in the copy', async () => {
    const secret = path.join(home, 'secret.txt');
    write(secret, 'the box user\'s secret\n');
    const projects = path.join(home, '.claude', 'projects');
    // A log that is a link.
    fs.mkdirSync(path.join(projects, FOLDER), { recursive: true });
    fs.symlinkSync(secret, remoteLog());
    // A folder that is a link, to a folder that holds the second session's log.
    write(path.join(home, 'elsewhere', `${ID2}.jsonl`), 'linked folder\n');
    fs.symlinkSync(path.join(home, 'elsewhere'), path.join(projects, '-linked'));
    views = [view({}), view({ id: ID2, tmux: 'cw-lamp2-blog-2' })];
    await copier().tick();
    expect(fs.existsSync(path.join(state, 'remote'))).toBe(false);
    expect(box.calls.some(isCopyCall)).toBe(false);
    // A log found as a plain file that is swapped for a link afterwards: the copy script refuses it.
    fs.rmSync(remoteLog());
    write(remoteLog(), 'plain\n');
    views = [view({})];
    const c = copier();
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('plain\n');
    fs.rmSync(remoteLog());
    fs.symlinkSync(secret, remoteLog());
    box.answer = (argv) => (argv[2].includes('for f in') ? `${FOLDER}\n` : null); // as if the search had still named it
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('plain\n');
    // The same for a folder on the way that became a link.
    box.answer = null;
    fs.rmSync(remoteLog());
    fs.renameSync(path.join(projects, FOLDER), path.join(home, 'real'));
    write(path.join(home, 'real', `${ID}.jsonl`), 'plain\nand the secret\n');
    fs.symlinkSync(path.join(home, 'real'), path.join(projects, FOLDER));
    box.answer = (argv) => (argv[2].includes('for f in') ? `${FOLDER}\n` : null);
    await c.tick();
    await c.tick();
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('plain\n');
  });

  it('refuses subagent logs and subagent folders that are links', async () => {
    const secret = path.join(home, 'secret.txt');
    write(secret, 'secret\n');
    write(remoteLog(), 'main\n');
    write(subLog('agent-ok.jsonl'), 'ok\n');
    fs.symlinkSync(secret, subLog('agent-link.jsonl'));
    write(path.join(home, 'wf', 'agent-x.jsonl'), 'secret\n');
    fs.mkdirSync(path.dirname(subLog('workflows/wf_a/agent-y.jsonl')), { recursive: true });
    fs.symlinkSync(path.join(home, 'wf'), path.join(path.dirname(subLog('workflows/wf_a/agent-y.jsonl')), '..', 'wf_b'));
    await copier().tick();
    expect(fs.readFileSync(subCopy('agent-ok.jsonl'), 'utf8')).toBe('ok\n');
    expect(fs.existsSync(subCopy('agent-link.jsonl'))).toBe(false);
    expect(fs.existsSync(subCopy('workflows/wf_b/agent-x.jsonl'))).toBe(false);
    // The listing never named them, so they weren't even asked for.
    expect(box.calls.filter(isCopyCall).map((a) => a[5])).toEqual([`${ID}.jsonl`, `${ID}/subagents/agent-ok.jsonl`]);
    // A copy call for a subagent log through a link is refused by the copy script too.
    write(subLog('agent-later.jsonl'), 'later\n');
    const c = copier();
    await c.tick();
    fs.rmSync(subLog('agent-later.jsonl'));
    fs.symlinkSync(secret, subLog('agent-later.jsonl'));
    box.answer = (argv) => (isCopyCall(argv) && argv[8] === '1' ? `5 5\n\n12 agent-later.jsonl\n` : null);
    await c.tick();
    expect(fs.readFileSync(subCopy('agent-later.jsonl'), 'utf8')).toBe('later\n');
  });

  it('copies the session\'s subagent and workflow-agent logs the same way, under the same cap', async () => {
    write(remoteLog(), 'main\n');
    write(subLog('agent-a1b2.jsonl'), 'sub one\n');
    write(subLog('workflows/wf_0132-f71/agent-c3.jsonl'), 'workflow agent\n');
    write(subLog('workflows/wf_0132-f71/journal.jsonl'), 'not a log of an agent\n');
    write(subLog('notes.jsonl'), 'not a log of an agent\n');
    const c = copier({ max: 1000 });
    await c.tick();
    expect(same(subLog('agent-a1b2.jsonl'), subCopy('agent-a1b2.jsonl'))).toBe(true);
    expect(same(subLog('workflows/wf_0132-f71/agent-c3.jsonl'), subCopy('workflows/wf_0132-f71/agent-c3.jsonl'))).toBe(true);
    expect(fs.existsSync(subCopy('workflows/wf_0132-f71/journal.jsonl'))).toBe(false);
    expect(fs.existsSync(subCopy('notes.jsonl'))).toBe(false);
    expect(fs.statSync(subCopy('agent-a1b2.jsonl')).mode & 0o777).toBe(0o600);
    // Only what changed is asked for afterwards; the cap is shared by the session's logs in a round.
    write(subLog('agent-a1b2.jsonl'), 'y'.repeat(1500), true);
    box.calls = [];
    await c.tick();
    expect(box.calls.filter(isCopyCall).length).toBe(2);
    expect(fs.statSync(subCopy('agent-a1b2.jsonl')).size).toBe(8 + 1000);
    await c.tick();
    expect(same(subLog('agent-a1b2.jsonl'), subCopy('agent-a1b2.jsonl'))).toBe(true);
    // Token counts for the box's project include the copied subagent logs.
    const { TokenUsage } = await import('../src/services/tokenUsage.js');
    const usage = (sid: string) => JSON.stringify({ type: 'assistant', cwd: '/home/cwbox/projects/blog', sessionId: sid, timestamp: new Date().toISOString(), message: { id: `m-${Math.random()}`, usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n';
    write(remoteLog(), usage(ID), true);
    write(subLog('agent-a1b2.jsonl'), '\n' + usage(ID), true);
    await c.tick();
    const tu = new TokenUsage(() => [{ dir: path.join(state, 'remote', 'lamp2', 'projects'), host: 'lamp2' }]);
    const r = await tu.forProject('/home/cwbox/projects/blog', ID, Date.now(), 'lamp2');
    expect(r.project.total).toBe(30);
  });

  it('copies one box\'s sessions one after another, so a box that can\'t be reached is asked once a round; boxes side by side', async () => {
    write(remoteLog(), 'x\n');
    write(remoteLog(FOLDER, ID2), 'y\n');
    views = [view({}), view({ id: ID2, tmux: 'cw-lamp2-blog-2' })];
    box.unreachable = true;
    await copier().tick();
    expect(box.calls.length).toBe(1);
    // Reachable: still one at a time on one box, while two boxes run at once.
    box.unreachable = false;
    box.delayMs = 100;
    const other = new FakeBox(home);
    other.delayMs = 100;
    let running = 0, most = 0;
    for (const b of [box, other]) {
      const run = b.run.bind(b);
      b.run = async (argv: string[]) => { running++; most = Math.max(most, running); try { return await run(argv); } finally { running--; } };
    }
    views = [view({}), view({ id: ID2, tmux: 'cw-lamp2-blog-2' }), view({ id: '2b2b2b2b-1111-4222-8333-444444444444', host: 'lamp3', tmux: 'cw-lamp3-blog-1' })];
    write(path.join(home, '.claude', 'projects', FOLDER, '2b2b2b2b-1111-4222-8333-444444444444.jsonl'), 'z\n');
    await copier({ boxes: { lamp2: box, lamp3: other } }).tick();
    expect(box.maxRunning).toBe(1);
    expect(most).toBe(2);
    expect(fs.readFileSync(copyOf(), 'utf8')).toBe('x\n');
    expect(fs.readFileSync(copyOf(FOLDER, ID2), 'utf8')).toBe('y\n');
  });

  it('passes the session id and folder as arguments, never inside the script', async () => {
    write(remoteLog(), 'x\n');
    await copier().tick();
    for (const a of box.calls) {
      expect(a.slice(0, 2)).toEqual(['sh', '-c']);
      expect(a[2]).not.toContain(ID);
      expect(a[2]).not.toContain(FOLDER);
    }
  });
  it('turns the new lines of a session\'s log into events for the sessions, once each, and never a subagent log\'s', async () => {
    const got: NewCwEvent[] = [];
    const c = new LogCopier({
      sessions: { list: () => views, ingest: (e) => { got.push(e); } },
      boxes: () => [{ id: 'lamp2', projectRoots: ['/home/cwbox/projects'] }],
      connections: { get: () => box }, stateDir: state, retryFindMs: 0, clock: () => now,
    });
    now = Date.parse('2026-10-14T20:00:30.000Z');
    const line = (o: Record<string, unknown>) => JSON.stringify({ isSidechain: false, cwd: '/home/cwbox/projects/blog', sessionId: ID, timestamp: '2026-10-14T20:00:00.000Z', ...o }) + '\n';
    const p1 = line({ type: 'user', uuid: 'aaaaaaaa-0000-4000-8000-000000000001', message: { role: 'user', content: 'Add a draft post' } });
    const t1 = line({ type: 'assistant', uuid: 'aaaaaaaa-0000-4000-8000-000000000002', message: { id: 'msg_1', model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: '/home/cwbox/projects/blog/draft.md', content: 'x' } }], stop_reason: 'tool_use' } });
    // A resumed session's earlier turn, an hour before CodeWorks began following it: copied, but history, not news.
    const old = line({ type: 'user', uuid: 'aaaaaaaa-0000-4000-8000-000000000000', timestamp: '2026-10-14T19:00:00.000Z', message: { role: 'user', content: 'An old prompt' } });
    write(remoteLog(), old + p1 + t1 + '{"type":"api-request-blob","body":{}}\n{"type":"user","uui');
    write(subLog('agent-a1.jsonl'), line({ type: 'user', isSidechain: true, uuid: 'aaaaaaaa-0000-4000-8000-000000000009', message: { role: 'user', content: 'subagent task' } }));
    await c.tick();
    expect(got.map((e) => [e.kind, e.summary, e.host, e.project, e.session_id])).toEqual([
      ['prompt', 'Prompt: Add a draft post', 'lamp2', 'lamp2:blog', ID],
      ['pre_tool_use', 'Writing draft.md', 'lamp2', 'lamp2:blog', ID],
    ]);
    // The rest of the half-written line comes; then the log is replaced by a longer one with the same lines first.
    got.length = 0;
    const r1 = line({ type: 'user', uuid: 'aaaaaaaa-0000-4000-8000-000000000003', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'written', is_error: false }] } });
    fs.appendFileSync(remoteLog(), 'd":"x"}\n');
    await c.tick();
    expect(got).toEqual([]);
    write(remoteLog(), p1 + t1 + r1);
    fs.truncateSync(copyOf(), fs.statSync(remoteLog()).size + 100); // the copy is longer: the log was replaced
    await c.tick();
    expect(got.map((e) => e.kind)).toEqual(['post_tool_use']);
    // Without an ingest (a stand-in that only lists), copying works as before.
    await copier().tick();
  });

  it('after a restart, the line the copy ends in the middle of is read whole: its start from the copy, its rest from the box', async () => {
    const line = (uuid: string, text: string) => JSON.stringify({ type: 'user', isSidechain: false, cwd: '/home/cwbox/projects/blog', sessionId: ID, uuid, timestamp: '2026-10-14T20:00:00.000Z', message: { role: 'user', content: text } }) + '\n';
    const a = line('aaaaaaaa-0000-4000-8000-000000000001', 'Copied before the restart');
    const b = line('aaaaaaaa-0000-4000-8000-000000000002', 'Cut in two by the restart');
    const d = line('aaaaaaaa-0000-4000-8000-000000000003', 'Written after the restart');
    write(remoteLog(), a + b + d);
    // The copy the CodeWorks before the restart left: the first line, and the second up to the middle.
    const cut = a.length + 40;
    write(copyOf(), Buffer.from(a + b + d).subarray(0, cut));
    const got: NewCwEvent[] = [];
    const c = new LogCopier({
      sessions: { list: () => views, ingest: (e) => { got.push(e); } },
      boxes: () => [{ id: 'lamp2', projectRoots: ['/home/cwbox/projects'] }],
      connections: { get: () => box }, stateDir: state, retryFindMs: 0, clock: () => now,
    });
    await c.tick();
    expect(same(remoteLog(), copyOf())).toBe(true);
    expect(got.map((e) => e.summary)).toEqual(['Prompt: Cut in two by the restart', 'Prompt: Written after the restart']);
  });

  describe('limits on what a box can make CodeWorks write to this server\'s disk', () => {
    let notes: NewCwEvent[];
    const limited = (limits: Partial<LogCopyLimits>, max?: number) => new LogCopier({
      sessions: { list: () => views, ingest: (e) => { notes.push(e); } },
      connections: { get: () => box }, stateDir: state, maxBytesPerTick: max, retryFindMs: 0, clock: () => now, limits,
    });
    const noteTexts = () => notes.filter((e) => e.kind === 'note').map((e) => [e.session_id, e.summary]);
    const copyCalls = () => box.calls.filter(isCopyCall);
    beforeEach(() => { notes = []; });

    it('has hard defaults: 200 MB a log, 64 subagent logs a session, 2 GB a box, 3 starts over an hour', () => {
      expect(MAX_LOG_COPY_BYTES).toBe(200 * 1024 * 1024);
      expect(MAX_SUBAGENT_FILES_PER_SESSION).toBe(64);
      expect(MAX_BOX_COPY_BYTES).toBe(2 * 1024 * 1024 * 1024);
      expect(MAX_RESTARTS_PER_HOUR).toBe(3);
    });

    it('copies a log up to its limit, then stops copying it and says so once on the session', async () => {
      write(remoteLog(), 'x'.repeat(2500));
      write(subLog('agent-big.jsonl'), 'y'.repeat(1500));
      write(subLog('agent-small.jsonl'), 'small\n');
      const c = limited({ logBytes: 1000 }, 10_000);
      await c.tick();
      expect(fs.statSync(copyOf()).size).toBe(1000);
      expect(fs.statSync(subCopy('agent-big.jsonl')).size).toBe(1000);
      expect(same(subLog('agent-small.jsonl'), subCopy('agent-small.jsonl'))).toBe(true);
      // The box was never asked for more than the room left in the copy.
      expect(copyCalls().every((a) => Number(a[7]) <= 1000)).toBe(true);
      expect(noteTexts()).toEqual([
        [ID, 'Its log on the box passed 1000 bytes; CodeWorks stopped copying it'],
        [ID, 'A subagent\'s log on the box passed 1000 bytes; CodeWorks stopped copying it'],
      ]);
      expect(notes.every((e) => e.host === 'lamp2' && e.project === 'lamp2:blog')).toBe(true);
      // It keeps growing, or is even replaced: its copy is left as it is, and the note isn't repeated.
      write(remoteLog(), 'more\n', true);
      write(subLog('agent-big.jsonl'), 'more\n', true);
      box.calls = [];
      await c.tick();
      write(remoteLog(), 'short\n');
      await c.tick();
      expect(fs.readFileSync(copyOf(), 'utf8')).toBe('x'.repeat(1000));
      expect(fs.statSync(subCopy('agent-big.jsonl')).size).toBe(1000);
      expect(copyCalls().every((a) => a[5] === `${ID}.jsonl` && a[7] === '0')).toBe(true);
      expect(noteTexts().length).toBe(2);
      // The session's other logs still come: its own log is asked for its size and its subagents, never for bytes.
      write(subLog('agent-new.jsonl'), 'new\n');
      await c.tick();
      expect(fs.readFileSync(subCopy('agent-new.jsonl'), 'utf8')).toBe('new\n');
      // A log of exactly the limit is copied whole and isn't noted.
      notes = [];
      views = [view({ id: ID2, tmux: 'cw-lamp2-blog-2' })];
      write(remoteLog(FOLDER, ID2), 'z'.repeat(1000));
      await c.tick();
      expect(same(remoteLog(FOLDER, ID2), copyOf(FOLDER, ID2))).toBe(true);
      expect(noteTexts()).toEqual([]);
    });

    it('copies at most the limit of subagent logs per session, after a restart of CodeWorks too', async () => {
      write(remoteLog(), 'main\n');
      for (const n of [1, 2, 3, 4, 5]) write(subLog(`agent-a${n}.jsonl`), `sub ${n}\n`);
      const c = limited({ subagentFiles: 3 });
      await c.tick();
      const copied = () => fs.readdirSync(path.dirname(subCopy('agent-a1.jsonl'))).sort();
      expect(copied().length).toBe(3);
      expect(noteTexts()).toEqual([[ID, 'It has more than 3 subagent logs on the box; CodeWorks copies only the first 3']]);
      // The ones it takes still grow; no others are added, and the note isn't repeated.
      const first = copied()[0];
      write(subLog(first), 'more\n', true);
      write(subLog('agent-a6.jsonl'), 'sub 6\n');
      await c.tick();
      expect(same(subLog(first), subCopy(first))).toBe(true);
      expect(copied().length).toBe(3);
      expect(noteTexts().length).toBe(1);
      // A restart of CodeWorks counts the copies already on disk.
      const again = limited({ subagentFiles: 3 });
      await again.tick();
      await again.tick();
      expect(copied().length).toBe(3);
    });

    it('stops copying from a box whose copies passed its limit, notes it once per session, and goes on once there is room', async () => {
      const old = path.join(state, 'remote', 'lamp2', 'projects', '-home-cwbox-old', `${ID2.replace(/^1/, '9')}.jsonl`);
      write(old, 'o'.repeat(1000)); // a copy left by an earlier session counts too
      const ID3 = '3c3c3c3c-1111-4222-8333-444444444444';
      write(remoteLog(), 'a'.repeat(1500));
      write(remoteLog(FOLDER, ID3), 'b'.repeat(1500));
      views = [view({}), view({ id: ID3, tmux: 'cw-lamp2-blog-2' })];
      const total = () => (fs.readdirSync(path.join(state, 'remote', 'lamp2'), { recursive: true }) as string[])
        .map((f) => path.join(state, 'remote', 'lamp2', f)).filter((f) => fs.lstatSync(f).isFile()).reduce((n, f) => n + fs.statSync(f).size, 0);
      const c = limited({ boxBytes: 3000 }, 10_000);
      await c.tick();
      expect(total()).toBe(3000);
      expect(fs.statSync(copyOf()).size).toBe(1500);
      expect(fs.statSync(copyOf(FOLDER, ID3)).size).toBe(500);
      box.calls = [];
      await c.tick();
      await c.tick();
      expect(copyCalls()).toEqual([]); // no new bytes from that box
      expect(total()).toBe(3000);
      const full = 'The copies of lamp2\'s logs on this server passed 3000 bytes; CodeWorks stopped copying them';
      expect(noteTexts()).toEqual([[ID, full], [ID3, full]]);
      // Old copies deleted: once the size is measured again, copying goes on.
      fs.rmSync(old);
      now += 60_000;
      await c.tick();
      expect(same(remoteLog(FOLDER, ID3), copyOf(FOLDER, ID3))).toBe(true);
      expect(total()).toBe(3000);
    });

    it('lets a session\'s copy start again from byte 0 only a few times an hour', async () => {
      write(remoteLog(), 'aaaaaaaaaa\n');
      const c = limited({ restartsPerHour: 2 });
      await c.tick();
      for (const v of ['b', 'c']) {
        write(remoteLog(), `${v}\n`); // replaced by a shorter log: copied again from the start
        await c.tick();
        write(remoteLog(), v.repeat(12) + '\n', true);
        await c.tick();
        expect(same(remoteLog(), copyOf())).toBe(true);
      }
      const before = fs.readFileSync(copyOf(), 'utf8');
      write(remoteLog(), 'd\n'); // a third time within the hour: refused, the copy is kept
      await c.tick();
      expect(fs.readFileSync(copyOf(), 'utf8')).toBe(before);
      expect(noteTexts()).toEqual([[ID, 'Its log on the box started over or moved more than 2 times in an hour; CodeWorks stopped copying it for up to an hour']]);
      // Held back: the box isn't asked for it until the hour has passed.
      box.calls = [];
      now += 30 * 60_000;
      await c.tick();
      expect(copyCalls()).toEqual([]);
      now += 30 * 60_000;
      await c.tick();
      expect(fs.readFileSync(copyOf(), 'utf8')).toBe('d\n');
      expect(noteTexts().length).toBe(1);
    });

    it('counts a log copied again after it moved to another folder on the box as a start over: at most the limit an hour', async () => {
      const A = FOLDER, B = '-home-cwbox-moved';
      const content = 'a line of the log\n'.repeat(50);
      write(remoteLog(A), content);
      const c = limited({});
      await c.tick();
      expect(same(remoteLog(A), copyOf(A))).toBe(true);
      // The box moves the log back and forth between two folders, many times within the hour.
      box.calls = [];
      let at = A;
      for (let i = 0; i < 3 * MAX_RESTARTS_PER_HOUR; i++) {
        const to = at === A ? B : A;
        fs.rmSync(remoteLog(at));
        write(remoteLog(to), content);
        at = to;
        now += 60_000;
        await c.tick(); // the log isn't where it was: looked for again
        await c.tick(); // found in its new folder
      }
      // Copies that started from byte 0 (the copy had nothing): only as many as the limit allows in an hour.
      const recopies = () => copyCalls().filter((a) => a[5] === `${ID}.jsonl` && a[6] === '0').length;
      expect(recopies()).toBe(MAX_RESTARTS_PER_HOUR);
      expect(noteTexts()).toEqual([[ID, `Its log on the box started over or moved more than ${MAX_RESTARTS_PER_HOUR} times in an hour; CodeWorks stopped copying it for up to an hour`]]);
      // Held back: the box isn't asked, and the copy it had stays (one copy only) until the hour is over.
      box.calls = [];
      await c.tick();
      expect(box.calls).toEqual([]);
      const copies = () => (fs.readdirSync(path.join(state, 'remote', 'lamp2', 'projects'), { recursive: true }) as string[]).filter((f) => f.endsWith(`${ID}.jsonl`));
      expect(copies().length).toBe(1);
      // Once the oldest start over is an hour old, it is copied in the folder it is in now.
      now += 3_600_000;
      await c.tick();
      await c.tick();
      expect(same(remoteLog(at), copyOf(at))).toBe(true);
      expect(copies()).toEqual([path.join(at, `${ID}.jsonl`)]);
      expect(noteTexts().length).toBe(1);
    });

    it('a log past its limit stays unwritten after it moved to another folder on the box', async () => {
      const B = '-home-cwbox-moved';
      write(remoteLog(), 'x'.repeat(2500));
      write(subLog('agent-big.jsonl'), 'y'.repeat(1500));
      const c = limited({ logBytes: 1000 }, 10_000);
      await c.tick();
      expect(fs.statSync(copyOf()).size).toBe(1000);
      expect(noteTexts().length).toBe(2);
      // Moved to another folder, its subagents' logs with it, and a new small subagent log there too.
      fs.rmSync(path.join(home, '.claude', 'projects', FOLDER), { recursive: true });
      write(remoteLog(B), 'x'.repeat(2600));
      write(subLog('agent-big.jsonl', B), 'y'.repeat(1600));
      write(subLog('agent-small.jsonl', B), 'small\n');
      box.calls = [];
      await c.tick();
      await c.tick();
      await c.tick();
      // Neither log past the limit is copied again in the new folder; the box is never asked for their bytes.
      expect(fs.existsSync(copyOf(B))).toBe(false);
      expect(fs.existsSync(subCopy('agent-big.jsonl', B))).toBe(false);
      expect(copyCalls().filter((a) => a[5] === `${ID}.jsonl`).every((a) => a[7] === '0')).toBe(true);
      expect(copyCalls().some((a) => a[5] === `${ID}/subagents/agent-big.jsonl`)).toBe(false);
      // The session's other logs still come, and the notes aren't repeated.
      expect(same(subLog('agent-small.jsonl', B), subCopy('agent-small.jsonl', B))).toBe(true);
      expect(noteTexts().length).toBe(2);
    });
  });

  it('lineStartBefore: the copy\'s bytes after its last newline before a point, across read chunks; null past a line\'s limit', () => {
    const f = path.join(tmp, 'copy.jsonl');
    const long = 'x'.repeat(200 * 1024);
    fs.writeFileSync(f, `first\n${long}tail`);
    const end = fs.statSync(f).size;
    expect(lineStartBefore(f, end).toString()).toBe(`${long}tail`);
    expect(lineStartBefore(f, 6).toString()).toBe('');
    expect(lineStartBefore(f, 3).toString()).toBe('fir');
    expect(lineStartBefore(f, end, 100 * 1024)).toBeNull();
    expect(lineStartBefore(path.join(tmp, 'missing.jsonl'), 10).length).toBe(0);
    // Never through a link.
    fs.symlinkSync(f, path.join(tmp, 'link.jsonl'));
    expect(lineStartBefore(path.join(tmp, 'link.jsonl'), end).length).toBe(0);
  });

  it('startLogCopy takes the box list, so a box session\'s events are named after the box\'s project folders', async () => {
    const got: NewCwEvent[] = [];
    views = [view({ project: 'lamp2:something-else' })];
    write(remoteLog(), JSON.stringify({ type: 'user', isSidechain: false, cwd: '/home/cwbox/projects/blog', sessionId: ID, uuid: 'aaaaaaaa-0000-4000-8000-000000000001', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
    const stop = startLogCopy({
      sessions: { list: () => views, ingest: (e) => { got.push(e); } },
      boxes: () => [{ id: 'lamp2', projectRoots: ['/home/cwbox/projects'] }],
      connections: { get: () => box }, stateDir: state, retryFindMs: 0,
    });
    try {
      for (let i = 0; i < 200 && !got.length; i++) await new Promise((r) => setTimeout(r, 10));
    } finally { stop(); }
    expect(got.map((e) => [e.summary, e.project])).toEqual([['Prompt: hello', 'lamp2:blog']]);
    // index.ts hands it Settings' box list as Other boxes' switch has it (the only place it is started; a missing one would not
    // typecheck either): none while the switch is off.
    const index = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.ts'), 'utf8');
    expect(index).toMatch(/startLogCopy\(\{[^}]*\bboxes: activeBoxes\b/);
    expect(index).toMatch(/const \{ active: activeBoxes, listed: listedBoxes \} = boxLists\(\(\) => settings\.get\(\)\.boxes, \(\) => featureOn\('remote-boxes'\)\);/);
    // and Sessions' "taken off the list" test reads Settings' own list, whatever the switch says (remoteSessions.test.ts)
    expect(index).toMatch(/boxTmuxes\(connections, listedBoxes\)/);
  });
});
