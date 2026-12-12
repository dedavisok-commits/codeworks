import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import https from 'node:https';
import { maskSecrets } from '../../services/browser.js';
import { withoutSecrets } from '../../services/pageCapture.js';
import { maskSecrets as maskKeyShapes } from '../../services/control/box.js';
import { redact } from '../../services/stepDetail.js';
import { SAFE_METHODS, fill, type RequestFile } from './format.js';
import { checkUrl, guardedLookup, type Policy } from './gate.js';

// (the hide helpers are below)

/**
 * Run one request. The server sends it, with Node's own http client: the address, every redirect hop and the address the name
 * resolves to at connection time all pass gate.ts; time and size are capped; no script, no cookies kept, nothing stored. Only GET and
 * HEAD follow redirects (a POST that is redirected is shown as the 3xx it got). What comes back is data for the person: the known secret
 * values are replaced first, then the secret masker runs over what is shown (whole lines), headers like Authorization and Set-Cookie are
 * shown as bullets, binary bodies as a size.
 */

export class RunError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

export const TIMEOUT_MS = 15_000;
export const MAX_READ = 1_000_000;
export const MAX_SHOWN = 64 * 1024;
const MAX_HOPS = 5;
const HIDDEN = '••••';
const SECRET_HEADERS = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-csrf-token|x-xsrf-token)$/i;

export interface ApiResult {
  method: string;
  url: string;
  status: number;
  statusText: string;
  ms: number;
  requestHeaders: Array<{ name: string; value: string }>;
  responseHeaders: Array<{ name: string; value: string }>;
  body: { kind: 'json' | 'text' | 'binary' | 'empty'; text: string; bytes: number; truncated: boolean };
  redirects: string[];
  notes: string[];
}

export interface RunOptions {
  values: Record<string, string>;
  policy: Policy;
  /**
   * The fingerprint of the filled-in request the person confirmed (from the 409's extra.fingerprint, kept by the route, never sent to the
   * browser). It counts only while the request still fills in to exactly that: a value changed in .secrets.env since asks again.
   */
  confirm?: string;
  timeoutMs?: number;
  maxRead?: number;
}

interface Raw { status: number; statusText: string; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean }

function once(u: URL, method: string, headers: Record<string, string>, body: string | null, o: { policy: Policy; timeoutMs: number; maxRead: number; own: boolean }): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers, lookup: guardedLookup(o.policy, Number(u.port || (u.protocol === 'https:' ? 443 : 80)), o.own) as never, agent: false, timeout: o.timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let got = 0, truncated = false;
      res.on('data', (c: Buffer) => {
        if (truncated) return;
        got += c.length;
        if (got > o.maxRead) { chunks.push(c.subarray(0, c.length - (got - o.maxRead))); truncated = true; res.destroy(); resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', headers: res.headers, body: Buffer.concat(chunks), truncated }); return; }
        chunks.push(c);
      });
      res.on('end', () => { if (!truncated) resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', headers: res.headers, body: Buffer.concat(chunks), truncated }); });
      res.on('error', (e) => { if (!truncated) reject(e); });
    });
    const killer = setTimeout(() => req.destroy(new Error('timeout')), o.timeoutMs).unref();
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => { clearTimeout(killer); reject(e); });
    req.on('close', () => clearTimeout(killer));
    if (body !== null) req.write(body);
    req.end();
  });
}

/** A per-run-of-CodeWorks key: the fingerprint of a filled-in request says nothing of the values in it. */
const FP_KEY = crypto.randomBytes(32);
/** The fingerprint of exactly what would be sent: the method, the filled-in address, headers and body. */
export function requestFingerprint(method: string, url: string, headers: Array<[string, string]>, body: string | null): string {
  return crypto.createHmac('sha256', FP_KEY).update(JSON.stringify([method, url, headers, body])).digest('hex');
}

const textLike = (ct: string) => /^(text\/|application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml|javascript|x-www-form-urlencoded|graphql))/i.test(ct);

/** What a redirect to another site is sent: the runner's own defaults only, none of the headers the person gave. */
function onlyDefaults(): Record<string, string> {
  return { 'accept-encoding': 'identity', 'user-agent': 'CodeWorks-API-client' };
}

