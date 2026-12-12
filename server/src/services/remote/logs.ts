import fs from 'node:fs';
import path from 'node:path';
import type { NewCwEvent } from '../../lib/events.js';
import type { SessionView } from '../../lib/state.js';
import { LogEvents, MAX_LINE_BYTES, type LogEventsBox } from './logEvents.js';
import { HostUnreachable, RemoteCommandError } from './ssh.js';
import { BOX_ID } from './boxes.js';
import { boxOfView } from './sessionBox.js';
import { boxName } from '../../lib/owner.js';

/**
 * Local copies of the Claude logs of sessions on other boxes. The Conversation
 * window, the context meter and the token counts all read Claude's log (~/.claude/projects/<folder>/<session>.jsonl), and
 * a box session's log is on the box. Every 2 s CodeWorks asks the box how big the log is and copies only the bytes it
 * doesn't have yet into STATE_DIR/remote/<box id>/projects/<folder>/<session>.jsonl, where the log readers
 * (transcripts.ts, tokenUsage.ts) look after this server's own folder. Claude only ever appends to its log, so the copy's
 * size is how far it has got; a log that got smaller was replaced, and is copied again from the start. The session's
 * subagent and workflow-agent logs (<session>/subagents/...) are copied the same way, so a box's token totals count them.
 * Hard limits (LogCopyLimits) keep a box from filling this server's root disk through these copies; each limit reached
 * shows as a plain note on the session's timeline, once.
 *
 * A box has no way to report to CodeWorks (one-way for every box), so the new lines of each session's own log are also
 * turned into the events its hooks would have sent (remote/logEvents.ts) and handed to the sessions: that is how a box
 * session's prompts, tool calls, replies and turn ends reach its status and timeline.
 */

/** What the copier needs of a box connection (remote/ssh.ts SshBox has it; the tests pass a stand-in). */
export interface LogBox {
  run(argv: string[], opts?: { input?: string; timeoutMs?: number }): Promise<string>;
}

export interface LogCopyDeps {
  /** The sessions CodeWorks knows (ctx.sessions): listed every round, and handed the events read from the copied logs. */
  sessions: { list(): SessionView[]; ingest?(e: NewCwEvent): unknown };
  /**
   * The box list (Settings' boxes), for naming a box session's project from the box's project folders ('<box id>:<name>').
   * Without it, an event takes the project its session already shows.
   */
  boxes?: () => LogEventsBox[];
  /** Every box's connection by box id (remote/connections.ts). */
  connections: { get(id: string): LogBox | undefined };
  /** CodeWorks' state folder (config.ts STATE_DIR); the copies go in <stateDir>/remote. */
  stateDir: string;
  /** Most bytes copied per session per tick (4 MB; tests pass less). */
  maxBytesPerTick?: number;
  /** How long to wait before looking again for a log that isn't on the box yet (10 s). */
  retryFindMs?: number;
  /** The limits on what a box can make CodeWorks write (the defaults below; tests pass smaller ones). */
  limits?: Partial<LogCopyLimits>;
  clock?: () => number;
}

/**
 * Hard limits on what a box can make CodeWorks write. The copies go in STATE_DIR, on this server's root disk, where system
 * snapshots may live: a box is a machine CodeWorks reaches into, not one it trusts, and a log that grows
 * without end (a runaway session, a box that is broken or hostile) must not be able to fill that disk.
 */
export interface LogCopyLimits {
  /** Largest copy of one log (a session's own or one subagent's); past it, that log isn't copied any more. */
  logBytes: number;
  /** Most subagent and workflow-agent logs copied per session; the rest are left on the box. */
  subagentFiles: number;
  /** Most bytes in all of one box's copies (STATE_DIR/remote/<box>); past it, nothing more is copied from that box. */
  boxBytes: number;
  /** Most times in an hour a session's copies may start again from byte 0 (a log that keeps shrinking, or moving folders). */
  restartsPerHour: number;
}

/**
 * 200 MB per log: a long Claude session's log is tens of MB at most, so a log past this is not a conversation anyone
 * reads in the Conversation window, and copying it on would only fill the disk.
 */
