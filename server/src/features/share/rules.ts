import { looksSecret } from '../../lib/secretish.js';

/**
 * Share's fixed rules (Share only): how long a link may live, how many may be live at once, what an email address must
 * look like, how the link is read from cloudflared's output, and the two checks that fail closed: what the dev server hands out
 * to anyone who asks (exposureProblems), and whether the link really asks for the email code (confirmVerdict). All pure, so the
 * tests can hold them exactly. Every regex here runs on text cut first (LINE_MAX, BODY_MAX), with bounded repeats.
 */

/** The lengths a person may pick, in minutes. The default is an hour; nothing lives longer than four hours. */
export const DURATIONS = [15, 60, 240] as const;
export const DEFAULT_MINUTES = 60;
/** Live (or starting) links on this server at one time. */
export const MAX_ACTIVE = 3;
/** How long cloudflared gets to print its link, and how long CodeWorks keeps trying to confirm the email check. */
export const LINK_WAIT_MS = 45_000;
export const CONFIRM_WAIT_MS = 60_000;
export const CONFIRM_EVERY_MS = 3_000;
/** How often a live link's port is looked at again (the same program must still hold it). */
export const WATCH_EVERY_MS = 15_000;
/** Ended links are kept in the list (without their address) this long. */
export const KEEP_DAYS = 30;

export const LINE_MAX = 1000;
export const BODY_MAX = 4096;
export const EMAIL_MAX = 254;

/**
 * One email address, plainly written, or why not. The first character of each part is a letter or digit, so the value can never be
 * read as a flag; no spaces, quotes, commas or angle brackets, so it is exactly one address.
 */
export function emailProblem(v: unknown): { email: string } | { problem: string } {
  if (typeof v !== 'string') return { problem: 'Type the email address of the one person who may open the link.' };
  const e = v.trim();
  if (!e) return { problem: 'Type the email address of the one person who may open the link.' };
  if (e.length > EMAIL_MAX) return { problem: 'That email address is too long.' };
  const m = /^([A-Za-z0-9][A-Za-z0-9._%+-]{0,63})@([A-Za-z0-9][A-Za-z0-9-]{0,62}(?:\.[A-Za-z0-9][A-Za-z0-9-]{0,62}){1,8})$/.exec(e);
  if (!m || m[1].includes('..') || m[1].endsWith('.') || /-\.|\.-|-$/.test(m[2])) return { problem: 'That is not one plain email address (like friend@example.com).' };
  return { email: `${m[1]}@${m[2].toLowerCase()}` };
}

/** A picked length, or null. */
export function minutesOf(v: unknown): number | null {
  if (v === undefined) return DEFAULT_MINUTES;
  return typeof v === 'number' && (DURATIONS as readonly number[]).includes(v) ? v : null;
}

/**
 * The link cloudflared prints for a quick tunnel ("https://<words>.trycloudflare.com"), from one line of its output, or null. The
 * API address it also names (api.trycloudflare.com) is not a link.
 */
export function linkIn(line: string): string | null {
  const t = line.slice(0, LINE_MAX);
  const m = /https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.trycloudflare\.com(?![A-Za-z0-9.-])/i.exec(t);
  if (!m) return null;
  const sub = m[1].toLowerCase();
  if (sub === 'api' || sub === 'www') return null;
  return `https://${sub}.trycloudflare.com`;
}

/**
 * Does this cloudflared know protected quick tunnels? Read from its own `tunnel --help` text, never from a version number (the
 * first version with the flag is not verified).
 */
export const knowsAllowedMail = (help: string): boolean => /(^|\s)--allowed-mail(?=[\s=,]|$)/m.test(help.slice(0, 256 * 1024));

/** What the dev server answers for one address, as the exposure check sees it. */
export interface Answer { status: number; contentType: string; body: string }

