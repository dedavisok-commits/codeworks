import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { hashBytes, readRegularFile } from './boardWatcher.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { BadChange, MAX_IDEAS_BYTES, MAX_IDEAS_TEXT, StaleIdea, changeIdeas, ideaSection, oneLine, readIdeas, type Idea, type IdeaAt, type IdeaGroup, type IdeasList } from '../lib/ideasFile.js';
import {
  BOARD_COLUMNS, boardProblem, cardFromIdea, cardSection, changeBoard, changeRequirements, ideaFromCard, readBoard, readRequirements,
  requirementsProblem, sectionKey, type BoardAt, type BoardColumn, type Card, type ItemAt, type Milestone, type Notice, type PlanLink,
  type ReadOptions, type Requirement,
} from '../lib/planFile.js';

/**
 * The Plan window's files: a project's
 * <project>/.codeworks/plan/board.md and requirements.md, with its Idea column read from .codeworks/ideas.md (the
 * Future ideas list, through lib/ideasFile.ts as routes/ideas.ts reads it). The file care is routes/ideas.ts's: plain
 * files only, never through a link, 4 MB each, UTF-8 only for a change, a temp file renamed over the file, the version a
 * write replaces kept first (board and requirements in .codeworks/plan/history, the newest KEEP_VERSIONS of each; ideas
 * in .codeworks/ideas-history, as the Future ideas window keeps them), and a change applied again to the newer text up
 * to RETRIES times when the file changes on disk while it is written. Everything is synchronous, so two changes from
 * CodeWorks never interleave.
 * The moves between ideas.md and board.md (Plan: an idea onto the board; Unplan: a card back to the ideas) write one
 * file and then the other; when the second is refused (stale), the first is put back as it was.
 * The first read of a project's plan copies ideas.md, byte for byte, to .codeworks/plan/backups (once, never pruned).
 */

/** One limit for the three files, the ideas' own: a move takes a whole idea, write-up included, onto the board and back. */
export const MAX_PLAN_BYTES = MAX_IDEAS_BYTES;
export const KEEP_VERSIONS = 20;
const RETRIES = 3;
/** A version's id, as ideas-history names them: when it was replaced (UTC, to the millisecond) and the start of its hash. */
export const VERSION = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;
const BACKUP = /^ideas-before-plan-\d{8}-\d{6}\.md$/;
/** Links whose existence one read checks (each costs a realpath); the rest answer 'outside', which the window never opens. */
export const MAX_LINKS_CHECKED = 500;
/** Requirement ids put on cards in one read: two thousand same-titled cards and requirements would otherwise multiply into millions. */
export const MAX_CARD_REQUIREMENT_IDS = 100_000;

export type PlanFile = 'ideas' | 'board' | 'requirements';
export type Column = 'idea' | BoardColumn;
export type CardAt = BoardAt | { column: 'idea'; group: IdeaGroup; index: number; key: string };
export interface CardFields { title: string; details: string; size: string; milestone?: string; links?: PlanLink[] }
export interface MilestoneFields { title: string; due: string; details: string }
export interface RequirementFields { title: string; details: string; features: string[] }
export type PlanChange =
  | { op: 'card.add'; column: Column; fields: CardFields }
  | { op: 'card.edit'; at: CardAt; fields: CardFields }
  | { op: 'card.remove'; at: CardAt }
  | { op: 'card.move'; at: CardAt; to: Column; index: number }
  | { op: 'idea.keep' | 'idea.drop'; at: CardAt }
  | { op: 'milestone.add'; fields: MilestoneFields }
  | { op: 'milestone.edit'; at: ItemAt; fields: MilestoneFields }
  | { op: 'milestone.remove'; at: ItemAt }
  | { op: 'milestone.move'; at: ItemAt; dir: 'up' | 'down' }
  | { op: 'req.add'; fields: RequirementFields }
  | { op: 'req.edit'; at: ItemAt; fields: RequirementFields }
  | { op: 'req.remove'; at: ItemAt }
  | { op: 'req.move'; at: ItemAt; dir: 'up' | 'down' };

export interface PlanState {
  project: string;
  hash: string;
  ideas: { path: string; exists: boolean; hash: string | null; mine: Idea[]; suggested: Idea[]; notice: Notice; error?: string };
  board: { path: string; exists: boolean; hash: string | null; milestones: Milestone[]; planned: Card[]; building: Card[]; done: Card[]; notice: Notice; error?: string };
  requirements: { path: string; exists: boolean; hash: string | null; items: Requirement[]; notice: Notice; error?: string };
  links: Record<string, 'ok' | 'missing' | 'outside'>;
  backup: string | null;
  undo?: { file: PlanFile; version: string; hash: string };
  note?: string;
}

