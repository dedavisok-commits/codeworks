import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { openDb } from '../../src/lib/db.js';
import type { CwEvent } from '../../src/lib/events.js';
import { profile, setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, putFeatureSettings, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { fromHandoffPrompt } from '../../src/services/handoffFresh.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { HIDDEN_STEP, eventDrafts, maskLabel, maskText, stripQueries, type Draft } from '../../src/features/work-journal/record.js';
import {
  ENTRIES, append, checkChain, checkpoint, entries, eraseLines, eraseProject, fingerprint, migrate, projectRows, projectState, pruneLines, setRecording, stats, summary,
} from '../../src/features/work-journal/store.js';
import { LIMITS_TEXT, packetHtml, packetJsonl, packetMarkdown, packetName, type PacketInput } from '../../src/features/work-journal/packet.js';
import { parseSettings } from '../../src/features/work-journal/settings.js';
import { journalDeps } from '../../src/features/work-journal/service.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Work journal: the masking (key-shaped text never kept), the lines each event adds, the chain of fingerprints,
// recording per project (off until turned on), the keeping rule, the packet, and the feature end to end through the loader
// (off: marked 404 and no recording; on: the recorder keeps a recording project's lines in order, leaves out what it must,
// and the routes answer).

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE';
const PGPASS = 'db:5432:app:admin:Sup3rS3cret';
const ev = (kind: string, payload: Record<string, unknown>, agent = 'main'): Pick<CwEvent, 'kind' | 'agent' | 'payload'> => ({ kind, agent, payload });

describe('masking', () => {
  it('takes key-shaped text out of a prompt', () => {
    const t = maskText(`please use ${KEY} and\nexport AWS_KEY=${AWS}\npassword=hunter2xyz\n${PGPASS}`);
    expect(t).not.toContain(KEY.slice(14, 40));
    expect(t).not.toContain(AWS);
    expect(t).not.toContain('hunter2xyz');
    expect(t).not.toContain('Sup3rS3cret');
    expect(t).toContain('please use');
  });
  it('strips the query, fragment and login of web addresses', () => {
    expect(stripQueries('see https://user:pw@example.com/a/b?token=abc123#frag now')).toBe('see https://example.com/a/b now');
    expect(stripQueries('http://x.org/p')).toBe('http://x.org/p');
  });
  it('never cuts inside a line before masking: a key straddling a cut never shows', () => {
    // (Cut first, as an earlier version did, this kept "sk-ant-ap".)
    const t = maskText(`${'z'.repeat(1190)}\n${KEY}`, 300);
    expect(t).not.toMatch(/sk-a/);
    expect(t).toMatch(/left out of the journal\]$/);
    // describeTool cuts a command at 120 characters: the key across that point is masked first (cut first, these kept
    // the key's first 18 characters and the GitHub token's first 23).
    const GH = 'ghp_' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7c';
    for (const [n, k] of [[95, KEY], [100, KEY], [90, GH], [105, GH]] as const) {
      const label = eventDrafts(ev('post_tool_use', { tool_name: 'Bash', tool_input: { command: `curl ${'x'.repeat(n)} ${k}` } }))[0].text;
      expect(label).toMatch(/^Running: curl x/);
      expect(label).not.toMatch(/sk-ant-a|ghp_Ab/);
    }
  });
  it('masks a label line by line before folding it, so whole-line checks still see each line', () => {
    // (Folded first, as an earlier version did, the .pgpass line was kept as it was.)
    const heredoc = `cat > notes.txt <<EOF\n${PGPASS}\nEOF`;
    expect(maskLabel(heredoc)).not.toContain('Sup3rS3cret');
    expect(eventDrafts(ev('guard_refused', { tool_input: { command: heredoc } }))[0].text).not.toContain('Sup3rS3cret');
    expect(eventDrafts(ev('post_tool_use', { tool_name: 'Bash', tool_input: { command: heredoc } }))[0].text).not.toContain('Sup3rS3cret');
    const a = eventDrafts(ev('post_tool_use', { tool_name: 'AskUserQuestion', tool_response: { answers: { [`Use this?\n${PGPASS}`]: `Yes\n${PGPASS}` } } }));
    expect(a[0].text).not.toContain('Sup3rS3cret');
    const c = eventDrafts(ev('post_tool_use', { tool_name: 'Bash', tool_input: { command: 'git commit -F msg' }, tool_response: { stdout: `[main 1a2b3c4d] add ${AWS}` } }));
    expect(c[1].text).not.toContain(AWS);
  });
  it('drops the half line the event store cut, so half a key never lands', () => {
    const t = maskText(`hello\ntoken ${KEY.slice(0, 30)}\n…[truncated 999 chars]`);
    expect(t).toBe('hello\n[… the rest was left out of the journal]');
    expect(maskText(`only ${KEY.slice(0, 25)}\n…[truncated 5 chars]`)).toBe('[… the rest was left out of the journal]');
  });
  it('cuts long text to whole lines with a note', () => {
    const t = maskText(Array.from({ length: 400 }, (_, i) => `line ${i} of the paste`).join('\n'), 500);
    expect(t.length).toBeLessThan(560);
    expect(t).toMatch(/left out of the journal\]$/);
  });
});

