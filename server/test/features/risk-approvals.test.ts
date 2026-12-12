import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, putFeatureSettings, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { MAX_LINES, SHOW_MAX, holdsFor, sha256 } from '../../src/features/risk-approvals/holds.js';
import { RISK_CLASSES, parseSettings } from '../../src/features/risk-approvals/classes.js';
import { restorePoints } from '../../src/services/restorePoints.js';
import { waiting } from '../../src/services/waiting.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Risk-tiered approvals: what the bridge is told, who may answer, the restore point, Needs you, the off state.
let t: TestCtx;
let app: FastifyInstance;
let root: string;
let project: string;
let store: string;
let restoreEdition: (() => void) | null = null;

const login = () => ({ cookie: t.cookie, csrf: t.csrf });
const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(login()) });
/** The person's answer, as their browser sends it through Apache. */
const answer = (id: string, ans: string, typed = '', headers = browserHeaders(login()), hash = cmds.has(id) ? sha256(cmds.get(id)!) : '') =>
  app.inject({ method: 'POST', url: '/api/risk-approvals/answer', payload: { id, answer: ans, typed, hash }, headers });
const mod = (url: string, body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
function session(cwd = project): string {
  const id = crypto.randomUUID();
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  t.ctx.sessions.get(id)!.tmux = `cw-demo-${id.slice(0, 4)}`;
  return id;
}
/** Each hold's exact command, as the bridge sends it again with every wait. */
const cmds = new Map<string, string>();
const hold = async (sid: string, command: string, classes: string[]) => {
  const r = (await mod('/api/mod/risk-approvals/hold', { sessionId: sid, command, classes })).json();
  if (typeof r.holdId === 'string') cmds.set(r.holdId, command);
  return r;
};
const wait = async (sid: string, holdId: string, command = cmds.get(holdId) ?? '') => (await mod('/api/mod/risk-approvals/wait', { sessionId: sid, holdId, command })).json();

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrisk-')));
  project = path.join(root, 'demo');
  store = path.join(root, 'store');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'index.php'), '<?php echo 1;');
  t = makeCtx([root]);
  restoreEdition = setEditionForTests('home');
  setViaApacheForTests(viaTestHeader);
  restorePoints(t.ctx, { dir: store }).setEnabled(project, true);
  const f = await loadFeatures(t.ctx);
  expect(f.problems.filter((p) => /risk-approvals/.test(p))).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  await startFeatureServices(t.ctx);
  expect((await setFeature(app, login(), 'risk-approvals', true)).statusCode).toBe(200);
  // Each wait holds 25 s in real use; a test's waits come back at once.
  holdsFor(t.ctx).clock = () => Date.now();
});
afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('the classes', () => {
  it('are the bridge classifier\'s, in the same order', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const risk = fs.readFileSync(path.join(here, '../../../mods/codeworks-bridge/hooks/risk.ts'), 'utf8');
    const line = /export const RISK_CLASSES = \[([^\]]*)\] as const/.exec(risk)?.[1] ?? '';
    expect(line.split(',').map((x) => x.trim().replace(/'/g, ''))).toEqual([...RISK_CLASSES]);
  });

  it('settings: defaults, each class on or off, a bounded wait, and plain refusals', () => {
    expect(parseSettings(undefined)).toEqual({ classes: { delete: true, 'force-push': true, database: true, deploy: true, 'skip-checks': true }, waitMinutes: 20 });
    expect(parseSettings({ classes: { deploy: false }, waitMinutes: 5 }).classes.deploy).toBe(false);
    expect(() => parseSettings({ classes: { nuke: true } })).toThrow(/no class called "nuke"/);
    expect(() => parseSettings({ waitMinutes: 0 })).toThrow(/1 to 120/);
    expect(() => parseSettings({ waitMinutes: 121 })).toThrow(/1 to 120/);
    expect(() => parseSettings({ other: 1 })).toThrow(/no setting called/);
    expect(() => parseSettings({ classes: { unreadable: false } })).toThrow(/always holds/);
  });
});

describe('a held command', () => {
  it('waits, takes a restore point, refuses a wrong word, and lets go only on the exact typed word', async () => {
    const sid = session();
    const h = await hold(sid, 'git push -f origin main', ['force-push']);
    expect(h).toMatchObject({ action: 'wait', holdId: expect.any(String) });
    const listed = (await get(`/api/risk-approvals?session=${sid}`)).json();
    expect(listed.holds[0]).toMatchObject({ id: h.holdId, word: 'force-push', state: 'waiting', command: 'git push -f origin main', shown: 'git push -f origin main', hash: sha256('git push -f origin main'), classes: [{ id: 'force-push' }] });
    // The point is taken at once, with its own reason.
    for (let i = 0; i < 1000 && holdsFor(t.ctx).list(sid)[0].point.state === 'taking'; i++) await new Promise((r) => setTimeout(r, 20));
    const pt = holdsFor(t.ctx).list(sid)[0].point;
    expect(pt.state).toBe('taken');
    const points = (await restorePoints(t.ctx).list(project)).points;
    expect(points.find((p) => p.id === pt.id)).toMatchObject({ reason: 'risk', text: expect.stringMatching(/^force-push: git push -f origin main/) });

    expect((await holdsFor(t.ctx).wait(sid, h.holdId, cmds.get(h.holdId), 50)).action).toBe('wait');
    const wrong = await answer(h.holdId, 'approve', 'yes');
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toMatch(/Type force-push exactly/);
    expect((await holdsFor(t.ctx).wait(sid, h.holdId, cmds.get(h.holdId), 50)).action).toBe('wait');
    const ok = await answer(h.holdId, 'approve', '  Force-Push ');
    expect(ok.statusCode).toBe(200);
    expect(await wait(sid, h.holdId)).toMatchObject({ action: 'allow' });
    expect((await answer(h.holdId, 'refuse')).statusCode).toBe(409);
  }, 30_000);

  it('an approval counts only for the command it was given for: another command, or another card, gets nothing', async () => {
    const sid = session();
    const cmd = 'git push -f origin main';
    const h = await hold(sid, cmd, ['force-push']);
    // The card's hash must be the command's: an answer for another command is refused, and the hold stays.
    const other = await answer(h.holdId, 'approve', 'force-push', browserHeaders(login()), sha256('git push -f origin other'));
    expect(other.statusCode).toBe(409);
    expect((await holdsFor(t.ctx).wait(sid, h.holdId, cmd, 20)).action).toBe('wait');
    expect((await answer(h.holdId, 'approve', 'force-push')).statusCode).toBe(200);
    // Approved: but a wait naming a different command (one byte off, or none) never gets 'allow' from it.
    expect(await wait(sid, h.holdId, `${cmd} `)).toMatchObject({ action: 'unknown' });
    expect(await wait(sid, h.holdId, 'rm -rf /srv')).toMatchObject({ action: 'unknown' });
    expect(await wait(sid, h.holdId, '')).toMatchObject({ action: 'unknown' });
    expect(await wait(sid, h.holdId, cmd)).toMatchObject({ action: 'allow' });
  });

  it('several classes need every word, in order', async () => {
    const sid = session();
    const h = await hold(sid, 'git push -f && npm publish', ['force-push', 'deploy']);
    expect(holdsFor(t.ctx).list(sid)[0].word).toBe('force-push deploy');
    expect((await answer(h.holdId, 'approve', 'force-push')).statusCode).toBe(400);
    expect((await answer(h.holdId, 'approve', 'deploy force-push')).statusCode).toBe(400);
    expect((await answer(h.holdId, 'approve', 'x'.repeat(500))).statusCode).toBe(400);
    expect((await answer(h.holdId, 'approve', ' Force-Push   DEPLOY ')).statusCode).toBe(200);
    expect(await wait(sid, h.holdId)).toMatchObject({ action: 'allow' });
  });

  it('the card gets the whole raw command (a fake secret hides nothing); the timeline and Needs you only a masked copy', async () => {
    const sid = session();
    const lines = Array.from({ length: 150 }, (_, i) => `echo step ${i}`);
    lines[100] = 'export API_TOKEN=abcd1234efgh5678ijkl$(rm -rf build)';
    lines[149] = 'rm -rf build';
    const cmd = lines.join('\n');
    const h = await hold(sid, cmd, ['delete']);
    const card = (await get(`/api/risk-approvals?session=${sid}`)).json().holds[0];
    expect(card.id).toBe(h.holdId);
    expect(card.shown).toBe(cmd); // raw and whole: the payload inside the "secret" is in plain view
    expect(card.command).not.toContain('abcd1234efgh5678ijkl'); // the copy that goes elsewhere is masked
    const row = waiting(t.ctx).list(Date.now()).items.find((i) => i.key === `risk:${h.holdId}`);
    expect(row?.text).not.toContain('abcd1234efgh5678ijkl');
    await answer(h.holdId, 'refuse');
  });

  it('only the person\'s own browser may read the held commands', async () => {
    const noApache = await app.inject({ method: 'GET', url: '/api/risk-approvals', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(noApache.statusCode).toBe(403);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try { expect((await get('/api/risk-approvals')).statusCode).toBe(403); } finally { setCallingPane(null); }
  });

  it('padding is folded into visible markers, so nothing is pushed out of view', async () => {
    const sid = session();
    const cmd = `echo hi\n${'\n'.repeat(120)}echo ${' '.repeat(900)}x\t\t\t\t\t\t; rm -rf build`;
    const h = await hold(sid, cmd, ['delete']);
    const shown = holdsFor(t.ctx).list(sid)[0].shown;
    expect(shown).toBe('echo hi\n⟨120 blank lines⟩\necho⟨901 spaces⟩x⟨6 tabs⟩; rm -rf build');
    expect(holdsFor(t.ctx).list(sid)[0].hash).toBe(sha256(cmd)); // the approval is still for the exact command
    expect(holdsFor(t.ctx).list(sid)[0].lines).toBe(122); // the command's real line count, not the folded text's 3
    await answer(h.holdId, 'refuse');
    // Two blank lines and a few spaces are left as they are.
    const small = 'a\n\n\nb  c';
    const h2 = await hold(sid, small, ['delete']);
    expect(holdsFor(t.ctx).list(sid).find((x) => x.id === h2.holdId)?.shown).toBe(small);
    await answer(h2.holdId, 'refuse');
  });

  it('Unicode blank padding is folded too, and blank-looking lines count as blank', async () => {
    const sid = session();
    const blanks = [' ', ' ', '　', ' ', ' ', '⠀', 'ㅤ', 'ﾠ', 'ᅟ', 'ᅠ', ' ', ' '];
    for (const b of blanks) {
      const h = await hold(sid, `echo a${b.repeat(40)}; rm -rf build`, ['delete']);
      const shown = holdsFor(t.ctx).list(sid).find((x) => x.id === h.holdId)!.shown;
      expect(shown, `U+${b.codePointAt(0)!.toString(16)}`).toBe('echo a⟨40 blank characters⟩; rm -rf build');
      await answer(h.holdId, 'refuse');
    }
    const lines = ['echo a', ...Array.from({ length: 50 }, (_, i) => blanks[i % blanks.length].repeat(3)), 'rm -rf build'].join('\n');
    const h = await hold(sid, lines, ['delete']);
    expect(holdsFor(t.ctx).list(sid).find((x) => x.id === h.holdId)!.shown).toBe('echo a\n⟨50 blank lines⟩\nrm -rf build');
    await answer(h.holdId, 'refuse');
  });

  it('refuses every invisible kind: tag characters, variation selectors, the combining grapheme joiner, bidi and zero-width', async () => {
    const sid = session();
    const unseen = ['\u{e0041}', '\u{e007f}', '️', '︀', '\u{e0100}', '\u{e01ef}', '͏', '‮', '⁦', '​', '⁠', '­', '\u0085', '\u000b'];
    for (const u of unseen) {
      const r = await hold(sid, `echo safe${u}; rm -rf build`, ['delete']);
      expect(r, `U+${u.codePointAt(0)!.toString(16)}`).toMatchObject({ action: 'deny', why: expect.stringMatching(/invisible or control characters/) });
    }
    expect(holdsFor(t.ctx).waiting().filter((x) => x.sessionId === sid)).toEqual([]);
  });

  it('a session may have only a few commands waiting; one its bridge stopped asking about is given up', async () => {
    const sid = session();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await hold(sid, `rm -rf build${i}`, ['delete'])).holdId);
    expect(await hold(sid, 'rm -rf build9', ['delete'])).toMatchObject({ action: 'deny', why: expect.stringMatching(/already has 3 commands waiting/) });
    // Another session is not counted against this one.
    const other = await hold(session(), 'rm -rf x', ['delete']);
    expect(other.action).toBe('wait');
    await answer(other.holdId, 'refuse');
    // 61 s with no wait: given up; the card can't approve it, and the bridge, if it comes back, is refused.
    const holds = holdsFor(t.ctx);
    holds.clock = () => Date.now() + 61_000;
    try {
      expect(holds.list(sid).filter((x) => ids.includes(x.id)).map((x) => x.state)).toEqual(['abandoned', 'abandoned', 'abandoned']);
      const late = await answer(ids[0], 'approve', 'delete');
      expect(late.statusCode).toBe(409);
      expect(late.json().error).toMatch(/stopped waiting/);
      expect(await wait(sid, ids[0])).toMatchObject({ action: 'deny' });
    } finally { holds.clock = () => Date.now(); }
  });

  it('a wait that is running keeps the hold alive past a minute', async () => {
    const sid = session();
    const h = await hold(sid, 'rm -rf keep', ['delete']);
    const holds = holdsFor(t.ctx);
    const p = holds.wait(sid, h.holdId, cmds.get(h.holdId), 300);
    holds.clock = () => Date.now() + 61_000;
    try {
      expect(holds.list(sid).find((x) => x.id === h.holdId)?.state).toBe('waiting');
      await p;
    } finally { holds.clock = () => Date.now(); }
    await answer(h.holdId, 'refuse');
  });

  it('an answer after the wait ran out is refused, even before anything looked', async () => {
    const sid = session();
    const h = await hold(sid, 'npm publish', ['deploy']);
    const holds = holdsFor(t.ctx);
    holds.clock = () => Date.now() + 21 * 60_000;
    try {
      const r = await answer(h.holdId, 'approve', 'deploy');
      expect(r.statusCode).toBe(409);
      expect(holds.list(sid).find((x) => x.id === h.holdId)?.state).toBe('expired');
    } finally { holds.clock = () => Date.now(); }
  });

  it('when nothing changed since the newest point, that point is named instead of a copy', async () => {
    const sid = session();
    const a = await hold(sid, 'rm -rf one', ['delete']);
    for (let i = 0; i < 1000 && holdsFor(t.ctx).list(sid).find((x) => x.id === a.holdId)?.point.state === 'taking'; i++) await new Promise((r) => setTimeout(r, 20));
    const first = holdsFor(t.ctx).list(sid).find((x) => x.id === a.holdId)!.point;
    expect(first.state).toBe('taken');
    const b = await hold(sid, 'rm -rf two', ['delete']);
    for (let i = 0; i < 1000 && holdsFor(t.ctx).list(sid).find((x) => x.id === b.holdId)?.point.state === 'taking'; i++) await new Promise((r) => setTimeout(r, 20));
    const second = holdsFor(t.ctx).list(sid).find((x) => x.id === b.holdId)!.point;
    expect(second).toMatchObject({ state: 'taken', id: first.id, note: expect.stringMatching(/Nothing changed since the newest restore point/) });
    await answer(a.holdId, 'refuse');
    await answer(b.holdId, 'refuse');
  }, 30_000);

  it('one it cannot show in full is refused at once, never held', async () => {
    const sid = session();
    // Too long, too many lines (the risky part on the last), invisible or control characters.
    const big = `${'echo x\n'.repeat(Math.ceil(SHOW_MAX / 7))}git push -f`;
    expect(await hold(sid, big, ['force-push'])).toMatchObject({ action: 'deny', why: expect.stringMatching(/too long to show the person in full \(\d+ characters; at most 32768\)/) });
    expect(await hold(sid, `${'echo x\n'.repeat(MAX_LINES)}rm -rf build`, ['delete'])).toMatchObject({ action: 'deny', why: expect.stringMatching(/201 lines, more than the 200/) });
    expect((await hold(sid, `${'echo x\n'.repeat(MAX_LINES - 1)}rm -rf build`, ['delete'])).action).toBe('wait');
    expect(await hold(sid, 'echo safe ‮; rm -rf build', ['delete'])).toMatchObject({ action: 'deny', why: expect.stringMatching(/invisible or control characters/) });
    expect(await hold(sid, 'echo safe\rrm -rf build', ['delete'])).toMatchObject({ action: 'deny', why: expect.stringMatching(/invisible or control characters/) });
    // A very long single line is shown (raw, in the scrolling box), not refused.
    expect((await hold(sid, `echo ${'a'.repeat(1200)}; rm -rf build`, ['delete'])).action).toBe('wait');
    for (const x of holdsFor(t.ctx).waiting().filter((w) => w.sessionId === sid)) await answer(x.id, 'refuse');
  });

  it('a command the bridge could not read in full is held whatever the class switches say', async () => {
    const sid = session();
    expect((await putFeatureSettings(app, login(), 'risk-approvals', { classes: { delete: false, 'force-push': false, database: false, deploy: false, 'skip-checks': false } })).statusCode).toBe(200);
    try {
      expect(await hold(sid, 'rm -rf x', ['delete'])).toEqual({ action: 'go' });
      const h = await hold(sid, 'eval "$(cat x)"', ['unreadable']);
      expect(h.action).toBe('wait');
      expect(holdsFor(t.ctx).list(sid)[0]).toMatchObject({ word: 'unreadable', classes: [{ id: 'unreadable' }] });
      await answer(h.holdId, 'refuse');
      expect((await putFeatureSettings(app, login(), 'risk-approvals', { classes: { unreadable: false } })).statusCode).toBe(400);
    } finally { await putFeatureSettings(app, login(), 'risk-approvals', {}); }
  });

  it('refused by the person: the bridge is told to deny, with why', async () => {
    const sid = session();
    const h = await hold(sid, 'rm -rf build', ['delete']);
    expect((await answer(h.holdId, 'refuse')).statusCode).toBe(200);
    expect(await wait(sid, h.holdId)).toMatchObject({ action: 'deny', why: expect.stringMatching(/refused this command/) });
  });

  it('only the person may answer: not without Apache, not without the CSRF token, not from a Claude session', async () => {
    const sid = session();
    const h = await hold(sid, 'npm publish', ['deploy']);
    const noApache = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    expect((await answer(h.holdId, 'approve', 'deploy', noApache)).statusCode).toBe(403);
    const noCsrf = { ...browserHeaders(login()), 'x-csrf-token': 'wrong' };
    expect([403]).toContain((await answer(h.holdId, 'approve', 'deploy', noCsrf)).statusCode);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: sid }));
    try {
      const fromPane = await answer(h.holdId, 'approve', 'deploy');
      expect(fromPane.statusCode).toBe(403);
      expect(fromPane.json().error).toMatch(/Claude session/);
    } finally { setCallingPane(null); }
    expect((await holdsFor(t.ctx).wait(sid, h.holdId, cmds.get(h.holdId), 20)).action).toBe('wait');
    // The bridge's own key can't reach the answer either.
    const viaKey = await app.inject({ method: 'POST', url: '/api/risk-approvals/answer', payload: { id: h.holdId, answer: 'approve', typed: 'deploy' }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
    expect(viaKey.statusCode).toBeGreaterThanOrEqual(400);
    expect((await holdsFor(t.ctx).wait(sid, h.holdId, cmds.get(h.holdId), 20)).action).toBe('wait');
    await answer(h.holdId, 'refuse');
  });

  it('another session can\'t wait on it, and an unknown hold says so (the bridge asks again)', async () => {
    const a = session();
    const b = session();
    const h = await hold(a, 'git reset --hard', ['delete']);
    expect(await wait(b, h.holdId)).toMatchObject({ action: 'unknown' });
    expect(await wait(a, 'nope')).toMatchObject({ action: 'unknown' });
    await answer(h.holdId, 'refuse');
  });

  it('nobody answers within the wait: refused, and the card can no longer approve it', async () => {
    const sid = session();
    const h = await hold(sid, 'terraform destroy', ['deploy']);
    const holds = holdsFor(t.ctx);
    holds.clock = () => Date.now() + 21 * 60_000;
    try {
      expect(await wait(sid, h.holdId)).toMatchObject({ action: 'deny', why: expect.stringMatching(/within 20 minutes/) });
      expect((await answer(h.holdId, 'approve', 'deploy')).statusCode).toBe(409);
    } finally { holds.clock = () => Date.now(); }
  });

  it('shows in Needs you while it waits, and goes once answered', async () => {
    const sid = session();
    const h = await hold(sid, 'git commit --no-verify -m x', ['skip-checks']);
    const row = waiting(t.ctx).list(Date.now()).items.find((i) => i.key === `risk:${h.holdId}`);
    expect(row).toMatchObject({ kind: 'risk', sessionId: sid, basis: 'held', text: expect.stringMatching(/^Type skip-checks to let it run: git commit --no-verify/) });
    await answer(h.holdId, 'refuse');
    expect(waiting(t.ctx).list(Date.now()).items.some((i) => i.key === `risk:${h.holdId}`)).toBe(false);
  });

  it('a key in the command reaches only the card: the timeline, Needs you and the restore point get it masked', async () => {
    const sid = session();
    const key = `sk-ant-api03-${'A1b2C3d4'.repeat(8)}`;
    const cmd = `curl -H "x-api-key: ${key}" https://example.invalid && git push -f`;
    const h = await hold(sid, cmd, ['force-push']);
    const card = (await get(`/api/risk-approvals?session=${sid}`)).json().holds.find((x: { id: string }) => x.id === h.holdId);
    expect(card.shown).toBe(cmd); // the person's own browser, behind the person-only check
    expect(card.command).not.toContain(key);
    const events = t.ctx.db.prepare("SELECT summary, payload FROM events WHERE kind = 'cw_risk' AND session_id = ?").all(sid) as Array<{ summary: string; payload: string }>;
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain(key);
    expect(JSON.stringify(waiting(t.ctx).list(Date.now()).items)).not.toContain(key);
    for (let i = 0; i < 1000 && holdsFor(t.ctx).list(sid).find((x) => x.id === h.holdId)?.point.state === 'taking'; i++) await new Promise((r) => setTimeout(r, 20));
    expect(JSON.stringify((await restorePoints(t.ctx).list(project)).points)).not.toContain(key);
    await answer(h.holdId, 'refuse');
  }, 30_000);

  it('a class switched off, or classes it doesn\'t know, let the command go at once', async () => {
    const sid = session();
    expect((await putFeatureSettings(app, login(), 'risk-approvals', { classes: { deploy: false } })).statusCode).toBe(200);
    try {
      expect(await hold(sid, 'npm publish', ['deploy'])).toEqual({ action: 'go' });
      expect(await hold(sid, 'whatever', ['nuke', 42])).toEqual({ action: 'go' });
      // Only the classes still on are held, and the word is the first of those.
      const h = await hold(sid, 'git push -f && npm publish', ['force-push', 'deploy']);
      expect(holdsFor(t.ctx).list(sid).find((x) => x.id === h.holdId)?.classes.map((c) => c.id)).toEqual(['force-push']);
      await answer(h.holdId, 'refuse');
    } finally { await putFeatureSettings(app, login(), 'risk-approvals', {}); }
  });

  it('a session in no project gets no point, and the card says so', async () => {
    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrisk-out-')));
    try {
      const sid = session(elsewhere);
      const h = await hold(sid, 'rm -rf x', ['delete']);
      expect(holdsFor(t.ctx).list(sid)[0].point).toMatchObject({ state: 'none', note: expect.stringMatching(/no project/) });
      await answer(h.holdId, 'refuse');
    } finally { fs.rmSync(elsewhere, { recursive: true, force: true }); }
  });
});

describe('turned off', () => {
  it('every route answers the marked 404, so the bridge lets commands go as before', async () => {
    const sid = session();
    expect((await setFeature(app, login(), 'risk-approvals', false)).statusCode).toBe(200);
    try {
      const r = await mod('/api/mod/risk-approvals/hold', { sessionId: sid, command: 'git push -f', classes: ['force-push'] });
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('risk-approvals');
      expect((await get('/api/risk-approvals')).statusCode).toBe(404);
      expect(waiting(t.ctx).list(Date.now()).items.some((i) => i.kind === 'risk')).toBe(false);
    } finally { await setFeature(app, login(), 'risk-approvals', true); }
  });
});
