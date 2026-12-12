import { PACKAGE_RE } from '../../services/android/adb.js';

/**
 * Mobile test flows as plain files (home only). A flow is a JSON file `flows/<name>.mobile.json` in an Android
 * project (browser flows, are `flows/<name>.flow.json` in the same folder). It is data only: CodeWorks never
 * evaluates anything in it. Every step is one word from the fixed table below with a plain value, and the runner turns
 * each into an adb command from its own table (steps.ts). A password is never typed in a flow: a step names a secret
 * (`{"type": {"secret": "LOGIN_PASSWORD"}}`) and the value comes from `.secrets.env` in the project at run time.
 */

export const FLOW_SUFFIX = '.mobile.json';
export const FLOW_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,39}$/;
export const MAX_FLOW_BYTES = 64 * 1024;
export const MAX_STEPS = 200;
export const MAX_TEXT = 120;
export const MAX_WAIT_MS = 30_000;
export const MAX_TOTAL_WAIT_MS = 120_000;
export const KEYS = ['back', 'home', 'enter', 'tab', 'delete'] as const;
export const SWIPES = ['up', 'down', 'left', 'right'] as const;
/** What may be typed: letters, digits, space and a few marks that the phone's `input text` takes as they are. */
export const TYPED_RE = /^[A-Za-z0-9 @._+,:/=-]{1,120}$/;
const SCREENSHOT_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ID_RE = /^[A-Za-z][\w.:/-]{0,119}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export type Key = (typeof KEYS)[number];
export type Swipe = (typeof SWIPES)[number];
export type Step =
  | { launch: true }
  | { tap: string }
  | { tap: { id: string } }
  | { tap: { x: number; y: number } }
  | { type: string }
  | { type: { secret: string } }
  | { key: Key }
  | { swipe: Swipe }
  | { wait: number }
  | { see: string }
  | { notSee: string }
  | { screenshot: string };

export interface Flow { schema: 1; name: string; description?: string; app: string; steps: Step[] }
export type Parsed = { ok: true; flow: Flow } | { ok: false; problems: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).filter((k) => !allowed.includes(k));
const plainText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_TEXT && !CONTROL_RE.test(v);

/** One step, checked: the problem in plain words, or null. */
export function stepProblem(s: unknown): string | null {
  if (!isObj(s)) return 'is not an object like {"tap": "Sign in"}';
  const keys = Object.keys(s);
  if (keys.length !== 1) return 'must have exactly one word (launch, tap, type, key, swipe, wait, see, notSee or screenshot)';
  const k = keys[0], v = s[k];
  switch (k) {
    case 'launch': return v === true ? null : '"launch" must be true';
    case 'tap':
      if (typeof v === 'string') return plainText(v) ? null : `"tap" text must be 1 to ${MAX_TEXT} plain characters`;
      if (isObj(v) && 'id' in v) return onlyKeys(v, ['id']).length || typeof v.id !== 'string' || !ID_RE.test(v.id) ? '"tap" id must be an element id like com.example.app:id/signin' : null;
      if (isObj(v) && 'x' in v) {
        if (onlyKeys(v, ['x', 'y']).length) return '"tap" at a spot takes only x and y';
        const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 10_000;
        return ok(v.x) && ok(v.y) ? null : '"tap" x and y must be whole numbers from 0 to 10000';
      }
      return '"tap" takes the words on the screen, {"id": "..."} or {"x": 1, "y": 2}';
    case 'type':
      if (typeof v === 'string') return TYPED_RE.test(v) ? null : `"type" text must be 1 to ${MAX_TEXT} letters, digits, spaces or @ . _ + , : / = - (anything else, such as a password, goes in .secrets.env and is named)`;
      if (isObj(v) && !onlyKeys(v, ['secret']).length && typeof v.secret === 'string') return SECRET_NAME_RE.test(v.secret) ? null : '"secret" must be a name in capitals like LOGIN_PASSWORD';
      return '"type" takes plain text or {"secret": "NAME"}';
    case 'key': return (KEYS as readonly unknown[]).includes(v) ? null : `"key" must be one of ${KEYS.join(', ')}`;
    case 'swipe': return (SWIPES as readonly unknown[]).includes(v) ? null : `"swipe" must be one of ${SWIPES.join(', ')}`;
    case 'wait': return typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= MAX_WAIT_MS ? null : `"wait" is milliseconds, 100 to ${MAX_WAIT_MS}`;
    case 'see': case 'notSee': return plainText(v) ? null : `"${k}" text must be 1 to ${MAX_TEXT} plain characters`;
    case 'screenshot': return typeof v === 'string' && SCREENSHOT_RE.test(v) ? null : '"screenshot" needs a short name of lower-case letters, digits, - and _';
    default: return `"${k}" is not a step word (launch, tap, type, key, swipe, wait, see, notSee, screenshot)`;
  }
}