export const MAX_LOG_COPY_BYTES = 200 * 1024 * 1024;
/** 64 subagent logs per session: a busy workflow starts a few dozen; a box listing thousands would mean thousands of files here. */
export const MAX_SUBAGENT_FILES_PER_SESSION = 64;
/**
 * 2 GB per box: room for many long sessions, while a few boxes together stay far below the free space the snapshots
 * need. Copies stay after their sessions end, so old ones count too until they are deleted.
 */
export const MAX_BOX_COPY_BYTES = 2 * 1024 * 1024 * 1024;
/**
 * 3 starts from byte 0 per session per hour: a log is replaced or moved rarely (it is only ever appended to), so a log
 * that keeps shrinking and growing, or moving between folders on the box, would otherwise be copied whole again every
 * 2 s, rewriting up to 4 MB a round on the disk.
 */
export const MAX_RESTARTS_PER_HOUR = 3;
/** How often the size of a box's copies is measured again from the disk (in between, what CodeWorks writes is added). */
export const BOX_USAGE_RECHECK_MS = 60_000;
const HOUR_MS = 3_600_000;

export const LOG_COPY_INTERVAL_MS = 2000;
export const MAX_COPY_BYTES = 4 * 1024 * 1024;
/** After a session leaves (its pane cleared, done, reaped), its final rounds run for at most this long once its box answers. */
export const FINAL_ROUNDS_MS = 60_000;
/**
 * The first time a session's log is read from its start, its lines from more than this long before CodeWorks began
 * following it are history (a resumed session's earlier turns): copied, but not turned into events. The slack covers the
 * time the log takes to be found and a box clock a little behind this server's.
 */
export const HISTORY_SLACK_MS = 2 * 60_000;
/** Most subagent logs brought up to date per session per round (the rest wait for the next rounds). */
export const MAX_SUBAGENT_FILES_PER_ROUND = 32;

const UUID_SRC = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID = new RegExp(`^${UUID_SRC}$`, 'i');
/** A subagent's log, relative to the session's subagents folder, as Claude Code lays them out. */
const SUBAGENT_REL = /^(?:workflows\/wf_[A-Za-z0-9_-]{1,64}\/)?agent-[A-Za-z0-9_-]{1,128}\.jsonl$/;
/** A log relative to its project folder: <session>.jsonl, or one of its subagents' logs under <session>/subagents/. */
const LOG_REL = new RegExp(`^${UUID_SRC}(?:\\.jsonl|/subagents/${SUBAGENT_REL.source.slice(1, -1)})$`, 'i');

/**
 * Finds the session's log on the box: the folder under ~/.claude/projects that holds <session id>.jsonl. A fixed script;
 * the id comes in as $1 (shJoin quotes it, and it was checked to be a UUID first), so nothing from outside is shell code.
 * Prints each matching folder's name on its own line; nothing when the log isn't written yet. A log or a folder that is a
 * link is never named: a link could lead to any file the box user can read.
 */
export const FIND_SCRIPT = 'cd "$HOME/.claude/projects" 2>/dev/null || exit 0; for f in */"$1".jsonl; do [ -f "$f" ] && [ ! -L "$f" ] && [ ! -L "${f%/*}" ] && printf \'%s\\n\' "${f%/*}"; done; exit 0';

/**
 * Size, then the new bytes. $1 folder, $2 the log's path inside it (<session>.jsonl or <session>/subagents/...), $3 how
 * many bytes the copy has, $4 the most to send, $5 "1" to list the session's subagent logs too. Prints "<size> <from>" on
 * the first line, the bytes from <from> on, base64, on the second (run() hands back text, and a cut in the middle of a
 * UTF-8 character must not change the bytes), then with $5 one "<size> <path under subagents/>" line per subagent log.
 * <from> is $3, or 0 when the log is now smaller than the copy (it was replaced). Exit 3: the log isn't there any more,
 * or the folder, a folder on the way or the log itself is a link (refused, never followed).
 */
