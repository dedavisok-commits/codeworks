import crypto from 'node:crypto';

/**
 * Secret scan on the way out: reads a git diff and finds the lines it adds that look like a real key, a
 * password or a key file. Pure: it never runs anything and never returns a value; a finding is a rule, a file, a line and a
 * fingerprint. The fingerprint is an HMAC (a per-install secret, so a weak password's fingerprint can't be guessed back to the
 * password) of the rule, the file and the value: it names this exact finding for the owner's Allow and says nothing of the value.
 *
 * Safety of the regexes: the diff is cut before any pattern runs (MAX_DIFF_CHARS, whole lines), every line is cut to
 * LINE_CHARS, every repeat in a pattern is bounded and none is nested, so the time grows with the text, never with its square
 * (server/test/features/secret-scan.test.ts times a 1 MB diff).
 */

export interface Rule { id: string; title: string; re: RegExp; /** The part of the match that is the value (a group number; 0 = the whole match). */ group: number; /** Placeholder and entropy checks apply (the generic assignment rule). */ weak?: boolean }

export const RULES: readonly Rule[] = [
  { id: 'aws-access-key', title: 'an AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, group: 0 },
  { id: 'google-api-key', title: 'a Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/, group: 0 },
  { id: 'anthropic-key', title: 'an Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,200}/, group: 0 },
  { id: 'openai-key', title: 'an OpenAI-style secret key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,200}/, group: 0 },
  { id: 'github-token', title: 'a GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})\b/, group: 0 },
  { id: 'slack-token', title: 'a Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,200}/, group: 0 },
  { id: 'stripe-live-key', title: 'a live Stripe key', re: /\b[sr]k_live_[A-Za-z0-9]{20,99}/, group: 0 },
  { id: 'private-key', title: 'a private key', re: /-----BEGIN (?:[A-Z]{2,10} ){0,2}PRIVATE KEY(?: BLOCK)?-----/, group: 0 },
  { id: 'url-credentials', title: 'a user name and password inside a web address', re: /\b[a-z][a-z0-9+.-]{1,12}:\/\/[^\s/:@'"]{1,64}:([^\s/:@'"]{3,64})@[^\s/'"]{1,100}/i, group: 1, weak: true },
  { id: 'password-assignment', title: 'a password or secret written into the code', re: /(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\w{0,12}["']?\s{0,3}(?::|=>?|:=)\s{0,3}["']([^"'\s]{8,100})["']/i, group: 1, weak: true },
];

/** File names that are keys or logins by name; adding one to git is a finding whatever it holds. */
const KEY_FILE = /(^|\/)(\.env(\.[A-Za-z0-9_-]{1,30})?|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]{1,100}\.(?:pem|key|p12|pfx|jks|keystore|ppk)|\.netrc|\.pgpass|credentials\.json|service-account[^/]{0,60}\.json)$/i;
/** …unless it says it is a template. */
const TEMPLATE_FILE = /\.(?:example|sample|dist|template|tpl|default|test)$|(^|\/)\.env\.(?:example|sample|dist|template|test)$|\.pub$/i;
/** Files that hold hashes and ids by design, or are made by tools. */
const SKIP_FILE = /(^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum)$|\.svg$/i;
/** Made by tools: only the strong key formats are looked for (a minified file is one long line full of look-alikes). */
const STRONG_ONLY = /\.min\.(?:js|css)$|\.map$/i;
const PLACEHOLDER = /example|placeholder|changeme|change[-_ ]me|your[-_ ]|xxxx|dummy|sample|\*{3,}|<[^>]*>|\$\{|\{\{|%\(|process\.env|getenv|environ|os\.getenv|\$[A-Za-z_]/i;

/** The most diff text one scan reads (8 MB: the scan is synchronous, so this bounds how long it holds the server). */
export const MAX_DIFF_CHARS = 8 * 1024 * 1024;
/** A line is read in windows of this many characters, each starting WINDOW_STEP after the last, so a key can't hide past column 1,000. */
export const LINE_CHARS = 1000;
export const WINDOW_STEP = 800;
/** What a file whose name could not be read is called. */
export const UNREADABLE_NAME = '(a file whose name could not be read)';
export const MAX_FINDINGS = 50;

export interface Finding { rule: string; title: string; file: string; line: number; fingerprint: string }

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  const n = new Map<string, number>();
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1);
  let h = 0;
  for (const v of n.values()) { const p = v / s.length; h -= p * Math.log2(p); }
  return h;
}

/** A value that reads as a real password or key rather than a placeholder, a name or a repeated character. */
export function realLooking(v: string): boolean {
  if (v.length < 8 || PLACEHOLDER.test(v)) return false;
  if (/^(.)\1+$/.test(v)) return false;
  if (/^[A-Za-z]+$/.test(v) && !/[a-z][A-Z]|[A-Z][a-z]{1,}[A-Z]/.test(v) && v.length < 14) return false; // a plain word
  return entropy(v) >= 2.8;
}

/** The rules' patterns with the global flag, so a window can be searched for every match. */
const GLOBAL_RULES: ReadonlyArray<{ rule: Rule; re: RegExp }> = RULES.map((rule) => ({ rule, re: new RegExp(rule.re.source, rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`) }));

export const fingerprintOf = (key: Buffer | string, rule: string, file: string, value: string): string =>
  crypto.createHmac('sha256', key).update(`${rule}\0${file}\0${value}`).digest('hex').slice(0, 12);

export interface ScanResult {
  findings: Finding[]; files: number; lines: number; cut: boolean;
  /** Header lines (`diff --git`, `+++`) whose file could not be read, and `Binary files` lines (content not shown): the caller refuses (fail shut). */
  unparsed: number;
}

/** A name git wrote in C-style quotes ("a\"b", "caf\303\251") without the quotes; null when it can't be read. */
export function unquoteName(q: string): string | null {
  if (q.length < 2 || !q.startsWith('"') || !q.endsWith('"')) return null;
  const bytes: number[] = [];
  const body = q.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { for (const b of Buffer.from(c, 'utf8')) bytes.push(b); continue; }
    const n = body[++i];
    const oct = /^[0-7]{3}/.exec(body.slice(i, i + 3));
    if (oct) { bytes.push(parseInt(oct[0], 8)); i += 2; continue; }
    const map: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
    if (n === undefined || map[n] === undefined) return null;
    bytes.push(map[n]);
  }
  return Buffer.from(bytes).toString('utf8');
}

/** The file a `diff --git a/X b/X` line names (the new side), or null when it can't be read. */
export function headerName(rest: string): string | null {
  if (rest.startsWith('"')) {
    let i = 1;
    while (i < rest.length && !(rest[i] === '"' && rest[i - 1] !== '\\')) i++;
    const second = rest.slice(i + 2);
    const q = second.startsWith('"') ? unquoteName(second) : second.startsWith('b/') ? second : null;
    const n = q === null ? null : q.startsWith('b/') ? q.slice(2) : q;
    return n;
  }
  const idx = rest.lastIndexOf(' "b/');
  if (idx >= 0) { const n = unquoteName(rest.slice(idx + 1)); return n && n.startsWith('b/') ? n.slice(2) : null; }
  const j = rest.lastIndexOf(' b/');
  return j >= 0 ? rest.slice(j + 3) : null;
}

/** The new-side name of a `+++ ` line; undefined for `/dev/null`; null when it can't be read. */
function plusName(rest: string): string | null | undefined {
  const r = rest.replace(/\t.*$/, '');
  if (r === '/dev/null') return undefined;
  if (r.startsWith('"')) { const n = unquoteName(r); return n && n.startsWith('b/') ? n.slice(2) : null; }
  return r.startsWith('b/') ? r.slice(2) : null;
}

/**
 * The findings in a unified diff (`git diff -U0`, or `git log -p -U0`): only added lines are read. `allowed` is the set of
 * fingerprints the owner allowed (those findings are dropped). Never throws; the diff is cut at a whole line first. A file
 * whose name can't be read is scanned under UNREADABLE_NAME, never skipped. A long line is read in overlapping windows.
 */
export function scanDiff(diff: string, key: Buffer | string, allowed: ReadonlySet<string> = new Set()): ScanResult {
  let text = diff;
  let cut = false;
  if (text.length > MAX_DIFF_CHARS) { const i = text.lastIndexOf('\n', MAX_DIFF_CHARS); text = i > 0 ? text.slice(0, i) : ''; cut = true; }
  const findings: Finding[] = [];
  const seen = new Set<string>();
  let file = '';
  let skip = false;
  let strongOnly = false;
  let line = 0;
  let files = 0;
  let lines = 0;
  let unparsed = 0;
  const add = (rule: string, title: string, f: string, ln: number, value: string): void => {
    const fingerprint = fingerprintOf(key, rule, f, value);
    if (allowed.has(fingerprint) || seen.has(fingerprint) || findings.length >= MAX_FINDINGS) return;
    seen.add(fingerprint);
    findings.push({ rule, title, file: f, line: ln, fingerprint });
  };
  const setFile = (name: string | null): void => {
    file = name && name.length > 0 && name.length <= 1000 ? name : UNREADABLE_NAME;
    skip = SKIP_FILE.test(file);
    strongOnly = STRONG_ONLY.test(file);
  };
  let newFile = false;
  let keyChecked = false;
  const checkKeyFile = (): void => {
    if (newFile && !keyChecked && file !== UNREADABLE_NAME && KEY_FILE.test(file) && !TEMPLATE_FILE.test(file)) add('key-file', 'a key or login file being added to git', file, 1, file);
    keyChecked = true;
  };
  // The whole line is read, in windows (the diff is capped as a whole, so a line can't be longer than that), and every match in a
  // window is looked at, not only the first, up to the cap on findings.
  const scanLine = (l: string): void => {
    for (let at = 0; at < l.length && findings.length < MAX_FINDINGS; at += WINDOW_STEP) {
      const w = l.slice(at, at + LINE_CHARS);
      for (const r of GLOBAL_RULES) {
        if (strongOnly && r.rule.weak) continue;
        r.re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = r.re.exec(w)) !== null && findings.length < MAX_FINDINGS) {
          if (m[0].length === 0) { r.re.lastIndex++; continue; }
          const value = m[r.rule.group] ?? m[0];
          if (r.rule.weak && !realLooking(value)) continue;
          add(r.rule.id, r.rule.title, file, line, value);
        }
      }
      if (at + LINE_CHARS >= l.length) break;
    }
  };
  // The lines left in the current hunk, on each side, from its @@ header: inside a hunk every "+" line is content, even one whose
  // text starts with "++ " (it reads "+++ ..." and would otherwise pass for the next file's header and switch files mid-hunk).
  let oldLeft = 0;
  let newLeft = 0;
  let next = 0;
  while (next <= text.length) {
    let end = text.indexOf('\n', next);
    if (end < 0) end = text.length;
    const raw = text.slice(next, end);
    next = end + 1;
    if (oldLeft > 0 || newLeft > 0) {
      const c = raw[0];
      if (c === '+' && newLeft > 0) {
        newLeft--;
        line++;
        lines++;
        if (!skip && file) scanLine(raw.slice(1));
        continue;
      }
      if (c === '-' && oldLeft > 0) { oldLeft--; continue; }
      if (c === ' ' && oldLeft > 0 && newLeft > 0) { oldLeft--; newLeft--; line++; continue; }
      if (c === '\\') continue;
      // Anything else ends the hunk (its counts were short of what followed): read the line as before.
      oldLeft = 0;
      newLeft = 0;
    }
    if (raw.startsWith('diff --git ')) {
      const h = headerName(raw.slice(11));
      if (h === null) unparsed++;
      setFile(h);
      files++;
      newFile = false;
      keyChecked = false;
      continue;
    }
    if (raw.startsWith('new file mode')) { newFile = true; checkKeyFile(); continue; }
    if (raw.startsWith('+++ ')) {
      const n = plusName(raw.slice(4));
      if (n === null) unparsed++;
      if (n !== undefined && n !== file) setFile(n);
      continue;
    }
    if (raw.startsWith('Binary files') || raw.startsWith('GIT binary patch')) { unparsed++; continue; }
    if (raw.startsWith('--- ') || raw.startsWith('index ')) continue;
    const h = /^@@ -\d{1,9}(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@/.exec(raw.slice(0, 80));
    if (h) { line = Number(h[2]) - 1; oldLeft = h[1] === undefined ? 1 : Number(h[1]); newLeft = h[3] === undefined ? 1 : Number(h[3]); continue; }
    if (!raw.startsWith('+')) { if (!raw.startsWith('-') && !raw.startsWith('\\')) line++; continue; }
    line++;
    lines++;
    if (skip || !file) continue;
    scanLine(raw.slice(1));
  }
  return { findings, files, lines, cut, unparsed };
}

/** Key files already tracked (by name), from `git ls-files` output: the first 20, and how many there are in all. */
export function trackedKeyFileList(names: string[]): { files: string[]; total: number } {
  const all = names.filter((n) => KEY_FILE.test(n) && !TEMPLATE_FILE.test(n));
  return { files: all.slice(0, 20), total: all.length };
}

/** The first 20 key files already tracked (by name), from `git ls-files` output. */
export const trackedKeyFiles = (names: string[]): string[] => trackedKeyFileList(names).files;
