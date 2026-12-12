import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../../lib/setup.js';

/**
 * The consent step's two files, in CodeWorks' data folder:
 *
 * - consent.json: the notice, as the school's privacy office wrote it. Put there by whoever sets the server up (on a
 *   rented server the owner's side delivers it; by hand otherwise); CodeWorks never writes or edits it, and ships no
 *   sample wording:
 *     {"version":"2026-fall-1","title":"Before you start","text":"…","contact":"your teacher, or privacy@school.example"}
 *   `version` names this wording (letters, digits, . _ -); `text` is shown exactly as written, as plain text; `title` and
 *   `contact` (who to ask when you don't agree) are optional.
 * - consent-record.json: one entry per agreement: which version, a sha256 of the text shown, when, and the one email this
 *   server's Cloudflare Access lets in (none behind a private door). Never a password, a key or a Claude sign-in.
 *
 * Both are read with size limits before any parsing or pattern runs over them, never through a link.
 */

export const WORDING_FILE = 'consent.json';
export const RECORD_FILE = 'consent-record.json';
/** The most consent.json may be (bytes): checked before anything reads it. */
export const MAX_WORDING_BYTES = 256 * 1024;
/** The most the notice's text may be (characters). */
export const MAX_TEXT = 64 * 1024;
/** The most entries the record keeps (the oldest go). */
export const MAX_ENTRIES = 200;
const MAX_RECORD_BYTES = 512 * 1024;

export interface Wording { version: string; title: string | null; text: string; contact: string | null; sha256: string }
export interface RecordEntry { version: string; sha256: string; agreedAt: string; email: string | null }

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Control characters other than tab, line feed and carriage return (one character class: linear on any length). */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** No line breaks at all (title, contact). */
const ANY_CONTROL = /[\u0000-\u001f\u007f]/;

/** consent.json's text, checked: anything off gives a reason in plain words. */
export function parseWording(raw: string): { wording: Wording } | { error: string } {
  if (raw.length > MAX_WORDING_BYTES) return { error: `consent.json is over ${MAX_WORDING_BYTES / 1024} KB` };
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return { error: 'consent.json is not valid JSON' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: 'consent.json must be an object' };
  const o = j as Record<string, unknown>;
  const extra = Object.keys(o).find((k) => !['version', 'title', 'text', 'contact'].includes(k));
  if (extra) return { error: `consent.json holds "${extra.slice(0, 40)}", which is not version, title, text or contact` };
  if (typeof o.version !== 'string' || !VERSION_RE.test(o.version)) return { error: 'consent.json needs a version: 1 to 64 letters, digits, dots, dashes or underscores' };
  if (typeof o.text !== 'string' || o.text.trim() === '') return { error: 'consent.json needs the text of the notice' };
  if (o.text.length > MAX_TEXT) return { error: `the notice's text is over ${MAX_TEXT} characters` };
  if (CONTROL.test(o.text)) return { error: 'the notice\'s text holds a control character' };
  const short = (v: unknown, name: string, max: number): string | null | { error: string } => {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || v.length > max || ANY_CONTROL.test(v)) return { error: `consent.json's ${name} must be one line of at most ${max} characters` };
    return v.trim() || null;
  };
  const title = short(o.title, 'title', 120);
  if (title && typeof title === 'object') return title;
  const contact = short(o.contact, 'contact', 200);
  if (contact && typeof contact === 'object') return contact;
  const text = o.text.replace(/\r\n?/g, '\n');
  return { wording: { version: o.version, title: title as string | null, text, contact: contact as string | null, sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex') } };
}

/** A small file of the data folder, read whole: never through a link, never one over `max` bytes. Null when there is none. */
function readSmall(file: string, max: number): { text: string; key: string } | { error: string } | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    return { error: code === 'ELOOP' ? `${path.basename(file)} is a link, which is never followed` : `${path.basename(file)} can't be read` };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { error: `${path.basename(file)} is not a plain file` };
    if (st.size > max) return { error: `${path.basename(file)} is over ${Math.round(max / 1024)} KB` };
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) { const n = fs.readSync(fd, buf, got, st.size - got, got); if (n <= 0) break; got += n; }
    return { text: buf.subarray(0, got).toString('utf8'), key: `${st.ino}:${st.mtimeMs}:${st.size}` };
  } finally { fs.closeSync(fd); }
}

let wordingCache: { dir: string; key: string; result: { wording: Wording } | { error: string } } | null = null;
/** The notice on this server: null when there is none (no consent step), else the wording or why it can't be used. */
export function readWording(dataDir: string): { wording: Wording } | { error: string } | null {
  const r = readSmall(path.join(dataDir, WORDING_FILE), MAX_WORDING_BYTES);
  if (r === null) { wordingCache = null; return null; }
  if ('error' in r) return r;
  if (wordingCache && wordingCache.dir === dataDir && wordingCache.key === r.key) return wordingCache.result;
  const result = parseWording(r.text);
  wordingCache = { dir: dataDir, key: r.key, result };
  return result;
}

/** The agreements so far ([] when there are none); an error when the file is there but can't be used. */
export function readRecord(dataDir: string): { entries: RecordEntry[] } | { error: string } {
  const r = readSmall(path.join(dataDir, RECORD_FILE), MAX_RECORD_BYTES);
  if (r === null) return { entries: [] };
  if ('error' in r) return r;
  try {
    const j = JSON.parse(r.text) as { entries?: unknown };
    if (!j || !Array.isArray(j.entries)) return { error: `${RECORD_FILE} has no list of entries` };
    const entries: RecordEntry[] = [];
    for (const e of j.entries) {
      if (!e || typeof e !== 'object') continue;
      const x = e as Record<string, unknown>;
      if (typeof x.version !== 'string' || typeof x.sha256 !== 'string' || typeof x.agreedAt !== 'string') continue;
      entries.push({ version: x.version, sha256: x.sha256, agreedAt: x.agreedAt, email: typeof x.email === 'string' ? x.email : null });
    }
    return { entries };
  } catch { return { error: `${RECORD_FILE} is not valid JSON` }; }
}

/** Whether this exact text (by its sha256) has been agreed to on this server. */
export function agreedTo(dataDir: string, sha256: string): boolean {
  const r = readRecord(dataDir);
  return 'entries' in r && r.entries.some((e) => e.sha256 === sha256);
}

/** Adds one agreement (the file written whole, owner-only); the oldest go past MAX_ENTRIES. */
export function addRecord(dataDir: string, entry: RecordEntry): RecordEntry[] {
  const r = readRecord(dataDir);
  if ('error' in r) throw new Error(`${r.error}; the agreement was not saved`);
  const entries = [...r.entries, entry].slice(-MAX_ENTRIES);
  writeAtomic(path.join(dataDir, RECORD_FILE), JSON.stringify({ entries }, null, 2) + '\n');
  return entries;
}

/**
 * True facts CodeWorks shows under the school's notice (it writes and keeps these, never the school's text). Each holds on
 * every CodeWorks server.
 */
export const FACTS: readonly string[] = [
  'Anyone with administrator access to this server (root, or an account that can use sudo) can read everything on it: your projects, your Claude Code sessions and what they keep.',
  `CodeWorks keeps your agreement in a file on this server (${RECORD_FILE}): which notice you saw, when you agreed and, on a server reached through Cloudflare Access, the one email address it lets in. Whoever looks after the server can read it, and anyone with administrator access could change it.`,
  'CodeWorks did not write the notice above and does not say it meets any law: it shows it exactly as it was given.',
];