export const COPY_SCRIPT = [
  'cd "$HOME/.claude/projects" 2>/dev/null || exit 3',
  'f=$1',
  '[ -d "$f" ] && [ ! -L "$f" ] || exit 3',
  'set -f',
  'IFS=/',
  'for c in $2; do f="$f/$c"; [ -L "$f" ] && exit 3; done',
  'unset IFS',
  '[ -f "$f" ] || exit 3',
  's=$(stat -c %s -- "$f") || exit 3',
  'o=$3',
  '[ "$s" -lt "$o" ] && o=0',
  'printf \'%s %s\\n\' "$s" "$o"',
  '[ "$s" -gt "$o" ] && [ "$4" -gt 0 ] && tail -c +"$((o + 1))" -- "$f" | head -c "$4" | base64 -w0',
  'printf \'\\n\'',
  'if [ "$5" = 1 ]; then',
  '  d="./$1/${2%.jsonl}"',
  '  [ -d "$d/subagents" ] && [ ! -L "$d" ] && [ ! -L "$d/subagents" ] && find "$d/subagents" -mindepth 1 -maxdepth 3 -type f -name \'agent-*.jsonl\' -printf \'%s %P\\n\' 2>/dev/null',
  'fi',
  'exit 0',
].join('\n');

/** A folder name from the box, before it becomes part of a path here: one plain name, never a way out of the folder. */
export function safeFolderName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && name !== '.' && name !== '..' && !/[/\\\u0000-\u001f\u007f]/.test(name);
}

interface Copy {
  box: string;
  id: string;
  /** The folder its log is in on the box, once found. */
  folder: string | null;
  nextFindAt: number;
  /** When the session left the live set (its pane cleared, done, reaped); null while it is live. */
  leftAt: number | null;
  /** The first round after it left in which its box answered (its final rounds run from here); null while the box doesn't. */
  catchUpFrom: number | null;
  /** Rounds in a row, after it left, in which the box was asked and had no new bytes. */
  quiet: number;
  /** When this copier began following the session. */
  since: number;
  /** The project its session shows, for its events when the box's project folders aren't known. */
  project: string;
  /**
   * Its logs (relative to the folder, so a log that moves to another folder on the box keeps its mark) whose copy reached
   * limits.logBytes while the log on the box went past it: never written again.
   */
  full: Set<string>;
  /** The subagent logs (relative to subagents/) its copy takes: at most limits.subagentFiles. */
  subs: Set<string>;
  /** Whether `subs` has been filled with the subagent copies already on disk (after a restart of CodeWorks). */
  subsSeeded: boolean;
  /** When its copies started again from byte 0 within the last hour, oldest first. */
  restarts: number[];
  /** Nothing is copied for it before this time (its log kept starting over); 0 when it isn't held back. */
  heldUntil: number;
  /** The notes already shown on the session, each only once. */
  noted: Set<string>;
}

function newCopy(box: string, id: string, now: number, project: string): Copy {
  return {
    box, id, folder: null, nextFindAt: 0, leftAt: null, catchUpFrom: null, quiet: 0, since: now, project,
    full: new Set(), subs: new Set(), subsSeeded: false, restarts: [], heldUntil: 0, noted: new Set(),
  };
}

export class LogCopier {
  /** Per session (box id + session id): where its log is on the box and how its final rounds stand. */
  private copies = new Map<string, Copy>();
  /** Boxes whose round is under way: a box's sessions are copied one after another, never two rounds of a box at once. */
  private busy = new Set<string>();
  private readonly max: number;
  private readonly retryFindMs: number;
  private readonly clock: () => number;
  /** Turns the new lines of each session's log into events (only when the sessions take them). */
  private readonly events: LogEvents;
  private readonly lim: LogCopyLimits;
  /** Per box: the bytes in its copy folder, and when they were last measured from the disk. */
  private usage = new Map<string, { bytes: number; at: number }>();

  constructor(private deps: LogCopyDeps) {
    this.max = deps.maxBytesPerTick ?? MAX_COPY_BYTES;
    this.retryFindMs = deps.retryFindMs ?? 10_000;
    this.clock = deps.clock ?? Date.now;
    this.lim = {
      logBytes: MAX_LOG_COPY_BYTES, subagentFiles: MAX_SUBAGENT_FILES_PER_SESSION, boxBytes: MAX_BOX_COPY_BYTES,
      restartsPerHour: MAX_RESTARTS_PER_HOUR, ...deps.limits,
    };
    this.events = new LogEvents({ boxes: deps.boxes, clock: this.clock });
  }