/**
 * A two-file move was refused part way and its first write could not be taken back, so what moved is in both files. The
 * route answers it as a stale change (409) with this message as `note` too: it is the one 409 where something did change.
 */
export class HalfMoved extends StaleIdea {}

/** An error the route answers with its status code and message ({ error }), as routes/ideas.ts's. */
export const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bad = httpError;

const LABEL: Record<PlanFile, string> = { ideas: '.codeworks/ideas.md', board: '.codeworks/plan/board.md', requirements: '.codeworks/plan/requirements.md' };
const NOUN: Record<PlanFile, string> = { ideas: 'The list of ideas', board: 'The board', requirements: 'The requirements' };

/* ---------------- folders and files ---------------- */

/** <project>/.codeworks, refused when it resolves outside the project or isn't a folder; missing: made with `create`, else null. */
function codeworksDir(project: string, create: boolean): string | null {
  const dir = path.join(project, '.codeworks');
  if (!fs.existsSync(dir)) {
    if (!create) return null;
    try { fs.mkdirSync(dir); } catch (e) { throw bad(400, `Could not make ${dir}: ${(e as Error).message}`); }
  }
  const real = fs.realpathSync(dir);
  if (real !== dir && !real.startsWith(project + path.sep)) throw bad(400, '.codeworks resolves outside the project');
  if (!fs.statSync(real).isDirectory()) throw bad(400, '.codeworks in this project is not a folder');
  return dir;
}

/** A folder in .codeworks (never a link); missing: made with `create`, else null. */
function subDir(parent: string | null, name: string, label: string, create: boolean): string | null {
  if (!parent) return null;
  const dir = path.join(parent, name);
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(dir); } catch { /* missing */ }
  if (st && (st.isSymbolicLink() || !st.isDirectory())) throw bad(400, `${label} is a link or not a folder, so the plan is not changed there`);
  if (!st) {
    if (!create) return null;
    fs.mkdirSync(dir, { mode: 0o755 });
  }
  return dir;
}

/** One of the three files: where it is, where its earlier versions go, and the folders to keep private when writing. */
interface Store {
  kind: PlanFile;
  file: string;
  codeworks: string | null;
  history(create: boolean): string | null;
  /** History file names: `${prefix}${version}.md`. */
  prefix: string;
}

function storeOf(project: string, kind: PlanFile, create: boolean): Store {
  const codeworks = codeworksDir(project, create);
  if (kind === 'ideas') {
    return {
      kind, file: path.join(project, '.codeworks', 'ideas.md'), codeworks, prefix: '',
      history: (c) => {
        const d = subDir(codeworks, 'ideas-history', '.codeworks/ideas-history', c);
        if (c && codeworks) keepCodeworksPrivate(codeworks, ['ideas-history']);
        return d;
      },
    };
  }
  const plan = subDir(codeworks, 'plan', '.codeworks/plan', create);
  if (create && codeworks) keepCodeworksPrivate(codeworks, ['plan']);
  return {
    kind, file: path.join(project, '.codeworks', 'plan', `${kind}.md`), codeworks, prefix: `${kind}-`,
    history: (c) => {
      const d = subDir(plan, 'history', '.codeworks/plan/history', c);
      if (c && codeworks) keepCodeworksPrivate(codeworks, ['plan', 'history']);
      return d;
    },
  };
}

/** The file's bytes (a plain file, never through a link), or null when there is none yet. */
function readFile(s: Store): Buffer | null {
  let st: fs.Stats;
  try { st = fs.lstatSync(s.file); } catch { return null; }
  if (!st.isFile()) throw bad(400, `${LABEL[s.kind]} is a link or a folder, not a plain file`);
  const buf = readRegularFile(s.file, MAX_PLAN_BYTES);
  if (!buf) throw bad(413, `${LABEL[s.kind]} is not readable here (over ${MAX_IDEAS_TEXT}, or a linked file)`);
  return buf;
}

/** The file's bytes and text, refused when they aren't UTF-8 text: written back, they would lose bytes. */
function readText(s: Store): { cur: Buffer | null; text: string | null } {
  const cur = readFile(s);
  if (cur && !isUtf8(cur)) throw bad(400, `${LABEL[s.kind]} isn't plain UTF-8 text, so the Plan window doesn't change it`);
  return { cur, text: cur ? cur.toString('utf8') : null };
}

