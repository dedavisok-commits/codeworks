import crypto from 'node:crypto';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { scanRootsOf } from '../../services/projects.js';
import { restorePoints } from '../../services/restorePoints.js';
import { projectFolderOf } from '../../services/sessions.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { CLASS_INFO, HOLD_CLASSES, RISK_CLASSES, isHeld, type HoldClass, type RiskSettings } from './classes.js';

/**
 * Risk-tiered approvals' held commands. The bridge part (mods/codeworks-bridge/hooks/parts/riskApprovals.ts) asks
 * for a hold before a command in a dangerous class; this keeps it, takes a restore point of the project at once, and
 * answers the part's waits: 'wait' while the person hasn't answered, 'allow' once they typed the word (and the point is
 * settled), 'deny' when they refused, or when nobody answered within the owner's wait.
 *
 * Only `answer` lets a command run, and only the routes' person-only check reaches it (lib/personCheck.ts: the person's own
 * browser, never a Claude session's programs). The words of every held class must be typed; a near miss is refused and the
 * hold stays. What is approved is exactly what was shown: the whole command is kept (as its sha256) and shown on the card
 * raw, unmasked, with only long runs of blank lines, spaces and tabs folded into a visible marker (⟨900 spaces⟩), so nothing
 * can hide in a masked region or off the edge of the box. A command that can't be shown that way (over SHOW_MAX characters
 * or MAX_LINES lines, or holding invisible or control characters) is refused at once, never held. An answer names the hash
 * it was given for, and each of the bridge's waits sends the command again: a different command never gets 'allow'.
 *
 * The raw text (`shown`) goes only to the card: the GET route is person-only (the person's own browser, behind the same check
 * as the answer), and it is never written to a session, a log, the timeline, Needs you, a journal or a restore point's text;
 * those get `command`, masked first (redactThenCut) and cut after.
 * Holds live in memory: a CodeWorks that restarts forgets them, the part hears 'unknown' and asks again (a new card).
 */

export type HoldState = 'waiting' | 'allowed' | 'refused' | 'expired' | 'abandoned';
export type PointState = 'taking' | 'taken' | 'none' | 'failed';

export interface Hold {
  id: string;
  sessionId: string;
  /** The project's name and folder ('' when the session is in no project). */
  project: string;
  projectPath: string;
  /** The command masked and cut: for the timeline, Needs you and the restore point's text (never the card). */
  command: string;
  /** The whole raw command for the card only (runs of blank lines, spaces and tabs folded into markers; nothing masked or cut). */
  shown: string;
  /** How many lines the command itself has (blank ones counted), which the folded `shown` can't tell. */
  lines: number;
  /** sha256 of the exact command the bridge sent (what an approval is for). */
  hash: string;
  classes: HoldClass[];
  /** The feature that held it (its routes answer only its own holds): 'risk-approvals' or 'package-check'. */
  feature: HoldFeature;
  /** More lines for the card, from the feature that held it (the New-package check's findings, one per package). */
  reasons: string[];
  /** What the person types to let it run. */
  word: string;
  at: number;
  until: number;
  state: HoldState;
  why?: string;
  answeredAt?: number;
  point: { state: PointState; id?: string; note: string };
}

/** What the window gets for one hold. */
export interface HoldView extends Omit<Hold, 'classes'> { classes: Array<{ id: HoldClass; label: string }> }

/** The features whose holds this store keeps. */
export type HoldFeature = 'risk-approvals' | 'package-check';

/** One call's longest wait (under the bridge's 30 s). */
export const WAIT_CALL_MS = 25_000;
/** At most this many holds wait at once (a session that floods them gets 'deny'). */
export const MAX_WAITING = 50;
/** At most this many of one session's commands wait at once (a session runs one command at a time; a few allow for retries). */
export const MAX_PER_SESSION = 3;
/** A waiting hold whose bridge hasn't asked about it for this long (no wait running) is abandoned: it can't run from the card. */
export const ABANDON_MS = 60_000;
/** Finished holds are kept this long (the card says what happened), then forgotten. */
export const KEEP_DONE_MS = 60 * 60_000;
/** The longest command that is held (and shown in full); a longer one is refused. */
export const SHOW_MAX = 32 * 1024;
/** The most of the masked command kept for the timeline, Needs you and the restore point's text. */
const COMMAND_MAX = 1000;
/** The longest typed answer read. */
const TYPED_MAX = 200;