  /** Where the copy of a box session's log goes (null for a name that isn't safe). */
  copyPath(box: string, folder: string, sessionId: string): string | null {
    return UUID.test(sessionId) ? this.relPath(box, folder, `${sessionId}.jsonl`) : null;
  }

  /** Where the copy of a log at <folder>/<rel> on the box goes (null for a name that isn't safe). */
  private relPath(box: string, folder: string, rel: string): string | null {
    if (!BOX_ID.test(box) || !safeFolderName(folder) || !LOG_REL.test(rel)) return null;
    return path.join(this.deps.stateDir, 'remote', box, 'projects', folder, ...rel.split('/'));
  }

  /**
   * One round. Live box sessions (a tmux pane, their box not marked unreachable) are brought up to date, at most `max`
   * bytes each. A session that left since (its pane cleared, done, reaped) gets final rounds while its box answers, until
   * two rounds in a row in which the box was asked bring nothing new, or FINAL_ROUNDS_MS pass after the box first answered;
   * one that left while its box was down waits, however long that takes, and is caught up whenever the box answers again.
   * Only a box taken off the list (no connection any more) ends the wait. Boxes run side by side; each box's sessions one
   * after another, so a box that turns out unreachable is asked only once per round. Resolves when every box is done.
   */
  async tick(): Promise<void> {
    const now = this.clock();
    const live = new Set<string>();
    const paused = new Set<string>();
    for (const v of this.deps.sessions.list()) {
      const box = boxOfView(v);
      if (!box || !BOX_ID.test(box) || !UUID.test(v.id)) continue;
      const key = `${box}/${v.id}`;
      if (!v.hostDown && !v.tmux) continue;
      if (v.hostDown) paused.add(key); else live.add(key);
      // A live session on a box marked unreachable is tracked too, so that if it turns out to have ended there, its copy is
      // caught up once the box answers.
      const known = this.copies.get(key);
      if (!known && v.tmux) this.copies.set(key, newCopy(box, v.id, now, v.project));
      else if (known && v.project) known.project = v.project;
    }
    const byBox = new Map<string, Copy[]>();
    for (const [key, c] of this.copies) {
      if (live.has(key)) {
        c.leftAt = null; c.catchUpFrom = null; c.quiet = 0;
      } else {
        if (c.leftAt === null && !paused.has(key)) c.leftAt = now;
        // Its box is marked unreachable: wait for it (the final rounds' clock starts again once it answers).
        if (paused.has(key)) { c.catchUpFrom = null; continue; }
        // Its box was taken off the list: there is nothing left to catch up from.
        if (!this.deps.connections.get(c.box)) { this.drop(key, c); continue; }
        if (c.catchUpFrom !== null && now - c.catchUpFrom > FINAL_ROUNDS_MS) { this.drop(key, c); continue; }
      }
      const list = byBox.get(c.box);
      if (list) list.push(c); else byBox.set(c.box, [c]);
    }
    await Promise.all([...byBox].map(([box, list]) => this.copyBox(box, list, now)));
  }

  /** Stop following a session: its copy stays, its events' memory goes. */
  private drop(key: string, c: Copy): void {
    if (this.copies.get(key) !== c) return;
    this.copies.delete(key);
    this.events.forget(c.box, c.id);
  }

  private async copyBox(box: string, list: Copy[], now: number): Promise<void> {
    if (this.busy.has(box)) return; // the last round of this box is still going: its sessions wait for the next one
    const conn = this.deps.connections.get(box);
    if (!conn) return;
    this.busy.add(box);
    try {
      for (const c of list) {
        let got: number | null;
        try {
          got = await this.copyOne(conn, c);
        } catch (e) {
          if (e instanceof HostUnreachable) {
            // The copies stay as they are; the rest of this box waits for the next round, and so do final rounds' clocks.
            for (const x of list) if (x.leftAt !== null) x.catchUpFrom = null;
            return;
          }
          continue; // one session's trouble never stops the others
        }
        // A round that didn't ask the box (its log is to be looked for again later) says nothing about the box.
        if (c.leftAt !== null && got !== null) {
          c.catchUpFrom ??= now;
          c.quiet = got > 0 ? 0 : c.quiet + 1;
          if (c.quiet >= 2) this.drop(`${c.box}/${c.id}`, c);
        }
      }
    } finally { this.busy.delete(box); }
  }

