import http from 'node:http';
import https from 'node:https';
import { checkedLookup } from './address.js';

/** How long one check may take. */
export const TIMEOUT_MS = 10_000;

/** Node's TLS errors that mean the site's certificate is not one this server trusts (self-signed, expired, wrong name, unknown issuer). */
const CERT_CODES = /^(?:DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|CERT_[A-Z_]+|ERR_TLS_CERT_ALTNAME_INVALID|HOSTNAME_MISMATCH)$/;

/** The plain words for a connection error code. */
export const probeErrorText = (code: string): string => (CERT_CODES.test(code) ? `Certificate not trusted (${code})` : `Could not connect (${code})`);

export interface Probe { ok: boolean; status: number | null; ms: number; error?: string }

/**
 * One plain GET with no cookies, no credentials and no body read. Redirects are not followed (a redirect is an answer). The site
 * is up when it answers with anything below 500: a 403 or 404 still means the server is there. An error, a timeout or a 5xx is a
 * failed check.
 */
export function probe(url: URL, timeoutMs = TIMEOUT_MS, now: () => number = Date.now): Promise<Probe> {
  return new Promise((resolve) => {
    const t0 = now();
    let done = false;
    const finish = (p: Omit<Probe, 'ms'>) => { if (done) return; done = true; clearTimeout(timer); req.destroy(); resolve({ ...p, ms: now() - t0 }); };
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method: 'GET', lookup: checkedLookup as never, agent: false, timeout: timeoutMs,
      headers: { 'User-Agent': 'CodeWorks-site-watch', Accept: '*/*', Connection: 'close' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      finish(status > 0 && status < 500 ? { ok: true, status } : { ok: false, status, error: `Answered ${status}` });
    });
    const timer = setTimeout(() => finish({ ok: false, status: null, error: 'No answer within 10 seconds' }), timeoutMs + 500);
    timer.unref?.();
    req.on('timeout', () => finish({ ok: false, status: null, error: 'No answer within 10 seconds' }));
    req.on('error', (e) => {
      const code = (e as NodeJS.ErrnoException).code ?? 'error';
      finish({ ok: false, status: null, error: code === 'ECW_BLOCKED' ? e.message : probeErrorText(code) });
    });
    req.end();
  });
}
