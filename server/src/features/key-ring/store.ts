import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { STATE_DIR } from '../../config.js';
import { readRegularFile } from '../../services/boardWatcher.js';
import { makePrivateDir } from '../../services/sessions.js';
import { cleanCard, cleanDay, KEY_STATES, type KeyCard, type KeyInput, type KeyState } from './card.js';

/**
 * Key ring: where the cards live. One private file per project in CodeWorks' own state folder
 * (STATE_DIR/console-keys, folder 0700, files 0600), named by a hash of the project's real path, written as a new file
 * renamed into place, never through a link. Never in the project's folder: a session can write there, and could forge or
 * erase a card. Cards outlive the console job History's cap; each keeps its job's id so the tab can name the job.
 *
 * The cards say where keys are, never what they are (card.ts refuses anything that reads like a value). Even so, the list
 * is a map of where a project's keys live: it is read only through the owner's routes (routes.ts), never sent to a
 * session.
 */

export const KEYS_DIR = path.join(STATE_DIR, 'console-keys');
/** The most cards one project keeps. Past it the oldest cards marked rotated or deleted go first; with none of those, a new card is refused. */
export const MAX_CARDS = 500;
/** A file bigger than this reads as empty (500 full cards are well under it). */
const MAX_FILE = 4 * 1024 * 1024;

/**
 * A project's file as read: the cards that pass every check, and `hidden`, the entries that don't (a file changed by hand,
 * or a card from before a check grew stricter). Hidden entries are never listed or sent anywhere, but they are written
 * back as they were, so a later save never erases a card nobody chose to remove.
 */
interface KeysFile { v: 1; project: string; next: number; cards: KeyCard[]; hidden: unknown[]; unreadable?: true }

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const hex16 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const emptyFile = (project: string): KeysFile => ({ v: 1, project, next: 1, cards: [], hidden: [] });
/**
 * A file that is there but could not be read or did not parse (a hand edit gone wrong, a failed open, a second hard link, too
 * big): it lists nothing, and nothing is ever written over it, since the cards in it would be lost for good.
 */
const unreadableFile = (project: string): KeysFile => ({ ...emptyFile(project), unreadable: true });
/** Thrown before any write over an unreadable file. */
const mustBeReadable = (data: KeysFile) => {
  if (data.unreadable) throw httpError(409, "This project's Key ring file could not be read, so nothing was recorded and the file was left as it is. Tell the owner in your reply: the file in CodeWorks' private state folder (console-keys) needs looking at.");
};
const cardNo = (c: KeyCard) => Number(c.id.slice(1));

/** A folder reached through no link: lstat says folder, and its real path is its path. */
function realFolder(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === path.resolve(dir); } catch { return false; }
}

/** The file's text read back: the project it names must be the one asked for, and every card is checked again. */
export function parseKeysFile(raw: string, project: string): KeysFile {
  let x: unknown;
  try { x = JSON.parse(raw); } catch { return unreadableFile(project); }
  if (!x || typeof x !== 'object') return unreadableFile(project);
  const o = x as Partial<KeysFile>;
  if (o.v !== 1 || o.project !== project || !Array.isArray(o.cards)) return unreadableFile(project);
  const cards: KeyCard[] = [];
  const hidden: unknown[] = [];
  const seen = new Set<string>();
  let top = 0;
  for (const c of o.cards.slice(0, MAX_CARDS * 2)) {
    // Every id in the file counts, hidden or not, so a new card never takes a hidden card's id.
    const rawId = c && typeof c === 'object' ? (c as { id?: unknown }).id : undefined;
    if (typeof rawId === 'string' && /^r\d{1,6}$/.test(rawId)) top = Math.max(top, Number(rawId.slice(1)));
    const card = cleanCard(c);
    // A second entry with an id already taken is kept too, hidden, rather than lost at the next save.
    if (card && !seen.has(card.id)) { seen.add(card.id); cards.push(card); } else hidden.push(c);
  }
  const next = typeof o.next === 'number' && Number.isInteger(o.next) && o.next > top && o.next < 1e6 ? o.next : top + 1;
  return { v: 1, project, next, cards, hidden: hidden.slice(0, MAX_CARDS) };
}

/** Newest first. */
const newestFirst = (cards: KeyCard[]) => [...cards].sort((a, b) => b.createdAt - a.createdAt || cardNo(b) - cardNo(a));

export class KeyRing {
  dir: string;
  clock: () => number = () => Date.now();
  /** The last parse of each file, kept while its size, change time and inode stay the same (the list is read often). */
  private cache = new Map<string, { size: number; mtimeMs: number; ino: number; data: KeysFile }>();

  constructor(o: { dir?: string } = {}) { this.dir = path.resolve(o.dir ?? KEYS_DIR); }

  fileFor(real: string): string { return path.join(this.dir, `${hex16(real)}.json`); }