  /**
   * Brings one session's copies up to date; resolves to the number of new bytes, or null when the box wasn't asked (its
   * log is to be looked for again later). Throws HostUnreachable.
   */
  private async copyOne(conn: LogBox, c: Copy): Promise<number | null> {
    // Held back by a limit: nothing more comes for now, which a session that left counts as a round with nothing new.
    if (this.clock() < c.heldUntil) return 0;
    if (this.boxLeft(c.box) <= 0) {
      this.note(c, 'box-full', `The copies of ${c.box}'s logs on ${boxName()} passed ${size(this.lim.boxBytes)}; CodeWorks stopped copying them`);
      return 0;
    }
    c.noted.delete('box-full'); // room again (copies were deleted): a later fill is noted again
    try {
      if (!c.folder) {
        if (this.clock() < c.nextFindAt) return null;
        const found = await this.find(conn, c.id);
        if (!found) { c.nextFindAt = this.clock() + this.retryFindMs; return 0; }
        const others = this.otherCopies(c.box, found, c.id);
        if (others.length) {
          // A log that moved to another folder on the box is copied again from byte 0 in its new folder: a start over, held
          // to the same limit as a log that got smaller. Held back, it stays unfound, so its old copy stays until it may go.
          if (!this.mayStartOver(c)) return 0;
          // Its copy in the old folder goes, so only one copy exists. Its 'full' marks stay (they don't name the folder): a
          // log past its limit isn't copied again in the new folder.
          removeCopies(others);
          c.subs.clear(); c.subsSeeded = false;
          this.usage.delete(c.box); // copies were removed: measured again
        }
        c.folder = found;
      }
      return await this.copySession(conn, c, c.folder);
    } catch (e) {
      if (e instanceof HostUnreachable) throw e;
      if (e instanceof HeldBack) return 0;
      // The log moved or went (exit 3), or the answer made no sense: look for it again next time.
      if (e instanceof RemoteCommandError || e instanceof BadAnswer) { c.folder = null; c.nextFindAt = this.clock() + this.retryFindMs; return 0; }
      throw e;
    }
  }

  private async find(conn: LogBox, id: string): Promise<string | null> {
    const out = await conn.run(['sh', '-c', FIND_SCRIPT, 'sh', id], { timeoutMs: 15_000 });
    for (const line of out.split('\n')) if (safeFolderName(line)) return line;
    return null;
  }

  /** The session's log, then its subagents' logs that differ from their copies, all within one `max` per round. */
  private async copySession(conn: LogBox, c: Copy, folder: string): Promise<number> {
    const { box, id } = c;
    const budget = { left: this.max };
    const main = await this.copyFile(conn, c, folder, `${id}.jsonl`, budget, true);
    if (main.wrote || main.fromStart) this.report(c, main.bytes, main.fromStart, () => lineStartBefore(main.file, main.from));
    let got = main.wrote;
    let asked = 0;
    if (!c.subsSeeded) {
      // After a restart of CodeWorks: the subagent copies already on disk are the ones this session's copy takes.
      for (const sub of main.subagents) {
        if (c.subs.size >= this.lim.subagentFiles) break;
        const file = this.relPath(box, folder, `${id}/subagents/${sub.rel}`);
        if (file && fs.existsSync(file)) c.subs.add(sub.rel);
      }
      c.subsSeeded = true;
    }
    for (const sub of main.subagents) {
      if (budget.left <= 0 || asked >= MAX_SUBAGENT_FILES_PER_ROUND || this.boxLeft(box) <= 0) break;
      if (!c.subs.has(sub.rel) && c.subs.size >= this.lim.subagentFiles) {
        this.note(c, 'subagents', `It has more than ${this.lim.subagentFiles} subagent logs on the box; CodeWorks copies only the first ${this.lim.subagentFiles}`);
        continue;
      }
      const rel = `${id}/subagents/${sub.rel}`;
      const file = this.relPath(box, folder, rel);
      if (!file || c.full.has(rel) || sizeOf(file) === sub.size) continue;
      c.subs.add(sub.rel);
      asked++;
      try {
        got += (await this.copyFile(conn, c, folder, rel, budget, false)).wrote;
      } catch (e) {
        // A subagent log that went or answered oddly is only skipped; the session's own log stays where it was found.
        if (e instanceof RemoteCommandError || e instanceof BadAnswer) continue;
        throw e;
      }
    }
    return got;
  }