describe('the lines each event adds', () => {
  it('a prompt, with its mode and who sent it; a background task report adds nothing', () => {
    expect(eventDrafts(ev('prompt', { prompt: 'Add a login page', permission_mode: 'plan' }))).toEqual([{ kind: 'prompt', text: 'Add a login page', mode: 'plan' }]);
    expect(eventDrafts(ev('prompt', { prompt: '<task-notification><status>done</status></task-notification>' }))).toEqual([]);
    expect(eventDrafts(ev('prompt', { prompt: 'Do it' }), { helperSession: true })[0].detail).toEqual({ from: 'helper' });
    // In step with services/handoffFresh.ts: CodeWorks' own handoff message isn't the person's.
    expect(eventDrafts(ev('prompt', { prompt: fromHandoffPrompt('/srv/p/HANDOFF.md') }))[0].detail).toEqual({ from: 'codeworks' });
    expect(eventDrafts(ev('prompt', { prompt: 'Handoff, please (The owner pressed Handoff in CodeWorks). Write it.' }))[0].detail).toEqual({ from: 'codeworks' });
  });
  it("a step keeps only its label, never a file's contents", () => {
    const d = eventDrafts(ev('post_tool_use', { tool_name: 'Write', cwd: '/srv/p', tool_input: { file_path: '/srv/p/a.ts', content: `const k = "${KEY}"` } }));
    expect(d).toEqual([{ kind: 'step', text: 'Writing a.ts' }]);
  });
  it('a step that names a key file is hidden whole', () => {
    for (const input of [{ command: 'cat ~/.ssh/id_ed25519' }, { command: 'cat .env' }]) {
      const d = eventDrafts(ev('post_tool_use', { tool_name: 'Bash', cwd: '/srv/p', tool_input: input, tool_response: { stdout: 'secret' } }));
      expect(d).toEqual([{ kind: 'step', text: HIDDEN_STEP }]);
    }
  });
  it('a fetched address loses its query', () => {
    const d = eventDrafts(ev('post_tool_use', { tool_name: 'WebFetch', tool_input: { url: 'https://api.example.com/v1?key=abc' } }));
    expect(d[0].text).toBe('Fetching https://api.example.com/v1');
  });
  it('a commit and a passing test run', () => {
    const d = eventDrafts(ev('post_tool_use', { tool_name: 'Bash', tool_input: { command: 'git commit -m "Add login"' }, tool_response: { stdout: '[main 1a2b3c4d] Add login\n 1 file changed' } }));
    expect(d.map((x) => x.kind)).toEqual(['step', 'commit']);
    expect(d[1]).toMatchObject({ text: 'Commit 1a2b3c4d on main: Add login', detail: { hash: '1a2b3c4d', branch: 'main' } });
    const t = eventDrafts(ev('post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, tool_response: { stdout: 'Tests 3 passed' } }));
    expect(t[1]).toMatchObject({ kind: 'test', detail: { what: 'test', passed: true } });
  });
  it('a failing test run, and a helper step', () => {
    const d = eventDrafts(ev('tool_failure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1\n1 failed' }));
    expect(d.map((x) => x.kind)).toEqual(['step', 'test']);
    expect(d[1].detail).toEqual({ what: 'test', passed: false });
    const h = eventDrafts(ev('post_tool_use', { tool_name: 'Read', tool_input: { file_path: 'x.ts' } }, 'Explore:abc'));
    expect(h).toEqual([{ kind: 'step', text: 'Reading x.ts', detail: { helper: true } }]);
  });
  it('card answers, refusals, a reply with tokens (none without reply text), sessions', () => {
    const a = eventDrafts(ev('post_tool_use', { tool_name: 'AskUserQuestion', tool_input: { questions: [] }, tool_response: { answers: { 'Which colour?': 'Blue' } } }));
    expect(a).toEqual([{ kind: 'answer', text: 'Which colour? → Blue' }]);
    expect(eventDrafts(ev('guard_refused', { tool_input: { command: 'rm -rf /' } }))[0]).toMatchObject({ kind: 'refusal', text: 'The session guard refused: rm -rf /' });
    expect(eventDrafts(ev('permission_request', { tool_name: 'Bash', tool_input: { command: 'ls' } }))[0]).toMatchObject({ kind: 'refusal', detail: { asked: true } });
    expect(eventDrafts(ev('stop', { last_assistant_message: `Done. Key: ${KEY}` }), { tokens: 1234.4 })).toEqual([{ kind: 'reply', text: expect.not.stringContaining(KEY.slice(14, 40)), detail: { tokens: 1234 } }]);
    expect(eventDrafts(ev('stop', { last_assistant_message: 'Done' }), { tokens: null })).toEqual([{ kind: 'reply', text: 'Done' }]);
    expect(eventDrafts(ev('stop', { last_assistant_message: '' }), { tokens: 5 })).toEqual([]);
    expect(eventDrafts(ev('session_start', { source: 'resume', permission_mode: 'default' }))[0]).toMatchObject({ kind: 'session', text: 'Session started (resume)', mode: 'default' });
    expect(eventDrafts(ev('pre_tool_use', { tool_name: 'Read' }))).toEqual([]);
  });
});

describe('the store', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx(); migrate(t.ctx.db); });
  afterAll(async () => { await t.cleanup(); });
  const P = '/srv/projects/one';

  it('chains each line to the one before, per project', () => {
    const a = append(t.ctx.db, P, 's1', 1000, [{ kind: 'prompt', text: 'hi' }, { kind: 'step', text: 'Reading a' }]);
    append(t.ctx.db, '/srv/projects/two', 's2', 1001, [{ kind: 'prompt', text: 'other' }]);
    const b = append(t.ctx.db, P, 's1', 1002, [{ kind: 'reply', text: 'ok', detail: { tokens: 5 }, mode: 'plan' }]);
    expect(a[0].prev).toBe('');
    expect(a[1].prev).toBe(a[0].hash);
    expect(b[0].prev).toBe(a[1].hash);
    expect(b[0].hash).toBe(fingerprint(a[1].hash, 1002, 's1', 'reply', 'ok', '{"tokens":5}', 'plan'));
    expect(checkChain(t.ctx.db, P)).toEqual({ ok: true, checked: 3, head: b[0].hash });
    expect(summary(t.ctx.db, P, false)).toMatchObject({ entries: 3, sessions: 1, first: 1000, last: 1002, head: b[0].hash, state: 'off', counts: { prompt: 1, step: 1, reply: 1 } });
    expect(stats(t.ctx.db, P, { kinds: ['prompt'] })).toMatchObject({ entries: 1, counts: { prompt: 1, step: 0 } });
  });

  it('a line changed afterwards breaks the chain at that line', () => {
    t.ctx.db.prepare(`UPDATE ${ENTRIES} SET text = 'changed' WHERE project = ? AND kind = 'step'`).run(P);
    expect(checkChain(t.ctx.db, P)).toMatchObject({ ok: false, brokenAt: 2 });
  });

  it("keeps at most the month's steps, with one note, also after a restart, and every other kind", () => {
    const Q = '/srv/projects/cap';
    const steps: Draft[] = Array.from({ length: 5 }, (_, i) => ({ kind: 'step', text: `s${i}` }));
    append(t.ctx.db, Q, 's', Date.now(), [...steps, { kind: 'commit', text: 'c' }], 3);
    append(t.ctx.db, Q, 's', Date.now(), [{ kind: 'step', text: 'later' }, { kind: 'prompt', text: 'p' }], 3);
    // A second connection counts afresh, as CodeWorks does after a restart: the note isn't written again.
    const again = openDb(t.ctx.db.name);
    append(again, Q, 's', Date.now(), [{ kind: 'step', text: 'after restart' }], 3);
    again.close();
    const kinds = entries(t.ctx.db, Q).map((e) => e.kind);
    expect(kinds).toEqual(['step', 'step', 'step', 'note', 'commit', 'prompt']);
    expect(entries(t.ctx.db, Q)[3]).toMatchObject({ session: '', detail: { limit: true } });
    expect(checkChain(t.ctx.db, Q).ok).toBe(true);
  });

  it('recording is off until turned on; pausing and resuming leave notes', () => {
    const R = '/srv/projects/rec';
    expect(projectState(t.ctx.db, R, false).state).toBe('off');
    expect(projectState(t.ctx.db, R, true).state).toBe('recording');
    setRecording(t.ctx.db, R, true, 10, true);
    expect(projectState(t.ctx.db, R, false)).toMatchObject({ state: 'recording', started: 10, noticed: true });
    setRecording(t.ctx.db, R, false, 11, true);
    expect(projectState(t.ctx.db, R, true).state).toBe('paused');
    setRecording(t.ctx.db, R, true, 12, true);
    expect(entries(t.ctx.db, R).map((e) => e.text)).toEqual([
      'The journal started recording this project (turned on in its Work journal dialog).',
      'The journal was paused for this project: nothing is kept until it is turned on again.',
      'The journal was turned on again for this project.',
    ]);
    setRecording(t.ctx.db, '/srv/projects/auto', true, 13, false);
    expect(projectState(t.ctx.db, '/srv/projects/auto', false).noticed).toBe(false);
  });

  it('a project turned off before it ever recorded reads off, not paused (Help: paused means it recorded before)', () => {
    const N = '/srv/projects/never';
    // "Record new projects" showed it as recording, but nothing was kept yet; the owner turns it off.
    expect(projectState(t.ctx.db, N, true).state).toBe('recording');
    expect(setRecording(t.ctx.db, N, false, 20, true)).toBe(true);
    expect(projectState(t.ctx.db, N, true).state).toBe('off');
    expect(projectRows(t.ctx.db).find((r) => r.project === N)!.state).toBe('off');
    // Once it has recorded and is turned off, it is paused.
    setRecording(t.ctx.db, N, true, 21, true);
    setRecording(t.ctx.db, N, false, 22, true);
    expect(projectState(t.ctx.db, N, true).state).toBe('paused');
    expect(projectRows(t.ctx.db).find((r) => r.project === N)!.state).toBe('paused');
  });

  it('erasing really deletes, puts secure_delete back as it was, and empties the log', async () => {
    t.ctx.db.pragma('secure_delete = FAST');
    expect(await eraseProject(t.ctx.db, P)).toEqual({ deleted: 3, wiped: true });
    expect(entries(t.ctx.db, P)).toEqual([]);
    expect(entries(t.ctx.db, '/srv/projects/two')).toHaveLength(1);
    expect(t.ctx.db.pragma('secure_delete', { simple: true })).toBe(2);
    t.ctx.db.pragma('secure_delete = OFF');
    expect(await checkpoint(t.ctx.db)).toBe(true);
    // The dialog's Delete keeps the project's switch.
    expect((await eraseLines(t.ctx.db, '/srv/projects/rec')).deleted).toBe(3);
    expect(projectState(t.ctx.db, '/srv/projects/rec', false).state).toBe('recording');
  });

  it('the keeping rule removes old lines and the oldest past the cap; the check then starts at the first kept', async () => {
    const K = '/srv/projects/keep';
    const day = 86_400_000;
    const now = 1000 * day;
    append(t.ctx.db, K, 's', now - 200 * day, [{ kind: 'prompt', text: 'old' }]);
    for (let i = 0; i < 5; i++) append(t.ctx.db, K, 's', now - i * day, [{ kind: 'prompt', text: `p${i}` }]);
    expect(await pruneLines(t.ctx.db, now, 180, 1_000_000)).toBeGreaterThanOrEqual(1);
    expect(entries(t.ctx.db, K).map((e) => e.text)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
    await pruneLines(t.ctx.db, now, 0, 3);
    expect(entries(t.ctx.db, K).map((e) => e.text)).toEqual(['p2', 'p3', 'p4']);
    expect(checkChain(t.ctx.db, K)).toMatchObject({ ok: true, checked: 3, trimmed: true });
  });

  it('settings: off and 180 days to start with; bad values refused in plain words', () => {
    expect(parseSettings({})).toEqual({ recordNewProjects: false, keepDays: 180 });
    expect(parseSettings({ recordNewProjects: true, keepDays: 0 })).toEqual({ recordNewProjects: true, keepDays: 0 });
    expect(() => parseSettings({ keepDays: 3 })).toThrow(/0 \(until deleted\) or a whole number of days/);
    expect(() => parseSettings({ recordNewProjects: 'yes' })).toThrow(/on or off/);
  });
});