  /** The project's cards: none when the file is missing, a link, not a plain file, too big or not valid (all but missing marked unreadable). */
  private read(real: string): KeysFile {
    const file = this.fileFor(real);
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch (e) { this.cache.delete(file); return (e as NodeJS.ErrnoException).code === 'ENOENT' ? emptyFile(real) : unreadableFile(real); }
    if (!st.isFile() || st.size > MAX_FILE || !realFolder(path.dirname(file))) return unreadableFile(real);
    const c = this.cache.get(file);
    if (c && c.size === st.size && c.mtimeMs === st.mtimeMs && c.ino === st.ino) return structuredClone(c.data);
    const buf = readRegularFile(file, MAX_FILE);
    const data = buf ? parseKeysFile(buf.toString('utf8'), real) : unreadableFile(real);
    if (buf) this.cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, data: structuredClone(data) });
    return data;
  }

  private write(data: KeysFile) {
    makePrivateDir(this.dir);
    if (!realFolder(this.dir)) throw httpError(409, `CodeWorks can't save the Key ring: ${this.dir} is a link, or not a folder.`);
    if ((fs.statSync(this.dir).mode & 0o777) !== 0o700) fs.chmodSync(this.dir, 0o700);
    const file = this.fileFor(data.project);
    this.cache.delete(file);
    const json = JSON.stringify({ v: data.v, project: data.project, next: data.next, cards: [...data.cards, ...data.hidden] });
    if (Buffer.byteLength(json) > MAX_FILE) throw httpError(413, "This project's Key ring is full, so nothing was recorded.");
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left */ } throw e; }
  }

  /** The project's cards, newest first. */
  list(real: string): KeyCard[] { return newestFirst(this.read(real).cards); }

  /** Throws (413, written for Claude) when a new card could not be kept: the project holds MAX_CARDS still in use. */
  mustHaveRoom(real: string): void {
    const data = this.read(real);
    mustBeReadable(data);
    if (data.cards.length >= MAX_CARDS && !data.cards.some((c) => c.state !== 'active')) {
      throw httpError(413, `This project's Key ring holds ${MAX_CARDS} keys still in use, so nothing was recorded. Tell the owner in your reply: they can mark old keys rotated or deleted in the Dev Console's Keys tab.`);
    }
  }

  /**
   * A new card from a checked console_key call. Room is made by letting go of the oldest rotated or deleted cards. The card
   * as it will be saved is read back through cleanCard first, the check every later read makes: a card that would not be
   * shown is refused here (400) instead of being saved and never listed.
   */
  add(real: string, input: KeyInput, from: { jobId: string; sessionId: string }, now = this.clock()): KeyCard {
    this.mustHaveRoom(real);
    const data = this.read(real);
    mustBeReadable(data);
    while (data.cards.length >= MAX_CARDS) {
      const old = data.cards.filter((c) => c.state !== 'active').sort((a, b) => a.createdAt - b.createdAt || cardNo(a) - cardNo(b))[0];
      if (!old) break;
      data.cards = data.cards.filter((c) => c !== old);
    }
    const card: KeyCard = {
      id: `r${data.next}`, jobId: from.jobId, sessionId: from.sessionId, ...input,
      rotateBySetBy: input.rotateBy ? 'helper' : null, state: 'active', createdAt: now,
    };
    if (!cleanCard(card)) throw httpError(400, 'That card could not be kept as it is (one of its fields reads like a key or a password, or is not valid), so nothing was recorded. Reword it and call again.');
    data.next += 1;
    data.cards.push(card);
    this.write(data);
    return card;
  }

  /** The project's file as it is now, to put back with restore() (a card added, then its job's History line refused). */
  snapshot(real: string): Readonly<KeysFile> { return structuredClone(this.read(real)); }

  /**
   * Put the project's file back as snapshot() read it: the card just added goes, and any old rotated or deleted card that
   * add() let go of to make room comes back. A project that had no file gets an empty one.
   */
  restore(real: string, snap: Readonly<KeysFile>): void {
    if (snap.project !== real) throw httpError(500, 'That Key ring snapshot is of another project.');
    mustBeReadable(snap as KeysFile);
    this.write(structuredClone(snap) as KeysFile);
  }

  /**
   * The owner's edit of one card: its rotate-by day (a YYYY-MM-DD day, or null for "not set") and/or what became of the key.
   * Nothing else on a card changes: what the helper recorded stays as it recorded it.
   */
  edit(real: string, id: unknown, b: { rotateBy?: unknown; state?: unknown }, now = this.clock()): KeyCard {
    const data = this.read(real);
    const card = typeof id === 'string' ? data.cards.find((c) => c.id === id) : undefined;
    if (!card) throw httpError(404, 'That key is not in this project\'s Key ring any more. Reload the list.');
    if (b.rotateBy === undefined && b.state === undefined) throw httpError(400, 'Say what to change: the rotate-by day or what became of the key.');
    if (b.rotateBy !== undefined) {
      if (b.rotateBy === null || b.rotateBy === '') { card.rotateBy = null; card.rotateWhy = ''; card.rotateBySetBy = null; } else {
        const day = cleanDay(b.rotateBy);
        if (!day) throw httpError(400, 'The rotate-by day is a date written YYYY-MM-DD, between 2000 and 2100.');
        card.rotateBy = day;
        card.rotateWhy = '';
        card.rotateBySetBy = 'owner';
      }
    }
    if (b.state !== undefined) {
      if (!(KEY_STATES as readonly unknown[]).includes(b.state)) throw httpError(400, `What became of the key is one of ${KEY_STATES.join(', ')}.`);
      card.state = b.state as KeyState;
    }
    card.editedAt = now;
    this.write(data);
    return card;
  }

  /** Delete project: the project's file goes. Nothing there: nothing to do. */
  erase(real: string): void {
    for (const p of new Set([real, (() => { try { return fs.realpathSync(real); } catch { return real; } })()])) {
      const file = this.fileFor(p);
      try { if (fs.lstatSync(file).isFile()) fs.rmSync(file, { force: true }); } catch { /* not there */ }
    }
  }
}

const instances = new WeakMap<object, KeyRing>();
/** The one Key ring of a CodeWorks (tests set its `dir` to a folder of their own). */
export function keyRing(ctx: Ctx): KeyRing {
  let k = instances.get(ctx);
  if (!k) { k = new KeyRing(); instances.set(ctx, k); }
  return k;
}
