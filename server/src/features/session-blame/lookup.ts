import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { momentFor } from '../../lib/moments.js';
import { safeGitFor, type SafeGit } from '../../lib/safeGit.js';
import { historyIndex } from '../../services/transcripts.js';
import { isCommand } from '../rewind/rail.js';
import { maskLabel } from '../work-journal/record.js';
import { momentsOf, momentsWhere, type Entry } from '../work-journal/store.js';
import { OWNER, type BlameDetail } from './record.js';

/**
 * Looking a commit (or a line, through git blame) up in Session blame's saved moments. The answer says plainly how sure it
 * is: 'exact' (this commit's own step was seen), 'rewritten' (an amend made this commit from one that was seen: HEAD's
 * reflog says so), 'probably' (exactly one saved commit has the same message and author time and is no longer in HEAD's
 * history: a rebase or squash may have rewritten it), or 'none'. It never picks a nearby session when nothing matches.
 * Every git run goes through lib/safeGit.ts (no filter, textconv, hook or fsmonitor the project names is run), and a line is
 * blamed in HEAD (a committed blob), never through the working-tree file.
 */

export type Match = 'exact' | 'rewritten' | 'probably' | 'none';
export interface BlameAnswer {
  match: Match;
  commit: { hash: string; subject: string };
  /** The saved moment (masked when it was kept). */
  moment?: {
    session: string;
    name: string;
    at: number;
    savedHash: string;
    branch: string;
    prompt: string;
    steps: string[];
    mode?: string;
  };
  /**
   * Where the prompt is in the session's log, while Claude Code still has it: counted from the newest of the owner's messages
   * (slash commands left out), and "N of M" too when the whole log was read. `exists: true` with no place: the log is still
   * there but the moment could not be placed in it.
   */
  transcript?: { exists: false } | { exists: true; fromNewest?: number; message?: number; of?: number };
  note: string;
}

const HASH = /^[0-9a-f]{7,40}$/;
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

async function fullHash(git: SafeGit, hash: string): Promise<string | null> {
  if (!HASH.test(hash)) throw bad(400, 'hash must be a commit hash');
  const r = await git(['rev-parse', '--verify', '--quiet', `${hash}^{commit}`]);
  const h = r.stdout.trim();
  return r.code === 0 && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(h) ? h : null;
}

/** The hashes an amend made `hash` from, newest first (at most 5 steps back), from HEAD's reflog (only HEAD's is read). */
async function amendedFrom(git: SafeGit, hash: string): Promise<string[]> {
  const out = await git(['reflog', 'show', '-n', '2000', '--format=%H%x1f%gs', 'HEAD']);
  if (out.code !== 0) return [];
  const rows = out.stdout.split('\n').filter(Boolean).map((l) => { const [h, gs] = l.split('\x1f'); return { h, gs: gs ?? '' }; });
  const chain: string[] = [];
  let cur = hash;
  for (let step = 0; step < 5; step++) {
    const i = rows.findIndex((r) => r.h === cur && r.gs.startsWith('commit (amend)'));
    if (i < 0 || !rows[i + 1]) break;
    cur = rows[i + 1].h;
    chain.push(cur);
  }
  return chain;
}

/** Is this commit still in HEAD's history? (A commit git no longer has counts as not.) */
async function inHistory(git: SafeGit, hash: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(hash)) return false;
  if ((await git(['cat-file', '-e', `${hash}^{commit}`])).code !== 0) return false;
  return (await git(['merge-base', '--is-ancestor', hash, 'HEAD'])).code === 0;
}

function moment(ctx: Ctx, e: Entry) {
  const d = (e.detail ?? {}) as Partial<BlameDetail>;
  return {
    session: e.session, name: ctx.sessions.nameOf(e.session) ?? ctx.sessions.get(e.session)?.name ?? e.session.slice(0, 8), at: e.ts,
    savedHash: String(d.hash ?? ''), branch: String(d.branch ?? ''), prompt: String(d.prompt ?? ''), steps: Array.isArray(d.steps) ? d.steps.map(String) : [],
    ...(d.mode ? { mode: String(d.mode) } : {}),
  };
}

/** Where the prompt is in the session's log now: counted from the newest message, and "N of M" when the whole log was read. */
async function placeOf(ctx: Ctx, session: string, promptAt: number | null): Promise<BlameAnswer['transcript']> {
  // The whole log (it is read whole anyway): a prompt older than the newest few thousand messages is still placed.
  const d = await historyIndex(ctx).detail(session, Number.MAX_SAFE_INTEGER);
  if (!d) return { exists: false };
  const own = d.messages.filter((m) => m.role === 'user' && m.text.trim() && !isCommand(m.text));
  const i = promptAt === null ? -1 : momentFor(own, promptAt, { skewMs: 3000 });
  if (i < 0) return { exists: true }; // the log is there, but this moment can't be placed in it (no saved time, or older than the log)
  const whole = d.total <= d.messages.length;
  return { exists: true, fromNewest: own.length - i, ...(whole ? { message: i + 1, of: own.length } : {}) };
}

