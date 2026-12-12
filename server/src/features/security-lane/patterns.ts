/**
 * Security lane: the short, tested list of risky code shapes the free pattern check looks for on each edit.
 * Written from scratch for the stack small sites use (PHP, JavaScript and TypeScript, a little Python); none is copied from
 * another tool's rules. Each rule has a plain sentence on why it matters. The check reads one line at a time, so it sees a
 * risky call written across several lines only by its first line, and it can never tell safe from unsafe: a hit says "look
 * here", and no hit never says "safe" (the Help topic says so too).
 *
 * Safety of the regexes: the text is cut before any of them runs (SCAN_CHARS, whole lines only), every line is cut to
 * LINE_CHARS, and every repeat inside a pattern is bounded and not nested, so the time grows in step with the text, never
 * with its square (server/test/features/security-lane.test.ts times a 1 MB input).
 */

export type Lang = 'php' | 'js' | 'py';

export interface Rule {
  id: string;
  /** A few words: what the code does. */
  title: string;
  /** One plain sentence: why it matters. */
  why: string;
  langs: Lang[];
  /** Run on one line (at most LINE_CHARS long). */
  tests: RegExp[];
  /** A line containing any of these is let through (the usual safe wrapper on the same line). */
  unless?: RegExp;
}

const REQ = String.raw`\$_(?:GET|POST|REQUEST|COOKIE)\b`;

