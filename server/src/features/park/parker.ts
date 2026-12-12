import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { isDesk } from '../../services/idleHolds.js';
import { upNext, type UpNextJob } from '../../services/upNext.js';
import { featureOn } from '../loader.js';
import { pickSessions, type Picked } from './pick.js';
import { KEY, parse, type ParkRow, type ParkState } from './state.js';
import { backText, parkText } from './text.js';

/**
 * Park the fleet. On the owner's press, every session it may ask gets one Up next job (at the front, not held by the
 * step checklist) that asks for a safe stop, a handoff file and, where it is safe, a commit on a branch of its own. The job goes
 * in only once that session has finished its turn and nobody is typing, so nothing is cut off mid-command. Bring back resumes
 * each parked session that has ended and sends every one a message that points it at its file. CodeWorks writes only Up next
 * jobs and its own state; the work is Claude's own turn in each session.
 */
export const GAP_MS = Number(process.env.CW_PARK_GAP_MS) >= 0 && process.env.CW_PARK_GAP_MS !== undefined ? Number(process.env.CW_PARK_GAP_MS) : 10_000;
/** A request that has waited this long is called slow on the sheet (the owner decides: wait, skip, or deal with it by hand). */
export const SLOW_MS = 10 * 60_000;
export const MAX_ROWS = 60;
/** How long the sheet's git facts are reused (the sheet is a person's request; the poll must not run git). */
const SHEET_TTL_MS = 30_000;
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export interface ParkView extends ParkState { slow: string[]; returning: boolean }

export class Parker {
  gapMs = GAP_MS;
  now: () => number = Date.now;
  /** Whether the feature is on (tests set their own). Checked before every start of a session in Bring back. */
  enabled: () => boolean = () => featureOn('park');
  private returning = false;
  /** A press is reading git and lining up its requests: a second press meanwhile (another device) is refused, not run twice. */
  private starting = false;
  private stopFlag = false;
  private wake: (() => void) | null = null;
  private done: Promise<void> = Promise.resolve();

  constructor(private readonly ctx: Ctx) {}

  private load(): ParkState | null {
    const s = parse(this.ctx.kv.get<unknown>(KEY, null));
    // CodeWorks restarted in the middle of Bring back: nothing is bringing them back any more, so say so and let it be pressed again.
    if (s && !this.returning) {
      let changed = false;
      for (const r of Object.values(s.rows)) if (r.state === 'returning') { r.state = 'parked'; r.why = 'CodeWorks restarted during Bring back.'; changed = true; }
      if (changed) this.save(s);
    }
    return s;
  }
  /** Write one row's new state into the list as it is now (the owner may have changed other rows meanwhile). */
  private commit(r: ParkRow) {
    const s = this.load();
    if (!s || !s.rows[r.id]) return;
    s.rows[r.id] = { ...s.rows[r.id], state: r.state, ...(r.why !== undefined ? { why: r.why } : {}) };
    if (r.why === undefined) delete s.rows[r.id].why;
    this.save(s);
  }
  private save(s: ParkState | null) { this.ctx.kv.set(KEY, s); }
  finished(): Promise<void> { return this.done; }

  private activeIds(): Set<string> {
    const rows = this.load()?.rows ?? {};
    return new Set(Object.keys(rows).filter((id) => ['waiting', 'parked', 'returning'].includes(rows[id].state)));
  }

  private sheet = new Map<string, { at: number; picked: Picked }>();
  /** Who would be asked, with git facts: for the sheet (a person's request), reused for 30 s. `fresh`: the press itself. */
  async pick(showHidden = false, fresh = false): Promise<Picked> {
    const key = showHidden ? 'h' : 'v';
    const hit = this.sheet.get(key);
    if (!fresh && hit && this.now() - hit.at < SHEET_TTL_MS) return hit.picked;
    const picked = await pickSessions(this.ctx, { showHidden, parked: this.activeIds() });
    this.sheet.set(key, { at: this.now(), picked });
    return picked;
  }

  /** How many Park could ask and how many it leaves alone, without running git (the poll on Home). */
  async counts(showHidden = false): Promise<{ ask: number; leave: number }> {
    const p = await pickSessions(this.ctx, { showHidden, parked: this.activeIds(), git: false });
    return { ask: p.ask.length, leave: p.leave.length };
  }

