import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import type { FeatureHandle } from '../types.js';
import { FolderProbe, lockedSentence } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { errorInbox } from '../../services/errorInbox.js';
import { SERIAL_RE } from '../../services/android/adb.js';
import { listApps } from '../../services/android/apps.js';
import { androidDevices } from '../../services/android/devices.js';
import { testPhones } from '../../services/android/testPhones.js';
import { describeStep, FLOW_SUFFIX, parseFlow, type Flow } from './format.js';
import { listFlowNames, nameOk, readFlowText, readSecrets, secretsGitWarning, writeFlowText } from './files.js';
import { PhoneHold, type Busy } from '../../services/android/busy.js';
import { readIdentity } from '../../services/android/testPhones.js';
import { realIo, runFlow, type Io, type RunResult } from './runner.js';
import { dropShots, readResult, readShot, SHOT_RE, startShots, writeResult, type ShotRun } from './store.js';

const isRunning = (project: string, flow: string) => [...running.values()].some((r) => r.project === project && r.flow === flow);
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** What the routes lean on that tests replace: the phone, and which app belongs to which project. */
export interface Deps {
  io: (serial: string) => Io;
  /** The project folder the drop folder says built this app, or null. */
  projectOfApp: (pkg: string) => string | null;
  /** Who the phone on this adb serial is right now (its phone id), or null when it cannot be read. */
  identity: (serial: string) => Promise<string | null>;
}
export const realDeps: Deps = {
  io: realIo,
  identity: async (serial) => { const r = await readIdentity(serial); return r.ok ? r.id : null; },
  projectOfApp: (pkg) => {
    const a = listApps().find((x) => x.package === pkg);
    const p = a?.latest?.project;
    if (!p) return null;
    try { return fs.realpathSync(p); } catch { return p; }
  },
};
let deps: Deps = realDeps;
export const setDepsForTests = (d: Deps | null) => { deps = d ?? realDeps; };

/** One run per phone at a time, in this process. */
const running = new Map<string, { project: string; flow: string; since: number }>();
export const runningOn = () => running;

/** The Error inbox line of a failed flow: the same failure again only bumps a count. Could-not-run is never recorded. */
export function failureMessage(r: RunResult): string {
  return `Mobile flow "${r.flow}" failed at step ${r.failedStep}: ${r.steps[(r.failedStep ?? 1) - 1]?.text ?? ''} (${r.message ?? 'no detail'})`;
}

/** Why a run stopped when Android tools was switched off while it ran (the flow's page shows it as its result). */
export const FLOW_SWITCHED_OFF = 'Android tools was turned off in Settings › Features, so the run stopped before its next command to the phone.';

/** 409 words for what already runs on the phone (by its adb serial or its own id). */
const FLOW_BUSY: Record<Busy, string> = {
  flow: 'A flow is already running on that phone.',
  install: 'An install, uninstall or clear is running on that phone. Try again when it is done.',
  remove: 'An install, uninstall or clear is running on that phone. Try again when it is done.',
};

