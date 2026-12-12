import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Text, Spinner, mergeClasses } from '@fluentui/react-components';
import { Wrench16Regular, Person20Filled, ChevronRight16Regular, ChevronDown16Regular, ArrowDown16Regular, Dismiss12Regular } from '@fluentui/react-icons';
import { SentFiles, type SentFile } from '../parts/SentFiles';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import Approval from '../parts/Approval';
import QuestionCard, { usePendingAsk } from '../parts/QuestionCard';
import ConsoleCard from '../parts/ConsoleCard';
import Composer from '../parts/Composer';
import { useShortWindow } from '../parts/shortWindow';
import { AskRows, FailedRow, HelpersStrip, NoticeLine, StepChips, type AskRow, type NoticeRow, type StepRef } from '../parts/StepRows';
import { AccountBanner } from '../parts/AccountBanner';
import ReadAloudButton from '../parts/ReadAloud';
import { ContextMeter } from '../parts/ContextGauge';
import { usePresenting } from '../../features/projector/store';
import HoldNotice from '../../features/projector/HoldNotice';
import { HandoffBanner } from '../parts/HandoffBanner';
import { stateText, useClock } from '../parts/statusLine';
import { useTodo } from '../parts/todo';
import { TodoMeterBar } from '../parts/TodoPlan';
import { useAskClaude, answerNotes, interleaveNotes, askHandover, fmtTime, type ConversationRow } from '../parts/askClaude';
import AskClaudeNote from '../parts/AskClaudeNote';
import TrackInAskClaude from '../parts/TrackInAskClaude';
import { addSent, doingNow, isQuestion, markRead, matchSent, removeSent, useActivityStart, useSentList, waitingLine, waitsForRead, type SentMsg } from '../parts/sentWaiting';
import CatchUpCard from '../parts/CatchUpCard';
import { NOT_OWNER, useStyles } from './styles';
import { CopyButton, RichText } from './shared';
import { Slot } from '../../features/Slot';

interface Msg { role: 'user' | 'assistant' | 'notice'; text: string; ts: number; tools: StepRef[]; files?: SentFile[]; asks?: AskRow[]; notice?: NoticeRow; n?: number;
  /** A role 'user' message the owner didn't send (a helper's, Claude Code's own note): green, not blue. */
  notOwner?: boolean }

/**
 * The row under the last message while Claude works: what it is doing now ("Running: npm test"). Never the prompt again:
 * "Prompt: …" is the owner's own message, already shown just above it (as sent, or waiting to be read), so then it says what
 * the status line says ("Working 40 s", "Running: npm test · 6 min"), with its time moving on.
 */
function WorkingRow({ session }: { session: SessionView }) {
  const s = useStyles();
  const now = useClock();
  return <div className={s.item} data-testid="working-row"><Spinner size="extra-tiny" /><Text className={s.muted}>{doingNow(session.activity ?? '') || stateText(session, now)}</Text></div>;
}

function useTranscript(sessionId: string) {
  const [msgs, setMsgs] = useState<Array<Msg & { n: number }> | null>(null);
  const lastEvent = useApp((a) => { for (let i = a.events.length - 1; i >= 0; i--) if (a.events[i].session_id === sessionId) return a.events[i].id; return 0; });
  const reads = useRef(0); // an older answer arriving late never replaces a newer one
  const load = useCallback(async () => {
    const asked = ++reads.current;
    try { const d = await api<{ messages: Msg[]; total?: number }>(`/api/history/${sessionId}?notices=1`); if (asked === reads.current) setMsgs(placeInTranscript(d.messages, d.total)); }
    catch (e) { if ((e as { status?: number }).status === 404 && asked === reads.current) setMsgs([]); }
  }, [sessionId]);
  const first = useRef(true);
  useEffect(() => { const t = setTimeout(() => void load(), first.current ? 0 : 700); first.current = false; return () => clearTimeout(t); }, [load, lastEvent]);
  // Hooks can go quiet (a restart, a key refused): the log is read now and then anyway, so the window never stops moving.
  useEffect(() => {
    const h = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15_000);
    return () => clearInterval(h);
  }, [load]);
  return msgs;
}

/*
 * The Conversation window's tidy-up: Claude's steps that come with no words fold into one
 * row, every message shows its time, and a pill says how many new messages came in while the owner was reading further up.
 * All of it works on the messages the window already gets; nothing here asks the server for anything.
 */

