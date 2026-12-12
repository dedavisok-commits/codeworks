/**
 * The flow file: `flows/<name>.flow.json` in a project. Plain data, never code: Replay reads these steps and runs only
 * the nine kinds below through Playwright's own calls, so a file written by Claude or by hand cannot execute anything.
 * Names agreed with the API client: flows live in `flows/` as `<name>.flow.json`; saved requests live in `requests/` as
 * `<name>.request.json`; each folder may hold its own `.secrets.env` (KEY=VALUE lines, kept out of git by the person) that a step
 * names with `secret`, never the value.
 */

export const FLOW_DIR = 'flows';
export const FLOW_EXT = '.flow.json';
export const SECRETS_FILE = '.secrets.env';
export const MAX_STEPS = 200;
export const MAX_FLOW_BYTES = 256 * 1024;
export const FLOW_NAME = /^[a-z0-9][a-z0-9-]{0,48}$/;
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,40}$/;
export const KEYS = ['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Space'] as const;
export type FlowKey = (typeof KEYS)[number];

/** Ways to find one element, tried in this order at Replay (the first that matches). `desc` is only for people. */
export interface Target {
  testId?: string;
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  text?: string;
  css?: string;
  desc?: string;
}
export type Step =
  | { do: 'go'; path: string }
  | { do: 'click'; target: Target }
  | { do: 'fill'; target: Target; value: string }
  | { do: 'fill'; target: Target; secret: string }
  | { do: 'press'; key: FlowKey }
  | { do: 'expectText'; text: string }
  | { do: 'expectVisible'; target: Target }
  | { do: 'expectAddress'; path: string };
export interface Flow { version: 1; name: string; description: string; recordedAt: string; steps: Step[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(m); };
const text = (v: unknown, max: number, what: string, req = false): string => {
  if (v === undefined || v === null || v === '') { if (req) fail(`${what} is missing`); return ''; }
  if (typeof v !== 'string') return fail(`${what} must be text`);
  if (v.length > max) return fail(`${what} is longer than ${max} characters`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) return fail(`${what} has control characters`);
  return v;
};

/** A page path for go and expectAddress: one leading slash, no host, no fragment. */
export function checkPath(v: unknown, what = 'path'): string {
  const p = text(v, 500, what, true);
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('#') || p.includes('\\')) fail(`${what} must start with a single / and be a plain page address (no # part)`);
  return p;
}

function target(v: unknown, what: string): Target {
  if (!isObj(v)) return fail(`${what} needs a target`);
  const t: Target = {};
  for (const [k, max] of [['testId', 100], ['role', 40], ['name', 200], ['label', 200], ['placeholder', 200], ['text', 200], ['css', 300], ['desc', 200]] as const) {
    const s = text(v[k], max, `${what} ${k}`);
    if (s) t[k] = s;
  }
  if (!(t.testId || t.role || t.label || t.placeholder || t.text || t.css)) fail(`${what} has no way to find the element`);
  if (t.role && !/^[a-z]{3,30}$/.test(t.role)) fail(`${what} role is not a role name`);
  return t;
}

export function parseStep(raw: unknown, i: number): Step {
  const at = `step ${i + 1}`;
  if (!isObj(raw)) return fail(`${at} is not an object`);
  switch (raw.do) {
    case 'go': return { do: 'go', path: checkPath(raw.path, `${at} path`) };
    case 'click': return { do: 'click', target: target(raw.target, at) };
    case 'fill': {
      const t = target(raw.target, at);
      if (raw.secret !== undefined) {
        const s = text(raw.secret, 41, `${at} secret`, true);
        if (!SECRET_NAME.test(s)) fail(`${at} secret must be a name in capitals such as PASSWORD`);
        if (raw.value !== undefined) fail(`${at} has both a value and a secret`);
        return { do: 'fill', target: t, secret: s };
      }
      return { do: 'fill', target: t, value: text(raw.value, 2000, `${at} value`) };
    }
    case 'press': {
      const k = raw.key;
      if (!(KEYS as readonly unknown[]).includes(k)) return fail(`${at} key must be one of ${KEYS.join(', ')}`);
      return { do: 'press', key: k as FlowKey };
    }
    case 'expectText': return { do: 'expectText', text: text(raw.text, 300, `${at} text`, true) };
    case 'expectVisible': return { do: 'expectVisible', target: target(raw.target, at) };
    case 'expectAddress': return { do: 'expectAddress', path: checkPath(raw.path, `${at} path`) };
    default: return fail(`${at} has an unknown kind "${String(raw.do).slice(0, 30)}"`);
  }
}

/** The file's content (text or parsed) as a flow. Throws an Error with a plain message. */
export function parseFlow(input: unknown, expectName?: string): Flow {
  let v = input;
  if (typeof input === 'string') {
    if (input.length > MAX_FLOW_BYTES) fail('The flow file is too large');
    try { v = JSON.parse(input); } catch { fail('The flow file is not valid JSON'); }
  }
  if (!isObj(v)) return fail('The flow file must be an object');
  if (v.version !== 1) fail('The flow file must say "version": 1');
  const name = text(v.name, 49, 'name', true);
  if (!FLOW_NAME.test(name)) fail('name must be lower-case letters, digits and hyphens (at most 49 characters)');
  if (expectName !== undefined && name !== expectName) fail(`name "${name}" does not match the file name "${expectName}"`);
  if (!Array.isArray(v.steps) || !v.steps.length) fail('A flow needs at least one step');
  if ((v.steps as unknown[]).length > MAX_STEPS) fail(`A flow holds at most ${MAX_STEPS} steps`);
  return {
    version: 1, name, description: text(v.description, 500, 'description'),
    recordedAt: typeof v.recordedAt === 'string' && v.recordedAt.length <= 40 ? v.recordedAt : '',
    steps: (v.steps as unknown[]).map(parseStep),
  };
}

export function serializeFlow(f: Flow): string { return `${JSON.stringify(f, null, 2)}\n`; }

export const isCheck = (s: Step) => s.do === 'expectText' || s.do === 'expectVisible' || s.do === 'expectAddress';
/** A flow with no check passes by doing nothing wrong: Replay and Save say so. */
export const checksOf = (f: Flow): Step[] => f.steps.filter(isCheck);

/** One line saying what a step does, for lists and failure messages. */
export function describeTarget(t: Target): string {
  if (t.desc) return t.desc;
  if (t.role && t.name) return `${t.role} "${t.name}"`;
  return t.label ? `field "${t.label}"` : t.placeholder ? `field "${t.placeholder}"` : t.text ? `"${t.text}"` : t.testId ? `[${t.testId}]` : t.css ?? 'an element';
}
export function describeStep(s: Step): string {
  switch (s.do) {
    case 'go': return `Open ${s.path}`;
    case 'click': return `Click ${describeTarget(s.target)}`;
    case 'fill': return 'secret' in s ? `Type ${s.secret} (a secret) into ${describeTarget(s.target)}` : `Type "${s.value.slice(0, 60)}" into ${describeTarget(s.target)}`;
    case 'press': return `Press ${s.key}`;
    case 'expectText': return `Check the text "${s.text.slice(0, 80)}" is on the page`;
    case 'expectVisible': return `Check ${describeTarget(s.target)} is showing`;
    case 'expectAddress': return `Check the address is ${s.path}`;
  }
}