/**
 * Characters a person can't see, or that change how text around them shows: controls (tab and newline aside), soft hyphen,
 * the combining grapheme joiner, zero-width and bidi controls, variation selectors, tag characters. A command holding one is
 * refused.
 */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;
/** The combining ones (a pattern can't list them cleanly): the combining grapheme joiner and the variation selectors. */
const combiningUnseen = (c: number): boolean => c === 0x34f || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef);
/** Whether the text holds a character the person couldn't see on the card. One pass, no backtracking. */
function hasUnseen(t: string): boolean {
  if (UNSEEN.test(t)) return true;
  for (const ch of t) if (combiningUnseen(ch.codePointAt(0)!)) return true;
  return false;
}

/**
 * Characters that show as blank space: the ASCII space, every Unicode space (no-break, en, em, thin, narrow no-break, medium
 * mathematical, ideographic, Ogham) and the fillers that draw nothing (braille blank, the Hangul fillers). A long run of them
 * is folded into a marker; a line of only these (and tabs) counts as blank.
 */
const BLANK = ' \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2800\u3164\uffa0\u115f\u1160';
const BLANK_RUN = new RegExp(`[${BLANK}]{16,}`, 'g');
const BLANK_LINE = new RegExp(`^[${BLANK}\\t\\v\\f]*$`);

export const sha256 = (t: string): string => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

/** The most lines a held command may have (blank ones count): a longer one is refused. */
export const MAX_LINES = 200;

/**
 * The command as the card shows it: raw and whole, with each run of 3 or more blank lines, 16 or more spaces or 4 or more
 * tabs folded into a visible marker, so padding can't push the rest out of view. Or why it can't be shown (then it is
 * refused, not held).
 */
export function showable(command: string): { ok: true; text: string; lines: number } | { ok: false; why: string } {
  const tail = 'so it was refused without asking. Run it in smaller pieces, each a plain command on short lines.';
  if (command.length > SHOW_MAX) return { ok: false, why: `This command is too long to show the person in full (${command.length} characters; at most ${SHOW_MAX}), ${tail}` };
  if (hasUnseen(command)) return { ok: false, why: `This command holds invisible or control characters the person couldn't see on the card, ${tail}` };
  const lines = command.split('\n');
  if (lines.length > MAX_LINES) return { ok: false, why: `This command has ${lines.length} lines, more than the ${MAX_LINES} the person can be asked to read on the card, ${tail}` };
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j < lines.length && BLANK_LINE.test(lines[j])) j++;
    if (j - i >= 3) { out.push(`⟨${j - i} blank lines⟩`); i = j; continue; }
    for (; i < j; i++) out.push(fold(lines[i]));
    if (i < lines.length) { out.push(fold(lines[i])); i++; }
  }
  return { ok: true, text: out.join('\n'), lines: lines.length };
}

/** One line with its long runs of blank characters and tabs folded into markers. */
const fold = (line: string): string => line
  .replace(BLANK_RUN, (m) => (/^ +$/.test(m) ? `⟨${m.length} spaces⟩` : `⟨${[...m].length} blank characters⟩`))
  .replace(/\t{4,}/g, (m) => `⟨${m.length} tabs⟩`);

interface Live { hold: Hold; settled: Promise<void>; settle: () => void; point: Promise<void>; lastSeen: number; inWait: number; onAllowed?: (h: Hold) => void }

export class RiskHolds {
  private holds = new Map<string, Live>();
  clock: () => number = () => Date.now();
  constructor(private ctx: Ctx) {}

  /** The project folder a session works in, or null (another box, no project). */
  projectOf(sessionId: string): { name: string; path: string } | null {
    const v = this.ctx.sessions.get(sessionId);
    if (!v || boxOfView(v)) return null;
    const where = launchFolder(v) || v.cwd;
    if (!where || !path.isAbsolute(where)) return null;
    const pf = projectFolderOf(where, scanRootsOf(this.ctx.settings.get()));
    return pf ? { name: pf.name, path: pf.path } : null;
  }

