import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import { looksSecret } from '../lib/secretish.js';
import { maskSecrets } from './control/box.js';
import { secretPathsFor } from './mods/review.js';

/**
 * One step of Claude's, opened from the Conversation window (a tap: a touch screen has no hover): what it was asked to do
 * and what came back. Tool output can hold anything, keys and passwords included, and the Conversation window is a page
 * that stays open, so nothing reaches it from here without going through shownStep:
 *  - only the tools named in KNOWN_TOOLS open at all: anything else (an MCP tool, a tool added later) shows its name and no more;
 *  - a step whose input, or the folder it ran in, names a file or folder that holds keys (the mods' list: services/mods/review.ts
 *    secretPathsFor, this computer's own key files included) has its output withheld whole, and so has one with input too long,
 *    too deep or too many to search: every doubt about the input fails closed, in one place (searchable);
 *  - everything else is masked (maskSecrets: key shapes, NAME=value, headers, logins in URLs) and then read line by line
 *    (looksSecret, SECRET_LINE): a line that still looks like a key is replaced. Over-hiding is fine; leaking isn't;
 *  - only named input fields are shown, never a file's new contents;
 *  - it is cut to whole lines, at most SHOWN_CHARS, so half a key can't survive a cut.
 * This is a safety net against accidents, not a wall: a Claude that set out to hide a key from it could (a copy to /tmp read in
 * a later step, a name built in a variable).
 * A step is looked up by its tool call's id in this session's own log; a path from the browser is never read. Nothing here
 * is logged or stored, and the answer is never cached (routes/history.ts).
 */
export interface StepField { label: string; value: string }
export interface StepDetail {
  name: string;
  fields: StepField[];
  output: string;
  failed: boolean;
  /** Lines were left out of the middle. */
  cut: boolean;
  /** Why the output isn't shown. */
  withheld?: string;
}
export interface RawStep {
  name: string; input: Record<string, unknown>; output: string; failed: boolean; done: boolean;
  /** Where Claude was when it ran (the log says): `cd ~/.ssh` in one step, `cat *` in the next. */
  cwd?: string;
}

const SHOWN_CHARS = 16_000;
/** Longer lines are replaced before anything reads them: one long line of the right text takes maskSecrets' patterns minutes. */
const MAX_LINE = 1000;
/** What is read of an output at all (the start and the end, in whole lines). */
const READ_CHARS = 32_000;
/** The longest input string searched for key files, and the most strings. More withholds the step. */
const SEARCH_CHARS = 64_000;
const SEARCH_STRINGS = 5000;
/** A file-writing tool's own text: never shown, and it can be huge. A string, or it counts as input. */
const FILE_TEXT: Record<string, Set<string>> = { Write: new Set(['content']), Edit: new Set(['new_string', 'old_string']), NotebookEdit: new Set(['new_source']) };
const HIDDEN_LINE = '[hidden: this line looks like it holds a key or password]';
const LONG_LINE = '[hidden: a very long line]';
export const WITHHELD = 'Hidden: this step touched a file that can hold keys or passwords, so CodeWorks doesn\'t show what came back.';
export const NOT_KNOWN = 'Hidden: CodeWorks opens only the steps of tools it knows, and this is another kind.';
/** The tools whose input and output CodeWorks knows the shape of. */
const KNOWN_TOOLS = new Set(['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Skill', 'TodoWrite', 'ToolSearch']);
/** The input fields worth showing, by what a person calls them. A file's new contents (content, old_string…) are not. */
const FIELDS: Array<[string, string]> = [
  ['command', 'Command'], ['description', 'Description'], ['file_path', 'File'], ['notebook_path', 'File'], ['path', 'Folder'], ['pattern', 'Pattern'],
  ['glob', 'Files'], ['url', 'Address'], ['query', 'Search'], ['subagent_type', 'Helper'], ['prompt', 'Instructions'], ['skill', 'Skill'],
];