export interface ConvMsg {
  role: 'user' | 'assistant' | 'notice'; text: string; ts: number; tools: StepRef[]; files?: unknown[];
  /** Questions Claude asked in it: such a message never folds away. */
  asks?: unknown[];
  /** Its place in the whole transcript (0 = the session's first message), set by placeInTranscript. */
  n?: number;
}

/**
 * Gives each message its place in the whole transcript. The server sends only the newest messages of a long session
 * (2000) and says how many there are in all (`total`), so on a long session every new message pushes the oldest one
 * out and moves every message's position in the list. What stays put is the place in the whole transcript: total minus
 * what was sent, plus the position. The folds are keyed by it and the pill counts from it. Without `total` (an older
 * server) the list is the whole transcript.
 */
export function placeInTranscript<M>(messages: M[], total?: number): Array<M & { n: number }> {
  const offset = typeof total === 'number' && total > messages.length ? total - messages.length : 0;
  return messages.map((m, k) => ({ ...m, n: offset + k }));
}

/** A reply of Claude's that is only tool steps: no words, no files sent. These are what fold. */
export function isStepsOnly(m: ConvMsg): boolean {
  return m.role === 'assistant' && !m.text.trim() && !m.files?.length && !m.asks?.length && m.tools.length > 0;
}

export type MsgRow<M> = { kind: 'msg'; msg: M; i: number };
/** Two or more step-only replies in a row, shown as one row that opens on a click. */
export interface FoldRow<M> {
  kind: 'fold';
  /** Stays the same while the run grows and while old messages drop off the top of a long session (its first message's
   *  place in the whole transcript), so an opened run stays open. */
  key: string;
  rows: Array<MsgRow<M>>;
  /** How many tool steps the run holds (a reply can hold several). */
  steps: number;
  from: number;
  to: number;
  /** Each step's short description, in order. */
  names: string[];
  /** How many of the steps failed: a fold never hides that. */
  failed: number;
}
export type ShownRow<M> = ConversationRow<M> | FoldRow<M>;

/** Folds each run of at least `min` step-only replies (with no Ask AI note between them) into one row. */
export function foldSteps<M extends ConvMsg>(rows: Array<ConversationRow<M>>, min = 2): Array<ShownRow<M>> {
  const out: Array<ShownRow<M>> = [];
  let run: Array<MsgRow<M>> = [];
  const flush = () => {
    if (run.length >= min) {
      const tools = run.flatMap((r) => r.msg.tools);
      out.push({
        kind: 'fold', key: `fold-${run[0].msg.n ?? run[0].i}`, rows: run, steps: tools.length,
        from: run[0].msg.ts, to: run[run.length - 1].msg.ts, names: tools.map((t) => t.summary || t.name), failed: tools.filter((t) => t.failed).length,
      });
    } else out.push(...run);
    run = [];
  };
  for (const r of rows) {
    if (r.kind === 'msg' && isStepsOnly(r.msg)) { run.push(r); continue; }
    flush();
    out.push(r);
  }
  flush();
  return out;
}

/** "8 steps: Writing one.txt, Running: Sleep 2 seconds, …": the first two steps, then … when there are more. */
export function foldLabel(f: Pick<FoldRow<unknown>, 'steps' | 'names'> & { failed?: number }): string {
  const first = f.names.slice(0, 2).join(', ');
  return `${f.steps} steps${f.failed ? ` (${f.failed} failed)` : ''}: ${first}${f.names.length > 2 ? ', …' : ''}`;
}

const sameDay = (a: number, b: number) => {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
};

/**
 * When a message was written, the same way the window's Ask AI notes say it ("1:31 PM" today, "Oct 14, 1:31 PM"
 * on another day). Empty when the transcript gave no time.
 */
export function msgTime(ts: number, now = Date.now()): string {
  return ts > 0 ? fmtTime(ts, now) : '';
}

/**
 * "1:31 PM to 1:33 PM" (one time when both fall in the same minute). On one day the day is said once, at the start
 * ("Oct 14, 1:31 PM to 1:40 PM"); a run that crosses midnight says both days ("Oct 14, 11:58 PM to Oct 15, 12:02 AM").
 */
export function timeRange(from: number, to: number, now = Date.now()): string {
  if (!(from > 0)) return msgTime(to, now);
  if (!(to > 0)) return msgTime(from, now);
  // Two days: each time is written against the other one's day, so both say their day (even when one is today).
  if (!sameDay(from, to)) return `${fmtTime(from, to)} to ${fmtTime(to, from)}`;
  const a = fmtTime(from, now);
  const b = fmtTime(to, to);
  return a === b || a.endsWith(`, ${b}`) ? a : `${a} to ${b}`;
}