  /** A held command: the hold (to wait on), or 'go' when none of its classes is held, or a refusal. */
  hold(sessionId: string, command: unknown, classes: unknown, s: RiskSettings): { action: 'go' } | { action: 'deny'; why: string } | { action: 'wait'; holdId: string } {
    this.prune();
    const asked = Array.isArray(classes) ? RISK_CLASSES.filter((c) => classes.some((x) => x === c)) : [];
    const held = asked.filter((c) => isHeld(c, s));
    if (!held.length) return { action: 'go' };
    return this.place({ sessionId, command, classes: held, waitMinutes: s.waitMinutes, feature: 'risk-approvals', reasons: [] });
  }

  /**
   * Hold a command for the person's typed approval (the core every feature's hold goes through): shown in full, its hash
   * kept, a restore point taken, at most MAX_PER_SESSION per session and MAX_WAITING in all. Or a refusal.
   */
  place(o: { sessionId: string; command: unknown; classes: HoldClass[]; waitMinutes: number; feature: HoldFeature; reasons: string[]; onAllowed?: (h: Hold) => void }): { action: 'deny'; why: string } | { action: 'wait'; holdId: string } {
    const { sessionId, command } = o;
    const held = HOLD_CLASSES.filter((c) => o.classes.includes(c));
    if (!held.length) return { action: 'deny', why: 'CodeWorks was not told why to hold this command, so it was refused.' };
    if (typeof command !== 'string' || !command) return { action: 'deny', why: 'CodeWorks was not given the command to show the person, so it was refused.' };
    const shown = showable(command);
    if (!shown.ok) return { action: 'deny', why: shown.why };
    this.sweep();
    const waitingNow = [...this.holds.values()].filter((l) => l.hold.state === 'waiting');
    if (waitingNow.filter((l) => l.hold.sessionId === sessionId).length >= MAX_PER_SESSION) {
      return { action: 'deny', why: `This session already has ${MAX_PER_SESSION} commands waiting for the person in CodeWorks, so this one was refused. Wait for an answer to those first.` };
    }
    if (waitingNow.length >= MAX_WAITING) {
      return { action: 'deny', why: 'Too many commands are already waiting for the person in CodeWorks, so this one was refused. Wait for an answer to those first.' };
    }
    const text = redactThenCut(command, COMMAND_MAX, { lineCut: 'ellipsis' }).text || '(a command)';
    const pf = this.projectOf(sessionId);
    const view = this.ctx.sessions.get(sessionId);
    const now = this.clock();
    const id = crypto.randomBytes(9).toString('hex');
    const hold: Hold = {
      id, sessionId, project: pf?.name ?? view?.project ?? '', projectPath: pf?.path ?? '', command: text, shown: shown.text, lines: shown.lines, hash: sha256(command), classes: held,
      feature: o.feature, reasons: o.reasons.slice(0, 40).map((r) => redactThenCut(r, 400, { lineCut: 'ellipsis' }).text),
      word: held.map((c) => CLASS_INFO[c].word).join(' '), at: now, until: now + o.waitMinutes * 60_000, state: 'waiting',
      point: { state: 'taking', note: 'Taking a restore point of the project…' },
    };
    let settle = () => {};
    const settled = new Promise<void>((r) => { settle = r; });
    const live: Live = { hold, settled, settle, point: Promise.resolve(), lastSeen: now, inWait: 0, onAllowed: o.onAllowed };
    live.point = this.takePoint(hold);
    this.holds.set(id, live);
    this.event(hold, `Held a ${o.feature === 'package-check' ? 'command that adds packages' : 'risky command'} (${held.map((c) => CLASS_INFO[c].word).join(', ')}) for your typed approval: ${oneLine(text)}`);
    return { action: 'wait', holdId: id };
  }

