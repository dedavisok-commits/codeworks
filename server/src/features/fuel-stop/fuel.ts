import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { limitsOf, type Limits } from '../../services/accountLimits.js';
import { accountById, accounts } from '../../services/accounts.js';
import { observeAccount, trustedReading } from '../../services/fuelReadings.js';
import { accountRule, MAX_KEPT, parseState, STATE_KEY, type AccountId, type FuelState, type PausedRec, type SessionRule } from './state.js';
import { sameWindow, standingOf, worst, type Ceiling, type Standing } from './standing.js';

/**
 * The Hard fuel stop's one brain. It reads the account's last 5-hour reading, compares it with the account's
 * ceiling and the session's own, and answers four callers: Up next's `hold()` (a `fuel` hold), the bridge mod (block the
 * next prompt; a note, then a stop, in a long turn), the windows (status, raise, set) and Needs you (a row per paused
 * session). It is a local stop on the person's own numbers, not a server cap, and fails open: no reading, no stop.
 */

/** After the note, a turn that is still going gets this long, or this many more tool calls, before it is stopped. */
export const GRACE_MS = 90_000;
export const GRACE_CALLS = 3;
const PAUSE_KEEP_MS = 24 * 60 * 60_000;

/** `watch`: over the ceiling but inside the grace, so the bridge asks again after every tool call instead of every 15 seconds. */
export type CheckAction = { action: 'ok'; watch?: true } | { action: 'note' | 'block' | 'stop'; text: string };