/** What the new-message pill counts: the owner's and Claude's messages, and Claude's steps that came without words. */
export interface Counts { messages: number; steps: number }
export function countShown(msgs: ConvMsg[]): Counts {
  let messages = 0, steps = 0;
  for (const m of msgs) {
    if (m.role === 'notice') continue;
    if (isStepsOnly(m)) steps += m.tools.length;
    else messages++;
  }
  return { messages, steps };
}

/**
 * What came in from place `from` in the whole transcript on (see placeInTranscript): the pill counts from the place
 * reached when the owner scrolled up, so old messages dropping off the top of a long session never hide new ones.
 */
export function countSince(msgs: ConvMsg[], from: number): Counts {
  return countShown(msgs.filter((m, k) => (m.n ?? k) >= from));
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/**
 * The pill's words for what came in since `seen` ("3 new messages, jump to latest"), or null when nothing did. A list
 * that got shorter (after /clear) counts as nothing new.
 */
export function newPillText(now: Counts, seen: Counts): string | null {
  const m = Math.max(0, now.messages - seen.messages), st = Math.max(0, now.steps - seen.steps);
  if (m && st) return `${n(m, 'new message', 'new messages')} and ${n(st, 'step', 'steps')}, jump to latest`;
  if (m) return `${n(m, 'new message', 'new messages')}, jump to latest`;
  if (st) return `${n(st, 'new step', 'new steps')}, jump to latest`;
  return null;
}

/** Under this height (in the window's own pixels) the window gives its room to the list: a question needs more of it. */
const SHORT_WINDOW = 460;
const SHORT_WITH_QUESTION = 720;
/** With a question open and less than this, even one line of message box is too much: it steps aside until asked for. */
const TINY_WINDOW = 340;

/** Where `node` sits in the scrolling list `list` (offsetTop counts from the nearest positioned parent, a Card is one). */
function topIn(node: HTMLElement, list: HTMLElement): number {
  let y = 0;
  for (let n: HTMLElement | null = node; n && n !== list; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
  return y;
}
/** Room the card's Send bar takes at the bottom of the list. */
const SEND_BAR = 64;

/**
 * Where the list goes for a question on it: the box being typed in while there is one, with its question above it when
 * both fit and always clear of the Send bar; else the top of a card taller than the list (its question is what must be read
 * first; Send stays in reach, stuck to the bottom); else the end. False when the list has no height: a Conversation window in
 * a tab behind another, which lands when it is shown. Only the list moves: scrollIntoView would move the page's own
 * hidden-overflow parents too, and push the window off the screen. `tallToo` false leaves a tall card alone: an update
 * arriving must never take him from the options he has scrolled to back to the card's top.
 */
export function landOnCard(el: HTMLElement, tallToo = true): boolean {
  if (!el.clientHeight) return false;
  const card = el.querySelector<HTMLElement>('[data-testid="question-card"], [data-testid="approval"]');
  const at = document.activeElement;
  if (card && at instanceof HTMLElement && at.tagName === 'INPUT' && card.contains(at)) {
    const q = at.closest<HTMLElement>('[data-question]') ?? at;
    const bottom = topIn(at, el) + at.offsetHeight;
    el.scrollTop = Math.max(0, topIn(q, el) - 8, bottom - (el.clientHeight - SEND_BAR));
  } else if (card && card.offsetHeight > el.clientHeight) { if (tallToo) el.scrollTop = Math.max(0, topIn(card, el) - 8); }
  else el.scrollTop = el.scrollHeight;
  return true;
}

export function ConversationView({ session }: { session: SessionView }) {
  const s = useStyles();
  const presenting = usePresenting(); // Projector layout: no context gauge or account banner
  const msgs = useTranscript(session.id);
  const todo = useTodo(session.id);
  const ref = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shown = useMemo(() => (msgs ?? []).filter((m) => m.text.trim() || m.tools.length || m.notice), [msgs]);
  // Answers from the Ask AI window: a one-line note where each came in (`ask` below is AskUserQuestion's).
  const asked = useAskClaude(session.id, { poll: false });
  const rows = useMemo(() => interleaveNotes(shown, answerNotes(asked.data?.list ?? null)), [shown, asked.data]);
  // Sent messages stay visible until Claude reads them (parts/sentWaiting.ts): what was sent from this browser and hasn't
  // turned up in the transcript yet shows as a faint bubble at the end; one that has is marked read and shows as usual.
  const sent = useSentList(session.id);
  const found = useMemo(() => matchSent(sent, msgs), [sent, msgs]);
  useEffect(() => { markRead(session.id, found); }, [session.id, found]);
  const waiting = useMemo(() => sent.filter((e) => e.n === undefined && !found.has(e.id)), [sent, found]);
  // The message at each place in the transcript that was sent from here, for its Track in Ask AI button.
  const sentHere = useMemo(() => {
    const m = new Map<number, SentMsg>();
    for (const e of sent) { const k = e.n ?? found.get(e.id); if (k !== undefined && !m.has(k)) m.set(k, e); }
    return m;
  }, [sent, found]);
  const activityAt = useActivityStart(session);
  // The waiting line's "3 min" moves on by itself.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!waiting.length) return;
    const h = setInterval(() => tick((x) => x + 1), 15_000);
    return () => clearInterval(h);
  }, [waiting.length]);
  // Ask Claude takes questions only for a session CodeWorks started here (its list is null otherwise).
  const canTrack = !session.host && Array.isArray(asked.data?.list);
  const trackable = (e: SentMsg | undefined): e is SentMsg => !!e && canTrack && isQuestion(e.text);
  // Claude's steps that came with no words fold into one row each run; the runs the owner opened stay open.
  const folded = useMemo(() => foldSteps(rows), [rows]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) => setOpen((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  // The new-message pill: what came in after the place in the transcript reached when the owner scrolled up.
  const end = msgs?.length ? msgs[msgs.length - 1].n + 1 : 0;
  const endNow = useRef(end);
  endNow.current = end;
  const [seen, setSeen] = useState<number | null>(null);
  // A transcript that got shorter (after /clear) starts counting again from its new end.
  useEffect(() => { setSeen((v) => (v !== null && end < v ? end : v)); }, [end]);
  const pill = useMemo(() => (seen === null ? null : newPillText(countSince(shown, seen), { messages: 0, steps: 0 })), [shown, seen]);
  const jump = () => {
    const el = ref.current;
    stick.current = true;
    setSeen(null);
    if (el) el.scrollTop = el.scrollHeight;
  };
  // Claude asked with AskUserQuestion: clickable answers (the card falls back to the permission card when the
  // terminal isn't showing those questions).
  const ask = usePendingAsk(session);
  const short = useShortWindow(root, ask ? SHORT_WITH_QUESTION : SHORT_WINDOW);
  const tiny = useShortWindow(root, TINY_WINDOW);
  const [boxAsked, setBoxAsked] = useState(false);
  const [boxInUse, setBoxInUse] = useState(false);
  const boxWrap = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!tiny || !ask) setBoxAsked(false); }, [tiny, !!ask]);
  const boxAside = tiny && !!ask && !boxAsked && !boxInUse; // never from under his fingers
  const onQuestion = !!ask || session.status === 'needs_input';
  const questionNow = useRef(onQuestion);
  questionNow.current = onQuestion;
  useEffect(() => { if (stick.current && ref.current) { if (onQuestion) landOnCard(ref.current, false); else ref.current.scrollTop = ref.current.scrollHeight; } }, [rows, session.activity, session.status, ask, waiting.length, onQuestion]);
  /** A message Send just got through to Claude: it waits as a faint bubble until it turns up in the transcript. */
  const onSent = (text: string) => {
    if (!waitsForRead(text)) return;
    addSent(session.id, text, msgs === null ? -1 : endNow.current);
    stick.current = true;
  };
  // A new question from Claude is always brought into view, even when the list was scrolled up: it is waiting on the owner.
  // A window that isn't showing has nowhere to scroll to, so it lands when it is shown.
  const landLater = useRef(false);
  useEffect(() => {
    if (!ask || !ref.current) return;
    stick.current = true;
    const el = ref.current;
    landLater.current = !landOnCard(el);
    const t = setTimeout(() => { if (!landOnCard(el)) landLater.current = true; }, 50); // after the card has laid out
    return () => clearTimeout(t);
  }, [ask?.id]);
  // The list changed height (an on-screen keyboard, a window resized, its tab shown again): it follows, on the card while a
  // question is open, else at the end if that is where it was.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight;
      if (h === last) return;
      const shown = last === 0, shrank = h < last;
      last = h;
      if (!h) return;
      // Growing (the keyboard closing after a tap on an option) leaves the list where he has it.
      const typing = el.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT';
      if ((shown && landLater.current) || (questionNow.current && (shown || (shrank && (stick.current || typing))))) { landLater.current = false; landOnCard(el, shown); } else if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const now = Date.now();

  const bubble = (m: Msg, i: number) => {
    const handover = m.role === 'user' ? askHandover(m.text) : null;
    const mine = m.role === 'user' ? sentHere.get(i) : undefined;
    const time = msgTime(m.ts, now);
    const when = time ? <Text size={100} className={s.time} title={new Date(m.ts).toLocaleString()} data-testid="msg-time">{time}</Text> : null;
    if (m.notice) return <NoticeLine key={i} notice={m.notice} time={time} />;
    return handover ? (
      <div key={i} className={s.item} data-testid="ask-handover"><Text className={s.muted}>{handover}</Text></div>
    ) : m.role === 'user' ? (
      <div key={i} className={`${s.row} ${s.rowUser}`} data-testid="user-message" data-from={m.notOwner ? 'other' : 'owner'}>
        <div className={s.avatar} style={m.notOwner ? NOT_OWNER.avatar : { background: '#dbeafe', color: '#1d4ed8' }}><Person20Filled /></div>
        <div className={m.notOwner ? mergeClasses(s.user, s.notOwner) : s.user}><div className={s.text}>{m.text}</div>
          <div className={s.foot} style={{ justifyContent: 'flex-end' }}>
            {trackable(mine) && <TrackInAskClaude sessionId={session.id} entry={mine} list={asked.data?.list} color={m.notOwner ? NOT_OWNER.text : '#dbeafe'} errorColor={m.notOwner ? NOT_OWNER.text : '#fecaca'} />}
            {time && <Text size={100} style={{ color: m.notOwner ? NOT_OWNER.text : '#bfdbfe' }} title={new Date(m.ts).toLocaleString()} data-testid="msg-time">{time}</Text>}
            <CopyButton text={m.text} title="Copy what you wrote" style={m.notOwner ? NOT_OWNER.button : { color: '#dbeafe' }} />
          </div></div>
      </div>
    ) : (
      <div key={i} className={s.row}>
        <div className={s.avatar} style={{ background: 'linear-gradient(135deg,#f97316,#db2777)', color: '#fff' }}>C</div>
        <div className={s.bot}>
          {m.text && <RichText text={m.text} sendFrom={session} />}
          {m.files?.length ? <SentFiles sessionId={session.id} files={m.files} box={!!session.host} /> : null}
          <StepChips sessionId={session.id} tools={m.tools} />
          {m.asks?.length ? <AskRows asks={m.asks} open={onQuestion} session={session} /> : null}
          {m.text.trim() ? <div className={s.foot} style={{ justifyContent: 'flex-end', marginTop: 2 }}>{when}<ReadAloudButton id={`${session.id}:${m.ts}:${i}`} text={m.text} /><CopyButton text={m.text} label="Copy message" title="Copy Claude's whole message" /></div>
            : when && <div className={s.foot} style={{ justifyContent: 'flex-end', marginTop: 4 }}>{when}</div>}
        </div>
      </div>
    );
  };

  return (
    <div className={s.fill} ref={root} data-short={short ? 'true' : undefined}>
      {/* Features' strips under the window's header (slot conversation.strip). */}
      {presenting && <HoldNotice session={session} />}
      <Slot name="conversation.strip" props={{ session }} />
      {!short && (
        <div className={s.meters}>
          <TodoMeterBar title="Current task" m={todo?.task ?? null} color="#2563eb" compact />
          <TodoMeterBar title="Whole plan" m={todo?.plan ?? null} color="#16a34a" compact />
          {!presenting && <ContextMeter session={session} />}
        </div>
      )}
      {/* What happened while the owner was away (parts/catchUp.ts): only after he comes back to the tab from 15 min or more away. */}
      {!short && <CatchUpCard session={session} />}
      {/* Features' cards in the row of cards at the top (slot conversation.topCard). */}
      <Slot name="conversation.topCard" props={{ session }} />
      <div className={s.chat} ref={ref} data-testid="conversation-list" onScroll={(e) => {
        const el = e.currentTarget;
        const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        stick.current = atEnd;
        // Back at the end, the pill goes; scrolled up, it counts from what was there at that moment.
        setSeen((v) => (atEnd ? null : v ?? endNow.current));
      }}>
        {msgs === null && <Spinner label="Loading the conversation…" />}
        {msgs && shown.length === 0 && <Text className={s.muted}>No messages yet. Type below to talk to Claude.</Text>}
        {folded.map((r) => {
          if (r.kind === 'note') return <AskClaudeNote key={`ask-${r.note.key}`} note={r.note} />;
          if (r.kind === 'msg') return bubble(r.msg, r.msg.n ?? r.i);
          const isOpen = open.has(r.key);
          const range = timeRange(r.from, r.to, now);
          return (
            <div key={r.key} className={s.fold} data-testid="step-fold">
              <button type="button" className={s.foldRow} aria-expanded={isOpen} data-testid="step-fold-toggle" onClick={() => toggle(r.key)}
                title={isOpen ? 'Fold these steps back into one row' : `Show all ${r.steps} steps`}>
                {isOpen ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                <Wrench16Regular className={s.foldIcon} style={r.failed ? { color: '#dc2626' } : undefined} />
                <span className={s.foldLabel} data-testid="step-fold-label">{foldLabel(r)}</span>
                {range && <span className={s.time} data-testid="step-fold-time">{range}</span>}
              </button>
              {isOpen && <div className={s.fold} data-testid="step-fold-body">{r.rows.map((x) => bubble(x.msg, x.msg.n ?? x.i))}</div>}
            </div>
          );
        })}
        {session.status === 'working' && <WorkingRow session={session} />}
        <FailedRow session={session} />
        {waiting.map((e) => (
          <div key={`sent-${e.id}`} className={`${s.row} ${s.rowUser}`} data-testid="sent-waiting">
            <div className={s.avatar} style={{ background: '#dbeafe', color: '#1d4ed8' }}><Person20Filled /></div>
            <div className={mergeClasses(s.user, s.waiting)}><div className={s.text}>{e.text}</div>
              <div className={s.foot} style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <Text size={100} className={s.waitingLine} title={new Date(e.sentAt).toLocaleString()} data-testid="sent-waiting-line">{waitingLine(e, session, activityAt, now)}</Text>
                {trackable(e) && <TrackInAskClaude sessionId={session.id} entry={e} list={asked.data?.list} color="#1d4ed8" errorColor="#b91c1c" />}
                <CopyButton text={e.text} title="Copy what you wrote" style={{ color: '#1d4ed8' }} />
                <Button size="small" appearance="transparent" icon={<Dismiss12Regular />} aria-label="Stop showing this waiting message" data-testid="sent-remove"
                  title="Stop showing this waiting message here (it doesn't take it back from Claude)" style={{ color: '#1d4ed8', minWidth: 0, padding: '0 4px' }}
                  onClick={() => removeSent(session.id, e.id)} />
              </div></div>
          </div>
        ))}
        {ask ? <QuestionCard key={ask.id} session={session} questions={ask.questions} compact tight={short} source={ask.source} fallback={session.status === 'needs_input' ? <Approval session={session} compact /> : null} />
          : session.status === 'needs_input' && <Approval session={session} compact />}
        {/* The console helper's job for this session: Approve / Decline, its progress and what it set up (parts/ConsoleCard.tsx). */}
        <ConsoleCard session={session} />
        {/* Never over a question's Send bar, which sticks to the same place. */}
        {pill && !ask && <button type="button" className={s.pill} data-testid="new-messages-pill" onClick={jump}><ArrowDown16Regular />{pill}</button>}
      </div>
      <HelpersStrip session={session} />
      <HandoffBanner session={session} />
      {!presenting && <AccountBanner session={session} />}
      {boxAside && <button type="button" className={s.boxAside} data-testid="show-message-box" onClick={() => setBoxAsked(true)}>Show the message box</button>}
      {session.tmux ? <div ref={boxWrap} style={boxAside ? { display: 'none' } : { display: 'contents' }} onFocusCapture={() => setBoxInUse(true)}
        onBlurCapture={() => { setTimeout(() => { if (!boxWrap.current?.contains(document.activeElement)) setBoxInUse(false); }, 300); }}><Composer session={session} onSent={onSent} short={short} /></div> : <div className={s.composer}><Text>This session isn't running in CodeWorks. Use Home › Bring into CodeWorks to talk to it here.</Text></div>}
    </div>
  );
}

export default ConversationView;