/**
 * CodeWorks' own key files, by name: `cd ~ && cat .codeworks/hook-auth-header` names no whole path.
 */
const DATA_FILES = ['hook-auth-header', 'password.hash', 'google-login.json', 'openclaw-pin.json', 'xvfb.auth', 'codeworks.db', 'proxy-secret', 'editor-token', '.codeworks/ssh/', '.codeworks/boxes/', '.codeworks/dos/', '.codeworks/databases/'];

/**
 * The list to search step input for. `.codeworks` alone is every project's own notes folder, not CodeWorks' keys, so the bare
 * word is left out; the data folder is still matched by its full path (see `spelled`, for ~ and $HOME) and by DATA_FILES.
 */
const secretWords = () => [...secretPathsFor(os.homedir()).filter((w) => w !== '.codeworks'), ...DATA_FILES].map((w) => w.toLowerCase());
const KEY_FILE = /(?:^|[^\w.-])(?:\.pgpass|\.htpasswd|\.my\.cnf|\.env(?:rc)?(?:\.[\w-]+)*|[\w.-]{1,255}\.env|[\w.-]{1,255}\.(?:pem|p12|pfx|jks|keystore|key)(?:\.[\w-]+)*|secrets?\.[a-z]{2,5}|credentials(?:\.[a-z]{2,5})?)(?![\w.-])/i;