  private async copyFile(
    conn: LogBox, c: Copy, folder: string, rel: string, budget: { left: number }, listSubagents: boolean,
  ): Promise<{ wrote: number; bytes: Buffer; fromStart: boolean; file: string; from: number; subagents: Array<{ rel: string; size: number }> }> {
    const box = c.box;
    const file = this.relPath(box, folder, rel);
    if (!file) throw new BadAnswer('unsafe name');
    const base = path.join(this.deps.stateDir, 'remote');
    ensurePrivateDir(base, path.relative(base, path.dirname(file)));
    const have = sizeOf(file);
    // A log past its limit is never written again; its session's own log is still asked for its size and its subagents.
    const stopped = c.full.has(rel);
    // Never more than the round's budget, the room left in this log's copy, or the room left in the box's copies.
    const want = stopped ? 0 : Math.max(0, Math.min(budget.left, this.lim.logBytes - have, this.boxLeft(box)));
    const out = await conn.run(
      ['sh', '-c', COPY_SCRIPT, 'sh', folder, rel, String(have), String(want), listSubagents ? '1' : '0'],
      { timeoutMs: 30_000 },
    );
    const lines = out.split('\n');
    const m = /^(\d+) (\d+)$/.exec(lines[0] ?? '');
    if (!m) throw new BadAnswer('no size line');
    const logSize = Number(m[1]);
    const from = Number(m[2]);
    if (from !== 0 && from !== have) throw new BadAnswer('unexpected offset');
    const b64 = (lines[1] ?? '').trim();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new BadAnswer('not base64');
    const subagents: Array<{ rel: string; size: number }> = [];
    if (listSubagents) {
      for (const line of lines.slice(2)) {
        const s = /^(\d+) (.+)$/.exec(line);
        if (s && SUBAGENT_REL.test(s[2])) subagents.push({ rel: s[2], size: Number(s[1]) });
      }
    }
    const none = { wrote: 0, bytes: Buffer.alloc(0), fromStart: false, file, from, subagents };
    if (stopped) return none;
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length > want) throw new BadAnswer('too many bytes');
    budget.left -= bytes.length;
    if (from === 0 && have > 0) {
      // The log on the box is smaller than the copy: it was replaced. Start the copy again from its first byte, unless
      // this session's copies started over too often in the last hour: then hold the session back until that eases.
      if (!this.mayStartOver(c)) throw new HeldBack();
      writeCopy(file, bytes, true);
      this.addUsed(box, bytes.length - have);
    } else if (bytes.length) {
      writeCopy(file, bytes, false);
      this.addUsed(box, bytes.length);
    }
    const copied = (from === 0 ? 0 : have) + bytes.length;
    if (logSize > this.lim.logBytes && copied >= this.lim.logBytes) {
      c.full.add(rel);
      const whose = listSubagents ? 'Its log' : 'A subagent\'s log';
      this.note(c, `full:${rel}`, `${whose} on the box passed ${size(this.lim.logBytes)}; CodeWorks stopped copying it`);
    }
    // The bytes start at the log's first byte: a first copy, or the copy started again.
    const fromStart = from === 0 && (have > 0 || bytes.length > 0);
    return { wrote: bytes.length, bytes, fromStart, file, from, subagents };
  }

  /**
   * Whether a session's copies may start again from byte 0 now (its log got smaller, or moved to another folder on the
   * box): at most limits.restartsPerHour times in an hour. Counts this one when it may; otherwise holds the session back
   * until the oldest start in the hour is an hour old, and says so once.
   */
  private mayStartOver(c: Copy): boolean {
    const now = this.clock();
    c.restarts = c.restarts.filter((t) => now - t < HOUR_MS);
    if (c.restarts.length >= this.lim.restartsPerHour) {
      c.heldUntil = c.restarts[0] + HOUR_MS;
      this.note(c, 'restarts', `Its log on the box started over or moved more than ${this.lim.restartsPerHour} times in an hour; CodeWorks stopped copying it for up to an hour`);
      return false;
    }
    c.restarts.push(now);
    return true;
  }

  /** Room left in a box's copies (limits.boxBytes less what its copy folder holds). */
  private boxLeft(box: string): number {
    const now = this.clock();
    let u = this.usage.get(box);
    if (!u || now - u.at >= BOX_USAGE_RECHECK_MS) {
      u = { bytes: folderBytes(path.join(this.deps.stateDir, 'remote', box)), at: now };
      this.usage.set(box, u);
    }
    return this.lim.boxBytes - u.bytes;
  }

  private addUsed(box: string, delta: number): void {
    const u = this.usage.get(box);
    if (u) u.bytes = Math.max(0, u.bytes + delta);
  }

  /** A plain note on the session's timeline (the copy reached a limit), once per session for each kind of note. */
  private note(c: Copy, key: string, text: string): void {
    if (c.noted.has(key)) return;
    c.noted.add(key);
    const ingest = this.deps.sessions.ingest?.bind(this.deps.sessions);
    if (!ingest) return;
    try {
      ingest({ ts: this.clock(), session_id: c.id, project: c.project, agent: 'main', kind: 'note', summary: text, payload: { text, source: 'log-copy' }, host: c.box });
    } catch { /* a note never stops the copy */ }
  }

  /**
   * The events in a session's new log bytes, handed to the sessions; nothing in them can stop the copy. `startPartial`
   * reads the start of the line they continue from the copy, for a session first seen in the middle of its log.
   */
  private report(c: Copy, bytes: Buffer, fromStart: boolean, startPartial: () => Buffer | null): void {
    const ingest = this.deps.sessions.ingest?.bind(this.deps.sessions);
    if (!ingest) return;
    let events: NewCwEvent[];
    try {
      events = this.events.feed(c.box, c.id, bytes, { fromStart, since: c.since - HISTORY_SLACK_MS, fallbackProject: c.project, startPartial });
    } catch { return; }
    for (const e of events) {
      try { ingest(e); } catch { /* one event's trouble never stops the others */ }
    }
  }

  /** The copies of this session's log (and its subagents' logs) in every folder but `keep`. Never follows a link. */
  private otherCopies(box: string, keep: string, id: string): Array<{ target: string; dir: boolean }> {
    const remote = path.join(this.deps.stateDir, 'remote');
    const projects = path.join(remote, box, 'projects');
    if (![remote, path.join(remote, box), projects].every(plainDir)) return [];
    let names: string[];
    try { names = fs.readdirSync(projects); } catch { return []; }
    const found: Array<{ target: string; dir: boolean }> = [];
    for (const name of names) {
      if (name === keep || !safeFolderName(name)) continue;
      const dir = path.join(projects, name);
      if (!plainDir(dir)) continue;
      for (const target of [path.join(dir, `${id}.jsonl`), path.join(dir, id)]) {
        let st: fs.Stats;
        try { st = fs.lstatSync(target); } catch { continue; }
        found.push({ target, dir: st.isDirectory() });
      }
    }
    return found;
  }

}