/** The answer for a commit of the project (a real folder the caller checked). */
export async function blameCommit(ctx: Ctx, project: string, hashIn: string, gitIn?: SafeGit): Promise<BlameAnswer> {
  const git = gitIn ?? await safeGitFor(project);
  if (!git) throw bad(404, 'This project has no git history');
  const hash = await fullHash(git, hashIn);
  if (!hash) throw bad(404, 'No such commit in this project');
  const info = await git(['log', '-1', '--no-show-signature', '--format=%s%x1f%at', hash]);
  const [subject = '', at = ''] = info.stdout.replace(/\n$/, '').split('\x1f');
  const masked = maskLabel(subject, 200);
  const commit = { hash, subject: masked };
  // Looked up in the whole store (every moment kept, up to MAX_PER_PROJECT), never only the newest few thousand.
  const byHash = (h: string): Entry | undefined => momentsWhere(ctx.db, OWNER, project, 'commit', { detail: { hash: h } }, 1)[0];
  let match: Match = 'none';
  let e = byHash(hash);
  if (e) match = 'exact';
  if (!e) for (const old of await amendedFrom(git, hash)) { e = byHash(old); if (e) { match = 'rewritten'; break; } }
  if (!e && subject && at) {
    // Same message and author time, and the saved commit is no longer in HEAD's history: rewritten by a rebase or squash.
    const authorAt = Number(at) * 1000;
    const same: Entry[] = [];
    for (const x of momentsWhere(ctx.db, OWNER, project, 'commit', { text: masked, detail: { authorAt } })) {
      const d = (x.detail ?? {}) as Partial<BlameDetail>;
      if (x.text !== masked || d.authorAt !== authorAt || !d.hash || await inHistory(git, d.hash)) continue;
      same.push(x);
    }
    if (same.length === 1) { e = same[0]; match = 'probably'; }
  }
  if (!e) {
    return { match, commit, note: 'No session known for this commit: it was made outside a CodeWorks session\'s own steps (at a plain terminal, by a hook, elsewhere), before Session blame was on, or more than 180 days ago.' };
  }
  const m = moment(ctx, e);
  const notes: Record<Match, string> = {
    exact: 'Made by this session: its own step printed this commit.',
    rewritten: `This commit was rewritten (amended) from ${m.savedHash.slice(0, 10)}, which this session made.`,
    probably: `Probably this session: it made a commit with the same message and author time (${m.savedHash.slice(0, 10)}) that is no longer in this branch's history, so a rebase or squash may have rewritten it.`,
    none: '',
  };
  return { match, commit, moment: m, transcript: await placeOf(ctx, e.session, (e.detail as Partial<BlameDetail> | null)?.promptAt ?? null), note: notes[match] };
}

/** How far into the working-tree file a line is looked for (bytes); past it the answer is 'too big to compare'. */
let workingReadCap = 64 * 1024 * 1024;
/** Tests only: a smaller cap, so a test needn't write a file of that size. Returns the old value. */
export function setWorkingReadCapForTests(bytes: number): number { const old = workingReadCap; workingReadCap = bytes; return old; }

type WorkingLine = 'same' | 'differs' | 'too-big';

/** One 1 MB read buffer for every lookup, and one lookup reading at a time (they share it). */
let sharedBuf: Buffer | null = null;
let readQueue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: (buf: Buffer) => Promise<T>): Promise<T> {
  const run = readQueue.then(() => work((sharedBuf ??= Buffer.alloc(1024 * 1024))));
  readQueue = run.catch(() => undefined);
  return run;
}

/**
 * Whether the file's line `n`, as the working tree has it (opened without following links), is the committed line. Read in
 * 1 MB pieces with fs.promises (never blocking the server), only as far as line `n`: a big file is compared like any other.
 * It stops as soon as line `n` is longer than the committed line (it differs, whatever follows), and it never reads past
 * workingReadCap bytes (and one more, so a line ending exactly at the cap is still seen whole): a line further in than that
 * is 'too-big', never called changed. A file that ends within that is read to its end.
 */