describe('the packet', () => {
  const make = () => {
    const t = makeCtx(); migrate(t.ctx.db);
    const P = '/srv/p/demo';
    const at = Date.UTC(2026, 10, 1, 15);
    append(t.ctx.db, P, 'abcdef12-0000', at, [{ kind: 'prompt', text: 'Make <b>it</b> & go' }, { kind: 'step', text: 'Reading a', detail: { helper: true } }]);
    append(t.ctx.db, P, '', at + 1, [{ kind: 'note', text: 'The journal was paused for this project.' }]);
    append(t.ctx.db, P, 'abcdef12-0000', at + 2, [{ kind: 'reply', text: 'Done', detail: { tokens: 900 } }]);
    append(t.ctx.db, P, 'helper99-0000', at + 3, [{ kind: 'prompt', text: 'from a helper', detail: { from: 'helper' } }]);
    const kinds = ['prompt', 'step', 'reply', 'note'] as const;
    const input: PacketInput = { project: P, entries: entries(t.ctx.db, P), stats: stats(t.ctx.db, P, { kinds: [...kinds] }), kinds: [...kinds], check: checkChain(t.ctx.db, P), now: Date.UTC(2026, 10, 2), timeZone: 'UTC' };
    return { input, t };
  };
  it('Markdown: what is inside, what was left out, what it cannot show, runs in time order, < escaped', async () => {
    const { input, t } = make();
    const md = packetMarkdown(input);
    expect(md).toMatch(/^# Work journal: demo/);
    expect(md).toContain('- Your prompts: 2');
    expect(md).toContain('Left out by choice:');
    expect(md).toContain('- Commits');
    expect(md).toContain(LIMITS_TEXT[2]);
    expect(LIMITS_TEXT[2]).toMatch(/taken off the end/);
    expect(LIMITS_TEXT[1]).toMatch(/can quote files and output/);
    expect(md).toContain('all 5 lines of the journal match');
    const heads = md.split('\n').filter((l) => l.startsWith('## ') && !/What/.test(l));
    expect(heads).toEqual([
      expect.stringMatching(/^## Session abcdef12 · .* · 900 tokens$/),
      expect.stringMatching(/^## Journal note · /),
      expect.stringMatching(/^## Session abcdef12 \(continued\) · /),
      expect.stringMatching(/^## Session helper99 · /),
    ]);
    expect(md).toContain('**Step (helper)**:');
    expect(md).toContain('**Prompt from another Claude session**:');
    expect(md).toContain('  > Make &lt;b>it&lt;/b> &amp; go');
    await t.cleanup();
  });
  it('lines deleted from the start still check (Help lists it under what they cannot catch); the packet never blames the keeping rule alone', async () => {
    const { input, t } = make();
    const K = '/srv/p/start';
    for (let i = 0; i < 5; i++) append(t.ctx.db, K, 's', Date.UTC(2026, 10, 1, 15, i), [{ kind: 'prompt', text: `p${i}` }]);
    t.ctx.db.prepare('DELETE FROM f_work_journal__entries WHERE id IN (SELECT id FROM f_work_journal__entries WHERE project = ? ORDER BY id LIMIT 2)').run(K);
    const c = checkChain(t.ctx.db, K);
    expect(c).toMatchObject({ ok: true, checked: 3, trimmed: true });
    const md = packetMarkdown({ ...input, check: c });
    expect(md).toContain('lines deleted from the start another way look the same');
    expect(md).not.toMatch(/lines its keeping rule removed/);
    await t.cleanup();
  });
  it("names the file by this server's own day, not the UTC one", () => {
    const was = process.env.TZ;
    process.env.TZ = 'Etc/GMT+3';
    try {
      // 11 PM on Nov 12 three hours behind UTC is already Nov 13 in UTC.
      expect(packetName('/srv/p/demo', 'md', Date.UTC(2026, 10, 13, 2))).toBe('demo-work-journal-2026-11-12.md');
    } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
  });
  it('a preview says the fingerprints are checked when the file is made', async () => {
    const { input, t } = make();
    expect(packetMarkdown({ ...input, check: null })).toContain('Fingerprints: checked when the file is made.');
    await t.cleanup();
  });
  it('HTML escapes every text and runs nothing', async () => {
    const { input, t } = make();
    const html = packetHtml(input);
    expect(html).toContain('Make &lt;b&gt;it&lt;/b&gt; &amp; go');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("default-src 'none'");
    await t.cleanup();
  });
  it('raw lines carry what the fingerprint is worked out from', async () => {
    const { input, t } = make();
    const lines = packetJsonl(input).trim().split('\n').map((l) => JSON.parse(l) as { ts: number; session: string; kind: string; text: string; detail: string | null; mode: string | null; prev: string; hash: string });
    let prev = '';
    for (const l of lines) {
      expect(l.prev).toBe(prev);
      expect(crypto.createHash('sha256').update(`${prev}\n${JSON.stringify([l.ts, l.session, l.kind, l.text, l.detail, l.mode])}`).digest('hex')).toBe(l.hash);
      prev = l.hash;
    }
    await t.cleanup();
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let root: string;
  let demo: string;
  // The journal's changes (recording, noticed, delete) are the owner's only (personRefusal): the calls here are the browser's
  // (the login, its token and Apache's stamp, on a connection counted as Apache's while this block runs).
  const auth = () => browserHeaders(t);
  let wasVia: ((r: ViaReq) => boolean) | null = null;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const put = (url: string, payload: unknown) => app.inject({ method: 'PUT', url, headers: auth(), payload: payload as object });
  const q = (p: string) => encodeURIComponent(p);
  let n = 0;
  const emit = (session: string, kind: string, payload: Record<string, unknown>, extra: Partial<CwEvent> = {}) =>
    t.ctx.bus.emitEvent({ id: ++n, ts: Date.now(), session_id: session, project: 'demo', agent: 'main', kind, summary: '', payload, ...extra });
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const lines = () => entries(t.ctx.db, fs.realpathSync(demo));
  const count = () => (t.ctx.db.prepare(`SELECT count(*) AS n FROM ${ENTRIES}`).get() as { n: number }).n;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'wj-'));
    demo = path.join(root, 'demo');
    fs.mkdirSync(demo);
    t = makeCtx([root]);
    journalDeps.tokens = async () => 4321;
    restore = setEditionForTests('home');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    wasVia = setViaApacheForTests(viaTestHeader);
  });
  afterAll(async () => { setViaApacheForTests(wasVia); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

  it('is off at home: its routes answer the marked 404 and nothing is recorded', async () => {
    expect(featureOn('work-journal')).toBe(false);
    const r = await get(`/api/work-journal?project=${q(demo)}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('work-journal');
    emit(crypto.randomUUID(), 'prompt', { prompt: 'not kept', cwd: demo });
    await settle();
    expect(count()).toBe(0);
  });

  it('on, a project still records nothing until it is turned on in its dialog', async () => {
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
    expect(featureOn('work-journal')).toBe(true);
    emit(crypto.randomUUID(), 'prompt', { cwd: demo, prompt: 'not turned on yet' });
    await settle();
    expect(count()).toBe(0);
    expect((await get(`/api/work-journal?project=${q(demo)}`)).json()).toMatchObject({ state: 'off', entries: 0 });
    expect((await put('/api/work-journal/recording', { project: demo, on: true })).json()).toMatchObject({ state: 'recording', noticed: true, entries: 1 });
  });

  it('records a recording project at once, in the order the events came even while a turn waits for its tokens', async () => {
    journalDeps.tokens = async () => { await new Promise((r) => setTimeout(r, 40)); return 4321; };
    const sid = crypto.randomUUID();
    emit(sid, 'session_start', { cwd: demo, source: 'startup' });
    emit(sid, 'prompt', { cwd: demo, prompt: `Build it with ${KEY}`, permission_mode: 'default' });
    emit(sid, 'post_tool_use', { cwd: path.join(demo, 'src'), tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'src', 'a.ts'), old_string: 'a', new_string: 'b' } });
    emit(sid, 'stop', { cwd: demo, last_assistant_message: 'Done' });
    emit(sid, 'prompt', { cwd: demo, prompt: 'Next thing' });
    await new Promise((r) => setTimeout(r, 150));
    const l = lines();
    expect(l.map((x) => x.kind)).toEqual(['note', 'session', 'prompt', 'step', 'reply', 'prompt']);
    expect(l.map((x) => x.text).join('\n')).not.toContain(KEY.slice(14, 40));
    expect(l[4].detail).toEqual({ tokens: 4321 });
    expect(l.map((x) => x.ts)).toEqual([...l.map((x) => x.ts)].sort((a, b) => a - b));
    journalDeps.tokens = async () => 4321;
  });

  it('leaves out folder sessions, other boxes, hidden and automatic sessions', async () => {
    const before = count();
    emit(crypto.randomUUID(), 'prompt', { cwd: os.tmpdir(), prompt: 'a folder session' });
    emit(crypto.randomUUID(), 'prompt', { cwd: demo, prompt: 'from a box' }, { host: 'otherbox' });
    emit(crypto.randomUUID(), 'prompt', { cwd: path.join(demo, '.claude', 'worktrees', 'x'), prompt: 'a workflow helper' });
    const hid = crypto.randomUUID();
    t.ctx.sessions.setHidden(hid, true);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: hid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: demo } });
    emit(hid, 'prompt', { cwd: demo, prompt: 'hidden session' });
    // An automatic session (the profile's name prefix for sessions nobody types in), when this edition has one.
    const prefix = profile().automaticSessionPrefix;
    if (prefix) {
      const desk = crypto.randomUUID();
      (t.ctx.sessions as unknown as { names: Record<string, string> }).names[desk] = `${prefix}test-desk`;
      emit(desk, 'prompt', { cwd: demo, prompt: 'an automatic session' });
    }
    await settle();
    expect(count()).toBe(before);
    expect((await get(`/api/work-journal?project=${q(path.join(root, 'nope'))}`)).statusCode).toBe(400);
    expect((await get('/api/work-journal?project=relative')).statusCode).toBe(400);
  });

  it("labels a helper session's prompts", async () => {
    const sid = crypto.randomUUID();
    // As a Claude session's start of a helper leaves it (services/sessions.ts, the starter record).
    (t.ctx.sessions as unknown as { starters: Record<string, unknown> }).starters[sid] = { by: 'cw-demo-1', byId: crypto.randomUUID(), at: Date.now(), born: Date.now() };
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: demo } });
    expect(t.ctx.sessions.get(sid)!.helper).toBeTruthy();
    emit(sid, 'prompt', { cwd: demo, prompt: 'Do the part' });
    await settle();
    expect(lines().at(-1)).toMatchObject({ kind: 'prompt', detail: { from: 'helper' } });
  });

  it('previews only the start of the packet, and downloads it whole with only the kinds chosen', async () => {
    const p = (await get(`/api/work-journal/packet?project=${q(demo)}&kinds=prompt,reply&preview=1`)).json();
    expect(p).toMatchObject({ shown: 4, total: 4 });
    expect(p.text).toContain('# Work journal: demo');
    expect(p.text).toContain('Fingerprints: checked when the file is made.');
    const d = await get(`/api/work-journal/packet?project=${q(demo)}&format=html`);
    expect(d.headers['content-disposition']).toMatch(/^attachment; filename="demo-work-journal-\d{4}-\d\d-\d\d\.html"$/);
    expect(d.headers['content-type']).toMatch(/^text\/html/);
    expect(d.body).toContain('lines of the journal match');
    expect((await get(`/api/work-journal/packet?project=${q(demo)}&kinds=nope`)).statusCode).toBe(400);
    expect((await get(`/api/work-journal/packet?project=${q(demo)}&format=pdf`)).statusCode).toBe(400);
    expect((await get(`/api/work-journal/check?project=${q(demo)}`)).json()).toMatchObject({ ok: true });
  });

  it('pausing stops the record, with a note on each side of the gap; Home learns each state', async () => {
    expect((await put('/api/work-journal/recording', { project: demo, on: false })).json()).toMatchObject({ state: 'paused' });
    emit(crypto.randomUUID(), 'prompt', { cwd: demo, prompt: 'while paused' });
    await settle();
    expect((await get('/api/work-journal/projects')).json()).toEqual({ recordNew: false, projects: { [fs.realpathSync(demo)]: { state: 'paused', noticed: true } } });
    expect((await put('/api/work-journal/recording', { project: demo, on: true })).json()).toMatchObject({ state: 'recording' });
    const texts = lines().map((e) => e.text);
    expect(texts).not.toContain('while paused');
    expect(texts.slice(-2)).toEqual(['The journal was paused for this project: nothing is kept until it is turned on again.', 'The journal was turned on again for this project.']);
  });

  it('"Record new projects" starts a project on its first event, with a one-time notice', async () => {
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    expect((await putFeatureSettings(app, t, 'work-journal', { recordNewProjects: true, keepDays: 180 })).statusCode).toBe(200);
    emit(crypto.randomUUID(), 'prompt', { cwd: other, prompt: 'first' });
    await settle();
    const s = (await get(`/api/work-journal?project=${q(other)}`)).json();
    expect(s).toMatchObject({ state: 'recording', noticed: false, entries: 2 });
    expect(entries(t.ctx.db, fs.realpathSync(other))[0].text).toMatch(/"Record new projects" is on/);
    expect((await put('/api/work-journal/noticed', { project: other })).json()).toMatchObject({ noticed: true });
    await putFeatureSettings(app, t, 'work-journal', { recordNewProjects: false, keepDays: 180 });
  });

  it('"Record new projects" shows no started-recording notice for a project that has not recorded yet', async () => {
    const quiet = path.join(root, 'quiet');
    fs.mkdirSync(quiet);
    expect((await putFeatureSettings(app, t, 'work-journal', { recordNewProjects: true, keepDays: 180 })).statusCode).toBe(200);
    try {
      const s = (await get(`/api/work-journal?project=${q(quiet)}`)).json();
      expect(s).toMatchObject({ state: 'recording', started: null, noticed: true, entries: 0 });
    } finally { await putFeatureSettings(app, t, 'work-journal', { recordNewProjects: false, keepDays: 180 }); }
  });

  it('a session-style call (the login and its token, no Apache) can\'t pause, mark or erase the journal: 403, nothing changes', async () => {
    const session = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    const before = (await get(`/api/work-journal?project=${q(demo)}`)).json();
    expect(before.entries).toBeGreaterThan(0);
    const rows = count();
    const calls = [
      app.inject({ method: 'PUT', url: '/api/work-journal/recording', headers: session, payload: { project: demo, on: false } }),
      app.inject({ method: 'PUT', url: '/api/work-journal/noticed', headers: session, payload: { project: demo } }),
      app.inject({ method: 'DELETE', url: `/api/work-journal?project=${q(demo)}`, headers: session }),
    ];
    for (const r of await Promise.all(calls)) {
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/^Only you can change the work journal, from your browser\. .*Apache/);
    }
    expect(count()).toBe(rows);
    expect((await get(`/api/work-journal?project=${q(demo)}`)).json()).toMatchObject({ state: before.state, noticed: before.noticed, entries: before.entries });
  });

  it('declares its store; Delete empties the lines and keeps the switch', async () => {
    const st = featureStores().find((s) => s.feature === 'work-journal')!.store;
    expect(st.perProject).toBe(true);
    expect(typeof st.prune).toBe('function');
    if (!st.perProject) return;
    const files = await st.exportProject(t.ctx, fs.realpathSync(demo));
    expect(files.map((f) => f.path)).toEqual(['work-journal.md', 'work-journal.jsonl']);
    const del = await app.inject({ method: 'DELETE', url: `/api/work-journal?project=${q(demo)}`, headers: auth() });
    expect(del.json()).toMatchObject({ entries: 0, state: 'recording', wiped: true });
  });

  it('turned off, it stops recording at once and notes the gap; turned on again, it notes the gap again', async () => {
    emit(crypto.randomUUID(), 'prompt', { cwd: demo, prompt: 'before off' });
    await settle();
    await setGroup(app, t, 'edu', false);
    emit(crypto.randomUUID(), 'prompt', { cwd: demo, prompt: 'after off' });
    await settle();
    expect(lines().map((e) => e.detail?.gap ?? e.text)).toEqual(['before off', 'stop']);
    await setGroup(app, t, 'edu', true);
    expect(lines().at(-1)!.detail).toEqual({ gap: 'start' });
    await setGroup(app, t, 'edu', false);
  });
});