/** Removes copies found by LogCopier.otherCopies. Never follows a link. */
function removeCopies(copies: Array<{ target: string; dir: boolean }>): void {
  for (const { target, dir } of copies) {
    if (dir) fs.rmSync(target, { recursive: true, force: true }); // rm never follows links inside
    else fs.unlinkSync(target);
  }
}

function plainDir(p: string): boolean {
  try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}

class BadAnswer extends Error {}
/** A session's copy is held back by a limit (remote/logs.ts LogCopyLimits.restartsPerHour). */
class HeldBack extends Error {}

/** "200 MB", "2 GB" (or plain bytes, for the small limits the tests use). */
function size(n: number): string {
  if (n >= 1024 ** 3) return `${+(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${+(n / 1024 ** 2).toFixed(1)} MB`;
  return `${n} bytes`;
}

/** The bytes in the files under a folder, never following a link; 0 for a folder that isn't there. */
function folderBytes(dir: string): number {
  let total = 0;
  const todo = [dir];
  while (todo.length) {
    const d = todo.pop() as string;
    let names: string[];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const name of names) {
      const p = path.join(d, name);
      let st: fs.Stats;
      try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isDirectory()) todo.push(p);
      else if (st.isFile()) total += st.size;
    }
  }
  return total;
}

/**
 * The bytes of the copy before byte `end` that come after its last newline there: the start of a line whose rest the new
 * bytes bring (CodeWorks was restarted while the box was writing it). Empty when the copy ends with a whole line; null
 * when that start is longer than a line may be. Never follows a link.
 */
