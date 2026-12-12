/**
 * Is it Anthropic, or me? The two pure halves: what kind of failure a typed error name is, and what Anthropic's
 * public status page (Atlassian Statuspage, https://status.claude.com/api/v2/summary.json) says. Nothing here sends anything
 * about the person's work: the only request is a plain read of that one public address (see fetchStatus).
 */

/** The address read, once a failure has been seen. A changed address gives 'unknown' (Help names it so it is easy to correct). */
export const STATUS_URL = 'https://status.claude.com/api/v2/summary.json';

/** What a failure points at: the service ('service': worth asking the page), the account ('account': plan, billing or sign-in), or neither. */
export type FailureKind = 'service' | 'account' | 'none';

// Claude Code's typed error names (hooks docs, StopFailure). The service ones (overloaded, server_error, unknown) are the default below.
const ACCOUNT = new Set(['rate_limit', 'billing_error', 'authentication_failed', 'oauth_org_not_allowed', 'account_on_hold']);
const NEITHER = new Set(['invalid_request', 'model_not_found', 'max_output_tokens', 'cloud_credential_error']);

/**
 * What a failure points at, by the typed name (absent when the session's error isn't one: a failed tool, or a session on
 * another box, whose "error" is a message). A name nobody listed is checked like `unknown`; a retry line (type absent) is
 * about the service when it says overloaded, timed out or a connection error, which retryLine already requires.
 */
export function failureKind(type: string | undefined): FailureKind {
  if (type && ACCOUNT.has(type)) return 'account';
  if (type && NEITHER.has(type)) return 'none';
  return 'service'; // overloaded, server_error, unknown, an unlisted name, or no name at all
}

export type StatusState = 'ok' | 'problem' | 'unknown';
export interface StatusAnswer {
  state: StatusState;
  /** problem: the incident's own name (or the component's state), cut to 140 characters. */
  title: string;
  /** problem: when the incident began (ms), or null when the page gave no time. */
  since: number | null;
  /** When this was read. */
  checkedAt: number;
}

const unknown = (checkedAt: number): StatusAnswer => ({ state: 'unknown', title: '', since: null, checkedAt });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** The two components this is about: Claude Code and the Claude API (not claude.ai, the Console or the rest). */
const CODE = /\bclaude code\b/i;
const API = /\bclaude api\b|\bapi\.anthropic\.com\b/i;
const RELEVANT = { test: (name: string) => CODE.test(name) || API.test(name) };

/**
 * The page's summary as one of three states. Reads only the fields named here and treats anything else as 'unknown': a
 * changed shape must never read as "no problem". The incident's own title is shown (a minor incident about another
 * product can list Claude Code among its components, so wording says "reports" and "since", never "caused by").
 */
export function parseSummary(body: unknown, now = Date.now()): StatusAnswer {
  if (!isObj(body) || !Array.isArray(body.components) || !Array.isArray(body.incidents)) return unknown(now);
  const relevantIds = new Set<string>();
  let worst: { name: string; status: string } | null = null;
  let sawCode = false, sawApi = false;
  for (const c of body.components) {
    if (!isObj(c) || typeof c.name !== 'string' || typeof c.status !== 'string') return unknown(now);
    if (!RELEVANT.test(c.name)) continue;
    sawCode ||= CODE.test(c.name); sawApi ||= API.test(c.name);
    if (typeof c.id === 'string') relevantIds.add(c.id);
    if (c.status !== 'operational' && !worst) worst = { name: text(c.name, 80), status: text(c.status, 40).replace(/_/g, ' ') };
  }
  // A renamed or removed component would read as "nothing wrong": both must be there, or the shape is not the one expected.
  if (!sawCode || !sawApi) return unknown(now);
  for (const i of body.incidents) {
    if (!isObj(i) || typeof i.name !== 'string') return unknown(now);
    const status = typeof i.status === 'string' ? i.status : '';
    if (status === 'resolved' || status === 'postmortem') continue;
    const comps = Array.isArray(i.components) ? i.components.filter(isObj) : [];
    const touches = comps.some((c) => (typeof c.name === 'string' && RELEVANT.test(c.name)) || (typeof c.id === 'string' && relevantIds.has(c.id)));
    if (!touches) continue;
    const at = Date.parse(text(i.started_at, 40) || text(i.created_at, 40));
    return { state: 'problem', title: text(i.name, 140), since: Number.isFinite(at) ? at : null, checkedAt: now };
  }
  if (worst) return { state: 'problem', title: `${worst.name}: ${worst.status}`.slice(0, 140), since: null, checkedAt: now };
  return { state: 'ok', title: '', since: null, checkedAt: now };
}

export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  /** The body as a stream (read counting bytes); a fake without one gives `arrayBuffer`. */
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<unknown> } } | null;
  arrayBuffer?(): Promise<ArrayBuffer>;
}
export type FetchFn = (url: string, init: { signal: AbortSignal; headers: Record<string, string>; redirect: 'error' }) => Promise<FetchResponse>;
export const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 5000;

/** The real fetch, except under vitest, where it throws: a test never reaches Anthropic's page. */
const realFetch: FetchFn = (url, init) => {
  if (process.env.VITEST) return Promise.reject(new Error('Tests never read the real status page: pass a fake fetch'));
  return fetch(url, init) as unknown as Promise<FetchResponse>;
};

/** The body as text, counting BYTES as they arrive: a longer one is cancelled at the cap (never read whole). */
export async function readCapped(res: FetchResponse, max = MAX_BYTES): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new Error('too big');
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value?.length ?? 0;
      if (size > max) { void reader.cancel().catch(() => undefined); throw new Error('too big'); }
      if (value) chunks.push(value);
    }
  } else if (res.arrayBuffer) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > max) throw new Error('too big');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * One plain read of the status page: GET, no cookies, nothing of ours that names the box or a project (an Accept header; the
 * fetch library adds its own default ones, such as its user agent), a 5 s limit, no redirect followed, at most 1 MB read.
 * Never rejects: any failure is 'unknown'.
 */
export async function fetchStatus(fetchFn: FetchFn = realFetch, now = Date.now()): Promise<StatusAnswer> {
  try {
    const res = await fetchFn(STATUS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' }, redirect: 'error' });
    if (!res.ok) return unknown(now);
    return parseSummary(JSON.parse(await readCapped(res)), now);
  } catch { return unknown(now); }
}
