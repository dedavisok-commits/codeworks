import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import { readRegularFile } from '../../services/boardWatcher.js';
import { makePrivateDir } from '../../services/sessions.js';

/**
 * Handoff Desk: where the requests wait. One private file in CodeWorks' own state folder
 * (STATE_DIR/handoff-desk/desk.json, folder 0700, file 0600), written as a new file renamed into place, never through a
 * link. Never in a project's folder: a session can write there, and could forge a request or change one the owner is
 * reading. A request leaves the file when the owner sends it, dismisses it, or it expires: the Desk shows only what waits
 * on his press, never a history.
 *
 * Every text here was masked (lib/redactCut.ts) before it was saved, and is checked again when it is read back.
 */

export const DESK_DIR = path.join(STATE_DIR, 'handoff-desk');
/** The longest title, in characters (one line). */
export const MAX_TITLE = 200;
/**
 * The longest prompt, in characters. Up next takes a job of up to 20,000 (services/upNext.ts MAX_JOB); the line saying
 * where the request came from goes in front of it, so the prompt keeps 500 of those for that line.
 */
export const MAX_PROMPT = 19_500;
/** Requests one session may have waiting at once. */
export const MAX_PER_SESSION = 10;
/** Requests waiting in all. */
export const MAX_WAITING = 100;
/** A request nobody sent or dismissed goes after this long. */
export const EXPIRE_MS = 7 * 24 * 3600_000;
/** A file bigger than this reads as empty (100 full requests are well under it). */
const MAX_FILE = 8 * 1024 * 1024;

export interface DeskEnd {
  /** The project's folder name, as Home shows it. */
  project: string;
  /** The project folder's real path. */
  projectPath: string;
}
export interface DeskFrom extends DeskEnd {
  /** The session that dropped it (as CodeWorks knows it, never as the request says). */
  sessionId: string;
  /** Its pane, when CodeWorks started it. */
  tmux?: string;
}
export interface DeskRequest {
  /** 'h1', 'h2', ... */
  id: string;
  from: DeskFrom;
  to: DeskEnd;
  title: string;
  prompt: string;
  /** Masking changed the text the session gave (a key or a password was hidden). */
  masked: boolean;
  addedAt: number;
  /** When the owner last saved an edit. */
  editedAt?: number;
  expiresAt: number;
}
interface DeskFile { v: 1; next: number; requests: DeskRequest[] }

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const emptyFile = (): DeskFile => ({ v: 1, next: 1, requests: [] });
const unreadable = () => httpError(503, "CodeWorks couldn't read the Handoff Desk's file just now, so nothing was saved (the requests waiting there are kept). Try again in a moment.");
const isStr = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;
const isAbs = (x: unknown): x is string => isStr(x, 4096) && path.isAbsolute(x) && !x.includes('\0');
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;

/** One request as read back from the file: every field checked, or null (a file changed by hand). */
export function cleanRequest(x: unknown): DeskRequest | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const from = r.from as Record<string, unknown> | undefined;
  const to = r.to as Record<string, unknown> | undefined;
  if (!isStr(r.id, 12) || !/^h\d{1,6}$/.test(r.id)) return null;
  if (!from || typeof from !== 'object' || !to || typeof to !== 'object') return null;
  if (!isStr(from.sessionId, 64) || !from.sessionId || !isStr(from.project, 255) || !isAbs(from.projectPath)) return null;
  if (from.tmux !== undefined && !isStr(from.tmux, 128)) return null;
  if (!isStr(to.project, 255) || !isAbs(to.projectPath)) return null;
  if (!isStr(r.title, MAX_TITLE) || !r.title || !isStr(r.prompt, MAX_PROMPT + 200) || !r.prompt) return null;
  if (!isTime(r.addedAt) || !isTime(r.expiresAt) || (r.editedAt !== undefined && !isTime(r.editedAt))) return null;
  return {
    id: r.id,
    from: { sessionId: from.sessionId, ...(typeof from.tmux === 'string' ? { tmux: from.tmux } : {}), project: from.project, projectPath: from.projectPath },
    to: { project: to.project, projectPath: to.projectPath },
    title: r.title, prompt: r.prompt, masked: r.masked === true, addedAt: r.addedAt,
    ...(typeof r.editedAt === 'number' ? { editedAt: r.editedAt } : {}), expiresAt: r.expiresAt,
  };
}

/** The file's text read back: every request checked again; one that fails is dropped (it is never shown or sent). */
export function parseDeskFile(raw: string): DeskFile { return parseDeskText(raw) ?? emptyFile(); }