/** A path as the shell would read it, as far as text can tell: quotes gone, the home folder written out (the list holds full paths). */
function spelled(text: string, home = os.homedir()): string {
  return text.replace(/["'\\]/g, '').replace(/\$\{HOME\}|\$HOME\b/g, home).replace(/(^|[^\w/.-])~[\w-]*(?=\/|$|[^\w/.-])/g, `$1${home}`)
    .replace(/\/(?:\.\/)+/g, '/').replace(/\/{2,}/g, '/');
}

/** The part of each glob before its first wildcard: `~/.ss*` can't name .ssh by the text alone, but it can start it. */
const globStarts = (t: string) => t.split(/[\s;|&()<>=`]+/).filter((w) => /[*?[]/.test(w)).map((w) => w.split(/[*?[]/)[0]).filter((p) => p.length >= 3);

/** Does this text name a file or folder that holds keys? */
export function touchesSecret(text: string, words = secretWords()): boolean {
  const t = spelled(text).toLowerCase();
  if (KEY_FILE.test(text) || KEY_FILE.test(t) || words.some((w) => t.includes(w))) return true;
  // From the home folder a bare .codeworks is CodeWorks' own folder, not a project's notes.
  if (/\bcd(?:\s+--)?\s+(?:\S*\/)?(?:home\/[\w-]+|root)\/?\s*(?:&&|;|\||$)/.test(t.replace(os.homedir().toLowerCase(), '/home/me')) && t.includes('.codeworks')) return true;
  return globStarts(t).some((p) => words.some((w) => w.startsWith(p)));
}

/** Stands for what is nested too deep to read: longer than anything searched, so it withholds the step. */
const TOO_DEEP = 'x'.repeat(SEARCH_CHARS + 1);

/** Every string in a tool call's input, names of keys too, however deep, as written (not as JSON, which would escape them). */
function stringsIn(v: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof v === 'string') out.push(v);
  else if (v && typeof v === 'object' && depth >= 12) out.push(TOO_DEEP);
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out, depth + 1);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); stringsIn(x, out, depth + 1); }
  return out;
}

/** Lines that hold a secret by what they are, which masks that look for key shapes miss. */
const SECRET_LINE = [
  /^[0-9a-f]{6,8}:?\s+(?:[0-9a-f]{2,4}\s+){3,}/i, // xxd, hexdump
  /^[0-7]{7}(?:\s+[0-7a-f]{2,6}){3,}/i, // od
  /^\s*(?:[0-9a-f]{2}\s+){8,}/i, // bytes in hex, no offset
  /\bdefine\s*\(\s*['"][^'"]*(?:PASS|SECRET|KEY|TOKEN|SALT)[^'"]*['"]\s*,\s*['"][^'"]+['"]/i, // PHP config files
  /^\s*(?:machine\s+\S+\s+)?(?:login\s+\S+\s+)?password\s+\S+\s*$/i, // .netrc
  /^[^\s:]+:(?:\d+|\*):[^\s:]+:[^\s:]+:\S+$/, // .pgpass
  /^[\w.-]+:\$(?:apr1|2[aby]|[156y])\$/, // htpasswd, shadow
  /^[\w.-]+:[./A-Za-z0-9]{13}$/, // htpasswd, old crypt
  /<(?:\w+:)?(?:password|passwd|secret|token|api-?key)>[^<]+</i, // XML: Maven settings and the like
  /\b(?:name|key)\s*=\s*(?:["'][^"']*(?:pass|secret|token|key)[^"']*["']|••••)\s+value\s*=\s*["'][^"']+["']/i, // XML attributes (maskSecrets may have had the name)
];
/**
 * A line of nothing but a key's alphabet: a key or base64 shown a piece at a time. Any bare run of hex (a git hash on a line of
 * its own goes too: over-hiding is fine, and a 64-digit key looks just like a sha256), or letters with digits or base64's + and
 * =. Not lower-case-word names, and not paths: several / with no piece mixing capitals and digits.
 */
const keyPiece = (l: string) => {
  const t = l.trim().replace(/^\/?\.+\/?/, '');
  if (t.length < 20 || !/^[A-Za-z0-9+/=_-]+$/.test(t)) return false;
  if (/^[0-9a-f]+$/i.test(t)) return true;
  if (/^[a-z]+(?:[-_][a-z0-9]+)+$/.test(t)) return false;
  const parts = t.split('/');
  if (parts.length > 2 && parts.every((p) => !(/\d/.test(p) && /[A-Z]/.test(p)))) return false;
  return /[A-Za-z]/.test(t) && /[\d+=]/.test(t);
};
/**
 * Read shows a file with a number on each line, grep its own (file:12:, file-12-, or just file), nl and editors theirs: the
 * patterns above are for the line itself.
 */
const unnumbered = (l: string) => l.replace(/^(?:[^\s:]+[:-])?\s*\d+(?:→|\t|:|-|\s+\|?\s*)/, '').trim();
const unnamed = (l: string) => l.replace(/^[^\s:]+:/, '').trim();
const secretLine = (l: string) => [...new Set([l, l.trim(), unnumbered(l), unnamed(l)])].some((x) => looksSecret(x) || keyPiece(x) || SECRET_LINE.some((r) => r.test(x)));

/** A piece of text with what looks secret taken out. Long lines go first: see MAX_LINE. */
export function redact(text: string): string {
  const short = text.split('\n').map((l) => (l.length > MAX_LINE ? LONG_LINE : l)).join('\n');
  return maskSecrets(short).split('\n').map((l) => (l !== LONG_LINE && secretLine(l) ? HIDDEN_LINE : l)).join('\n');
}

/** Whole lines only, at most `max`: the start, and the end when there's room. Half a key can't survive it. */
function cutLines(text: string, max = SHOWN_CHARS): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const lines = text.split('\n');
  const head: string[] = [], tail: string[] = [];
  let used = 0;
  for (const l of lines) { if (used + l.length + 1 > max * 0.75) break; head.push(l); used += l.length + 1; }
  for (let i = lines.length - 1; i >= head.length; i--) { if (used + lines[i].length + 1 > max) break; tail.unshift(lines[i]); used += lines[i].length + 1; }
  return { text: [...head, '…', ...tail].join('\n'), cut: true };
}

/**
 * Can this step's input be vouched for? The one gate: the list below is everything the step named, counted from the top of its
 * input the same way for every check. A file-writing tool's own text escapes only the limits on size: the start of it is searched
 * too. Anything else is in the list, or the step is hidden.
 */
function searchable(raw: RawStep, words: string[]): boolean {
  const text = FILE_TEXT[raw.name];
  const named = Object.fromEntries(Object.entries(raw.input).filter(([k, v]) => !(typeof v === 'string' && text?.has(k))));
  const all = [...stringsIn(named), raw.cwd ?? ''];
  const fileText = Object.entries(raw.input).flatMap(([k, v]) => (typeof v === 'string' && text?.has(k) ? [v.slice(0, SEARCH_CHARS)] : []));
  // Run from the home folder, a bare .codeworks is CodeWorks' own folder, not a project's notes.
  if (raw.cwd === os.homedir() && all.some((t) => t.includes('.codeworks'))) return false;
  return all.length <= SEARCH_STRINGS && all.every((t) => t.length <= SEARCH_CHARS) && ![...all, ...fileText].some((t) => touchesSecret(t, words));
}

/** The step as the Conversation window may show it. */
export function shownStep(raw: RawStep, words = secretWords()): StepDetail {
  if (!KNOWN_TOOLS.has(raw.name)) return { name: raw.name, fields: [], output: '', failed: raw.failed, cut: false, withheld: NOT_KNOWN };
  const fields: StepField[] = [];
  for (const [key, label] of FIELDS) {
    const v = raw.input[key];
    if (typeof v === 'string' && v.trim()) fields.push({ label, value: cutLines(redact(cutLines(v, 8000).text), 4000).text });
  }
  if (!searchable(raw, words)) return { name: raw.name, fields, output: '', failed: raw.failed, cut: false, withheld: WITHHELD };
  const read = cutLines(raw.output, READ_CHARS);
  const { text, cut } = cutLines(redact(read.text));
  return { name: raw.name, fields, output: text, failed: raw.failed, cut: cut || read.cut };
}

/** The text of a tool result: its text blocks; a picture counts for a word. */
export function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b: { type?: string; text?: string }) => (b?.type === 'text' ? b.text ?? '' : b?.type === 'image' ? '[a picture]' : '')).filter(Boolean).join('\n');
}


function readLine(line: string, id: string): { use?: { name: string; input: Record<string, unknown>; cwd?: string }; result?: { text: string; failed: boolean } } | null {
  let d: { type?: string; isSidechain?: boolean; cwd?: unknown; message?: { content?: unknown } };
  try { d = JSON.parse(line) as typeof d; } catch { return null; }
  if (d.isSidechain || (d.type !== 'user' && d.type !== 'assistant')) return null;
  const content = Array.isArray(d.message?.content) ? d.message.content as Array<Record<string, unknown>> : [];
  for (const c of content) {
    if (c.type === 'tool_use' && c.id === id) return { use: { name: String(c.name ?? ''), input: (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>, ...(typeof d.cwd === 'string' ? { cwd: d.cwd } : {}) } };
    if (c.type === 'tool_result' && c.tool_use_id === id) return { result: { text: resultText(c.content), failed: c.is_error === true } };
  }
  return null;
}

/** A step in a log file, read line by line so a long session's log isn't all held at once. */
export async function findStep(file: string, id: string): Promise<RawStep | null> {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let step: RawStep | null = null;
  try {
    for await (const line of rl) {
      if (!line.includes(id)) continue;
      const r = readLine(line, id);
      if (r?.use) step = { ...r.use, output: '', failed: false, done: false };
      else if (r?.result && step) { step.output = r.result.text; step.failed = r.result.failed; step.done = true; break; }
    }
  } finally { rl.close(); stream.destroy(); }
  return step;
}

const maskedLabels = new Map<string, string>();
/** A step's one-line label, masked: it can carry a whole command ("Running: mysql -phunter2 db"). Read on every refresh, so kept. */
export function maskedLabel(text: string): string {
  let m = maskedLabels.get(text);
  if (m === undefined) {
    m = redact(cutLines(text, 8000).text);
    if (maskedLabels.size >= 20_000) maskedLabels.clear();
    maskedLabels.set(text, m);
  }
  return m;
}