  /** The restore point before the action: taken at once, while the person reads the card. Never throws. */
  private async takePoint(h: Hold): Promise<void> {
    try {
      if (!h.projectPath) { h.point = { state: 'none', note: 'The session is in no project CodeWorks knows, so no restore point was taken.' }; return; }
      const rp = restorePoints(this.ctx);
      const refused = rp.refusedWhy(h.projectPath);
      if (refused) { h.point = { state: 'none', note: `No restore point: ${refused}` }; return; }
      if (!rp.isEnabled(h.projectPath)) { h.point = { state: 'none', note: 'Restore points are off for this project, so no point was taken.' }; return; }
      // Not forced: when nothing changed since the newest point, that point already holds the files as they are now.
      const r = await rp.take(h.projectPath, { reason: 'risk', text: `${h.classes.map((c) => CLASS_INFO[c].word).join(', ')}: ${h.command}`, sessionId: h.sessionId });
      if ('id' in r) { h.point = { state: 'taken', id: r.id, note: 'A restore point of the project was taken just now (Changes window, Restore points tab).' }; return; }
      if (r.unchanged) {
        const newest = (await rp.list(h.projectPath)).points.filter((p) => !p.skipped).sort((a, b) => b.at - a.at)[0];
        if (newest) {
          const at = new Date(newest.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
          h.point = { state: 'taken', id: newest.id, note: `Nothing changed since the newest restore point (${at}), so that point holds the files as they are now (Changes window, Restore points tab).` };
          return;
        }
      }
      h.point = { state: 'failed', note: `The restore point could not be taken: ${r.skipped}` };
    } catch (e) {
      h.point = { state: 'failed', note: `The restore point could not be taken: ${(e as Error).message}` };
    }
  }

  /**
   * The part's wait: up to `ms` for an answer. 'allow' only once the person typed the word and the point is settled;
   * 'deny' when refused or past the owner's wait; 'unknown' for a hold this CodeWorks doesn't have, or another session's.
   */
  async wait(sessionId: unknown, holdId: unknown, command: unknown, ms = WAIT_CALL_MS, feature: HoldFeature = 'risk-approvals'): Promise<{ action: 'wait' | 'allow' | 'deny' | 'unknown'; why?: string }> {
    const live = typeof holdId === 'string' ? this.holds.get(holdId) : undefined;
    if (!live || live.hold.sessionId !== sessionId || live.hold.feature !== feature) return { action: 'unknown' };
    // An approval is for the command it was given for: a wait that names another one gets nothing from this hold.
    if (typeof command !== 'string' || command.length > SHOW_MAX || sha256(command) !== live.hold.hash) return { action: 'unknown' };
    live.inWait++;
    live.lastSeen = this.clock();
    try {
      return await this.waitOn(live, ms);
    } finally { live.inWait--; live.lastSeen = this.clock(); }
  }

  private async waitOn(live: Live, ms: number): Promise<{ action: 'wait' | 'allow' | 'deny' | 'unknown'; why?: string }> {
    const h = live.hold;
    if (h.state === 'waiting') {
      const left = h.until - this.clock();
      if (left > 0) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([live.settled, new Promise<void>((r) => { timer = setTimeout(r, Math.min(ms, left)); timer.unref?.(); })]);
        if (timer) clearTimeout(timer);
      }
      if (h.state === 'waiting' && this.clock() >= h.until) this.finish(live, 'expired', `Nobody approved this command in CodeWorks within ${Math.round((h.until - h.at) / 60_000)} minutes, so it was refused. Tell the person what you wanted to run and why, and try again when they are there.`);
    }
    if (h.state === 'allowed') { await live.point; return { action: 'allow' }; }
    if (h.state === 'waiting') return { action: 'wait' };
    return { action: 'deny', why: h.why ?? 'The person refused this command in CodeWorks.' };
  }