/** The whole file text, checked. Never throws; never evaluates anything. */
export function parseFlow(text: string): Parsed {
  if (Buffer.byteLength(text, 'utf8') > MAX_FLOW_BYTES) return { ok: false, problems: [`The file is longer than ${MAX_FLOW_BYTES / 1024} KB.`] };
  let j: unknown;
  try { j = JSON.parse(text); } catch (e) { return { ok: false, problems: [`Not valid JSON: ${(e as Error).message.slice(0, 160)}`] }; }
  if (!isObj(j)) return { ok: false, problems: ['The file must hold one JSON object.'] };
  const problems: string[] = [];
  for (const k of onlyKeys(j, ['schema', 'name', 'description', 'app', 'steps'])) problems.push(`"${k}" is not a field of a flow.`);
  if (j.schema !== 1) problems.push('"schema" must be 1.');
  if (!plainText(j.name)) problems.push(`"name" must be 1 to ${MAX_TEXT} plain characters.`);
  if (j.description !== undefined && !(typeof j.description === 'string' && j.description.length <= 500 && !CONTROL_RE.test(j.description.replace(/\n/g, ' ')))) problems.push('"description" must be plain text up to 500 characters.');
  if (typeof j.app !== 'string' || !PACKAGE_RE.test(j.app)) problems.push('"app" must be the app\'s package name, like com.example.app.');
  if (!Array.isArray(j.steps) || !j.steps.length) problems.push('"steps" must be a list with at least one step.');
  else if (j.steps.length > MAX_STEPS) problems.push(`"steps" has more than ${MAX_STEPS} steps.`);
  else {
    let waited = 0;
    j.steps.forEach((s, i) => {
      const p = stepProblem(s);
      if (p) problems.push(`Step ${i + 1} ${p}.`);
      else if (typeof (s as { wait?: unknown }).wait === 'number') waited += (s as { wait: number }).wait;
    });
    if (waited > MAX_TOTAL_WAIT_MS) problems.push(`The waits add up to more than ${MAX_TOTAL_WAIT_MS / 1000} seconds.`);
  }
  if (problems.length) return { ok: false, problems: problems.slice(0, 20) };
  return { ok: true, flow: j as unknown as Flow };
}

/** A step as a short line for the result list. A secret shows its name, never a value. */
export function describeStep(s: Step): string {
  if ('launch' in s) return 'Open the app';
  if ('tap' in s) return typeof s.tap === 'string' ? `Tap "${s.tap}"` : 'id' in s.tap ? `Tap the element ${s.tap.id}` : `Tap at ${s.tap.x}, ${s.tap.y}`;
  if ('type' in s) return typeof s.type === 'string' ? `Type "${s.type}"` : `Type the secret ${s.type.secret}`;
  if ('key' in s) return `Press ${s.key}`;
  if ('swipe' in s) return `Swipe ${s.swipe}`;
  if ('wait' in s) return `Wait ${s.wait} ms`;
  if ('see' in s) return `See "${s.see}"`;
  if ('notSee' in s) return `Do not see "${s.notSee}"`;
  return `Save a screenshot "${s.screenshot}"`;
}

/** Whether a step reads the screen (and so needs the phone's screen dump). */
export const usesDump = (s: Step) => 'see' in s || 'notSee' in s || ('tap' in s && typeof s.tap !== 'object') || ('tap' in s && typeof s.tap === 'object' && 'id' in s.tap);
