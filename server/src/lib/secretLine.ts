import { looksSecret } from './secretish.js';

/**
 * The checks that keep a key's value out of what a console job keeps (its title and plan, History lines, notes, summary,
 * and the browser's own step and error lines) and off a Key ring card (features/key-ring/secretCheck.ts). Always on: they
 * live here, not in a switchable feature. Over-hiding is fine; leaking isn't.
 *
 * - `lineHit`: the broad looksSecret (lib/secretish.ts) on a text as sent and as kept, after a few known-safe forms are
 *   taken out, plus keyHit. It never lets through what looksSecret alone would refuse, except those forms.
 * - `keyHit`: known key formats, a NAME=value whose value isn't a plain word, a value after Bearer / Basic / Token /
 *   Digest that isn't a plain word, a login in a URL, a long random-looking piece. Never used alone: it adds refusals to
 *   the broad check and names the reason.
 * - `plain`: the text NFKC-normalised, with format characters and default-ignorable characters (zero-width spaces and
 *   joiners, direction marks, U+FEFF, soft hyphens, variation selectors) taken out, so a value broken up by an invisible
 *   character is still seen.
 *
 * The known-safe forms (withoutSafeForms) follow one simple rule: a UUID, a long hex id and the "Key id" form are let
 * through only when no secret's word (SECRET_WORDS) appears anywhere in the whole text. So "Service account <uuid>" and
 * "commit <hex>" pass, while "Heroku API key <uuid>" or "New webhook secret. id <hex>" don't.
 *
 * Cost: every text over MAX_TEXT, or with an unbroken run over MAX_RUN characters, is refused before any regex runs
 * (`tooBig`), and every regex here starts only at a word's start, so the time stays in line with the text's length.
 *
 * Each check returns null when nothing trips, else a few words saying what tripped (never the text itself). Honest limits:
 * the checks read one piece without spaces at a time (and the text as a whole for the key formats), so a key cut into
 * pieces by spaces may not be caught, and a weak password in a sentence is not caught.
 */

/** The longest text the checks read; longer is refused whole. */
export const MAX_TEXT = 64 * 1024;
/** The longest unbroken run (no whitespace) the checks read; longer is refused (minified code, base64, a blob). */
export const MAX_RUN = 1024;
const TOO_BIG = 'text too long to check (over 64 KB, or one unbroken run over 1,024 characters)';

/** The text as it is checked and kept: NFKC, no format or default-ignorable characters. */
export const plain = (s: string): string => s.normalize('NFKC').replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '');

/** Over MAX_TEXT, or holding a run of more than MAX_RUN characters with no whitespace? One pass, no regex. */
function tooBig(text: string): boolean {
  if (text.length > MAX_TEXT) return true;
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const ws = (c >= 9 && c <= 13) || c === 32 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
    if (ws) run = 0; else if (++run > MAX_RUN) return true;
  }
  return false;
}

/** Key formats known by their start (GOCSPX- is a Google OAuth client secret). Each bounded or anchored to a word start. */
const KNOWN = new RegExp([
  'sk-[A-Za-z0-9_-]{16,}', 'sk_(?:live|test)_[A-Za-z0-9]{16,}', 'rk_(?:live|test)_[A-Za-z0-9]{16,}', 'xox[abprs]-[A-Za-z0-9-]{10,}',
  'gh[pousr]_[A-Za-z0-9]{20,}', 'github_pat_[A-Za-z0-9_]{20,}', 'glpat-[A-Za-z0-9_-]{20,}', 'AIza[0-9A-Za-z_-]{30,}',
  'AKIA[0-9A-Z]{16}', 'ya29\\.[0-9A-Za-z_-]{20,}', 'GOCSPX-[A-Za-z0-9_-]{10,}',
  '(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}',
  '(?<![A-Za-z0-9_-])SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}', 'key-[0-9a-f]{32}', '-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY',
].map((p) => `(?:${p})`).join('|'));