  /**
   * The person's answer (the routes check it is theirs), for the command they were shown (`hash`, from the card). Approve needs
   * the words of every held class typed, in order, separated by blanks (case and extra blanks aside).
   */
  answer(holdId: unknown, answer: unknown, typed: unknown, hash: unknown, feature: HoldFeature = 'risk-approvals'): { ok: true; hold: HoldView } | { ok: false; status: number; error: string } {
    this.sweep();
    const found = typeof holdId === 'string' ? this.holds.get(holdId) : undefined;
    const live = found && found.hold.feature === feature ? found : undefined;
    if (!live) return { ok: false, status: 404, error: 'That command is no longer waiting (it was answered, ran out of time, or CodeWorks restarted).' };
    const h = live.hold;
    const was = { allowed: 'approved', refused: 'refused', expired: 'refused for lack of an answer', abandoned: 'given up: the session stopped waiting for it' } as const;
    if (h.state !== 'waiting') return { ok: false, status: 409, error: `That command was already ${was[h.state]}.` };
    if (this.clock() >= h.until) { this.sweep(); return { ok: false, status: 409, error: 'That command ran out of time; it was refused.' }; }
    if (hash !== h.hash) return { ok: false, status: 409, error: 'That is not the command this card was showing. Read the card again, then answer.' };
    if (answer === 'refuse') {
      this.finish(live, 'refused', 'The person refused this command in CodeWorks. Don\'t try it another way; ask them what they want instead.');
      return { ok: true, hold: view(h) };
    }
    if (answer !== 'approve') return { ok: false, status: 400, error: 'Answer approve or refuse.' };
    const t = typeof typed === 'string' && typed.length <= TYPED_MAX ? typed.trim().toLowerCase().split(/\s+/).join(' ') : '';
    if (t !== h.word) return { ok: false, status: 400, error: `Type ${h.word} exactly to let it run.` };
    this.finish(live, 'allowed');
    try { live.onAllowed?.(h); } catch { /* a record of the approval, not the gate */ }
    return { ok: true, hold: view(h) };
  }

  private finish(live: Live, state: Exclude<HoldState, 'waiting'>, why?: string): void {
    const h = live.hold;
    h.state = state;
    h.answeredAt = this.clock();
    if (why) h.why = why;
    live.settle();
    const words = { allowed: 'You approved the risky command; it runs now.', refused: 'You refused the risky command.', expired: 'The risky command was refused: nobody approved it in time.', abandoned: 'The risky command was given up: the session stopped waiting for it.' };
    this.event(h, words[state]);
  }

  /** The holds to show: one session's, or every one (Needs you), waiting first, newest first; finished ones for an hour. */
  list(sessionId?: string, feature: HoldFeature = 'risk-approvals'): HoldView[] {
    this.prune();
    this.sweep();
    return [...this.holds.values()].map((l) => l.hold)
      .filter((h) => h.feature === feature && (!sessionId || h.sessionId === sessionId))
      .sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || b.at - a.at)
      .map(view);
  }

  /** Holds still waiting on the person (Needs you). */
  waiting(feature?: HoldFeature): Hold[] { this.sweep(); return [...this.holds.values()].map((l) => l.hold).filter((h) => h.state === 'waiting' && (!feature || h.feature === feature)); }

  /**
   * Waiting holds past the owner's wait are refused ('expired'); ones whose bridge hasn't asked about them for ABANDON_MS, with no
   * wait running (the session was interrupted or ended, or lost touch), are given up ('abandoned'): neither can run from the card.
   */
  private sweep(): void {
    const now = this.clock();
    for (const l of this.holds.values()) {
      if (l.hold.state !== 'waiting') continue;
      if (now >= l.hold.until) this.finish(l, 'expired', 'Nobody approved this command in CodeWorks in time, so it was refused.');
      else if (l.inWait === 0 && now - l.lastSeen > ABANDON_MS) this.finish(l, 'abandoned', 'Claude stopped waiting for this command, so it was given up.');
    }
  }

  private prune(): void {
    const now = this.clock();
    for (const [k, l] of this.holds) if (l.hold.state !== 'waiting' && now - (l.hold.answeredAt ?? l.hold.at) > KEEP_DONE_MS) this.holds.delete(k);
  }

  private event(h: Hold, summary: string): void {
    try {
      this.ctx.sessions.ingest({ ts: this.clock(), session_id: h.sessionId, project: h.project, agent: 'main', kind: 'cw_risk', summary: summary.slice(0, 400), payload: { hold: h.id, classes: h.classes, state: h.state } });
    } catch { /* the timeline is a record, not the gate */ }
  }
}

const oneLine = (t: string) => t.replace(/\s+/g, ' ').slice(0, 200);

function view(h: Hold): HoldView {
  return { ...h, point: { ...h.point }, reasons: [...h.reasons], classes: h.classes.map((c) => ({ id: c, label: CLASS_INFO[c].label })) };
}

const byCtx = new WeakMap<Ctx, RiskHolds>();
export function holdsFor(ctx: Ctx): RiskHolds {
  let h = byCtx.get(ctx);
  if (!h) { h = new RiskHolds(ctx); byCtx.set(ctx, h); }
  return h;
}