/** Keep `buf`, the version a write is about to replace (with the file's permissions); only the newest KEEP_VERSIONS stay. */
function keepVersion(s: Store, buf: Buffer, mode: number): string {
  const dir = s.history(true)!;
  const id = `${new Date().toISOString().replace(/[-:.]/g, '')}-${hashBytes(buf).slice(0, 8)}`;
  try {
    const fd = fs.openSync(path.join(dir, `${s.prefix}${id}.md`), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
    try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  const ids = fs.readdirSync(dir).filter((f) => f.startsWith(s.prefix) && f.endsWith('.md') && VERSION.test(f.slice(s.prefix.length, -3))).sort();
  for (const f of ids.slice(0, Math.max(0, ids.length - KEEP_VERSIONS))) fs.rmSync(path.join(dir, f), { force: true });
  return id;
}

/**
 * Replace the file, whose bytes were `cur` when it was read (null: there was none), with `next`: the version replaced is
 * kept first, then a temp file (never through a link) is written, synced and renamed over it. False when the file
 * changed on disk meanwhile: then nothing was replaced.
 */
function replace(s: Store, cur: Buffer | null, next: Buffer): { version: string | null } | false {
  if (s.codeworks) keepCodeworksPrivate(s.codeworks);
  let mode = 0o644;
  if (cur) { try { mode = fs.lstatSync(s.file).mode & 0o777; } catch { /* checked below */ } }
  const version = cur ? keepVersion(s, cur, mode) : null;
  const tmp = `${s.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try {
    if (cur) fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, next);
    fs.fsyncSync(fd);
  } catch (e) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e; }
  fs.closeSync(fd);
  let now: Buffer | null;
  try { now = readFile(s); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  if ((now ? hashBytes(now) : null) !== (cur ? hashBytes(cur) : null)) { fs.rmSync(tmp, { force: true }); return false; }
  try { fs.renameSync(tmp, s.file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return { version };
}

interface Written { cur: Buffer | null; bytes: Buffer; version: string | null }

/**
 * Apply `make` to the file as it is now and write the result; applied again to the newer text when the file changes
 * while it is written. `make` answers null (or the same text) when there is nothing to change: then nothing is written
 * and the answer is null.
 */
function write(s: Store, make: (text: string | null) => string | null): Written | null {
  for (let tries = 0; ; tries++) {
    const { cur, text } = readText(s);
    const next = make(text);
    if (next === null || (cur && next === text)) return null;
    const bytes = Buffer.from(next, 'utf8');
    if (bytes.length > MAX_PLAN_BYTES) throw bad(413, `${LABEL[s.kind]} would be over ${MAX_IDEAS_TEXT}`);
    const done = replace(s, cur, bytes);
    if (done) return { cur, bytes, version: done.version };
    if (tries >= RETRIES) throw new StaleIdea(`${NOUN[s.kind]} kept changing on disk while it was being saved, so nothing was changed. Try again in a moment.`);
  }
}

/**
 * Undo the first write of a two-file move after the second was refused: the version it replaced goes back while the
 * file is still exactly as that write left it; otherwise (changed since, or there was no file before) `takeOut` takes
 * out just what it put in. False when neither worked, so the caller can say what moved is in both files now.
 */
function rollback(s: Store, d: Written | null, takeOut: (text: string | null) => string | null): boolean {
  if (!d) return true;
  try {
    const now = readFile(s);
    if (d.cur && now && now.equals(d.bytes) && replace(s, now, d.cur)) return true;
    write(s, takeOut);
    return true;
  } catch { return false; }
}

/* ---------------- the ideas backup (contract section 5) ---------------- */

const pad = (n: number) => String(n).padStart(2, '0');
const stampOf = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** The project-relative path of the ideas.md backup, or null when none has been made: a plain file with something in it, not just a file of that name. */
export function backupOf(project: string): string | null {
  const dir = path.join(project, '.codeworks', 'plan', 'backups');
  try {
    if (!fs.lstatSync(dir).isDirectory()) return null;
    const f = fs.readdirSync(dir).filter((n) => BACKUP.test(n)).sort().find((n) => {
      const st = fs.lstatSync(path.join(dir, n));
      return st.isFile() && st.size > 0;
    });
    return f ? `.codeworks/plan/backups/${f}` : null;
  } catch { return null; }
}

/**
 * Copy ideas.md byte for byte (its permissions too) to .codeworks/plan/backups/ideas-before-plan-<stamp>.md, once: a
 * temp file made exclusively, synced and renamed into place, so a cut-off copy never counts as the backup; never pruned.
 * Nothing is copied when there is no ideas.md, an empty one (there is nothing to back up), or one that can't be read as
 * the plan reads it (a link, a folder, over the limit, a second name of a file, not UTF-8). `strict`: a backup folder that is
 * a link (or anything else that stops the copy) refuses the move that asked for it; else it is left for later.
 */
function ensureBackup(project: string, strict: boolean, now = new Date()): void {
  if (backupOf(project)) return;
  const codeworks = path.join(project, '.codeworks');
  const file = path.join(codeworks, 'ideas.md');
  let st: fs.Stats;
  try { st = fs.lstatSync(file); } catch { return; }
  if (!st.isFile()) return;
  const buf = readRegularFile(file, MAX_PLAN_BYTES);
  if (!buf || !buf.length || !isUtf8(buf)) return;
  try {
    const dir = subDir(subDir(codeworks, 'plan', '.codeworks/plan', true), 'backups', '.codeworks/plan/backups', true)!;
    keepCodeworksPrivate(codeworks, ['plan', 'backups']);
    const target = path.join(dir, `ideas-before-plan-${stampOf(now)}.md`);
    const mode = st.mode & 0o777;
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
    try {
      fs.fchmodSync(fd, mode);
      fs.writeFileSync(fd, buf);
      fs.fsyncSync(fd);
    } catch (e) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e; }
    fs.closeSync(fd);
    try { fs.renameSync(tmp, target); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    try { const d = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch { /* the file itself is synced */ }
  } catch (e) {
    if (!strict) return;
    throw (e as { statusCode?: number }).statusCode ? e : bad(400, `The backup of ideas.md could not be made, so ideas.md is not changed: ${(e as Error).message}`);
  }
}

/* ---------------- reading the plan ---------------- */

const EMPTY_NOTICE: Notice = { loose: null, stray: null, other: [] };

function ideasNotice(r: IdeasList): Notice {
  return {
    loose: r.loose ? { lines: r.loose.lines, where: r.loose.group === 'mine' ? 'Future ideas' : "Claude's suggestions", first: r.loose.first } : null,
    stray: r.stray ? { line: r.stray.line, kind: r.stray.kind, text: r.stray.text, count: r.stray.count, where: r.stray.idea } : null,
    other: r.other,
  };
}

/**
 * One file as a read finds it, nothing parsed: its bytes (null: none, or it can't be read), `exists`, `mark` (what the
 * combined hash takes from it: its hash, '-' for no file, and for one it can't read something that changes when the file
 * does, so the window sees it put right) and `error`: why it can't be read, or changed. A read never fails on one file:
 * the others still show.
 */
interface Raw { file: string; exists: boolean; buf: Buffer | null; mark: string; error?: string }
const unreadableMark = (st: fs.Stats | null) => `unreadable:${st?.mtimeMs ?? ''}:${st?.size ?? ''}`;

function ideasRaw(project: string, codeworks: string | null): Raw {
  const file = path.join(project, '.codeworks', 'ideas.md');
  let st: fs.Stats | null = null;
  if (codeworks) { try { st = fs.lstatSync(file); } catch { /* none */ } }
  if (!st) return { file, exists: false, buf: null, mark: '-' };
  const unreadable = (error: string): Raw => ({ file, exists: true, buf: null, mark: unreadableMark(st), error });
  if (!st.isFile()) return unreadable(".codeworks/ideas.md is a link or a folder, not a plain file, so the Idea column can't show it (and it was not backed up).");
  const buf = readRegularFile(file, MAX_PLAN_BYTES);
  if (!buf) return unreadable(`.codeworks/ideas.md is over ${MAX_IDEAS_TEXT} or is a second name of another file, so the Idea column can't show it (and it was not backed up).`);
  const raw: Raw = { file, exists: true, buf, mark: hashBytes(buf) };
  if (!isUtf8(buf)) raw.error = ".codeworks/ideas.md isn't plain UTF-8 text, so the Plan window shows its ideas but doesn't change them (and it was not backed up).";
  return raw;
}

function planRaw(project: string, kind: 'board' | 'requirements'): Raw {
  const file = path.join(project, '.codeworks', 'plan', `${kind}.md`);
  let buf: Buffer | null;
  try { buf = readFile(storeOf(project, kind, false)); } catch (e) {
    if (!(e as { statusCode?: number }).statusCode) throw e;
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(file); } catch { /* the folder it is in is what can't be read */ }
    return { file, exists: !!st, buf: null, mark: unreadableMark(st), error: `${(e as Error).message}. The window shows the rest of the plan and leaves this file as it is.` };
  }
  const raw: Raw = { file, exists: !!buf, buf, mark: buf ? hashBytes(buf) : '-' };
  if (buf && !isUtf8(buf)) raw.error = `${LABEL[kind]} isn't plain UTF-8 text, so the Plan window shows it but doesn't change it.`;
  return raw;
}

/** ideas.md as the Idea column shows it; one it can't read says why (`error`) and the board goes on without it. */
function ideasPart(raw: Raw): PlanState['ideas'] {
  const r = raw.buf ? readIdeas(raw.buf.toString('utf8')) : null;
  const part: PlanState['ideas'] = { path: raw.file, exists: raw.exists, hash: raw.buf ? raw.mark : null, mine: r?.mine ?? [], suggested: r?.suggested ?? [], notice: r ? ideasNotice(r) : EMPTY_NOTICE };
  if (raw.error) part.error = raw.error;
  return part;
}

const combine = (ideas: string, board: string, reqs: string) => hashBytes(`ideas:${ideas}\nboard:${board}\nrequirements:${reqs}`);

/** The combined hash alone (the window's 5 s check): the same as the full state's. Hashes the bytes; nothing is parsed. */
export function planHash(project: string): string {
  return combine(ideasRaw(project, codeworksDir(project, false)).mark, planRaw(project, 'board').mark, planRaw(project, 'requirements').mark);
}

/** Is a diagram or file link there, missing, or outside the project (by its real path)? The file itself is never read. */
export function linkState(project: string, target: string): 'ok' | 'missing' | 'outside' {
  if (!target || path.isAbsolute(target) || target.split(/[\\/]/).includes('..')) return 'outside';
  const abs = path.join(project, target);
  if (!abs.startsWith(project + path.sep)) return 'outside';
  let root = project;
  try { root = fs.realpathSync(project); } catch { /* as given */ }
  const inside = (p: string) => p === root || p.startsWith(root + path.sep);
  try { return inside(fs.realpathSync(abs)) ? 'ok' : 'outside'; } catch { /* not there: where would it be? */ }
  // Not there: judged by where it would land, so a path through a link pointing out is outside, there or not.
  const at = landing(abs);
  return at !== null && inside(at) ? 'missing' : 'outside';
}

/** How many links one path may go through (as the system's own limit): past it, or round a loop, it lands nowhere. */
const MAX_LINK_HOPS = 40;

/**
 * Where a path that realpath can't finish lands: the real path of the deepest part of it that is there, plus the rest.
 * A link whose target isn't there is followed by hand, hop by hop, so l1 -> l2 -> /elsewhere lands in /elsewhere whether
 * or not that exists. null: too many links, or a loop.
 */
function landing(start: string, hops = 0): string | null {
  if (hops > MAX_LINK_HOPS) return null;
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return null; } };
  let cur = start;
  let rest = '';
  for (;;) {
    const r = real(cur);
    if (r !== null) return path.join(r, rest);
    let link: string | null = null;
    try { link = fs.readlinkSync(cur); } catch { /* not a link: not there */ }
    const up = path.dirname(cur);
    if (link !== null) return landing(path.join(path.resolve(real(up) ?? up, link), rest), hops + 1);
    if (up === cur) return path.join(cur, rest);
    rest = path.join(path.basename(cur), rest);
    cur = up;
  }
}