/** The ways a value may show up in text: as it is, percent-encoded, JSON-escaped and as its own base64 (a value echoed in an encoded form). A Basic login encodes "user:value", which is not found this way: such a header is hidden by its name instead. */
function forms(values: string[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (v.length < 4) continue;
    out.add(v);
    try { out.add(encodeURIComponent(v)); out.add(encodeURI(v)); } catch { /* a lone surrogate */ }
    out.add(JSON.stringify(v).slice(1, -1));
    out.add(Buffer.from(v).toString('base64').replace(/=+$/, ''));
    out.add(Buffer.from(v).toString('base64url'));
    // As an HTML page writes it (&amp; &lt; &gt; &quot; and &#39; or &#x27).
    const html = v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    out.add(html.replace(/'/g, '&#39;'));
    out.add(html.replace(/'/g, '&#x27;'));
    out.add(encodeURIComponent(v).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()));
  }
  return [...out].filter((x) => x.length >= 4);
}

/** Hides every known secret value (4+ characters, in the forms above) in `s`; an empty list changes nothing. */
const hide = (s: string, values: string[]): string => maskSecrets(s, forms(values));

/** The deepest indent layOut gives (deeper values line up with this level). */
export const MAX_INDENT = 16;
const INDENTS = Array.from({ length: MAX_INDENT + 1 }, (_, d) => '\n' + '  '.repeat(d));

/**
 * JSON cut off at the read limit (so it won't parse) laid out one value per line, so a minified answer isn't one line that
 * the long-line rule hides whole. Lines break only after `{` `[` `,` and before `}` `]` outside quoted strings, and a
 * space goes after a name's colon (`"name":` + value); every other character, spaces included, is copied as it is (only the
 * spaces right after a new line break are dropped). The indent stops growing at MAX_INDENT levels, so a deeply nested answer
 * (a megabyte of `[`) grows the text by a bounded amount per character, never by its depth.
 */
export function layOut(text: string, maxOut = Infinity): string {
  const out: string[] = [];
  let depth = 0, inStr = '', esc = false, from = 0, fresh = false, len = 0;
  const nl = () => INDENTS[Math.min(depth, MAX_INDENT)];
  const put = (...parts: string[]) => { for (const p of parts) { out.push(p); len += p.length; } };
  for (let i = 0; i < text.length; i++) {
    if (len > maxOut) return out.join(''); // enough to show: the rest is not laid out (the caller keeps whole lines only)
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = '';
      continue;
    }
    if (fresh && (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n')) { from = i + 1; continue; }
    fresh = false;
    // Single quotes count too (never outside a string in real JSON): a Python- or PHP-style 'value, with commas' stays whole.
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === ':' && text[i - 1] === '"' && i + 1 < text.length && !/\s/.test(text[i + 1])) { put(text.slice(from, i + 1), ' '); from = i + 1; continue; }
    if (!'{}[],'.includes(ch)) continue;
    put(text.slice(from, i));
    from = i + 1;
    if (ch === '{' || ch === '[') { depth++; put(ch, nl()); fresh = true; }
    else if (ch === '}' || ch === ']') { depth = Math.max(0, depth - 1); put(nl(), ch); }
    else { put(ch, nl()); fresh = true; }
  }
  out.push(text.slice(from));
  return out.join('');
}

/** How much of a cut-off answer is laid out: what can be shown, plus room to end on a whole line. */
const LAYOUT_IN = MAX_SHOWN + 4096;
/** A line longer than this is hidden whole by redact() (lib stepDetail's MAX_LINE), so it is not masked here. */
const MASK_LINE_MAX = 1000;

const SHORT_ESCAPES: Record<number, string> = { 0x22: '\\"', 0x5c: '\\\\', 0x08: '\\b', 0x0c: '\\f', 0x0a: '\\n', 0x0d: '\\r', 0x09: '\\t' };

/**
 * JSON string escapes written the one way JSON.stringify writes them (the way the parse path shows a value, and the form
 * `forms()` looks for): `\/` (PHP, some Java) as `/`; `\uXXXX` (Python for non-ASCII, Go for < > &, any case of hex) as the
 * character, except a quote, a backslash or a control character, which take JSON.stringify's own escape (`\"`, `\\`, `\n`,
 * `\u001f`). One pass over the tokens, so `\\u0041` (a backslash, then text) is never read as an escape.
 */
export function unescapeJson(text: string): string {
  return text.replace(/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (m) => {
    if (m === '\\/') return '/';
    if (m.length === 2) return m;
    const c = parseInt(m.slice(2), 16);
    if (SHORT_ESCAPES[c]) return SHORT_ESCAPES[c];
    return c < 0x20 ? `\\u${m.slice(2).toLowerCase()}` : String.fromCharCode(c);
  });
}

/** True when some line of `text` is longer than `max` (a linear scan; a regex would retry from every position). */
function hasLongLine(text: string, max: number): boolean {
  for (let from = 0; from < text.length;) {
    const nl = text.indexOf('\n', from);
    const end = nl < 0 ? text.length : nl;
    if (end - from > max) return true;
    from = end + 1;
  }
  return false;
}

/**
 * A JSON-looking answer cut off at the read limit, laid out for showing, in bounded time: escapes decoded and the known values
 * hidden over the whole answer first (linear passes), then only the start that can be shown is laid out, and only its lines
 * over the long-line limit (short lines stay whole, so every whole-line check still sees them as they came), cut back to
 * whole lines (never inside a line, so never inside a value), at most MAX_SHOWN, and the key shapes are masked line by line,
 * so each pattern sees one bounded line. What is past the shown part is never laid out or masked: it is not shown.
 */
export function layOutCutOff(text: string, values: string[]): string {
  const hidden = hide(unescapeJson(text), values);
  // The answer itself was cut off at the read limit, so it may end in part of a known value that hide() could not find: the
  // last `longest` characters go before anything is laid out (layOut may break that part over several lines).
  const whole = hidden.slice(0, Math.max(0, hidden.length - longestForm(values) - 8)); // +8: a half-written \\uXXXX escape
  const part = whole.slice(0, LAYOUT_IN);
  let laid = part.split('\n').map((l) => (l.length > MASK_LINE_MAX ? layOut(l, LAYOUT_IN) : l)).join('\n');
  // The last line is always a part line (the answer, or this layout, was cut): it goes. With no line break at all, one line
  // too long to show stays (redact hides it whole) and a short one is not shown.
  const end = laid.lastIndexOf('\n', MAX_SHOWN);
  laid = end > 0 ? laid.slice(0, end) : laid.length > MASK_LINE_MAX ? laid.slice(0, MAX_SHOWN) : '';
  return laid.split('\n').map((l) => (l.length > MASK_LINE_MAX ? l : maskKeyShapes(l))).join('\n');
}

/** The longest text hide() looks for: every form maskSecrets looks for is at most the JSON-escaped length of one of ours. */
const longestForm = (values: string[]): number => forms(values).reduce((m, f) => Math.max(m, JSON.stringify(f).length), 0);

/**
 * What of `text` is shown, with every known value hidden: at most MAX_SHOWN, in whole lines when anything is cut (a part line
 * could show half of something only the whole-line checks catch). Values are hidden before the cut, over only as much of the
 * text as can be shown plus room for the longest form, so a value that straddles the cut can't be left half showing and a
 * large text is never scanned whole. `endCut`: the text's own last line is cut off, so it goes too.
 */
function hideShown(text: string, values: string[], endCut: boolean): string {
  const longest = longestForm(values);
  const room = MAX_SHOWN + 2 * longest + 16;
  // A known value written with JSON escapes in any answer (text/plain, or JSON that starts late): when the text with its escapes
  // written out shows a value, that version is shown, with the value hidden.
  const hideAll = (t: string): string => { const h = hide(t, values); const u = unescapeJson(h); const hu = hide(u, values); return hu !== u ? hu : h; };
  let shown: string;
  let partial = endCut;
  if (text.length > room) {
    // Hidden over the part only: a character more than `longest` (and a half-written escape) from its end can't be in a value
    // that crosses the end, so the last `longest + 8` characters go.
    const h = hideAll(text.slice(0, room));
    shown = h.slice(0, Math.max(0, h.length - longest - 8));
    partial = true;
  } else shown = hideAll(text);
  if (shown.length > MAX_SHOWN) partial = true;
  if (!partial) return shown;
  const end = shown.lastIndexOf('\n', MAX_SHOWN);
  if (end > 0) return shown.slice(0, end);
  // No whole line to keep: one line too long to show is hidden whole by redact; a short part line is not shown.
  return shown.length > MASK_LINE_MAX ? shown.slice(0, MAX_SHOWN) : '';
}

/** The deepest nesting of a JSON text (brackets outside strings), counted in one pass. */
function jsonDepth(text: string): number {
  let depth = 0, most = 0, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') { if (++depth > most) most = depth; }
    else if (ch === '}' || ch === ']') depth--;
  }
  return most;
}

/** Sends the request; whatever goes wrong is said in words with every known secret value (in any form) hidden. */
export async function sendRequest(r: RequestFile, o: RunOptions): Promise<ApiResult> {
  try { return await runRequest(r, o); } catch (e) {
    if (e instanceof RunError) throw new RunError(e.status, hide(e.message, Object.values(o.values)).slice(0, 600), e.extra);
    throw e;
  }
}

async function runRequest(r: RequestFile, o: RunOptions): Promise<ApiResult> {
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS, maxRead = o.maxRead ?? MAX_READ;
  const secretValues = Object.values(o.values);
  let url: string, headers: Array<[string, string]>, body: string | null;
  try {
    url = fill(r.url, o.values);
    headers = r.headers.map((h) => [h.name, fill(h.value, o.values)] as [string, string]);
    body = r.body ? fill(r.body.text, o.values) : null;
  } catch (e) { throw new RunError(400, (e as Error).message); }
  if (headers.some(([, v]) => /[\u0000-\u001f\u007f]/.test(v)) || /[\u0000- \u007f]/.test(url)) throw new RunError(400, 'A value has a space or control character the request can\'t carry.');
  let u: URL;
  try { u = new URL(url); } catch { throw new RunError(400, 'The address is not a web address once the values are filled in.'); }
  const first = await checkUrl(u, o.policy);
  if (first.error) throw new RunError(403, first.error);
  // A call that changes something asks every time, this machine's dev servers included, naming where it really goes (the addresses the
  // name resolved to, and the port); the confirmation is tied to exactly this filled-in request.
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const fingerprint = requestFingerprint(r.method, url, headers, body);
  if (!SAFE_METHODS.has(r.method) && o.confirm !== fingerprint) {
    const where = (first.addrs ?? []).slice(0, 4).map((a) => `${net.isIPv6(a) ? `[${a}]` : a}:${port}`).join(', ');
    throw new RunError(409, `${r.method} ${hide(withoutSecrets(u.origin + u.pathname), secretValues)}${where ? ` (it goes to ${hide(where, secretValues)})` : ''} would change something${first.own ? ' on this machine' : ''}. Confirm once if you mean it.`, { needsConfirm: true, fingerprint });
  }
  const send: Record<string, string> = {};
  for (const [n, v] of headers) send[n.toLowerCase()] = v;
  send['accept-encoding'] = 'identity';
  send['user-agent'] ??= 'CodeWorks-API-client';
  if (body !== null) {
    send['content-type'] ??= r.body?.type === 'json' ? 'application/json' : 'text/plain; charset=utf-8';
    send['content-length'] = String(Buffer.byteLength(body));
  }
  const notes: string[] = [];
  const redirects: string[] = [];
  const t0 = Date.now();
  let cur = u;
  let raw: Raw;
  let hopHeaders = send;
  let curOwn = first.own;
  for (let hop = 0; ; hop++) {
    try { raw = await once(cur, r.method, hopHeaders, hop === 0 ? body : null, { policy: o.policy, timeoutMs, maxRead, own: curOwn }); } catch (e) {
      const m = (e as Error).message;
      if (/timeout/i.test(m)) throw new RunError(504, `${cur.host} did not answer within ${Math.round(timeoutMs / 1000)} s.`);
      if (/never sent to/.test(m)) throw new RunError(403, `${cur.host}: ${m}`);
      if (/ECONNREFUSED/.test(m)) throw new RunError(502, `${cur.host} refused the connection (is the server running?).`);
      if (/ENOTFOUND|EAI_AGAIN/.test(m)) throw new RunError(502, `Couldn't find ${cur.hostname}.`);
      if (/CERT|SSL|TLS|self.signed|certificate/i.test(m)) throw new RunError(502, `${cur.host}'s HTTPS certificate was not accepted.`);
      throw new RunError(502, `The request failed: ${hide(m, secretValues).slice(0, 160)}`);
    }
    const loc = raw.headers.location;
    if (raw.status >= 300 && raw.status < 400 && typeof loc === 'string') {
      if (!(r.method === 'GET' || r.method === 'HEAD')) { notes.push(`The server answered ${raw.status} (a redirect); a ${r.method} request is not followed, so this is the answer.`); break; }
      if (hop >= MAX_HOPS) { notes.push(`More than ${MAX_HOPS} redirects: stopped at the last answer.`); break; }
      let next: URL;
      try { next = new URL(loc, cur); } catch { notes.push('The redirect address could not be read.'); break; }
      const chk = await checkUrl(next, o.policy);
      if (chk.error) throw new RunError(403, `A redirect pointed at ${hide(withoutSecrets(next.origin + next.pathname), secretValues)}, which is refused: ${chk.error}`);
      redirects.push(hide(withoutSecrets(next.origin + next.pathname), secretValues));
      if (next.origin !== cur.origin) {
        // Another site gets none of the headers the person gave (a custom key header is as secret as Authorization).
        hopHeaders = onlyDefaults();
        notes.push('A redirect went to another site; none of the headers you gave were sent there.');
      }
      cur = next;
      curOwn = chk.own;
      continue;
    }
    break;
  }
  const ms = Date.now() - t0;
  const ct = String(raw.headers['content-type'] ?? '');
  const bytes = raw.body.length;
  if (raw.truncated) notes.push(`The answer is longer than ${Math.round(maxRead / 1000)} KB; only the first part was read.`);
  let bodyOut: ApiResult['body'];
  if (!bytes) bodyOut = { kind: 'empty', text: '', bytes: 0, truncated: false };
  else if (!textLike(ct) && raw.body.subarray(0, 4096).includes(0)) bodyOut = { kind: 'binary', text: '', bytes, truncated: false };
  else if (/^(image|audio|video|font)\//i.test(ct) || /^application\/(octet-stream|zip|pdf|gzip|x-tar)/i.test(ct)) bodyOut = { kind: 'binary', text: '', bytes, truncated: false };
  else {
    // JSON is read whole (up to the read limit), so an answer over 256 KB still parses; one cut off is laid out below.
    const jsonish = /json/i.test(ct) || /^\s*[{[]/.test(raw.body.subarray(0, 20).toString('utf8'));
    let text = raw.body.subarray(0, jsonish ? raw.body.length : 256 * 1024).toString('utf8');
    let kind: 'json' | 'text' = 'text';
    let wholeLines = false; // already cut back to whole lines (layOutCutOff)
    if (jsonish) {
      // Deeply nested JSON is laid out with the capped indent (JSON.stringify's grows with the square of the depth), only as far as
      // it can be shown.
      try { const v: unknown = JSON.parse(text); text = jsonDepth(text) > MAX_INDENT ? layOut(JSON.stringify(v), LAYOUT_IN) : JSON.stringify(v, null, 2); kind = 'json'; } catch {
        // Only an answer cut off at the read limit, with known values hidden first (laying out moves line breaks, so a value it
        // split could no longer be found), and only the part that can be shown (see layOutCutOff). Anything else is shown as it came.
        if (raw.truncated && /^\s*[{[]/.test(text) && hasLongLine(text, MASK_LINE_MAX)) { text = layOutCutOff(text, secretValues); wholeLines = true; }
        // Otherwise shown as it came, with its escapes written the one way the hiding looks for (as the parse path shows them).
        else text = unescapeJson(text);
      }
    }
    const cut = text.length > MAX_SHOWN || bytes > 256 * 1024;
    // The answer's own end is cut off (the read limit, or the 256 KB of text read): its last line is part of a line.
    const endCut = !wholeLines && (raw.truncated || (!jsonish && bytes > 256 * 1024));
    text = redact(hideShown(text, secretValues, endCut));
    bodyOut = { kind, text, bytes, truncated: cut };
    if (cut) notes.push(`Only the first ${Math.round(MAX_SHOWN / 1024)} KB of the answer is shown.`);
  }
  const shownReq = headers.map(([n, v]) => ({ name: n, value: SECRET_HEADERS.test(n) ? HIDDEN : redact(hide(v, secretValues)).slice(0, 300) }));
  const shownRes: Array<{ name: string; value: string }> = [];
  for (const [n, v] of Object.entries(raw.headers).slice(0, 60)) {
    const val = Array.isArray(v) ? v.join(', ') : String(v ?? '');
    // The whole value is hidden before it is cut (Node keeps headers to 16 KB), so a value that straddles the cut can't show in part.
    shownRes.push({ name: redact(hide(n, secretValues)).slice(0, 80), value: SECRET_HEADERS.test(n) ? HIDDEN : redact(hide(val, secretValues).slice(0, 600)).slice(0, 300) });
  }
  if (r.method !== 'GET' && !SAFE_METHODS.has(r.method)) notes.push('This request was sent as a real call.');
  return {
    method: r.method, url: hide(withoutSecrets(u.href), secretValues).slice(0, 500), status: raw.status, statusText: redact(hide(raw.statusText, secretValues)).slice(0, 80), ms,
    requestHeaders: shownReq, responseHeaders: shownRes, body: bodyOut, redirects: redirects.slice(0, MAX_HOPS), notes: notes.slice(0, 10),
  };
}