/** The same, but null when the text isn't a Desk file at all (so a save never takes it for an empty Desk). */
function parseDeskText(raw: string): DeskFile | null {
  let x: unknown;
  try { x = JSON.parse(raw); } catch { return null; }
  if (!x || typeof x !== 'object') return null;
  const o = x as Partial<DeskFile>;
  if (o.v !== 1 || !Array.isArray(o.requests)) return null;
  const seen = new Set<string>();
  const requests: DeskRequest[] = [];
  let top = 0;
  for (const r of o.requests.slice(0, MAX_WAITING * 2)) {
    const c = cleanRequest(r);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    top = Math.max(top, Number(c.id.slice(1)));
    requests.push(c);
  }
  const next = typeof o.next === 'number' && Number.isInteger(o.next) && o.next > top && o.next < 1e6 ? o.next : top + 1;
  return { v: 1, next, requests };
}

/** A folder reached through no link: lstat says folder, and its real path is its path. */
function realFolder(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === path.resolve(dir); } catch { return false; }
}

export class DeskStore {
  dir: string;
  clock: () => number = () => Date.now();
  constructor(o: { dir?: string } = {}) { this.dir = path.resolve(o.dir ?? DESK_DIR); }

  get file(): string { return path.join(this.dir, 'desk.json'); }

  /**
   * The file as it is now, with the expired requests left out (they go from the file at the next write or prune). No file
   * is an empty Desk. One that is there but can't be read or parsed (a failed open, a second hard link, a broken body)
   * reads as empty for showing; with `forSave` it throws instead, so a save never writes an empty Desk over it.
   */
  private read(now = this.clock(), forSave = false): DeskFile {
    let st: fs.Stats;
    try { st = fs.lstatSync(this.file); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' || !forSave) return emptyFile();
      throw unreadable();
    }
    // A problem that lasts until someone fixes the file or folder is said as such, not as "try again".
    const lasting = !realFolder(this.dir) ? 'its folder is a link, or not a folder' : !st.isFile() ? 'it is a link, or not a plain file'
      : st.size > MAX_FILE ? 'it is over 8 MB' : st.nlink > 1 ? 'it has a second name (a hard link, such as a backup made by hard links)' : null;
    if (lasting && forSave) throw httpError(409, `CodeWorks won't save the Handoff Desk's file (${this.file}): ${lasting}. Nothing was saved and the requests waiting there are kept; until the file is put right, new requests and put-backs are refused.`);
    const buf = lasting ? null : readRegularFile(this.file, MAX_FILE);
    const parsed = buf ? parseDeskText(buf.toString('utf8')) : null;
    if (!parsed && forSave) throw unreadable();
    const data = parsed ?? emptyFile();
    data.requests = data.requests.filter((r) => r.expiresAt > now);
    return data;
  }