/** Paths a site must not hand out, each with the shape of what would be there. */
export const EXPOSURE_PATHS: ReadonlyArray<{ path: string; what: string; shape: RegExp }> = [
  { path: '/.env', what: 'the .env file (settings and keys)', shape: /^\s{0,8}(?:export\s{1,4})?[A-Za-z_][A-Za-z0-9_]{0,63}\s{0,4}=/m },
  { path: '/.env.local', what: 'the .env.local file', shape: /^\s{0,8}(?:export\s{1,4})?[A-Za-z_][A-Za-z0-9_]{0,63}\s{0,4}=/m },
  { path: '/.env.production', what: 'the .env.production file', shape: /^\s{0,8}(?:export\s{1,4})?[A-Za-z_][A-Za-z0-9_]{0,63}\s{0,4}=/m },
  { path: '/.git/config', what: 'the git settings (.git/config)', shape: /^\s{0,8}\[(?:core|remote|branch)\b/m },
  { path: '/.git/HEAD', what: 'the git history (.git/HEAD)', shape: /^ref: refs\/|^[0-9a-f]{40}\s*$/ },
  { path: '/.npmrc', what: 'the .npmrc file (package keys)', shape: /_auth(?:Token)?\s{0,4}=/ },
  { path: '/.htpasswd', what: 'a password file (.htpasswd)', shape: /^[^:\s<]{1,64}:(?:\$(?:apr1|2[aby]|5|6)\$|\{SHA\})/m },
  { path: '/id_rsa', what: 'a private key (id_rsa)', shape: /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/ },
  { path: '/.ssh/id_rsa', what: 'a private key (.ssh/id_rsa)', shape: /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/ },
];

/**
 * What the dev server would hand to anyone with the link, from its answers to EXPOSURE_PATHS (null: no answer). A path is a
 * problem when it answers 200 with something that is not a web page and has the shape of what is there, or that looks like a
 * secret. A single-page app answering every path with its page is not a problem. Says what was found; finding nothing means
 * "no known problems found", never "safe".
 */
export function exposureProblems(answers: ReadonlyArray<{ path: string; answer: Answer | null }>): string[] {
  const out: string[] = [];
  for (const { path, answer } of answers) {
    const rule = EXPOSURE_PATHS.find((p) => p.path === path);
    if (!rule || !answer || answer.status !== 200) continue;
    const body = answer.body.slice(0, BODY_MAX);
    const page = /html/i.test(answer.contentType) || /^\s{0,64}</.test(body);
    if (page) continue;
    if (rule.shape.test(body) || (body.trim() && looksSecret(body))) out.push(`${path}: ${rule.what}`);
  }
  return out;
}

/** What the link answered from outside, without cookies or following a redirect. */
export interface LinkAnswer { status: number; location: string | null }

/** Cloudflare Access's sign-in host: one name under cloudflareaccess.com. */
export const ACCESS_HOST = /^[a-z0-9-]{1,63}\.cloudflareaccess\.com$/;
/** Where a protected quick tunnel sends a visitor first: Cloudflare's own quick-tunnel sign-in (this exact host and path). */
export const QUICK_TUNNEL_SIGNIN = { host: 'login.trycloudflare.com', path: '/authorize' } as const;

/**
 * Did the link ask for the email code? The outside check asks for a random nonce path. 'protected' only when that request never
 * reached the forwarder (`reached`) AND the answer is a 302 or 303 to Cloudflare's sign-in: either
 * https://login.trycloudflare.com/authorize (what a protected quick tunnel answered on the real test server on 2026-12-07,
 * cloudflared 2026.10.7; that page goes on to Cloudflare Access's email-code sign-in), or
 * https://<name>.cloudflareaccess.com/cdn-cgi/access/... (Cloudflare Access's own sign-in, kept in case a link answers with it).
 * 'unknown': no answer at all yet (the link's name may not be live yet), so it may be asked again. 'refused': anything else (the
 * site answered, the nonce reached the forwarder, a redirect elsewhere, an error page): the link ends at once.
 */
export function confirmVerdict(a: LinkAnswer | null, reached: boolean): 'protected' | 'unknown' | 'refused' {
  if (reached) return 'refused';
  if (!a) return 'unknown';
  if ((a.status !== 302 && a.status !== 303) || !a.location) return 'refused';
  let to: URL;
  try { to = new URL(a.location.slice(0, 2048)); } catch { return 'refused'; }
  if (to.protocol !== 'https:' || to.port || to.username || to.password) return 'refused';
  if (to.hostname === QUICK_TUNNEL_SIGNIN.host && to.pathname === QUICK_TUNNEL_SIGNIN.path) return 'protected';
  if (!ACCESS_HOST.test(to.hostname) || !to.pathname.startsWith('/cdn-cgi/access/')) return 'refused';
  return 'protected';
}

/** Does this cloudflared take --metrics (so its metrics page goes on a loopback port the system picks)? From its own help. */
export const knowsMetrics = (help: string): boolean => /(^|\s)--metrics(?=[\s=,]|$)/m.test(help.slice(0, 256 * 1024));

/** Why a link ended, in plain words. */
export const END_WORDS: Record<string, string> = {
  stopped: 'You stopped it.',
  expired: 'Its time ran out.',
  restart: 'CodeWorks restarted or Share was turned off, which ends every link.',
  changed: 'The program on that port stopped or changed, so the link was ended.',
  exited: 'cloudflared stopped by itself.',
  open: 'A request through the link reached this server without the email check, so CodeWorks ended it at once.',
  unconfirmed: "CodeWorks couldn't confirm that the link asks for the email code (Cloudflare's sign-in), so it ended it.",
  failed: "The link couldn't be made.",
};