const pctText = (n: number) => `${Math.round(n * 10) / 10}%`;
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export class Fuel {
  /** Per session: when the long-turn note was given and how many tool calls came since (kept in memory; a restart gives a fresh note). */
  private noted = new Map<string, { at: number; calls: number; told: boolean }>();
  constructor(private ctx: Ctx, private now: () => number = Date.now) {}

  state(): FuelState { return parseState(this.ctx.kv.get<unknown>(STATE_KEY, null)); }
  private save(s: FuelState) {
    const keep = <T extends { at?: number; setAt?: number }>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).sort((a, b) => (b[1].at ?? b[1].setAt ?? 0) - (a[1].at ?? a[1].setAt ?? 0)).slice(0, MAX_KEPT));
    this.ctx.kv.set(STATE_KEY, { ...s, sessions: keep(s.sessions), paused: keep(s.paused) });
  }

  private accountName(a: AccountId): string { return accounts().length > 1 ? accountById(a).name : ''; }
  private view(sessionId: string): SessionView | undefined { return this.ctx.sessions.get(sessionId); }
  private accountOf(v: SessionView | undefined): AccountId { return v?.account === '2' ? '2' : '1'; }

  /* ----------------------------------------- the readings it trusts (readings.ts) ----------------------------------------- */

  /**
   * Take the account's latest reading into the highest-seen record (called when a reading arrives, and before any decision).
   * The record and its rules (highest percent per window, candidate windows, trusted readings) live in
   * services/fuelReadings.ts, shared with the Fuel forecast: whichever of the two features is on keeps it current.
   */
  observe(account: AccountId): void { observeAccount(this.ctx, account, this.now()); }

  /** The reading every decision uses: the highest percent seen in the account's current window. */
  reading(account: AccountId): Limits | null { return trustedReading(this.ctx, account, this.now()); }

  /**
   * A ceiling's standing. A missing 5-hour window is "no 5-hour limit", never 0% and never a wait: with no reading of it the
   * ceiling can't act (state 'no-reading'), and when the latest reading has a weekly window but no 5-hour one the standing
   * says so (noWindow), so the words can say the plan has no 5-hour limit. A later reading with a 5-hour window ends that
   * by itself: the latest reading decides, and the highest-seen record of a real window is still kept until it resets.
   * Once that kept window has ended (an old record from before the plan lost its 5-hour limit), it no longer stands in
   * for a window: with a weekly-only latest reading the standing is "no 5-hour limit", not "0%, resets at <a past time>".
   */
  private stand(c: Ceiling, now: number): Standing {
    const st = standingOf(c, this.reading(c.account), now);
    const ended = st.windowEnded || (st.resetsAt !== null && st.resetsAt <= now);
    if (!ended && (st.state !== 'no-reading' || st.resetsAt !== null)) return st;
    const raw = limitsOf(this.ctx, c.account);
    if (raw?.fiveHour || !raw?.week) return st;
    return { ...st, state: 'no-reading', used: null, resetsAt: null, windowEnded: false, noWindow: true };
  }

  private resetsOf(account: AccountId): number | null {
    const at = Date.parse(this.reading(account)?.fiveHour?.resetsAt ?? '');
    return Number.isFinite(at) ? at : null;
  }

  /** What a session used on `account` since its baseline, in points (0 when nothing can be told). */
  private usedOn(r: SessionRule, account: AccountId, now: number): number {
    const fh = this.reading(account)?.fiveHour;
    const resets = fh ? Date.parse(fh.resetsAt) : NaN;
    if (!fh || !Number.isFinite(resets) || resets <= now) return 0;
    return !r.baseline || !sameWindow(r.baseline.resetsAt, resets) ? (r.baseline ? fh.percent : 0) : Math.max(0, fh.percent - r.baseline.percent);
  }

  /** A session moving to another account: what it used on the old one stays spent (a move never gives points back). */
  private moved(r: SessionRule, to: AccountId, now: number): SessionRule {
    const used = this.usedOn(r, r.account, now);
    const oldEnd = this.resetsOf(r.account) ?? now;
    const before = r.spent && now < r.spent.until ? r.spent : { points: 0, until: 0 };
    const { baseline: _gone, ...rest } = r;
    return { ...rest, account: to, spent: { points: before.points + used, until: Math.max(before.until, oldEnd) } };
  }

  /** The points a session may still use: its ceiling less what it spent on another account in a window still going. */
  private allowance(r: SessionRule, now: number): number {
    return Math.max(0, r.rise - (r.spent && now < r.spent.until ? r.spent.points : 0));
  }

  /** The ceilings that apply to a session, as pure inputs for standingOf. */
  ceilingsFor(sessionId: string, s = this.state()): Ceiling[] {
    const v = this.view(sessionId);
    const account = this.accountOf(v);
    const out: Ceiling[] = [];
    const a = accountRule(s, account);
    if (a.ceiling !== null) out.push({ kind: 'account', account, value: a.ceiling, ...(a.liftedUntil ? { liftedUntil: a.liftedUntil } : {}) });
    const r = s.sessions[sessionId];
    if (r) out.push({ kind: 'session', account, value: this.allowance(r, this.now()), ...(r.liftedUntil ? { liftedUntil: r.liftedUntil } : {}), ...(r.baseline ? { baseline: r.baseline } : {}) });
    return out;
  }

  /**
   * Every standing for a session (account's first, then its own). On the way it keeps the session rule right: a move to the
   * other account keeps what was spent; a rule with no baseline takes the first reading; a new window starts from 0.
   */
  standings(sessionId: string): Standing[] {
    const now = this.now();
    const s = this.state();
    const r = s.sessions[sessionId];
    if (r) {
      const account = this.accountOf(this.view(sessionId));
      let next = r.account !== account ? this.moved(r, account, now) : r;
      const fh = this.reading(account)?.fiveHour;
      const resets = fh ? Date.parse(fh.resetsAt) : NaN;
      if (fh && Number.isFinite(resets) && resets > now) {
        if (!next.baseline) next = { ...next, baseline: { percent: fh.percent, resetsAt: resets } };
        else if (!sameWindow(next.baseline.resetsAt, resets)) next = { ...next, baseline: { percent: 0, resetsAt: resets } };
      }
      if (next !== r) { s.sessions[sessionId] = next; this.save(s); }
    }
    return this.ceilingsFor(sessionId, s).map((c) => this.stand(c, now));
  }

  /** The standing that matters for a session, or null when no ceiling applies to it. */
  verdict(sessionId: string): Standing | null {
    const st = worst(this.standings(sessionId));
    // The grace runs from when a session was first seen over; it ends only when the session is no longer over (or the person raises).
    if (st?.state !== 'over') this.noted.delete(sessionId);
    return st;
  }

  /** Plain words for a standing: what is used, against what, and what ends it. */
  describe(st: Standing): string {
    const who = st.kind === 'account' ? `${this.accountName(st.account) ? `${this.accountName(st.account)}'s ` : 'your '}5-hour limit` : 'this session';
    const used = st.used === null ? 'unknown' : st.kind === 'account' ? pctText(st.used) : `${pctText(st.used)} points`;
    const ceil = st.kind === 'account' ? `${st.ceiling}%` : `${st.ceiling} points`;
    const when = st.resetsAt ? ` The window resets at ${clock(st.resetsAt)}.` : '';
    if (st.state === 'no-reading' && st.noWindow) return "Your plan has no 5-hour limit, so there is nothing for this ceiling to act on.";
    if (st.state === 'no-reading') return `${st.kind === 'account' ? 'No reading of your 5-hour limit yet' : 'This session has no reading to measure from yet'}, so this ceiling can't act.`;
    if (st.kind === 'account') return `${who[0].toUpperCase()}${who.slice(1)} is at ${used}; your ceiling is ${ceil}.${when}`;
    return `${who[0].toUpperCase()}${who.slice(1)} has used ${used} of the 5-hour window since its ceiling began; the ceiling is ${ceil}.${when}`;
  }

  /** What Up next's hold() is told for a session: null, or why nothing is sent and until when. `queued`: jobs are waiting. */
  hold(v: SessionView, queued: boolean): { until?: number; text: string } | null {
    const st = this.verdict(v.id);
    if (!st || st.state !== 'over') return null;
    if (queued) this.notePaused(v.id, 'queue', st);
    return { ...(st.resetsAt ? { until: st.resetsAt } : {}), text: this.describe(st) };
  }

  /**
   * What a repeating job (features/repeats) is told before it starts a session on `account`: null, or why nothing starts. Only the
   * account's own ceiling applies (the new session has none yet). Fails open like every caller of the fuel stop.
   */
  holdAccount(account: AccountId): { until?: number; text: string } | null {
    const a = accountRule(this.state(), account);
    if (a.ceiling === null) return null;
    const st = this.stand({ kind: 'account', account, value: a.ceiling, ...(a.liftedUntil ? { liftedUntil: a.liftedUntil } : {}) }, this.now());
    if (st.state !== 'over') return null;
    return { ...(st.resetsAt ? { until: st.resetsAt } : {}), text: this.describe(st) };
  }

  /** The bridge's question, at a prompt (`phase: 'prompt'`) or after a tool call (`'tool'`). Fails open. */
  check(sessionId: string, phase: 'prompt' | 'tool' | 'stop'): CheckAction {
    const v = this.view(sessionId);
    if (!v) return { action: 'ok' };
    const st = this.verdict(sessionId);
    const now = this.now();
    if (!st || st.state !== 'over') { this.noted.delete(sessionId); return { action: 'ok' }; }
    const why = this.describe(st);
    const raise = 'Raise or lift it in CodeWorks (the Fuel pill in the top bar, or Needs you), then send your message again.';
    if (phase === 'stop') {
      // A turn is ending: nothing is left to be graceful about. The bridge answers any other part's send-back with this.
      this.notePaused(sessionId, 'turn', st);
      return { action: 'stop', text: `Stopped by CodeWorks' fuel stop: over budget. ${why} ${raise}` };
    }
    if (phase === 'prompt') {
      // The over-budget start time is kept, whatever the phase: asking at prompts must never give a session a fresh grace.
      if (!this.noted.has(sessionId)) this.noted.set(sessionId, { at: now, calls: 0, told: false });
      this.notePaused(sessionId, 'prompt', st);
      return { action: 'block', text: `Paused by CodeWorks' fuel stop: over budget. ${why} This is a limit you set, kept on CodeWorks' own numbers. ${raise}` };
    }
    const n = this.noted.get(sessionId) ?? { at: now, calls: 0, told: false };
    this.noted.set(sessionId, n);
    const stopNow = () => {
      this.notePaused(sessionId, 'turn', st);
      return { action: 'stop' as const, text: `Stopped by CodeWorks' fuel stop after this step: over budget. ${why} ${raise}` };
    };
    if (!n.told) {
      // The grace runs from the first time this session was seen over, whatever asked: a session that was already over for the whole grace gets no second note.
      if (now - n.at >= GRACE_MS) return stopNow();
      n.told = true;
      return { action: 'note', text: `CodeWorks' fuel stop: the usage ceiling the person set has been reached. ${why} Finish the step you are on, leave your work in a safe state (nothing half edited), say in a line or two where you stopped, and stop. Do not start new work.` };
    }
    n.calls++;
    if (now - n.at >= GRACE_MS || n.calls >= GRACE_CALLS) return stopNow();
    return { action: 'ok', watch: true };
  }

  /** Record that a session is held or stopped (once per pause) and put it on the timeline. */
  notePaused(sessionId: string, how: PausedRec['how'], st: Standing) {
    const s = this.state();
    const old = s.paused[sessionId];
    if (old && old.how === how && old.kind === st.kind) return;
    const rec: PausedRec = { at: old?.at ?? this.now(), how, kind: st.kind, account: st.account, text: this.describe(st).slice(0, 300) };
    s.paused[sessionId] = rec;
    this.save(s);
    if (old) return;
    const v = this.view(sessionId);
    const where = how === 'queue' ? 'held its Up next queue' : how === 'prompt' ? 'blocked its next message' : 'stopped its turn after a step';
    try { this.ctx.sessions.ingest({ ts: this.now(), session_id: sessionId, project: v?.project ?? '', agent: 'main', kind: 'cw_fuel_paused', summary: `Fuel stop ${where}: over budget. ${rec.text}`, payload: { how, kind: st.kind, ceiling: st.ceiling, used: st.used } }); } catch { /* the timeline is a nicety */ }
  }

  /** The sessions paused now (their ceiling is still over); records that no longer hold are dropped. */
  paused(): Array<{ sessionId: string; rec: PausedRec }> {
    const s = this.state();
    const now = this.now();
    const out: Array<{ sessionId: string; rec: PausedRec }> = [];
    let changed = false;
    for (const [id, rec] of Object.entries(s.paused)) {
      const v = this.view(id);
      const st = v && v.status !== 'done' ? this.verdict(id) : null;
      if (!st || st.state !== 'over' || now - rec.at > PAUSE_KEEP_MS) { delete s.paused[id]; changed = true; continue; }
      out.push({ sessionId: id, rec });
    }
    if (changed) this.save(s);
    return out;
  }

  /* ----------------------------------------- the person's changes (routes check who is asking) ----------------------------------------- */

  /** Set the account's ceiling (1 to 100) or take it off (null). Clears a lift. */
  setAccountCeiling(account: AccountId, value: number | null) {
    const s = this.state();
    s.accounts[account] = { ceiling: value };
    this.dropPauses(s, (rec) => rec.kind === 'account' && rec.account === account);
    this.forgetGrace((id) => this.accountOf(this.view(id)) === account);
    this.save(s);
    this.say(account, null, `The ceiling on ${this.accountName(account) || 'the account'} is ${value === null ? 'off' : `${value}%`}.`);
  }

  /** Set (or replace) a session's ceiling, in points of the 5-hour window; null takes it off. */
  setSessionCeiling(sessionId: string, rise: number | null) {
    const s = this.state();
    if (rise === null) {
      delete s.sessions[sessionId];
      delete s.paused[sessionId];
    } else {
      s.sessions[sessionId] = this.fresh(rise, this.accountOf(this.view(sessionId)));
      delete s.paused[sessionId];
    }
    this.save(s);
    this.noted.delete(sessionId);
    this.say(this.accountOf(this.view(sessionId)), sessionId, rise === null ? 'The ceiling on this session is off.' : `This session may use ${rise} points of the 5-hour window.`);
  }

  /** On a start or restart: a session ceiling from the New session row, kept as it was on a restart. */
  startSession(sessionId: string, account: AccountId, rise: number | null) {
    if (rise === null) return;
    const s = this.state();
    // A launch only creates a ceiling or tightens one; loosening or replacing goes through the person-only routes, so a session
    // can't relaunch itself out of its limit.
    const had = s.sessions[sessionId];
    if (had) {
      let next = had.account !== account ? this.moved(had, account, this.now()) : had;
      if (rise < next.rise) next = { ...next, rise };
      if (next !== had) { s.sessions[sessionId] = next; this.save(s); }
      return;
    }
    s.sessions[sessionId] = this.fresh(rise, account);
    this.save(s);
  }

  /** A new session rule: its baseline is the account's reading now (taken at the first reading after, when there is none). */
  private fresh(rise: number, account: AccountId): SessionRule {
    const fh = this.reading(account)?.fiveHour;
    const resets = fh ? Date.parse(fh.resetsAt) : NaN;
    return { rise, account, setAt: this.now(), ...(fh && Number.isFinite(resets) && resets > this.now() ? { baseline: { percent: fh.percent, resetsAt: resets } } : {}) };
  }

  /** A session carrying on under a new id (/clear): its ceiling, pause and grace go with it, so a new id never gives points back. */
  rebind(from: string, to: string) {
    if (!from || !to || from === to) return;
    const s = this.state();
    let changed = false;
    const mine = s.sessions[from];
    if (mine) {
      const there = s.sessions[to];
      s.sessions[to] = there ? this.merged(mine, there) : mine;
      delete s.sessions[from];
      changed = true;
    }
    if (s.paused[from]) { s.paused[to] = s.paused[to] ?? s.paused[from]; delete s.paused[from]; changed = true; }
    if (changed) this.save(s);
    const n = this.noted.get(from);
    if (n) { this.noted.set(to, this.noted.get(to) ?? n); this.noted.delete(from); }
  }

  /**
   * Two rules for one session (the new id already had one): the smaller rise, the earlier baseline (the one that counts more
   * of what was used), the most spent, and the earlier start. A rebind never lowers the usage that is counted.
   */
  private merged(a: SessionRule, b: SessionRule): SessionRule {
    const base = !a.baseline ? b.baseline : !b.baseline ? a.baseline
      : a.baseline.resetsAt !== b.baseline.resetsAt ? (a.baseline.resetsAt < b.baseline.resetsAt ? a.baseline : b.baseline)
        : (a.baseline.percent <= b.baseline.percent ? a.baseline : b.baseline);
    const spent = a.spent && b.spent ? { points: Math.max(a.spent.points, b.spent.points), until: Math.max(a.spent.until, b.spent.until) } : (a.spent ?? b.spent);
    const owner = base && a.baseline === base ? a : b;
    return { rise: Math.min(a.rise, b.rise), account: owner.account, setAt: Math.min(a.setAt, b.setAt), ...(base ? { baseline: base } : {}), ...(spent ? { spent } : {}), ...(a.liftedUntil ? { liftedUntil: a.liftedUntil } : {}) };
  }

  /** Forget the grace record of the sessions this picks (a raise or a new ceiling gives them a fresh grace; others keep theirs). */
  private forgetGrace(pick: (sessionId: string) => boolean) {
    for (const id of [...this.noted.keys()]) if (pick(id)) this.noted.delete(id);
  }

  /**
   * Raise a ceiling. 'step': ten more points (account: up to 100; session: up to 100). 'lift': no stop from this ceiling
   * until the window resets (then it is back). Returns a plain sentence.
   */
  raise(scope: 'account' | 'session', target: { account?: AccountId; sessionId?: string }, mode: 'step' | 'lift'): string {
    const s = this.state();
    let line: string;
    let session: string | null = null;
    let account: AccountId = target.account ?? '1';
    if (scope === 'account') {
      const cur = accountRule(s, account);
      if (cur.ceiling === null) return 'There is no ceiling on this account to raise.';
      if (mode === 'step' && cur.ceiling >= 100) return `The ceiling is already 100%, so there is nothing to raise. Use "Lift until the window resets", or "No ceiling" in Settings › Features.`;
      if (mode === 'step') { const next = Math.min(100, cur.ceiling + 10); s.accounts[account] = { ceiling: next }; line = `Raised the ceiling on ${this.accountName(account) || 'the account'} from ${cur.ceiling}% to ${next}%.`; }
      else { s.accounts[account] = { ceiling: cur.ceiling, liftedUntil: this.liftEnd(account) }; line = `Lifted the ceiling on ${this.accountName(account) || 'the account'} until the 5-hour window resets.`; }
      this.dropPauses(s, (rec) => rec.kind === 'account' && rec.account === account);
      this.forgetGrace((id) => this.accountOf(this.view(id)) === account);
    } else {
      const id = target.sessionId ?? '';
      const r: SessionRule | undefined = s.sessions[id];
      if (!r) return 'This session has no ceiling to raise.';
      session = id; account = r.account;
      if (mode === 'step' && r.rise >= 100) return `This session's ceiling is already 100 points, so there is nothing to raise. Use "Lift until the window resets", or remove it.`;
      if (mode === 'step') { const next = Math.min(100, r.rise + 10); s.sessions[id] = { ...r, rise: next }; line = `Raised this session's ceiling from ${r.rise} to ${next} points.`; }
      else { s.sessions[id] = { ...r, liftedUntil: this.liftEnd(r.account) }; line = "Lifted this session's ceiling until the 5-hour window resets."; }
      delete s.paused[id];
      this.forgetGrace((x) => x === id);
    }
    this.save(s);
    this.say(account, session, line, 'cw_fuel_raised');
    return line;
  }

  /** A lift ends when the window resets (an hour from now when no reset is known). */
  private liftEnd(account: AccountId): number {
    const at = this.resetsOf(account) ?? NaN;
    return Number.isFinite(at) && at > this.now() ? at : this.now() + 60 * 60_000;
  }

  private dropPauses(s: FuelState, match: (r: PausedRec) => boolean) {
    for (const [id, rec] of Object.entries(s.paused)) if (match(rec)) delete s.paused[id];
  }

  /** A line on the timeline: of the session, or of each running session on the account. */
  private say(account: AccountId, sessionId: string | null, summary: string, kind = 'cw_fuel_set') {
    try {
      const targets = sessionId ? [this.view(sessionId)] : this.ctx.sessions.list().filter((v) => v.status !== 'done' && !!v.tmux && !v.host && this.accountOf(v) === account).slice(0, 20);
      for (const v of targets) if (v) this.ctx.sessions.ingest({ ts: this.now(), session_id: v.id, project: v.project, agent: 'main', kind, summary: `Fuel stop: ${summary}`, payload: {} });
    } catch { /* the timeline is a nicety */ }
  }

  /** Drop session rules and pause records of sessions CodeWorks no longer knows (the hourly prune). Returns how many went. */
  prune(): number {
    const s = this.state();
    const known = new Set(this.ctx.sessions.list().map((v) => v.id));
    let n = 0;
    for (const id of Object.keys(s.sessions)) if (!known.has(id) && this.now() - s.sessions[id].setAt > 7 * 24 * 60 * 60_000) { delete s.sessions[id]; n++; }
    for (const id of Object.keys(s.paused)) if (!known.has(id)) { delete s.paused[id]; n++; }
    if (n) this.save(s);
    for (const id of [...this.noted.keys()]) { const v = this.view(id); if (!v || v.status === 'done') { this.noted.delete(id); n++; } }
    return n;
  }

  /** The window's picture: each account (ceiling and standing) and this session's own rule. */
  status(sessionId?: string) {
    const s = this.state();
    const accts = accounts().map((a) => {
      const rule = accountRule(s, a.id);
      const st = rule.ceiling === null ? null : this.stand({ kind: 'account', account: a.id, value: rule.ceiling, ...(rule.liftedUntil ? { liftedUntil: rule.liftedUntil } : {}) }, this.now());
      return { id: a.id, name: a.name, ceiling: rule.ceiling, liftedUntil: rule.liftedUntil ?? null, standing: st, text: st ? this.describe(st) : 'No ceiling on this account.' };
    });
    const mine = sessionId ? this.standings(sessionId).find((x) => x.kind === 'session') ?? null : null;
    const rule = sessionId ? this.state().sessions[sessionId] : undefined;
    return {
      accounts: accts,
      session: sessionId ? { rise: rule?.rise ?? null, liftedUntil: rule?.liftedUntil ?? null, standing: mine, text: mine ? this.describe(mine) : rule ? 'Waiting for a reading to measure from.' : 'No ceiling on this session.' } : null,
      paused: this.paused().map((p) => ({ sessionId: p.sessionId, ...p.rec })),
      defaultCeiling: 90,
    };
  }
}

const instances = new WeakMap<object, Fuel>();
/** One Fuel per Ctx (tests pass a ctx of their own and a clock through `new Fuel`). */
export function fuelFor(ctx: Ctx): Fuel {
  let f = instances.get(ctx);
  if (!f) { f = new Fuel(ctx); instances.set(ctx, f); }
  return f;
}
/** Tests only: make `fuelFor(ctx)` answer with a Fuel on the test's own clock, so callers that reach it (the launch part, the hold) read the same time as the test. */
export function setFuelForTests(ctx: Ctx, f: Fuel): void { instances.set(ctx, f); }