const titleKey = (s: string) => oneLine(s).toLowerCase();
const sameTitle = (a: string, b: string) => titleKey(a) === titleKey(b);

/** The plan as the window shows it. `backup`: make the ideas backup first when there is none (the window's read). */
export function planState(project: string, { backup = false }: { backup?: boolean } = {}): PlanState {
  const codeworks = codeworksDir(project, false);
  if (backup && codeworks) ensureBackup(project, false);
  const o: ReadOptions = { project };
  const iRaw = ideasRaw(project, codeworks);
  const bRaw = planRaw(project, 'board');
  const rRaw = planRaw(project, 'requirements');
  const ideas = ideasPart(iRaw);
  const b = readBoard(bRaw.buf ? bRaw.buf.toString('utf8') : null, o);
  const r = readRequirements(rRaw.buf ? rRaw.buf.toString('utf8') : null);
  const cards = [...b.planned, ...b.building, ...b.done];
  // By title once, not each feature against each card: an 80 KB file of them took 15 s, and this runs on the server's one thread.
  const cardTitles = new Set(cards.map((c) => titleKey(c.title)));
  const ideaTitles = new Set([...ideas.mine, ...ideas.suggested].map((x) => titleKey(x.title)));
  const idsByTitle = new Map<string, Set<string>>();
  r.items.forEach((req, i) => {
    const id = req.id ?? `#${i + 1}`;
    req.missing = req.features.filter((f) => {
      const k = titleKey(f);
      if (!cardTitles.has(k)) return !ideaTitles.has(k);
      const ids = idsByTitle.get(k) ?? new Set<string>();
      idsByTitle.set(k, ids.add(id));
      return false;
    });
  });
  const idLists = new Map([...idsByTitle].map(([k, ids]) => [k, [...ids]]));
  let room = MAX_CARD_REQUIREMENT_IDS;
  for (const c of cards) {
    const ids = idLists.get(titleKey(c.title));
    if (!ids) continue;
    c.requirements = ids.slice(0, room);
    room -= c.requirements.length;
  }
  // No prototype: a link named __proto__ or constructor is a key like any other, and goes out in the JSON as one.
  const links = Object.create(null) as PlanState['links'];
  let checked = 0;
  for (const c of cards) {
    for (const l of c.links) {
      if (l.kind === 'session' || l.target in links) continue;
      links[l.target] = checked++ < MAX_LINKS_CHECKED ? linkState(project, l.target) : 'outside';
    }
  }
  const board: PlanState['board'] = { path: bRaw.file, exists: bRaw.exists, hash: bRaw.buf ? bRaw.mark : null, milestones: b.milestones, planned: b.planned, building: b.building, done: b.done, notice: b.notice };
  if (bRaw.error) board.error = bRaw.error;
  const requirements: PlanState['requirements'] = { path: rRaw.file, exists: rRaw.exists, hash: rRaw.buf ? rRaw.mark : null, items: r.items, notice: r.notice };
  if (rRaw.error) requirements.error = rRaw.error;
  return { project, hash: combine(iRaw.mark, bRaw.mark, rRaw.mark), ideas, board, requirements, links, backup: backupOf(project) };
}

