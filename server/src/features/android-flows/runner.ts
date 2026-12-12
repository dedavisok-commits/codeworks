import { adb, adbBuffer, type AdbBufferResult, type AdbResult } from '../../services/android/adb.js';
import { describeStep, type Flow, type Step } from './format.js';
import { centerOf, findById, findByText, parseDump, parseSize, type UiNode } from './screen.js';
import { cmd } from './steps.js';

/**
 * Running one mobile flow on one phone. The phone is reached through `Io` (adb with `-s <serial>` added here), so tests
 * use a stand-in and the real runner uses services/android/adb.ts, which refuses the commands that would disturb the
 * shared adb server. This file never decides WHICH phone: the route checks that it is the marked test phone (or marked
 * emulator) right before calling in.
 *
 * Results: passed, failed (the app did not show what the flow expected) or could-not-run (the phone, adb or the dump
 * failed: no verdict on the app, never written to the Error inbox).
 */

export interface Io {
  adb(args: string[], o?: { timeoutMs?: number }): Promise<AdbResult>;
  buffer(args: string[], o: { timeoutMs: number; maxBytes: number }): Promise<AdbBufferResult>;
  sleep(ms: number): Promise<void>;
  now(): number;
}
export const realIo = (serial: string): Io => ({
  adb: (args, o) => adb(['-s', serial, ...args], o),
  buffer: (args, o) => adbBuffer(['-s', serial, ...args], o),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});

export type Outcome = 'passed' | 'failed' | 'could-not-run';
export interface StepResult { n: number; text: string; status: 'passed' | 'failed' | 'could-not-run' | 'skipped'; message?: string; ms?: number }
export interface RunResult {
  flow: string; app: string; serial: string; startedAt: number; endedAt: number; outcome: Outcome;
  steps: StepResult[]; message?: string; failedStep?: number;
  /** Screenshot names saved (each a PNG in the run's folder): the ones the flow asked for, and `failure`. */
  screenshots: string[];
}
export interface RunOptions {
  secrets: Map<string, string>;
  /** Saves one screenshot (name without .png). Absent: screenshots are not kept. */
  saveShot?: (name: string, png: Buffer) => void;
  /** Asked before each tap and type step: false when the phone is no longer the one the run started on (the run then stops). */
  verify?: () => Promise<boolean>;
  /**
   * Asked before every command the run sends: a reason when the run must stop now (Android tools was switched off), else
   * null. The run then ends as could-not-run with that reason, before anything more reaches the phone.
   */
  stopped?: () => string | null;
  /** How long a `see`/`tap` on text keeps looking (ms). */
  lookMs?: number;
  /** The whole run's time limit (ms). */
  limitMs?: number;
}
const LOOK_MS = 5000, LOOK_EVERY_MS = 700, LIMIT_MS = 5 * 60_000, CALL_MS = 10_000, SHOT_MAX = 8 * 1024 * 1024;

class Stop extends Error { constructor(public kind: 'failed' | 'could-not-run', message: string) { super(message); } }

const flatErr = (r: AdbResult) => (r.timedOut ? 'the phone did not answer in time' : (r.stderr || r.stdout || `exit code ${r.code}`).replace(/\s+/g, ' ').trim().slice(0, 160));