export const RULES: readonly Rule[] = [
  {
    id: 'sql-join', title: 'SQL built by joining a value into the text', langs: ['php'],
    why: 'A value that comes from a visitor can change what the query does (SQL injection); use a prepared statement with placeholders instead.',
    tests: [
      new RegExp(String.raw`\b(?:mysqli_query|mysql_query|pg_query|query|exec)\s*\([^)]{0,200}?(?:${REQ}|["']\s*\.\s*\$\w)`),
      // A statement written in double quotes with a variable inside it, or a quoted statement with a variable joined on.
      /"(?:SELECT\b[^"]{0,150}\bFROM|INSERT\s+INTO|UPDATE\s+\w{1,40}\s+SET|DELETE\s+FROM)\b[^"]{0,200}\$\w/i,
      /["'](?:SELECT\b[^"']{0,150}\bFROM|INSERT\s+INTO|UPDATE\s+\w{1,40}\s+SET|DELETE\s+FROM)\b[^;]{0,200}?["']\s*\.\s*\$\w/i,
    ],
    unless: /\b(?:intval|\(int\)|real_escape_string|mysqli_real_escape_string|prepare)\b/,
  },
  {
    id: 'echo-request', title: 'Request input printed without escaping', langs: ['php'],
    why: 'Printing what a visitor sent lets them put their own script into the page (cross-site scripting); wrap it in htmlspecialchars().',
    tests: [new RegExp(String.raw`\b(?:echo|print)\b[^;]{0,120}${REQ}`)],
    unless: /\b(?:htmlspecialchars|htmlentities|intval|\(int\)|json_encode)\b/,
  },
  {
    id: 'eval', title: 'Code run from a string (eval)', langs: ['php', 'js', 'py'],
    why: 'eval runs whatever text it is given as code, so any visitor-controlled text in it takes over the site.',
    tests: [/(?<![.\w$])eval\s*\(/],
  },
  {
    id: 'unserialize-request', title: 'Request data unserialized', langs: ['php'],
    why: 'unserialize on data a visitor controls can run code that the visitor chose; use json_decode instead.',
    tests: [new RegExp(String.raw`\bunserialize\s*\([^)]{0,100}${REQ}`)],
  },
  {
    id: 'include-request', title: 'A file included by a request value', langs: ['php'],
    why: 'Including a file named by the visitor lets them run any file on the server (or one they upload); choose from a fixed list instead.',
    tests: [new RegExp(String.raw`\b(?:include|require)(?:_once)?\b[^;]{0,100}${REQ}`)],
  },
  {
    id: 'weak-password-hash', title: 'md5 or sha1 used on a password', langs: ['php', 'js', 'py'],
    why: 'md5 and sha1 are fast to guess against; store passwords with password_hash (PHP), bcrypt or argon2 instead.',
    tests: [/\b(?:md5|sha1)\s*\([^)]{0,80}pass(?:word|wd)?/i],
  },
  {
    id: 'inner-html', title: 'innerHTML assigned', langs: ['js'],
    why: 'Setting innerHTML from text that is not fully yours lets that text run script in the page; use textContent, or build elements.',
    tests: [/\.innerHTML\s*\+?=(?!=)/],
  },
  {
    id: 'dangerous-html', title: 'dangerouslySetInnerHTML used', langs: ['js'],
    why: 'It puts raw HTML in the page without React\'s protection; make sure the text is cleaned first, or avoid it.',
    tests: [/\bdangerouslySetInnerHTML\b/],
  },
  {
    id: 'shell-variable', title: 'A shell command with a variable inside', langs: ['php', 'js', 'py'],
    why: 'A variable in a shell command can carry extra commands (command injection); pass the arguments as a list, or check the value against a fixed set.',
    tests: [
      /\b(?:exec|shell_exec|system|passthru|popen|proc_open)\s*\([^)]{0,120}\$\w/,
      /\b(?:exec|execSync)\s*\(\s*(?:`[^`]{0,200}\$\{|["'][^"']{0,120}["']\s*\+)/,
      /\bos\.system\s*\(|\bshell\s*=\s*True\b/,
    ],
    unless: /\bescapeshellarg\b/,
  },
  {
    id: 'password-constant', title: 'A password written into the code', langs: ['php', 'js', 'py'],
    why: 'A password in the code is in every copy and every backup of it; keep it in a file outside the web folder, or the server\'s settings.',
    tests: [/\b(?:define\s*\(\s*["'][A-Z_]{0,20}PASS(?:WORD)?[A-Z_]{0,20}["']\s*,|\$?[A-Za-z_]{0,12}pass(?:word|wd)?\w{0,10}\s*=)\s*["'][^"'\s$]{4,60}["']/i],
  },
];

/** File name endings by language. */
const EXT: Record<string, Lang> = {
  php: 'php', phtml: 'php', inc: 'php',
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', vue: 'js', svelte: 'js', html: 'js', htm: 'js',
  py: 'py',
};
export const langOf = (file: string): Lang | null => {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(file);
  return m ? EXT[m[1].toLowerCase()] ?? null : null;
};

/** Code that is somebody else's or made by a tool: not scanned. */
const NOT_OURS = /(?:^|\/)(?:node_modules|vendor|dist|build|\.git|\.claude|\.codeworks|\.next|coverage|bower_components)(?:\/|$)|\.min\.(?:js|css)$|\.d\.ts$/;
export const skipFile = (file: string): boolean => NOT_OURS.test(file.replace(/\\/g, '/'));

/** The most text one scan reads, cut at a whole line, before any pattern runs. */
export const SCAN_CHARS = 200_000;
/** The most of one line a pattern sees. */
export const LINE_CHARS = 400;
export const MAX_LINES = 5000;
export const MAX_HITS = 20;
const MAX_PER_RULE = 3;

export interface Hit { rule: Rule; line: number }

/** The risky lines of `text`, the content of file `file` (its path from the project's top: the skip list is checked against that, never the folders above the project); nothing for a language the list doesn't cover. Never throws. */
export function scanText(file: string, text: string): Hit[] {
  return scanReport(file, text).hits;
}

export interface ScanReport {
  hits: Hit[];
  /** Whether the scan really looked for rule `ruleId` on line `line`. It stops early at the caps (3 hits per rule, MAX_HITS, MAX_LINES,
   *  SCAN_CHARS), so a line past that is unknown: a row there must not be called fixed because this scan didn't report it. */
  seen: (ruleId: string, line: number) => boolean;
}

/** scanText, plus how far the scan really looked, per rule. */
export function scanReport(file: string, text: string): ScanReport {
  const lang = langOf(file);
  if (!lang || skipFile(file)) return { hits: [], seen: () => true };
  let t = text;
  /** The last line every rule was checked on in full (Infinity: the whole text). */
  let allTo = Infinity;
  let partLast = false;
  if (t.length > SCAN_CHARS) {
    const i = t.lastIndexOf('\n', SCAN_CHARS);
    partLast = i <= 0;
    t = i > 0 ? t.slice(0, i) : t.slice(0, SCAN_CHARS);
  }
  const rules = RULES.filter((r) => r.langs.includes(lang));
  const hits: Hit[] = [];
  const per = new Map<string, number>();
  /** Per rule: the line it reached its cap of MAX_PER_RULE hits on; later lines were not checked for it. */
  const ruleTo = new Map<string, number>();
  const lines = t.split('\n', MAX_LINES);
  const read = lines.reduce((n, l) => n + l.length, 0) + lines.length - 1;
  if (t !== text || read < t.length) allTo = partLast ? lines.length - 1 : lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (hits.length >= MAX_HITS) { allTo = Math.min(allTo, i); break; }
    const l = lines[i].length > LINE_CHARS ? lines[i].slice(0, LINE_CHARS) : lines[i];
    for (const r of rules) {
      if ((per.get(r.id) ?? 0) >= MAX_PER_RULE) continue;
      if (r.unless?.test(l)) continue;
      if (r.tests.some((re) => re.test(l))) {
        const n = (per.get(r.id) ?? 0) + 1;
        per.set(r.id, n);
        if (n >= MAX_PER_RULE) ruleTo.set(r.id, i + 1);
        hits.push({ rule: r, line: i + 1 });
        // The other rules were not checked on the rest of this line.
        if (hits.length >= MAX_HITS) { allTo = Math.min(allTo, i); break; }
      }
    }
  }
  return { hits, seen: (ruleId, line) => line <= Math.min(allTo, ruleTo.get(ruleId) ?? Infinity) };
}