async function compareWorkingLine(project: string, rel: string, n: number, committed: string): Promise<WorkingLine> {
  const full = path.join(project, rel);
  let parent: string;
  try { parent = fs.realpathSync(path.dirname(full)); } catch { return 'differs'; }
  if (parent !== project && !parent.startsWith(project + path.sep)) return 'differs';
  // The committed line came from git's output decoded as UTF-8, so its byte length is never less than the same raw bytes.
  const limit = Buffer.byteLength(committed, 'utf8');
  let fh: fs.promises.FileHandle | undefined;
  try {
    fh = await fs.promises.open(path.join(parent, path.basename(full)), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = await fh.stat();
    if (!st.isFile()) return 'differs';
    const file = fh;
    return await oneAtATime(async (buf) => {
      const readLimit = workingReadCap + 1;
      const parts: Buffer[] = [];
      let kept = 0;
      let seen = 1; // the line the next byte belongs to
      let pos = 0;
      const done = () => (Buffer.concat(parts).toString('utf8') === committed ? 'same' : 'differs');
      for (;;) {
        if (pos >= readLimit && pos < st.size) return 'too-big';
        const { bytesRead: got } = await file.read(buf, 0, Math.min(buf.length, readLimit - pos), pos);
        if (got === 0) break;
        pos += got;
        let start = 0;
        while (start < got) {
          const nl = buf.indexOf(0x0a, start);
          const end = nl < 0 || nl >= got ? got : nl;
          if (seen === n) {
            kept += end - start;
            if (kept > limit) return 'differs';
            parts.push(Buffer.from(buf.subarray(start, end)));
          }
          if (end === got) break; // this piece is used up: read the next one
          if (seen === n) return done();
          seen++; start = end + 1;
        }
      }
      // The end of the file: line n is there only when it has text (a last newline does not start a line).
      return seen === n && kept > 0 ? done() : 'differs';
    });
  } catch { return 'differs'; } finally { await fh?.close(); }
}

/**
 * A line of a file in the project: its path checked part by part (no links, nothing outside the project, a regular file at the
 * end), then `git blame` for that one line, then the commit. A line not committed yet says so.
 */
export async function blameLine(ctx: Ctx, project: string, rel: string, line: number): Promise<BlameAnswer & { line: number; path: string }> {
  if (!Number.isInteger(line) || line < 1 || line > 10_000_000) throw bad(400, 'line must be a line number');
  let cur = project;
  const parts = rel.split('/');
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st: fs.Stats;
    try { st = fs.lstatSync(cur); } catch { throw bad(404, 'That file is not in the project'); }
    if (st.isSymbolicLink()) throw bad(400, 'That path goes through a link, which Session blame does not follow');
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) throw bad(400, 'That is not a file in the project');
  }
  const real = fs.realpathSync(cur);
  if (!real.startsWith(project + path.sep)) throw bad(400, 'That file is not in the project');
  const git = await safeGitFor(project);
  if (!git) throw bad(404, 'This project has no git history');
  const shownPath = maskLabel(rel, 500);
  const uncommitted = (why: string) => ({ match: 'none' as Match, commit: { hash: '', subject: '' }, note: why, line, path: shownPath });
  // Blamed in HEAD: the committed blob, so no filter or textconv the project names reads the working-tree file.
  const out = await git(['-c', 'blame.ignoreRevsFile=', 'blame', '--porcelain', '--no-textconv', '-L', `${line},${line}`, 'HEAD', '--', rel]);
  if (out.code !== 0) {
    if (/no such path|no such ref|bad revision|ambiguous argument 'HEAD'/i.test(out.stderr)) return uncommitted('This file is not committed yet: no session can be known for its lines until it is.');
    if (/has only \d+ lines?|invalid line|-L/i.test(out.stderr)) return uncommitted(`The last commit of this file has no line ${line}: the line is new and not committed yet.`);
    throw bad(404, "git blame couldn't answer for that line");
  }
  const rows = out.stdout.split('\n');
  const hash = rows[0]?.split(' ')[0] ?? '';
  const committedText = rows.find((r) => r.startsWith('\t'))?.slice(1) ?? null;
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(hash) || /^0+$/.test(hash)) return uncommitted('This line is not committed yet.');
  const now = committedText === null ? 'differs' : await compareWorkingLine(project, rel, line, committedText);
  if (now === 'too-big') return uncommitted(`Line ${line} is too far into this file to compare with the last commit (CodeWorks reads at most the first ${Math.round(workingReadCap / (1024 * 1024))} MB), so it can't say which session wrote it.`);
  if (now === 'differs') return uncommitted(`Line ${line} has changed since the last commit and is not committed yet, so no session can be known for it yet.`);
  return { ...(await blameCommit(ctx, project, hash, git)), line, path: shownPath };
}

/** The project's saved commits, newest first (for the tab's list). */
export function recentSaved(ctx: Ctx, project: string, limit = 50) {
  return momentsOf(ctx.db, OWNER, project, 'commit', limit).map((e) => {
    const d = (e.detail ?? {}) as Partial<BlameDetail>;
    return { hash: String(d.hash ?? ''), subject: e.text, session: e.session, name: ctx.sessions.nameOf(e.session) ?? e.session.slice(0, 8), at: e.ts };
  });
}