/** A plain word: letters only (with an inner hyphen or apostrophe), as in "Token: refreshed" or "Basic authentication". */
const PLAIN_WORD = /^[A-Za-z]+(?:['-][A-Za-z]+)*[.,;:!?)]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Short hex ids (a short commit hash, a colour): under 32, the length looksSecret starts at. Longer hex is judged in context. */
const SHORT_HEX = /^(?:0x)?[0-9a-f]{6,31}$/i;
/** A 40- or 64-character hex id (sha1, sha256), lower case only. */
const LONG_HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** The words that may name a long hex as an id, lower case only ("ID" or "Hash" does not count). */
const HEX_LABELS = new Set(['id', 'ids', 'commit', 'hash', 'sha1', 'sha-1', 'sha256', 'sha-256', 'fingerprint', 'checksum', 'digest']);
const GOOGLE_CLIENT_ID = /^\d{6,}-[a-z0-9]{8,}\.apps\.googleusercontent\.com$/;
/** A name that sounds like a secret's (used on the NAME of NAME=value, and inside a word). */
const SECRET_NAME = /(?:api[_-]?key|apikey|access[_-]?key|secret|token|passw(?:or)?d|passwd|pwd|passphrase|credential|private[_-]?key|auth)/i;
/** Words that make a text about a secret: while one is anywhere in it, no UUID or long hex in it is let through as an id. */
const SECRET_WORDS = new Set([
  'key', 'keys', 'secret', 'secrets', 'token', 'tokens', 'webhook', 'webhooks', 'signing', 'api', 'apis', 'access', 'application',
  'client', 'password', 'passwords', 'pass', 'pat', 'private', 'auth', 'credential', 'credentials', 'bearer',
]);

/** A word as SECRET_WORDS is looked up: lower case, a final 's dropped, nothing but letters, digits and dashes. */
const normWord = (w: string) => w.toLowerCase().replace(/'s$/, '').replace(/[^a-z0-9-]/g, '');
const isSecretWord = (w: string) => { const n = normWord(w); return !!n && (SECRET_WORDS.has(n) || SECRET_NAME.test(n)); };

/** A word with its opening and closing punctuation taken off (a loop, not a regex: no backtracking on a run of them). */
const OPEN = new Set(['(', '"', "'", '`', '[', '<', '{']);
const CLOSE = new Set([')', '"', "'", '`', ']', '>', '}', ',', '.', ';', ':', '!', '?']);
function trimPunct(w: string, close = CLOSE): string {
  let a = 0;
  let b = w.length;
  while (a < b && OPEN.has(w[a])) a++;
  while (b > a && close.has(w[b - 1])) b--;
  return w.slice(a, b);
}

/** A hex id's label with what may follow it taken off the end only ("id:", "commit#", "hash="), by a loop, no regex. */
function labelOf(w: string): string {
  let b = w.length;
  while (b > 0 && (w[b - 1] === ':' || w[b - 1] === '#' || w[b - 1] === '=')) b--;
  return w.slice(0, b);
}

/** How often the kind of character (upper, lower, digit) changes along a piece: random strings change nearly every step. */
function changes(seg: string): number {
  const kind = (c: string) => (c >= 'A' && c <= 'Z' ? 1 : c >= 'a' && c <= 'z' ? 2 : c >= '0' && c <= '9' ? 3 : 0);
  let n = 0;
  for (let i = 1; i < seg.length; i++) if (kind(seg[i]) !== kind(seg[i - 1])) n++;
  return n;
}

/**
 * Is this piece (no spaces) long and random-looking? Paths, ids and names made of short parts are not, and neither are
 * CamelCase names or dated names (MyProject2Admin, assets20261102prod): those change kind of character a few times only.
 * A UUID is let through only when `quiet` (no secret's word in the whole text).
 */
function opaque(token: string, quiet: boolean): boolean {
  const t = trimPunct(token);
  if (t.length < 12 || SHORT_HEX.test(t) || GOOGLE_CLIENT_ID.test(t) || (quiet && UUID.test(t))) return false;
  // The pieces between separators, and the whole token run together (a key broken into short groups by dashes or dots).
  const pieces = t.split(/[/\\.:@,_-]+/);
  return [...pieces, pieces.join('')].some((seg) => {
    if (SHORT_HEX.test(seg)) return false;
    const letters = /[A-Za-z]/.test(seg);
    const digits = /\d/.test(seg);
    if (seg.length >= 20 && letters && digits && changes(seg) >= seg.length / 5) return true; // a long run of letters and digits, mixed up
    if (seg.length >= 32 && /^[A-Za-z0-9+/=]+$/.test(seg) && /[A-Z]/.test(seg) && /[a-z]/.test(seg)) return true; // base64
    return seg.length >= 12 && /[a-z]/.test(seg) && /[A-Z]/.test(seg) && digits && changes(seg) >= seg.length / 2; // mixed case and digits, random
  });
}

/** The places of the secret's words in a text's words. */
const secretWordsAt = (words: readonly string[]) => words.flatMap((w, i) => (isSecretWord(w) ? [i] : []));

/**
 * Is words[i] a long hex id let through? A 40- or 64-character lower-case hex right after a lower-case label (id, commit,
 * hash, sha256, ...; a ':' '#' or '=' after the label is fine), in a text with no secret's word anywhere. The one exception
 * is "Key id <40 hex>" (a Google service account's key id): there the word "key" (or "Key", exactly: not "key's") right
 * before "id" is the only secret's word allowed in the whole text.
 */
function safeHexAt(words: readonly string[], i: number, secretAt: readonly number[]): boolean {
  const hex = trimPunct(words[i]);
  if (i < 1 || !LONG_HEX.test(hex)) return false;
  const label = labelOf(words[i - 1]);
  if (!HEX_LABELS.has(label)) return false;
  if (secretAt.length === 0) return true;
  return label === 'id' && hex.length === 40 && i >= 2 && /^[Kk]ey$/.test(words[i - 2]) && secretAt.length === 1 && secretAt[0] === i - 2;
}

/** A dashed name of three or more parts, each a lower-case word (at most two digits after it) or a number: my-app-2026-11-12. */
const DASHED_NAME = /^(?:[a-z]+\d{0,2}|\d+)(?:-(?:[a-z]+\d{0,2}|\d+)){2,}$/;
/** Is this a dashed name (a token's NAME, not its value)? At least half of the parts are plain words or plain numbers. */
function isDashedName(m: string): boolean {
  if (!DASHED_NAME.test(m) || !/[a-z]/.test(m)) return false;
  const segs = m.split('-');
  return segs.filter((x) => /^[a-z]{2,}$|^\d+$/.test(x)).length * 2 >= segs.length;
}
/**
 * A token's NAME after "Token" (never after Basic or Digest): lower-case words and a full date at the end, at least two of
 * the words letter-only with 3 or more letters, and the words together not a secret's name ("pass-word-2026-11-12" isn't):
 * codeworks-client-servers-2026-11-12. A bare year is not enough.
 */
const TOKEN_NAME = /^((?:[a-z]+\d{0,2}-){2,})((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
function isTokenName(m: string): boolean {
  const hit = TOKEN_NAME.exec(m);
  if (!hit) return false;
  const words = hit[1].split('-').filter(Boolean);
  if (words.filter((w) => /^[a-z]{3,}$/.test(w)).length < 2) return false;
  return !SECRET_NAME.test(words.join('')) && !words.some((w) => SECRET_NAME.test(w) && !/^tokens?$/.test(w));
}

/** A scope or permission name: lower-case words with an action after the colon (droplet:create, ssh_key:read, vpc:read). */
const SCOPE_NAME = /(?<![\w:-])([a-z][a-z_]{1,30}):(?:create|read|update|delete|list|write|admin|view|get|set|access|manage)(?![\w:=-])/g;
/** A list of scopes or permissions: its label, then the rest of that line up to a sentence's end ("Scopes: a:read, b:create."). */
const SCOPE_LIST = /(?<![\w-])(?:scopes?|permissions?)\b[^\n.;]{0,2000}/gi;
/**
 * The names the broad check that hides secrets in shown text (maskSecrets' NAME_SECRET in services/control/box.ts) treats
 * as a secret's, copied here so this lib needs nothing from the Control page: pass, password, passwd, passphrase, secret,
 * token, api_key, access_key, private_key, auth, authorization, credentials, cookie, session_id, signature, webhook,
 * conn_str, and the short ones pw, pwd, sig, dsn as whole words of a name; plus a bare session. The one difference: the
 * short "key" or "keys" alone isn't, so ssh_key:create (a public key's scope) stays a scope; key:read is still kept, as a
 * secret's word (SECRET_WORDS). A test keeps the two in step.
 */
export const SCOPE_SECRET = /(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth(?:orization)?|credentials?|cookie|session|signature|webhook|conn(?:ection)?[_-]?str(?:ing)?)|(?<![A-Za-z0-9])(?:pwd|pw|sig|dsn)(?![A-Za-z])/i;
/** Is a scope's resource a secret's name? */
const secretResource = (res: string) => isSecretWord(res) || SECRET_NAME.test(res) || SCOPE_SECRET.test(res);
/** What may follow a scope pair for it to be taken out: whitespace, ',' ';' ')' or the end; or '.', '!' or '?' that is
 *  itself followed by whitespace or the end. So "pw:set/abc", "a:read.Hunter2" or "a:read+abc" are never rewritten. */
function pairEnds(all: string, at: number): boolean {
  if (at >= all.length) return true;
  const c = all[at];
  if (/[\s,;)]/.test(c)) return true;
  return (c === '.' || c === '!' || c === '?') && (at + 1 >= all.length || /\s/.test(all[at + 1]));
}
/** Scope names inside a "Scopes:" or "Permissions:" list taken out, except one whose resource is a secret's name
 *  ("token:read abc123", "password:set Hunter2", "pw:set", "cookie:set") or one with something other than a pair's end
 *  right after it (pairEnds, read in the whole text): those are left for the checks to see. */
const withoutScopes = (t: string): string =>
  t.replace(SCOPE_LIST, (list: string, listAt: number) =>
    list.replace(SCOPE_NAME, (pair: string, res: string, pairAt: number) =>
      (!secretResource(res) && pairEnds(t, listAt + pairAt + pair.length) ? 'scope' : pair)));

/** The filler word after "password:" in a sentence about a password ("Password: temporary login"), not a value. */
const PROSE_AFTER_NAME = /(?<![\w-])(passw(?:or)?d|passphrase|secret|token|credentials?|login)([ \t]{0,3}:[ \t]{1,4})(?:temporary|saved|stored|new|same|shown|set|required|optional|none|empty|hidden|unchanged|kept|below|above|the|your|one|a|an)(?![\w=:-])/gi;
/** Long words that may follow that filler in a sentence without being a password. */
const PROSE_WORDS = new Set([
  'login', 'logins', 'link', 'links', 'page', 'pages', 'password', 'passwords', 'email', 'emails', 'settings', 'username',
  'usernames', 'account', 'accounts', 'address', 'addresses', 'temporary', 'required', 'optional', 'unchanged', 'dashboard',
  'website', 'welcome', 'message', 'sign', 'signin', 'client', 'clients', 'browser', 'manager', 'instead', 'because',
]);
/** How many words after the filler are read: all of them must be plain prose for the filler to be taken out. */
const PROSE_LOOKAHEAD = 6;
/** How many characters after the filler are read for those words. */
const PROSE_WINDOW = 400;
/** Is this word (punctuation taken off) plain prose: letters only (an apostrophe is fine), no digit, no capital after the
 *  first letter, and under 8 letters unless it is in PROSE_WORDS? Pure punctuation ("-", ".") is fine too. */
function proseWord(w: string): boolean {
  const t = trimPunct(w);
  if (!t) return !/[A-Za-z0-9]/.test(w);
  if (!/^[A-Za-z]+(?:'[A-Za-z]+)?$/.test(t) || /[A-Z]/.test(t.slice(1))) return false;
  return t.length < 8 || PROSE_WORDS.has(t.toLowerCase());
}
/** The nouns that may come right after the filler ("password: temporary login", "password: the email"): a thing the
 *  sentence is about, never a word a password could be. */
const PROSE_NOUNS = new Set([
  'login', 'logins', 'link', 'links', 'page', 'pages', 'email', 'emails', 'account', 'accounts', 'password', 'passwords',
  'settings', 'dashboard', 'username', 'usernames', 'screen', 'form', 'field', 'box', 'code', 'codes', 'file', 'files',
  'message', 'one', 'value', 'values', 'setting', 'sign', 'signin', 'website', 'site', 'app', 'browser', 'client',
]);
/** Is what comes right after the filler at `end` the end of the text, sentence punctuation (. , ; !) or one of PROSE_NOUNS?
 *  Spaces, tabs and newlines before it are skipped. "password: temporary Welcome", "password: the dragon" are not. */
function fillerEnds(all: string, end: number): boolean {
  let i = end;
  while (i < all.length && i < end + PROSE_WINDOW && /\s/.test(all[i])) i++;
  if (i >= all.length) return true;
  if ('.,;!'.includes(all[i])) return true;
  let j = i;
  while (j < all.length && j < i + 20 && /[a-z]/.test(all[j])) j++;
  return j > i && (j >= all.length || !/[A-Za-z0-9_'-]/.test(all[j])) && PROSE_NOUNS.has(all.slice(i, j));
}
/** "password: temporary" with the filler taken out, only when what comes right after it is the end, sentence punctuation
 *  or a noun (fillerEnds), and the next words (across a newline or tab too) are plain prose: "password: temporary login,
 *  then ..." does; "Password: temporary welcome", "password: the dragon" and "password: a S3cretPass" don't. */
const withoutProse = (t: string): string =>
  t.replace(PROSE_AFTER_NAME, (m, name: string, _sep: string, at: number, all: string) => {
    const end = at + m.length;
    if (!fillerEnds(all, end)) return m;
    // A window, not the whole rest, so the cost stays in line with the text's length. When the window ends before the text
    // does and doesn't hold more than PROSE_LOOKAHEAD words, its last word may be cut short: then nothing is taken out.
    const next = all.slice(end, end + PROSE_WINDOW).split(/\s+/).filter(Boolean);
    if (end + PROSE_WINDOW < all.length && next.length <= PROSE_LOOKAHEAD) return m;
    return next.slice(0, PROSE_LOOKAHEAD).every(proseWord) ? `${name} -` : m;
  });

/** The narrow check (see the top of the file). */
export function keyHit(text: string): string | null {
  if (tooBig(text)) return TOO_BIG;
  const s = plain(text);
  if (KNOWN.test(s)) return 'a known key format, such as AIza…, sk-…, GOCSPX-… or a private key block';
  if (/(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#@:]*:[^\s/?#@]+@/i.test(s)) return 'a user name and password in a web address';
  // NAME=value / NAME: value, when NAME sounds like a secret and the value isn't a plain word. Starts only at a word's start.
  for (const m of s.matchAll(/(?<![A-Za-z0-9_.-])([A-Za-z][A-Za-z0-9_.-]{0,63})[ \t]{0,8}[:=][ \t]{0,8}["']?([^\s"',;]+)/g)) {
    if (SECRET_NAME.test(m[1]) && !PLAIN_WORD.test(m[2]) && m[2].length >= 6 && !GOOGLE_CLIENT_ID.test(m[2]) && !/^\/|^~\//.test(m[2]) && !/^\$\{?[A-Z_]+\}?$/.test(m[2])) {
      return 'a name such as KEY= or token: followed by a value';
    }
  }
  // Bearer / Basic / Token / Digest followed by something that isn't a plain word.
  for (const m of s.matchAll(/(?<![A-Za-z0-9_])(?:bearer|basic|token|digest)\s+(\S+)/gi)) {
    const tokenName = /^token/i.test(m[0]) && isTokenName(trimPunct(m[1])); // "token my-app-2026-11-12": a token's name
    if (!PLAIN_WORD.test(m[1]) && m[1].length >= 8 && !tokenName) return 'a value after Bearer, Basic or Token';
  }
  const words = s.split(/\s+/);
  const secretAt = secretWordsAt(words);
  if (words.some((w, i) => !safeHexAt(words, i, secretAt) && opaque(w, secretAt.length === 0))) return 'a long random-looking string';
  return null;
}

/**
 * Known-safe forms in a console job's text, each taken out before the broad check. Only when no secret's word is anywhere
 * in the text: a UUID, and a long hex id named as one (safeHexAt, with its "Key id" exception). Always: a Google OAuth
 * client id (digits-letters.apps.googleusercontent.com, an id, not a secret); a dashed name of three or more parts each a
 * lower-case word (with at most two digits after it) or a number, at least half of them plain, like
 * my-app-assets-2026-11-02-production-eu-west1; scope names inside a "Scopes:" or "Permissions:" list (withoutScopes, never
 * one that names a secret); the filler after "password:" when only plain prose follows it (withoutProse); and a plain
 * lower-case word of up to 15 letters after Basic, Bearer, Token or Digest ("Basic authentication", "Token: refreshed").
 * A random key matches none, and keyHit still looks at the whole text.
 */
function withoutSafeForms(t: string): string {
  const parts = t.split(/(\s+)/);
  const words = parts.filter((_, k) => k % 2 === 0);
  const secretAt = secretWordsAt(words);
  let out = parts.map((p, k) => (k % 2 === 0 && safeHexAt(words, k / 2, secretAt) ? 'x' : p)).join('');
  if (secretAt.length === 0) out = out.replace(/(?<![\w-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/gi, 'uuid');
  out = out
    .replace(/(?<![\w-])\d{6,}-[a-z0-9]{8,}\.apps\.googleusercontent\.com\b/g, 'client-id')
    .replace(/(?<![\w-])(?:[a-z]+\d{0,2}|\d+)(?:-(?:[a-z]+\d{0,2}|\d+)){2,}(?![\w-])/g, (m) => (isDashedName(m) ? 'name' : m)); // ab12-cd34-ef56-gh78 (a code) stays as it is
  return withoutProse(withoutScopes(out))
    .replace(/(?<![A-Za-z0-9_])(?:[Bb]asic|[Bb]earer|[Tt]oken|[Dd]igest)([ \t]{0,8}:?[ \t]{1,8})[a-z]{1,15}\b(?![=:\w])/g, 'word');
}

/**
 * The check for what a console job keeps (services/consoleJobs.ts), always on: a text too big to check is refused; then
 * the broad looksSecret on the text as sent and as kept (control characters cleaned off, which can join a key that was
 * split by them), each also normalised (plain), after the known-safe forms above are taken out; plus keyHit, which only
 * adds refusals (GOCSPX-, a key broken into short groups) and names the reason. Null when the text may be kept.
 */
export function lineHit(raw: unknown, kept: string): string | null {
  const texts = new Set<string>();
  for (const x of [typeof raw === 'string' ? raw : '', kept]) if (x) { if (tooBig(x)) return TOO_BIG; texts.add(x); texts.add(plain(x)); }
  for (const t of texts) {
    const named = keyHit(t);
    if (named) return named;
    if (looksSecret(withoutSafeForms(t))) return 'something that reads like a key or a password';
  }
  return null;
}

/** For callers that check pieces themselves (features/key-ring/secretCheck.ts cardHit): the same size refusal. */
export const tooBigToCheck = (text: string): string | null => (tooBig(text) ? TOO_BIG : null);