export async function routes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle): Promise<void> {
  const projectDir = (p: unknown) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) throw bad(400, lockedSentence(locked));
    return real;
  };
  const person = async (req: FastifyRequest, what: string) => { if (await personRefusal(ctx, req)) throw bad(403, `Only you can ${what}, from your browser; a Claude session can't`); };
  const name = (v: unknown) => { if (!nameOk(v)) throw bad(400, 'Bad flow name'); return v; };

  const brief = (project: string, n: string, bytes: number, tooBig: boolean) => {
    let parsed: ReturnType<typeof parseFlow> = { ok: false, problems: ['The file is larger than 64 KB.'] };
    if (!tooBig) {
      try { const t = readFlowText(project, n); parsed = t === null ? { ok: false, problems: ['The file is gone.'] } : parseFlow(t); }
      catch (e) { parsed = { ok: false, problems: [(e as Error).message] }; }
    }
    const last = readResult(project, n);
    const active = [...running.values()].some((r) => r.project === project && r.flow === n);
    return {
      name: n, file: `flows/${n}${FLOW_SUFFIX}`, bytes, valid: parsed.ok, problems: parsed.ok ? [] : parsed.problems,
      title: parsed.ok ? parsed.flow.name : n, app: parsed.ok ? parsed.flow.app : null, steps: parsed.ok ? parsed.flow.steps.map(describeStep) : [],
      usesSecrets: parsed.ok ? parsed.flow.steps.flatMap((s) => ('type' in s && typeof s.type === 'object' ? [s.type.secret] : [])) : [],
      running: active,
      last: last && !active ? { outcome: last.outcome, endedAt: last.endedAt, failedStep: last.failedStep ?? null, message: last.message ?? null } : null,
    };
  };

  /** The flows of a project, each checked, with the last result. */
  app.get('/api/android-flows', async (req) => {
    const project = projectDir((req.query as { project?: unknown }).project);
    return { project, flows: listFlowNames(project).map((f) => brief(project, f.name, f.bytes, f.tooBig)), suffix: FLOW_SUFFIX, secretsWarning: await secretsGitWarning(project) };
  });

  /** One flow's text and its last result in full. */
  app.get('/api/android-flows/flow', async (req) => {
    const q = req.query as { project?: unknown; name?: unknown };
    const project = projectDir(q.project), n = name(q.name);
    const text = readFlowText(project, n);
    if (text === null) throw bad(404, 'No such flow');
    const parsed = parseFlow(text);
    return { name: n, text, valid: parsed.ok, problems: parsed.ok ? [] : parsed.problems, result: isRunning(project, n) ? null : readResult(project, n), running: isRunning(project, n) };
  });

  /** Check text without saving it. */
  app.post('/api/android-flows/check', async (req) => {
    const b = (req.body ?? {}) as { text?: unknown };
    if (typeof b.text !== 'string') throw bad(400, 'text is required');
    const p = parseFlow(b.text);
    return p.ok ? { valid: true, problems: [], steps: p.flow.steps.map(describeStep) } : { valid: false, problems: p.problems, steps: [] };
  });

  /** Save a flow file (the owner's own, from the window). Never replaces unless `replace` is true. */
  app.post('/api/android-flows/save', async (req) => {
    await person(req, 'save a flow');
    const b = (req.body ?? {}) as { project?: unknown; name?: unknown; text?: unknown; replace?: unknown };
    const project = projectDir(b.project), n = name(b.name);
    if (typeof b.text !== 'string') throw bad(400, 'text is required');
    const p = parseFlow(b.text);
    if (!p.ok) throw bad(400, p.problems[0]);
    try { writeFlowText(project, n, b.text, b.replace === true); } catch (e) { const s = (e as { statusCode?: number }).statusCode; throw s ? e : bad(500, (e as Error).message); }
    return { ok: true, file: `flows/${n}${FLOW_SUFFIX}` };
  });

  /**
   * Run a flow on a phone: the owner's press only. The phone must be the marked test phone (or a marked emulator), read
   * live right before (testPhones.requireTestPhone: 403 otherwise; the daily phone is never one); the first press must say
   * the phone is not in use by a session (`idle`); the flow's app must be one the drop folder says this project built; one
   * run per phone. Returns at once; the result is read from the flow's page.
   */
  app.post('/api/android-flows/run', async (req, reply) => {
    await person(req, 'run a flow');
    const b = (req.body ?? {}) as { project?: unknown; name?: unknown; serial?: unknown; idle?: unknown };
    const project = projectDir(b.project), n = name(b.name);
    if (b.idle !== true) throw bad(400, 'Confirm that nothing else is using the phone right now (a session testing on it would be disturbed).');
    if (typeof b.serial !== 'string' || !SERIAL_RE.test(b.serial)) throw bad(400, 'Bad device');
    const text = readFlowText(project, n);
    if (text === null) throw bad(404, 'No such flow');
    const parsed = parseFlow(text);
    if (!parsed.ok) throw bad(400, `The flow has a problem: ${parsed.problems[0]}`);
    const flow: Flow = parsed.flow;
    const owner = deps.projectOfApp(flow.app);
    if (!owner) throw bad(403, `${flow.app} is not an app the Android builds window lists as built from a project, so this flow will not run.`);
    if (owner !== project) throw bad(403, `${flow.app} was built from ${owner}, but this window's folder is ${project}. Flows run only from the project's own folder: open the window in the session started in ${owner}, not in a subfolder or a worktree of it.`);
    const devs = androidDevices(ctx);
    const d = await devs.find(b.serial);
    if (!d) throw bad(404, 'That phone is not connected.');
    if (d.state !== 'device') throw bad(409, `That phone is ${d.state}.`);
    if (isRunning(project, n)) throw bad(409, 'That flow is already running.');
    if (running.has(d.serial)) throw bad(409, FLOW_BUSY.flow);
    // Held from here until the run ends: by adb serial and, once read, by the phone's own id (the same phone on two
    // connections is one phone). On USB the serial is the id: the hold never refuses its own key.
    const hold = new PhoneHold('flow');
    const first = hold.take(d.serial);
    if (first) throw bad(409, FLOW_BUSY[first]);
    running.set(d.serial, { project, flow: n, since: Date.now() });
    const release = () => { running.delete(d.serial); hold.release(); };
    let phoneId: string;
    let secrets: Map<string, string>;
    let shots: ShotRun;
    try {
      const tp = testPhones(ctx);
      const before = tp.phoneIdOf(d);
      try { phoneId = await tp.requireTestPhone(d); }
      catch (e) {
        const st = (e as { statusCode?: number }).statusCode;
        if (st === 403) throw bad(403, 'Mobile flows run only on the phone marked as the test phone, or an emulator marked with the Phone window\'s switch. This device is not marked, so nothing was sent to it.');
        throw e;
      } finally { if (tp.phoneIdOf(d) !== before) void devs.rebroadcast(); }
      const busy = hold.take(phoneId);
      if (busy) throw bad(409, FLOW_BUSY[busy]);
      secrets = readSecrets(project);
      shots = startShots(project, n);
    } catch (e) { release(); throw e; }
    void (async () => {
      try {
        const verify = async () => (await deps.identity(d.serial)) === phoneId;
        // Android tools switched off mid-run: nothing more is sent to the phone (could-not-run, so no Error inbox entry).
        const stopped = () => (f.isOn() ? null : FLOW_SWITCHED_OFF);
        const r = await runFlow(deps.io(d.serial), flow, d.serial, { secrets, saveShot: shots.save, verify, stopped });
        // Not saved because the project was deleted mid-run (its pictures folder is gone): nothing of it is recorded anywhere,
        // the Error inbox included. A result that cannot be written (a full disk) still leaves a failed flow in the Error inbox.
        let saved = true;
        try { saved = writeResult(project, n, r, shots); } catch { /* the page shows the one before */ dropShots(shots); }
        if (saved && r.outcome === 'failed') errorInbox(ctx).record({ source: 'test', project: flow.app, level: 'error', message: failureMessage(r), sample: r.steps.map((s) => `${s.n}. ${s.text} - ${s.status}${s.message ? `: ${s.message}` : ''}`).join('\n') });
      } catch { /* a run that throws writes no result; the page shows the one before, with its own pictures */ dropShots(shots); }
      finally { release(); }
    })();
    reply.code(202);
    return { started: true, flow: n, serial: d.serial };
  });

  app.get('/api/android-flows/result', async (req) => {
    const q = req.query as { project?: unknown; name?: unknown };
    const project = projectDir(q.project), n = name(q.name);
    return { result: isRunning(project, n) ? null : readResult(project, n), running: isRunning(project, n) };
  });

  app.get('/api/android-flows/shot', async (req, reply) => {
    const q = req.query as { project?: unknown; name?: unknown; shot?: unknown };
    const project = projectDir(q.project), n = name(q.name);
    if (typeof q.shot !== 'string' || !SHOT_RE.test(q.shot)) throw bad(400, 'Bad picture name');
    const png = readShot(project, n, q.shot);
    if (!png) throw bad(404, 'No such picture');
    reply.header('Content-Type', 'image/png').header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
    return png;
  });
}