/* ---------------- changes ---------------- */

const ideaAt = (at: CardAt): IdeaAt => {
  if (at.column !== 'idea') throw new BadChange('That is a card on the board, not an idea.');
  return { group: at.group, index: at.index, key: at.key };
};
const boardAt = (at: CardAt): BoardAt => {
  if (at.column === 'idea') throw new BadChange('That is an idea, not a card on the board.');
  return { column: at.column, index: at.index, key: at.key };
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A section's title: its heading line without the "## ". */
const titleOf = (section: string) => section.split(/\r\n|\n|\r/, 1)[0].replace(/^[ \t]*#+[ \t]*/, '').trim();

/**
 * A card or idea renamed, from the Plan window or Future ideas (a category picked is a rename too): the requirements'
 * "- Feature:" lines follow it, unless another card or idea still has the old title (the lines would stop pointing at
 * that one). The rename itself is saved by now, so whatever stops this is a note, never a failure. Answers what to say
 * (undefined: nothing was linked to it).
 */
export function renameFeatureLinks(project: string, from: string, to: string, now = new Date()): string | undefined {
  if (oneLine(from) === oneLine(to)) return undefined;
  const o: ReadOptions = { project };
  const textOf = (k: PlanFile) => readText(storeOf(project, k, false)).text;
  const textOrNull = (k: PlanFile) => { try { return textOf(k); } catch { return null; } };
  /** How many cards and ideas are called this now. */
  const called = (title: string) => {
    const b = readBoard(textOrNull('board'), o);
    const i = readIdeas(textOrNull('ideas'));
    return [...b.planned, ...b.building, ...b.done, ...i.mine, ...i.suggested].filter((x) => sameTitle(x.title, title)).length;
  };
  try {
    const n = readRequirements(textOf('requirements')).items.filter((r) => r.features.some((f) => sameTitle(f, from))).length;
    if (!n) return undefined;
    if (called(from) > (sameTitle(from, to) ? 1 : 0)) return `The feature links in ${plural(n, 'requirement')} were left as they are: another card or idea is still called "${oneLine(from)}".`;
    write(storeOf(project, 'requirements', true), (t) => changeRequirements(t, { op: 'features.rename', from, to }, now));
    return `Renamed the feature in ${plural(n, 'requirement')} too.`;
  } catch (e) { return `The new title was saved, but the feature links to it in requirements.md weren't changed: ${(e as Error).message}`; }
}

/**
 * Apply one change the window asks for and answer the plan as it is then, with `undo` (the version the change
 * replaced, for a change of one file) and `note` (a side effect: a feature or milestone renamed elsewhere, a status
 * line taken off). Throws StaleIdea (409) when what it is aimed at changed or moved meanwhile, BadChange (400) when it
 * can't be made as asked; then nothing is written (a two-file move puts its first write back).
 */
export function changePlan(project: string, c: PlanChange, now = new Date()): PlanState {
  const o: ReadOptions = { project };
  let undo: PlanState['undo'];
  let note: string | undefined;
  const store = (k: PlanFile) => storeOf(project, k, true);
  const one = (k: PlanFile, make: (t: string | null) => string | null) => {
    const d = write(store(k), make);
    if (d?.version) undo = { file: k, version: d.version, hash: hashBytes(d.bytes) };
    return d;
  };
  const ideasOne = (make: (t: string | null) => string | null) => { store('ideas'); ensureBackup(project, true, now); return one('ideas', make); };
  const textOf = (k: PlanFile) => readText(storeOf(project, k, false)).text;
  const renameFeatures = (from: string, to: string) => { note = renameFeatureLinks(project, from, to, now) ?? note; };

  switch (c.op) {
    case 'card.add': {
      if (c.column === 'idea') ideasOne((t) => changeIdeas(t, { op: 'add', title: c.fields.title, details: c.fields.details, size: c.fields.size }, now));
      else one('board', (t) => changeBoard(t, { op: 'card.add', column: c.column as BoardColumn, fields: c.fields }, now, o));
      break;
    }
    case 'card.edit': {
      if (c.at.column === 'idea') {
        const at = ideaAt(c.at);
        const was = readIdeas(textOf('ideas'))[at.group][at.index];
        ideasOne((t) => changeIdeas(t, { op: 'edit', at, title: c.fields.title, details: c.fields.details, size: c.fields.size }, now));
        if (was && was.key === at.key) renameFeatures(was.title, c.fields.title);
      } else {
        const at = boardAt(c.at);
        const was = readBoard(textOf('board'), o)[at.column][at.index];
        one('board', (t) => changeBoard(t, { op: 'card.edit', at, fields: c.fields }, now, o));
        if (was && was.key === at.key) renameFeatures(was.title, c.fields.title);
      }
      break;
    }
    case 'card.remove': {
      if (c.at.column === 'idea') { const at = ideaAt(c.at); ideasOne((t) => changeIdeas(t, { op: at.group === 'mine' ? 'remove' : 'drop', at }, now)); } else { const at = boardAt(c.at); one('board', (t) => changeBoard(t, { op: 'card.remove', at }, now, o)); }
      break;
    }
    case 'idea.keep':
    case 'idea.drop': {
      const at = ideaAt(c.at);
      if (at.group !== 'suggested') throw new BadChange(`${c.op === 'idea.keep' ? 'Keep' : 'Drop'} is for Claude's suggestions.`);
      ideasOne((t) => changeIdeas(t, { op: c.op === 'idea.keep' ? 'keep' : 'drop', at }, now));
      break;
    }
    case 'card.move': {
      if (c.to !== 'idea' && !BOARD_COLUMNS.includes(c.to)) throw new BadChange('to must be idea, planned, building or done.');
      if (c.at.column === 'idea') {
        const at = ideaAt(c.at);
        if (c.to === 'idea') {
          if (at.group === 'mine') ideasOne((t) => changeIdeas(t, { op: 'place', at, index: c.index }, now));
          else {
            // A suggestion dragged into the owner's list is kept (noted so) and put where it was dropped.
            ideasOne((t) => {
              const kept = changeIdeas(t, { op: 'keep', at }, now);
              const mine = readIdeas(kept).mine;
              const last = mine.length - 1;
              return changeIdeas(kept, { op: 'place', at: { group: 'mine', index: last, key: mine[last].key }, index: c.index }, now);
            });
          }
        } else planIdea(at, c.to, c.index);
      } else {
        const at = boardAt(c.at);
        if (c.to === 'idea') unplanCard(at, c.index);
        else one('board', (t) => changeBoard(t, { op: 'card.move', at, to: c.to as BoardColumn, index: c.index }, now, o));
      }
      break;
    }
    case 'milestone.add':
    case 'milestone.move':
      one('board', (t) => changeBoard(t, c, now, o));
      break;
    case 'milestone.edit':
    case 'milestone.remove': {
      const b = readBoard(textOf('board'), o);
      const was = b.milestones[c.at.index];
      one('board', (t) => changeBoard(t, c, now, o));
      if (was && was.key === c.at.key) {
        const n = [...b.planned, ...b.building, ...b.done].filter((x) => x.milestone !== null && sameTitle(x.milestone, was.title)).length;
        if (n && c.op === 'milestone.remove') note = `Took the milestone off ${plural(n, 'card')}; they keep their places.`;
        else if (n && c.op === 'milestone.edit' && oneLine(c.fields.title) !== oneLine(was.title)) note = `Renamed the milestone on ${plural(n, 'card')} too.`;
      }
      break;
    }
    case 'req.add':
    case 'req.remove':
    case 'req.move':
      one('requirements', (t) => changeRequirements(t, c, now));
      break;
    case 'req.edit': {
      const was = readRequirements(textOf('requirements')).items[c.at.index];
      one('requirements', (t) => changeRequirements(t, c, now));
      if (was && was.key === c.at.key && was.status !== null && readRequirements(textOf('requirements')).items[c.at.index]?.status === null) {
        note = 'Its status line was taken off: it was checked against the old words. Ask Claude to check it again.';
      }
      break;
    }
    default:
      throw new BadChange('Unknown change.');
  }
  return { ...planState(project), ...(undo ? { undo } : {}), ...(note ? { note } : {}) };

  /**
   * Plan: an idea onto the board. The ideas backup first (when there is none), then board.md with the card added (its
   * section as written in ideas.md), then the idea taken out of ideas.md; when that is refused, the card comes off again.
   * Two files change, so there is no single undo: moving it back is the undo.
   */
  function planIdea(at: IdeaAt, to: BoardColumn, index: number) {
    const section = cardFromIdea(ideaSection(textOf('ideas'), at));
    store('ideas');
    ensureBackup(project, true, now);
    const bs = store('board');
    const d = write(bs, (t) => changeBoard(t, { op: 'card.insert', column: to, index, section }, now, o));
    const key = sectionKey(section);
    try {
      write(store('ideas'), (t) => changeIdeas(t, { op: at.group === 'mine' ? 'remove' : 'drop', at }, now));
    } catch (e) {
      const back = rollback(bs, d, (t) => {
        const i = readBoard(t, o)[to].findIndex((x) => x.key === key);
        return i < 0 ? null : changeBoard(t, { op: 'card.remove', at: { column: to, index: i, key } }, now, o);
      });
      if (!back) throw new HalfMoved(`Moving "${titleOf(section)}" stopped part way (${(e as Error).message}) and its card could not be taken back off the board, so it is both an idea and a card now. Remove one of the two.`);
      throw e;
    }
  }

  /**
   * Unplan: a card back to the ideas. ideas.md with the idea put in first (its section as written on the board, the
   * milestone part taken off; an unkept suggestion of Claude's back among the suggestions), then the card taken off the
   * board; when that is refused, the idea comes out again.
   */
  function unplanCard(at: BoardAt, index: number) {
    const { section, group } = ideaFromCard(cardSection(textOf('board'), at));
    store('ideas');
    ensureBackup(project, true, now);
    const is = store('ideas');
    const d = write(is, (t) => changeIdeas(t, { op: 'insert', section, index, group }, now));
    const key = readIdeas(section).mine[0]?.key;
    try {
      write(store('board'), (t) => changeBoard(t, { op: 'card.remove', at }, now, o));
    } catch (e) {
      const back = rollback(is, d, (t) => {
        const i = readIdeas(t)[group].findIndex((x) => x.key === key);
        return i < 0 ? null : changeIdeas(t, { op: group === 'mine' ? 'remove' : 'drop', at: { group, index: i, key: key! } }, now);
      });
      if (!back) throw new HalfMoved(`Moving "${titleOf(section)}" stopped part way (${(e as Error).message}) and its idea could not be taken back out of ideas.md, so it is both an idea and a card now. Remove one of the two.`);
      throw e;
    }
  }
}

/**
 * Undo: put back the version a change replaced, only while the file is still exactly as that change left it (`hash`);
 * else StaleIdea and nothing changes. ideas versions are ideas-history's, undone by the same rule as /api/ideas/undo.
 */
export function undoPlan(project: string, file: PlanFile, version: string, hash: string): PlanState {
  const s = storeOf(project, file, false);
  const { cur } = readText(s);
  if (!cur || hashBytes(cur) !== hash) throw new StaleIdea(`${NOUN[file]} changed on disk since (Claude may have edited it), so that wasn't undone. This is the plan as it is now.`);
  const dir = s.history(false);
  const old = dir ? readRegularFile(path.join(dir, `${s.prefix}${version}.md`), MAX_PLAN_BYTES) : null;
  if (!old) throw new StaleIdea("That earlier version isn't kept any more, so nothing was undone.");
  if (file === 'ideas') ensureBackup(project, true); // an undo changes ideas.md like any other Plan change
  const done = replace(s, cur, old);
  if (!done) throw new StaleIdea(`${NOUN[file]} changed on disk while it was being put back, so that wasn't undone. This is the plan as it is now.`);
  return { ...planState(project), ...(done.version ? { undo: { file, version: done.version, hash: hashBytes(old) } } : {}) };
}

/**
 * Load a plan file the user chose (a professor's) in place of board.md or requirements.md, after keeping the current
 * version. Refused (400, saying what is missing) unless it reads as that file, with no block opened and never closed.
 */
export function loadPlan(project: string, file: 'board' | 'requirements', text: string): PlanState {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > MAX_PLAN_BYTES) throw bad(413, `That file is over ${MAX_IDEAS_TEXT}.`);
  const problem = file === 'board' ? boardProblem(text) : requirementsProblem(text);
  if (problem) throw bad(400, problem);
  const s = storeOf(project, file, true);
  for (let tries = 0; ; tries++) {
    const cur = readFile(s);
    if (cur && cur.equals(bytes)) return planState(project);
    const done = replace(s, cur, bytes);
    if (done) return { ...planState(project), ...(done.version ? { undo: { file, version: done.version, hash: hashBytes(bytes) } } : {}) };
    if (tries >= RETRIES) throw new StaleIdea(`${NOUN[file]} kept changing on disk while it was being loaded, so nothing was changed. Try again in a moment.`);
  }
}

/** board.md or requirements.md as it is (null when there is none), for a download. */
export function planFileBytes(project: string, file: 'board' | 'requirements'): Buffer | null {
  return readFile(storeOf(project, file, false));
}