export function lineStartBefore(file: string, end: number, maxLine = MAX_LINE_BYTES): Buffer | null {
  if (end <= 0) return Buffer.alloc(0);
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch { return Buffer.alloc(0); }
  try {
    const chunks: Buffer[] = [];
    let pos = end;
    let len = 0;
    while (pos > 0) {
      const n = Math.min(64 * 1024, pos);
      const buf = Buffer.alloc(n);
      let got = 0;
      while (got < n) { const r = fs.readSync(fd, buf, got, n - got, pos - n + got); if (r <= 0) break; got += r; }
      if (got < n) return Buffer.alloc(0); // the copy is shorter than it was: nothing to go on
      pos -= n;
      const nl = buf.lastIndexOf(0x0a);
      if (nl >= 0) { chunks.unshift(buf.subarray(nl + 1)); len += n - nl - 1; break; }
      chunks.unshift(buf);
      len += n;
      if (len > maxLine) return null;
    }
    return len > maxLine ? null : Buffer.concat(chunks, len);
  } catch { return Buffer.alloc(0); } finally { fs.closeSync(fd); }
}

function sizeOf(file: string): number {
  try { const st = fs.lstatSync(file); return st.isFile() ? st.size : 0; } catch { return 0; }
}

/**
 * Make <base>/<rel> folder by folder, each 0700, refusing any part that is a link or not a folder (nothing planted in the
 * state folder may send the copy somewhere else).
 */
function ensurePrivateDir(base: string, rel: string): void {
  let at = path.dirname(base);
  for (const part of [path.basename(base), ...rel.split(path.sep).filter(Boolean)]) {
    at = path.join(at, part);
    try { fs.mkdirSync(at, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(at);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${at} is not a plain folder`);
  }
}

/** Append (or, when `fresh`, replace the copy with) these bytes; 0600, never through a link. */
function writeCopy(file: string, bytes: Buffer, fresh: boolean): void {
  const { O_WRONLY, O_CREAT, O_APPEND, O_TRUNC, O_NOFOLLOW } = fs.constants;
  const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_NOFOLLOW | (fresh ? O_TRUNC : O_APPEND), 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`${file} is not a plain file`);
    let off = 0;
    while (off < bytes.length) off += fs.writeSync(fd, bytes, off, bytes.length - off);
  } finally { fs.closeSync(fd); }
}

/**
 * Start copying every 2 s; returns the function that stops it. remote/manager.ts starts it the first time the box list
 * has a box (index.ts hands it the sessions, the box list, the connections and the state folder; the box list names a
 * box session's events after the box's project folders, so it is required here). With no boxes on the list no session
 * has a host, so a round does nothing.
 */
export function startLogCopy(deps: LogCopyDeps & { boxes: () => LogEventsBox[] }): () => void {
  const copier = new LogCopier(deps);
  // Rounds may overlap: a slow box must not hold up the copies from the others. A box whose round is still under way is
  // skipped by the next round (LogCopier.busy), so each session has at most one copy going.
  const round = () => { void copier.tick().catch(() => undefined); };
  const timer = setInterval(round, LOG_COPY_INTERVAL_MS);
  timer.unref();
  round();
  return () => clearInterval(timer);
}