  /** The list as it is now, with each waiting row brought up to date from its Up next job. */
  view(): ParkView | null {
    const s = this.load();
    if (!s) return null;
    const now = this.now();
    const u = upNext(this.ctx);
    let changed = false;
    const slow: string[] = [];
    for (const r of Object.values(s.rows)) {
      if (r.state !== 'waiting') continue;
      const v = this.ctx.sessions.get(r.id);
      let job: UpNextJob | undefined;
      try { job = v ? u.list(v).list?.find((j) => j.id === r.jobId) : undefined; } catch { job = undefined; }
      const set = (state: ParkRow['state'], why?: string) => { r.state = state; if (why) r.why = why; changed = true; if (v && state !== 'parked') this.release(v); };
      // The job first: a request that was answered counts even if the session has ended since.
      if (job && job.park !== true) { set('failed', 'The request was changed by someone else.'); continue; }
      if (job && job.status === 'sent' && job.endedAt !== undefined) { set('parked'); r.parkedAt = job.endedAt; r.found = this.fileInfo(r.file, r.addedAt); continue; }
      if (!v || (v.status === 'done' && !v.tmux && !v.asleep)) { set('gone', 'The session ended before it answered.'); continue; }
      if (!job) { set('skipped', 'The request was taken off its Up next list.'); continue; }
      if (job.status === 'failed') { set('failed', job.error ?? "The request didn't send."); continue; }
      if (now - r.addedAt > SLOW_MS) slow.push(r.id);
    }
    if (changed) this.save(s);
    return { ...s, slow, returning: this.returning };
  }

  /**
   * The handoff file as found, without following a link: its size and time, or null. The path is the same on every park of a
   * session, so a file last written before this park was asked for (`since`, less a little for coarse file times) is an
   * earlier park's and counts as not written.
   */
  private fileInfo(file: string, since: number): { bytes: number; at: number } | null {
    try { const st = fs.lstatSync(file); return st.isFile() && st.mtimeMs >= since - 2000 ? { bytes: st.size, at: st.mtimeMs } : null; } catch { return null; }
  }

  /** Start: one request per chosen session that Park may ask (checked again here, not trusted from the sheet). */
  async start(ids: string[], showHidden = false): Promise<ParkView> {
    const cur = this.load();
    if (this.starting || (cur && Object.values(cur.rows).some((r) => r.state === 'waiting' || r.state === 'parked' || r.state === 'returning'))) throw httpError(409, 'Sessions are already parked or being parked. Bring them back, or clear the list, first.');
    ids = [...new Set(ids)];
    if (ids.length > MAX_ROWS) throw httpError(400, `At most ${MAX_ROWS} sessions can be parked at once.`);
    this.starting = true;
    try { return await this.startPicked(ids, showHidden); } finally { this.starting = false; }
  }

  private async startPicked(ids: string[], showHidden: boolean): Promise<ParkView> {
    const picked = await this.pick(showHidden, true);
    const byId = new Map(picked.ask.map((c) => [c.id, c]));
    const bad = ids.find((i) => !byId.has(i));
    if (bad) throw httpError(404, 'One of those can no longer be parked. Open the sheet again and pick again.');
    const now = this.now();
    const rows: Record<string, ParkRow> = {};
    const u = upNext(this.ctx);
    for (const id of ids) {
      const c = byId.get(id)!;
      const v = this.ctx.sessions.get(id)!;
      const dir = v.taskFile ? path.dirname(v.taskFile) : path.join(c.folder, '.codeworks');
      const file = path.join(dir, `park-${id.slice(0, 8)}.md`);
      const commitBranch = c.commit && c.changed ? `park/${id.slice(0, 8)}` : null;
      try {
        const job = u.add(v, { text: parkText({ file, commitBranch }) }, { park: true, byPerson: true });
        try { u.holdForPark(v, job.id); } catch (e) { try { u.remove(v, job.id); } catch { /* already gone */ } throw e; } // nothing else runs right after the request
        rows[id] = { id, label: c.label, project: c.project, folder: c.folder, jobId: job.id, file, commitBranch, state: 'waiting', addedAt: now };
      } catch (e) {
        rows[id] = { id, label: c.label, project: c.project, folder: c.folder, jobId: '', file, commitBranch, state: 'failed', addedAt: now, why: (e as Error).message.slice(0, 300) };
      }
    }
    const s: ParkState = { v: 1, at: now, rows };
    this.save(s);
    return this.view()!;
  }

  /** A straggler the owner chooses not to wait for: its request comes off the list. */
  skip(id: string): ParkView {
    if (this.returning) throw httpError(409, 'Sessions are being brought back. Wait for it, or press Stop.');
    const s = this.load();
    const r = s?.rows[id];
    if (!s || !r || r.state !== 'waiting') throw httpError(404, 'That session is not waiting to be parked.');
    const v = this.ctx.sessions.get(id);
    try { if (v) { const u = upNext(this.ctx); const j = u.list(v).list?.find((x) => x.id === r.jobId); if (j && j.status === 'waiting') u.remove(v, r.jobId); } } catch { /* already gone */ }
    if (v) this.release(v);
    r.state = 'skipped'; r.why = 'You chose not to wait for it.';
    this.save(s);
    return this.view()!;
  }

  /** Forget the list (nothing is asked or undone besides letting the held jobs go). */
  clear(): void {
    if (this.returning) throw httpError(409, 'Sessions are being brought back. Wait for it, or press Stop.');
    for (const r of Object.values(this.load()?.rows ?? {})) { const v = this.ctx.sessions.get(r.id); if (v) this.release(v); }
    this.save(null);
  }

