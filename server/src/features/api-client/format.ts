/**
 * The request file: `requests/<name>.request.json` in a project. Plain data, never code: one HTTP request that the person
 * runs by pressing Run. Names agreed with Flows: requests live in `requests/` as `<name>.request.json`, and the folder may
 * hold its own `.secrets.env` (KEY=VALUE lines, kept out of git) whose values fill `{{NAME}}` in the address, header values and body.
 * The file holds only names, never a token.
 */

export const REQ_DIR = 'requests';
export const REQ_EXT = '.request.json';
export const SECRETS_FILE = '.secrets.env';
export const MAX_REQ_BYTES = 128 * 1024;
export const MAX_BODY = 64 * 1024;
export const MAX_HEADERS = 30;
export const REQ_NAME = /^[a-z0-9][a-z0-9-]{0,48}$/;
export const VAR_NAME = /^[A-Z][A-Z0-9_]{0,40}$/;
export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
export type Method = (typeof METHODS)[number];
/** Methods that only read: no confirmation is asked for these. */
export const SAFE_METHODS = new Set<string>(['GET', 'HEAD', 'OPTIONS']);
const WITH_BODY = new Set<string>(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Headers the person can't set: the connection and message framing are the runner's own. */
const FORBIDDEN = /^(host|content-length|connection|transfer-encoding|upgrade|te|trailer|keep-alive|expect|proxy-[a-z-]+|sec-[a-z-]+)$/i;

export interface Header { name: string; value: string }
export interface RequestFile {
  version: 1;
  name: string;
  description: string;
  method: Method;
  url: string;
  headers: Header[];
  body?: { type: 'json' | 'text'; text: string };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(m); };
const text = (v: unknown, max: number, what: string, req = false, lines = false): string => {
  if (v === undefined || v === null || v === '') { if (req) fail(`${what} is missing`); return ''; }
  if (typeof v !== 'string') return fail(`${what} must be text`);
  if (v.length > max) return fail(`${what} is longer than ${max} characters`);
  if ((lines ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(v)) return fail(`${what} has control characters`);
  return v;
};

/** The {{NAME}} variables a text uses, in order, without repeats. */
export function varsIn(s: string): string[] {
  const out: string[] = [];
  for (const m of s.slice(0, MAX_BODY + 4000).matchAll(/\{\{([A-Z][A-Z0-9_]{0,40})\}\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}
export const varsOf = (r: RequestFile): string[] => [...new Set([...varsIn(r.url), ...r.headers.flatMap((h) => varsIn(h.value)), ...varsIn(r.body?.text ?? '')])];

/** Fills {{NAME}} from `values`; a name with no value is an error that names it (never the value of another). */
export function fill(s: string, values: Record<string, string>): string {
  return s.replace(/\{\{([A-Z][A-Z0-9_]{0,40})\}\}/g, (_, n: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, n)) throw new Error(`No value for {{${n}}}: add a line ${n}=... to requests/.secrets.env.`);
    return values[n];
  });
}

export function parseRequest(input: unknown, expectName?: string): RequestFile {
  let v = input;
  if (typeof input === 'string') {
    if (input.length > MAX_REQ_BYTES) fail('The request file is too large');
    try { v = JSON.parse(input); } catch { fail('The request file is not valid JSON'); }
  }
  if (!isObj(v)) return fail('The request file must be an object');
  if (v.version !== 1) fail('The request file must say "version": 1');
  const name = text(v.name, 49, 'name', true);
  if (!REQ_NAME.test(name)) fail('name must be lower-case letters, digits and hyphens (at most 49 characters)');
  if (expectName !== undefined && name !== expectName) fail(`name "${name}" does not match the file name "${expectName}"`);
  const method = String(v.method ?? '').toUpperCase();
  if (!(METHODS as readonly string[]).includes(method)) fail(`method must be one of ${METHODS.join(', ')}`);
  const url = text(v.url, 2000, 'url', true);
  if (!/^(https?:\/\/|\{\{)/i.test(url)) fail('url must start with http:// or https:// (or a {{NAME}} that holds one)');
  const headersIn = v.headers === undefined ? [] : v.headers;
  if (!Array.isArray(headersIn)) return fail('headers must be a list of { name, value }');
  if (headersIn.length > MAX_HEADERS) fail(`at most ${MAX_HEADERS} headers`);
  const headers: Header[] = headersIn.map((h, i) => {
    if (!isObj(h)) return fail(`header ${i + 1} must be { name, value }`);
    const hn = text(h.name, 64, `header ${i + 1} name`, true);
    if (!/^[A-Za-z0-9-]+$/.test(hn)) fail(`header ${i + 1} name has characters a header name can't have`);
    if (FORBIDDEN.test(hn)) fail(`header ${hn} is set by the runner and can't be given`);
    return { name: hn, value: text(h.value, 2000, `header ${hn}`) };
  });
  let body: RequestFile['body'];
  if (v.body !== undefined && v.body !== null) {
    if (!isObj(v.body)) return fail('body must be { type, text }');
    if (!WITH_BODY.has(method)) fail(`a ${method} request can't have a body`);
    const type = v.body.type === 'text' ? 'text' : v.body.type === 'json' ? 'json' : fail('body type must be json or text');
    const t = text(v.body.text, MAX_BODY, 'body', false, true);
    if (type === 'json' && t && !varsIn(t).length) { try { JSON.parse(t); } catch { fail('The JSON body is not valid JSON'); } }
    body = { type, text: t };
  }
  return { version: 1, name, description: text(v.description, 500, 'description'), method: method as Method, url, headers, ...(body ? { body } : {}) };
}

export function serializeRequest(r: RequestFile): string { return `${JSON.stringify(r, null, 2)}\n`; }
