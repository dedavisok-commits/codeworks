import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Cloudflare Access's signed pass. On a clean server every visit comes in
 * through a Cloudflare Tunnel, so it arrives from 127.0.0.1 like a program on the server itself: the address says nothing
 * about who it is. What does say it is the pass Cloudflare Access adds once the visitor has signed in with Google: the
 * `Cf-Access-Jwt-Assertion` header, a token Cloudflare signs (RS256) with its team's keys. CodeWorks checks that pass on
 * every request (app.ts, ws.ts, services/previewProxy.ts) and refuses anything without a good one. The CodeWorks
 * password is still asked after that.
 *
 * Only the header is read, never the CF_Authorization cookie: Cloudflare always sends the header to the server, and one
 * place to read the pass from is one less to get wrong.
 *
 * The settings come from DATA_DIR/access.json, written by the install script:
 *   {"teamDomain":"<team>.cloudflareaccess.com","email":"client@example.com",
 *    "app":{"hostname":"name.example.com","aud":"<AUD tag>"},"preview":{"hostname":"name-preview.example.com","aud":"<AUD tag>"}}
 * A missing or bad file refuses every visit (fails closed).
 */

export interface AccessSite { hostname: string; aud: string }
export interface AccessConfig { teamDomain: string; email: string; app: AccessSite; preview: AccessSite }
export type AccessWhich = 'app' | 'preview';

export const ACCESS_HEADER = 'cf-access-jwt-assertion';
/** How far a server's clock may be off Cloudflare's for exp and nbf. */
export const CLOCK_SKEW_S = 60;
/** Keys are fetched again after an hour, and at most once a minute when a pass names a key not seen yet. */
export const KEYS_TTL_MS = 60 * 60 * 1000;
/** The longest keys are kept without being renewed (Cloudflare unreachable): after that every pass is refused. */
export const KEYS_MAX_AGE_MS = 24 * 3600_000;

/**
 * A JWKS file read instead of Cloudflare's keys, for test copies of the server that sign their own passes: honoured only
 * when both CODEWORKS_ACCESS_CERTS_FILE and CODEWORKS_ACCESS_TEST_KEYS=1 are set and the copy has its own data folder
 * (CODEWORKS_DATA_DIR), never on a client server as installed. It replaces where the keys come from, never the check.
 */
export function testCertsFile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!env.CODEWORKS_ACCESS_CERTS_FILE) return undefined;
  if (env.CODEWORKS_ACCESS_TEST_KEYS !== '1' || !env.CODEWORKS_DATA_DIR) return undefined;
  return env.CODEWORKS_ACCESS_CERTS_FILE;
}
export const REFETCH_MIN_MS = 60 * 1000;

const DNS_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const AUD = /^[A-Za-z0-9_-]{16,128}$/;
const EMAIL = /^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,253}$/i;

function site(v: unknown): AccessSite | null {
  if (!v || typeof v !== 'object') return null;
  const { hostname, aud } = v as Record<string, unknown>;
  if (typeof hostname !== 'string' || typeof aud !== 'string') return null;
  const h = hostname.toLowerCase();
  if (!DNS_NAME.test(h) || !AUD.test(aud)) return null;
  return { hostname: h, aud };
}

/** Check access.json's text strictly: anything off gives a reason in plain words, never a half-made config. */
export function parseAccessConfig(text: string): { config: AccessConfig } | { error: string } {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { error: 'access.json is not valid JSON' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: 'access.json must be an object' };
  const o = j as Record<string, unknown>;
  const team = typeof o.teamDomain === 'string' ? o.teamDomain.toLowerCase() : '';
  if (!DNS_NAME.test(team) || !team.endsWith('.cloudflareaccess.com') || team === 'cloudflareaccess.com') return { error: 'teamDomain must be <team>.cloudflareaccess.com' };
  const email = typeof o.email === 'string' ? o.email.trim() : '';
  if (!EMAIL.test(email)) return { error: 'email is missing or not an email address' };
  const app = site(o.app);
  if (!app) return { error: 'app must have a plain hostname and an AUD tag' };
  const preview = site(o.preview);
  if (!preview) return { error: 'preview must have a plain hostname and an AUD tag' };
  if (app.hostname === preview.hostname) return { error: 'app and preview must have different hostnames' };
  // One AUD for both would let a pass for the preview address open CodeWorks itself (and the other way round).
  if (app.aud === preview.aud) return { error: 'app and preview must have different AUD tags' };
  return { config: { teamDomain: team, email: email.toLowerCase(), app, preview } };
}