  /** Let the jobs Park held in this session go again (never throws). */
  private release(v: NonNullable<ReturnType<Ctx['sessions']['get']>>, ended = false) {
    // A session that is not running (and not asleep) has ended: its held jobs stay paused, as ended, until the person resumes them.
    const gone = ended || (!(v.tmux && v.status !== 'done') && !v.asleep);
    try { upNext(this.ctx).release(v, gone); } catch { /* no list */ }
  }

  /** Forget the whole list with the held jobs dealt with (the daily prune): they go if the session runs, stay paused as ended if not. */
  forget(): void {
    for (const r of Object.values(this.load()?.rows ?? {})) { const v = this.ctx.sessions.get(r.id); if (v) this.release(v); }
    this.save(null);
  }

  /** Bring back: sequentially, with a gap. Only rows that are parked (or that ended before answering) and that were picked. */
  bringBack(ids?: string[]): ParkView {
    const s = this.load();
    if (!s) throw httpError(404, 'Nothing is parked.');
    if (this.returning) throw httpError(409, 'Sessions are already being brought back. Wait for it, or press Stop.');
    const pick = Object.values(s.rows).filter((r) => (ids ? ids.includes(r.id) : true) && (r.state === 'parked' || r.state === 'gone' || r.state === 'failed'));
    if (!pick.length) throw httpError(409, 'None of those can be brought back.');
    for (const r of pick) { r.state = 'returning'; delete r.why; }
    this.save(s);
    this.returning = true; this.stopFlag = false;
    this.done = this.run(pick.map((r) => r.id)).catch(() => undefined).finally(() => { this.returning = false; });
    return this.view()!;
  }

  stop(): boolean {
    if (!this.returning) return false;
    this.stopFlag = true; this.wake?.();
    return true;
  }

  private async run(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i++) {
      const r = this.load()?.rows[ids[i]];
      if (!r || r.state !== 'returning') continue;
      if (this.stopFlag) { for (const id of ids.slice(i)) { const x = this.load()?.rows[id]; if (x?.state === 'returning') { x.state = 'parked'; x.why = 'Stopped before it was brought back.'; this.commit(x); } } return; }
      const ok = await this.one(r);
      this.commit(r);
      if (ok && i < ids.length - 1 && !this.stopFlag) await new Promise<void>((res) => { const t = setTimeout(() => { this.wake = null; res(); }, this.gapMs); this.wake = () => { clearTimeout(t); this.wake = null; res(); }; });
    }
  }

  /** One session back: start it if it ended (its saved launch settings, start()'s own checks), then line up the message. */
  private async one(r: ParkRow): Promise<boolean> {
    const fail = (why: string) => { r.state = 'failed'; r.why = why.slice(0, 300); return false; };
    if (!this.enabled()) return fail('Park the fleet was turned off.');
    let v = this.ctx.sessions.get(r.id);
    if (!v) return fail('CodeWorks no longer knows this session.');
    if (v.host) return fail('It belongs to another box.');
    if (v.test) return fail('It is a CodeWorks test session.');
    if (isDesk(this.ctx, v)) return fail('It is an always-on background session, which is never brought back from here.');
    // Lost with its tmux session (a reboot, a crash): Whole-box recovery owns those; resume it there, then press Bring back again.
    if (v.lost) { r.state = 'parked'; r.why = 'It was lost with its tmux session: resume it from the Recovery card, then press Bring back again.'; return false; }
    let startedByUs = false;
    try {
      if (v.asleep) { await this.ctx.sessions.wakeSession(v.id); startedByUs = true; }
      else if (!v.tmux || v.status === 'done') {
        const opts = this.ctx.sessions.resumeOptionsOf(r.id);
        if (!opts) return fail("CodeWorks has no folder saved for it, so it can't be resumed the way it was.");
        await this.ctx.sessions.start(opts);
        startedByUs = true;
      } // already running: only the message below
      v = this.ctx.sessions.get(r.id) ?? v;
      const written = this.fileInfo(r.file, r.addedAt) !== null;
      // To the front, past the step checklist (Park's own kind of job), so it is the first thing the session is told.
      upNext(this.ctx).add(v, { text: backText(r.file, r.commitBranch, written) }, { park: true, byPerson: true });
      r.state = 'back'; delete r.why;
      this.commit(r); // saved right away, before anything else is awaited
      this.release(v, startedByUs); // started or woken here: the held jobs stay paused as ended; a session that stayed running gets them back
      return true;
    } catch (e) { return fail((e as Error).message); }
  }
}

const byCtx = new WeakMap<object, Parker>();
export function parkerFor(ctx: Ctx): Parker {
  let p = byCtx.get(ctx);
  if (!p) { p = new Parker(ctx); byCtx.set(ctx, p); }
  return p;
}