  private write(data: DeskFile): void {
    makePrivateDir(this.dir);
    if (!realFolder(this.dir)) throw httpError(409, `CodeWorks can't save the Handoff Desk: ${this.dir} is a link, or not a folder.`);
    if ((fs.statSync(this.dir).mode & 0o777) !== 0o700) fs.chmodSync(this.dir, 0o700);
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json) > MAX_FILE) throw httpError(413, 'The Handoff Desk is full, so nothing was saved.');
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.file);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left */ } throw e; }
  }

  /** Every request waiting, oldest first. */
  list(now = this.clock()): DeskRequest[] { return this.read(now).requests.sort((a, b) => a.addedAt - b.addedAt); }

  get(id: unknown, now = this.clock()): DeskRequest {
    const r = typeof id === 'string' ? this.read(now).requests.find((x) => x.id === id) : undefined;
    if (!r) throw httpError(404, 'That request is no longer on the Handoff Desk (sent, dismissed or expired).');
    return r;
  }

  /**
   * A new request (already checked and masked by the caller). Refused (written for Claude) when the session has
   * MAX_PER_SESSION waiting, the Desk holds MAX_WAITING, or the same title for the same project is already waiting.
   * `shown` is the Desk's own test of a stored request as things are now (checks.ts checkEnds: a target that has since
   * become hands off fails it): one it fails is never shown to the owner and can never be sent, so it counts toward
   * nothing here and leaves the file with this write.
   */
  add(input: { from: DeskFrom; to: DeskEnd; title: string; prompt: string; masked: boolean }, now = this.clock(), shown: (r: DeskRequest) => boolean = () => true): DeskRequest {
    const data = this.read(now, true);
    data.requests = data.requests.filter(shown);
    const same = data.requests.find((r) => r.from.projectPath === input.from.projectPath && r.to.projectPath === input.to.projectPath && r.title === input.title);
    if (same) throw httpError(409, `A request with that title for ${input.to.project} is already on the Handoff Desk (${same.id}), waiting for the owner. Nothing new was added.`);
    if (data.requests.filter((r) => r.from.sessionId === input.from.sessionId).length >= MAX_PER_SESSION) {
      throw httpError(429, `This session already has ${MAX_PER_SESSION} requests waiting on the Handoff Desk, so nothing was added. Mention this one in your reply instead.`);
    }
    if (data.requests.length >= MAX_WAITING) throw httpError(429, `The Handoff Desk already holds ${MAX_WAITING} requests, so nothing was added. Mention this one in your reply instead.`);
    if (data.next > 999_999) throw httpError(409, 'The Handoff Desk has used up its request numbers.');
    const r: DeskRequest = { id: `h${data.next++}`, from: input.from, to: input.to, title: input.title, prompt: input.prompt, masked: input.masked, addedAt: now, expiresAt: now + EXPIRE_MS };
    if (!cleanRequest(r)) throw httpError(400, 'That request could not be kept as it is, so nothing was added.');
    data.requests.push(r);
    this.write(data);
    return r;
  }

  /** The owner's edit of the title or the prompt (checked and masked by the caller). */
  edit(id: unknown, change: { title?: string; prompt?: string; masked?: boolean }, now = this.clock()): DeskRequest {
    const data = this.read(now);
    const r = data.requests.find((x) => x.id === id);
    if (!r) throw httpError(404, 'That request is no longer on the Handoff Desk (sent, dismissed or expired).');
    if (change.title !== undefined) r.title = change.title;
    if (change.prompt !== undefined) { r.prompt = change.prompt; r.masked = r.masked || !!change.masked; }
    r.editedAt = now;
    if (!cleanRequest(r)) throw httpError(400, 'That edit could not be kept as it is.');
    this.write(data);
    return r;
  }

  /** Take a request off the Desk (sent or dismissed). False when it was already gone. */
  remove(id: unknown, now = this.clock()): boolean {
    const data = this.read(now);
    const before = data.requests.length;
    data.requests = data.requests.filter((r) => r.id !== id);
    if (data.requests.length === before) return false;
    this.write(data);
    return true;
  }

  /**
   * Put a request taken off by `remove` back as it was (Send, when Up next refused the job). Nothing happens when a
   * request with its id is already there; it is refused (409) when the Desk is now full.
   */
  putBack(r: DeskRequest, now = this.clock()): void {
    const data = this.read(now, true);
    if (data.requests.some((x) => x.id === r.id)) return;
    if (data.requests.length >= MAX_WAITING) throw httpError(409, 'The Handoff Desk is full, so the request could not be put back.');
    if (!cleanRequest(r)) throw httpError(400, 'The request could not be kept as it was, so it was not put back.');
    data.requests.push(r);
    data.next = Math.max(data.next, Number(r.id.slice(1)) + 1);
    this.write(data);
  }

  /** Drop the expired requests from the file. Returns how many went. */
  prune(now = this.clock()): number {
    let st: fs.Stats;
    try { st = fs.lstatSync(this.file); } catch { return 0; }
    if (!st.isFile() || st.size > MAX_FILE) return 0;
    const buf = readRegularFile(this.file, MAX_FILE);
    if (!buf) return 0;
    const all = parseDeskFile(buf.toString('utf8'));
    const kept = all.requests.filter((r) => r.expiresAt > now);
    const gone = all.requests.length - kept.length;
    if (gone) this.write({ ...all, requests: kept });
    return gone;
  }

  /** Every request from or to this project (its real path), for Delete project and the export. */
  ofProject(real: string, now = this.clock()): DeskRequest[] {
    return this.list(now).filter((r) => r.from.projectPath === real || r.to.projectPath === real);
  }

  /** Remove every request from or to this project. A file that can't be read fails it (Delete project lists it), never reads as done. */
  eraseProject(real: string, now = this.clock()): number {
    const data = this.read(now, true);
    const kept = data.requests.filter((r) => r.from.projectPath !== real && r.to.projectPath !== real);
    const gone = data.requests.length - kept.length;
    if (gone) this.write({ ...data, requests: kept });
    return gone;
  }
}

const instances = new WeakMap<object, DeskStore>();
/** The Desk's one store per CodeWorks (tests point `dir` at their own folder). */
export function deskStore(ctx: object): DeskStore {
  let s = instances.get(ctx);
  if (!s) { s = new DeskStore(); instances.set(ctx, s); }
  return s;
}