export function accessFile(dataDir: string): string { return path.join(dataDir, 'access.json'); }

/** access.json read again only when it changes. */
let cached: { file: string; mtime: number; size: number; result: { config: AccessConfig } | { error: string } } | null = null;
export function readAccessConfig(dataDir: string): { config: AccessConfig } | { error: string } {
  const file = accessFile(dataDir);
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { cached = null; return { error: 'access.json is missing' }; }
  if (cached && cached.file === file && cached.mtime === st.mtimeMs && cached.size === st.size) return cached.result;
  let result: { config: AccessConfig } | { error: string };
  try { result = parseAccessConfig(fs.readFileSync(file, 'utf8')); } catch { result = { error: 'access.json cannot be read' }; }
  cached = { file, mtime: st.mtimeMs, size: st.size, result };
  return result;
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
export type PassResult = { ok: true; email: string } | { ok: false; reason: string };

const b64json = (s: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
};

/**
 * Checks passes for one Cloudflare Access team. The keys come from https://<team>/cdn-cgi/access/certs and are kept an
 * hour; a pass naming a key not seen yet fetches them again (at most once a minute); when a fetch fails the keys already
 * held keep working, and with no keys at all every pass is refused.
 *
 * `certsFile` (CODEWORKS_ACCESS_CERTS_FILE): a JWKS file read instead of fetching, for test copies of the server, which
 * sign their own passes. It replaces where the keys come from, never the check: a pass must still be signed by one of
 * them and pass every test below.
 */
export class AccessVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastAttempt = -Infinity;
  private inflight: Promise<void> | null = null;
  private fetchFn: FetchLike;
  private now: () => number;
  private certsFile: string | undefined;

  constructor(readonly teamDomain: string, opts: { fetch?: FetchLike; now?: () => number; certsFile?: string } = {}) {
    this.fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? Date.now;
    this.certsFile = opts.certsFile;
  }

  private load(jwks: unknown): boolean {
    const list = (jwks as { keys?: unknown })?.keys;
    if (!Array.isArray(list)) return false;
    const next = new Map<string, KeyObject>();
    for (const k of list) {
      if (!k || typeof k !== 'object') continue;
      const jwk = k as Record<string, unknown>;
      if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') continue;
      if (jwk.alg !== undefined && jwk.alg !== 'RS256') continue;
      try { next.set(jwk.kid, crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' })); } catch { /* a key that can't be read is skipped */ }
    }
    if (!next.size) return false;
    this.keys = next;
    this.fetchedAt = this.now();
    return true;
  }

  private refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.lastAttempt = this.now();
    this.inflight = (async () => {
      try {
        if (this.certsFile) { this.load(JSON.parse(fs.readFileSync(this.certsFile, 'utf8'))); return; }
        const r = await this.fetchFn(`https://${this.teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
        if (r.ok) this.load(await r.json());
      } catch { /* keep the keys already held */ }
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async keyFor(kid: string): Promise<KeyObject | null> {
    const now = this.now();
    // None held, or held over an hour: fetch (or wait for the fetch already on its way), at most once a minute.
    const stale = !this.keys.size || now - this.fetchedAt > KEYS_TTL_MS;
    if (stale && (this.inflight || now - this.lastAttempt >= REFETCH_MIN_MS)) await this.refresh();
    let key = this.keys.get(kid);
    if (!key && this.now() - this.lastAttempt >= REFETCH_MIN_MS) { await this.refresh(); key = this.keys.get(kid); }
    // Keys that couldn't be renewed for a day are dropped, not trusted for ever: one Cloudflare has retired stops working.
    if (this.keys.size && this.now() - this.fetchedAt > KEYS_MAX_AGE_MS) { this.keys = new Map(); return null; }
    return key ?? null;
  }

  /** Check one pass for the Access application `aud` and the one email allowed in. */
  async verify(token: unknown, want: { aud: string; email: string }): Promise<PassResult> {
    if (typeof token !== 'string' || !token || token.length > 8192) return { ok: false, reason: 'no pass' };
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return { ok: false, reason: 'malformed pass' };
    const header = b64json(parts[0]);
    const claims = b64json(parts[1]);
    if (!header || !claims) return { ok: false, reason: 'malformed pass' };
    // RS256 only: never "none", never a shared-secret HS* (which a public key could be misused to forge).
    if (header.alg !== 'RS256') return { ok: false, reason: 'wrong algorithm' };
    if (typeof header.kid !== 'string' || !header.kid) return { ok: false, reason: 'no key id' };
    const key = await this.keyFor(header.kid);
    if (!key) return { ok: false, reason: 'unknown key' };
    let good: boolean;
    try { good = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url')); } catch { good = false; }
    if (!good) return { ok: false, reason: 'bad signature' };
    const nowS = this.now() / 1000;
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < nowS) return { ok: false, reason: 'expired' };
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf - CLOCK_SKEW_S > nowS)) return { ok: false, reason: 'not yet valid' };
    if (claims.iss !== `https://${this.teamDomain}`) return { ok: false, reason: 'wrong issuer' };
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.some((a) => typeof a === 'string' && a === want.aud)) return { ok: false, reason: 'wrong application' };
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    if (!email || email !== want.email.toLowerCase()) return { ok: false, reason: 'wrong email' };
    return { ok: true, email };
  }
}

/** One verifier per team (its keys are shared by the app and the preview door). Tests swap fetch and the clock. */
let verifier: AccessVerifier | null = null;
let deps: { fetch?: FetchLike; now?: () => number } = {};
function verifierFor(teamDomain: string): AccessVerifier {
  if (!verifier || verifier.teamDomain !== teamDomain) verifier = new AccessVerifier(teamDomain, { ...deps, certsFile: testCertsFile() });
  return verifier;
}
/** Tests only: where keys come from and what time it is; resets the keys held. */
export function setAccessDepsForTests(d: { fetch?: FetchLike; now?: () => number }): void {
  if (!process.env.VITEST) throw new Error('setAccessDepsForTests is for tests only');
  deps = d;
  verifier = null;
  cached = null;
}

export type GateResult = { ok: true; email: string; config: AccessConfig } | { ok: false; code: 401 | 403 | 503; message: string };

/**
 * The check every visit to a clean server goes through: access.json is good, and `token` is a good pass for the app (or
 * the preview door). The message is what the visitor reads; the reason a pass was refused is kept to the server's side.
 */
export async function checkPass(dataDir: string, token: unknown, which: AccessWhich): Promise<GateResult> {
  const cfg = readAccessConfig(dataDir);
  if ('error' in cfg) return { ok: false, code: 503, message: "This CodeWorks isn't set up to be reached yet (its Cloudflare Access settings are missing or wrong)." };
  if (typeof token !== 'string' || !token) return { ok: false, code: 401, message: 'Sign in through Cloudflare Access first: open this address in your browser and click Sign in with Google.' };
  const r = await verifierFor(cfg.config.teamDomain).verify(token, { aud: cfg.config[which].aud, email: cfg.config.email });
  if (!r.ok) return { ok: false, code: 403, message: 'Your Cloudflare Access sign-in was not accepted. Reload the page to sign in again.' };
  return { ok: true, email: r.email, config: cfg.config };
}

/** The pass header of a request (the first one, if a client sent several). */
export function passOf(headers: Record<string, string | string[] | undefined>): string | undefined {
  const v = headers[ACCESS_HEADER];
  return Array.isArray(v) ? v[0] : v;
}
