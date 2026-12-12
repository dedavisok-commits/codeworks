import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A pretend Cloudflare Access team for the clean edition's tests: its keys (JWKS, as /cdn-cgi/access/certs serves them),
 * passes signed with them, and an access.json naming it. Nothing here reaches Cloudflare.
 */
export const TEAM = 'testteam.cloudflareaccess.com';
export const APP_HOST = 'owner.example.test';
export const PREVIEW_HOST = 'owner-preview.example.test';
export const APP_AUD = 'a'.repeat(64);
export const PREVIEW_AUD = 'b'.repeat(64);
export const EMAIL = 'client@example.com';

export function keyPair(kid: string) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, string>;
  return { kid, privateKey, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' } };
}
export type Key = ReturnType<typeof keyPair>;

export const jwks = (...keys: Key[]) => ({ keys: keys.map((k) => k.jwk) });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A pass as Cloudflare would sign it; `claims` and `header` override the defaults. */
export function pass(key: Key, claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, nowS = Math.floor(Date.now() / 1000)): string {
  const h = b64({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header });
  const c = b64({ aud: [APP_AUD], email: EMAIL, exp: nowS + 3600, iat: nowS, nbf: nowS, iss: `https://${TEAM}`, type: 'app', sub: 'x', ...claims });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${c}`), key.privateKey).toString('base64url');
  return `${h}.${c}.${sig}`;
}

export const ACCESS_JSON = { teamDomain: TEAM, email: EMAIL, app: { hostname: APP_HOST, aud: APP_AUD }, preview: { hostname: PREVIEW_HOST, aud: PREVIEW_AUD } };

export function writeAccess(dataDir: string, cfg: unknown = ACCESS_JSON): void {
  const f = path.join(dataDir, 'access.json');
  fs.writeFileSync(f, typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  // A new mtime each time, so the cached copy is read again even within the same millisecond.
  const t = new Date(Date.now() + Math.floor(Math.random() * 1e6));
  fs.utimesSync(f, t, t);
}

/** A fetch that serves `body` as the team's keys and counts its calls; `fail` makes it throw. */
export function fakeFetch(body: () => unknown) {
  const calls: string[] = [];
  const state = { fail: false };
  const fn = async (url: string) => {
    calls.push(url);
    if (state.fail) throw new Error('network down');
    return { ok: true, status: 200, json: async () => body() };
  };
  return { fn, calls, state };
}