export async function runFlow(io: Io, flow: Flow, serial: string, o: RunOptions): Promise<RunResult> {
  const startedAt = io.now();
  const limit = o.limitMs ?? LIMIT_MS, lookMs = o.lookMs ?? LOOK_MS;
  const steps: StepResult[] = flow.steps.map((s, i) => ({ n: i + 1, text: describeStep(s), status: 'skipped' as const }));
  const screenshots: string[] = [];
  let size: { w: number; h: number } | null = null;
  const secretValues = [...o.secrets.values()].filter((v) => v.length >= 3);
  const clean = (t: string) => secretValues.reduce((acc, v) => acc.split(v).join('••••'), t);

  /** Stops the run (could-not-run) once o.stopped gives a reason: checked before every command sent to the phone. */
  const halt = () => { const why = o.stopped?.(); if (why) throw new Stop('could-not-run', why); };
  const call = async (args: string[] | null, what: string): Promise<AdbResult> => {
    halt();
    if (!args) throw new Stop('could-not-run', `${what}: that step cannot be turned into a safe command`);
    const r = await io.adb(args, { timeoutMs: CALL_MS }).catch((e: Error): AdbResult => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));
    if (r.code !== 0) throw new Stop('could-not-run', `${what} did not work: ${flatErr(r)}`);
    return r;
  };
  const dump = async (): Promise<UiNode[]> => {
    halt();
    const r = await io.adb(cmd.dump(), { timeoutMs: CALL_MS }).catch((e: Error): AdbResult => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));
    if (r.code !== 0) throw new Stop('could-not-run', `Reading the screen did not work: ${flatErr(r)}`);
    const nodes = parseDump(r.stdout);
    if (!nodes) throw new Stop('could-not-run', 'The phone did not give back its screen (it may be locked or showing something that cannot be read).');
    return nodes;
  };
  /** Look until `found` says yes or the time is up; the last screen read is returned with the answer. */
  const look = async <T>(find: (n: UiNode[]) => T | null): Promise<T | null> => {
    const end = io.now() + lookMs;
    for (;;) {
      const hit = find(await dump());
      if (hit) return hit;
      if (io.now() + LOOK_EVERY_MS > end) return null;
      await io.sleep(LOOK_EVERY_MS);
    }
  };
  /** Whether the phone gave back a picture (false: no picture to save, or the run is stopping). */
  const shot = async (name: string): Promise<boolean> => {
    if (!o.saveShot || o.stopped?.()) return false;
    const r = await io.buffer(cmd.screenshot(), { timeoutMs: 15_000, maxBytes: SHOT_MAX }).catch(() => null);
    if (!r || r.code !== 0 || r.tooBig || r.timedOut || r.stdout.length < 8) return false;
    // A picture that cannot be saved (the folder erased mid-run, a full disk) never changes the verdict: it is taken, not listed.
    try { o.saveShot(name, r.stdout); } catch { return true; }
    if (!screenshots.includes(name)) screenshots.push(name);
    return true;
  };
  const screenSize = async () => {
    if (size) return size;
    const r = await call(cmd.size(), 'Reading the screen size');
    size = parseSize(r.stdout);
    if (!size) throw new Stop('could-not-run', 'Could not read the screen size.');
    return size;
  };

  const doStep = async (s: Step): Promise<void> => {
    halt();
    if (o.verify && ('tap' in s || 'type' in s) && !(await o.verify())) throw new Stop('could-not-run', 'The phone on this connection is no longer the one the run started on, so the run stopped before sending input.');
    if ('launch' in s) {
      const has = await io.adb(cmd.hasApp(flow.app) ?? [], { timeoutMs: CALL_MS }).catch((): AdbResult => ({ code: null, stdout: '', stderr: '', timedOut: false }));
      if (has.code !== 0 || !/^package:/m.test(has.stdout)) throw new Stop('could-not-run', `${flow.app} is not installed on this phone. Install a build first (Android builds window).`);
      const r = await call(cmd.launch(flow.app), 'Opening the app');
      if (/No activities found|monkey aborted/i.test(r.stdout + r.stderr)) throw new Stop('could-not-run', `${flow.app} has no screen to open.`);
      await io.sleep(1500);
    } else if ('tap' in s) {
      if (typeof s.tap === 'object' && 'x' in s.tap) { await call(cmd.tap(s.tap.x, s.tap.y), 'Tapping'); return; }
      const n = await look((nodes) => { const hit = typeof s.tap === 'string' ? findByText(nodes, s.tap) : findById(nodes, (s.tap as { id: string }).id); return hit && centerOf(hit) ? hit : null; });
      const c = n && centerOf(n);
      if (!c) throw new Stop('failed', typeof s.tap === 'string' ? `"${s.tap}" is not on the screen` : `${(s.tap as { id: string }).id} is not on the screen`);
      await call(cmd.tap(c.x, c.y), 'Tapping');
    } else if ('type' in s) {
      let text: string;
      if (typeof s.type === 'string') text = s.type;
      else {
        const v = o.secrets.get(s.type.secret);
        if (v === undefined) throw new Stop('could-not-run', `The secret ${s.type.secret} is not in .secrets.env in the project.`);
        text = v;
      }
      const args = cmd.text(text);
      if (!args) throw new Stop('could-not-run', typeof s.type === 'string' ? 'That text has characters the phone cannot be sent safely.' : `The secret ${s.type.secret} has characters the phone cannot be sent safely (use letters, digits, space and @ . _ + , : / = -).`);
      await call(args, 'Typing');
    } else if ('key' in s) await call(cmd.key(s.key), 'Pressing the key');
    else if ('swipe' in s) { const sz = await screenSize(); await call(cmd.swipe(s.swipe, sz.w, sz.h), 'Swiping'); }
    else if ('wait' in s) await io.sleep(s.wait);
    else if ('see' in s) {
      if (!(await look((nodes) => findByText(nodes, s.see)))) throw new Stop('failed', `"${s.see}" is not on the screen`);
    } else if ('notSee' in s) {
      // Looked at once after a short settle: a word that is gone is gone, and one still there is a failure.
      if (findByText(await dump(), s.notSee)) throw new Stop('failed', `"${s.notSee}" is on the screen but should not be`);
    } else if (!(await shot(s.screenshot))) throw new Stop('could-not-run', o.stopped?.() ?? 'The screenshot could not be taken (the phone did not give back a picture of its screen).');
  };

  let outcome: Outcome = 'passed', message: string | undefined, failedStep: number | undefined;
  for (let i = 0; i < flow.steps.length; i++) {
    if (io.now() - startedAt > limit) { outcome = 'could-not-run'; message = 'The flow ran past its time limit and was stopped.'; failedStep = i + 1; steps[i].status = 'could-not-run'; steps[i].message = message; break; }
    const t0 = io.now();
    try {
      await doStep(flow.steps[i]);
      steps[i].status = 'passed';
      steps[i].ms = io.now() - t0;
    } catch (e) {
      const stop = e instanceof Stop ? e : new Stop('could-not-run', `Something went wrong: ${(e as Error).message}`);
      outcome = stop.kind; message = clean(stop.message); failedStep = i + 1;
      steps[i].status = stop.kind; steps[i].message = message; steps[i].ms = io.now() - t0;
      // A picture that cannot be saved (a full disk) never loses the verdict.
      if (stop.kind === 'failed') await shot('failure').catch(() => false);
      break;
    }
  }
  return { flow: flow.name, app: flow.app, serial, startedAt, endedAt: io.now(), outcome, steps, ...(message ? { message } : {}), ...(failedStep ? { failedStep } : {}), screenshots };
}
