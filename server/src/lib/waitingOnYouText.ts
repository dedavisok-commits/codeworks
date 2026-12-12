import { clock, short } from './askClaudeText.js';
import { owner, ownerPossessive } from './owner.js';
import { profile } from '../profile/index.js';

/**
 * Waiting On You: the data model of a project's list of things the owner has to do himself, and every text Claude (and the
 * window's line under the buttons) sees about it. The server owns the model (services/waitingOnYou.ts keeps the list in
 * CodeWorks' own state folder); the web copies the types. The texts for Claude are exact: the bridge mod passes them on
 * unchanged, beside Ask Claude's.
 */

/** Who wrote a thread entry: 'claude', or the owner (profile().ownerActor: 'owner' at home, so the files and the web app stay as they were). */
export type WonActor = 'claude' | (string & {});
export const ownerActor = (): string => profile().ownerActor;
export type WonThreadKind = 'explain' | 'ask' | 'done' | 'reopen' | 'answer' | 'update' | 'check' | 'handle' | 'refuse' | 'gone';
export interface WonThreadEntry {
  from: WonActor; kind: WonThreadKind; text: string; at: number;
  /** Claude's entries: the session that wrote it (every session shares one hook token, so each change says which one). */
  sessionId?: string;
}
/**
 * What the owner's last button asks of Claude, until Claude has it (done) or has answered (explain, ask), or has dealt with
 * it (check: closed, changed or answered; handle: done, or answered why it needs him; refuse: rewritten or closed). check
 * comes from the window's Check the list button (one per open item, all of a session's handed over together); handle
 * from Handle it for me; refuse from Refuse… (he turns the task down, saying why or what to change,
 * and it stays in his list, marked refused, until its session rewrites it as he asked or closes it with a one-line reason).
 */
export type WonWantKind = 'explain' | 'ask' | 'done' | 'check' | 'handle' | 'refuse';
export interface WonWant {
  kind: WonWantKind;
  /**
   * ask: the owner's words. done: a question he had sent before pressing Done that Claude hadn't been shown. handle: a
   * question he had sent before (or after) handing it over, which goes along with it. refuse: why he refused it, or
   * what he wants changed (with any question he had sent before it, or added after it with Ask…).
   */
  text?: string;
  /**
   * ask: he had pressed Explain more first, and Claude hadn't answered that yet. done: he had pressed Explain more before
   * the Done and Claude hadn't been shown it; a Reopen asks for it again.
   */
  explain?: boolean;
  /** explain, ask (a plan row): he had pressed Done first, and Claude hadn't been told yet. */
  done?: boolean;
  /** The one session this goes to: never any other. */
  sessionId: string;
  at: number;
  /** First put in front of Claude. */
  handedAt?: number;
  /** Last put in front of Claude (a hand-over, a reminder or a summary). */
  remindedAt?: number;
  /** The one idle wake-up retry. */
  idleRetryAt?: number;
  /**
   * check, handle on a plan row: when the row was first found no longer open in its file. It isn't put in front of
   * Claude while missing, and goes for good once it has stayed missing a minute (a file read mid-write comes back).
   */
  missingAt?: number;
}
export interface WonLink { url: string; label?: string }
export interface WonTask {
  /** 'w1', 'w2', ... per project, never reused. */
  id: string;
  title: string;
  details: string;
  urls: WonLink[];
  steps: string[];
  addedBy: { sessionId: string; tmux?: string };
  addedAt: number;
  updatedAt: number;
  status: 'open' | 'done';
  doneAt?: number;
  doneBy?: WonActor;
  /** Oldest first. */
  thread: WonThreadEntry[];
  want?: WonWant;
}
/** A PLAN.md item or a running session's checklist step whose Who line names the owner: read from its file, never stored. */
export interface WonPlanRow {
  /** plan:<16 hex>, from the file and the item's words. */
  id: string;
  source: 'plan' | 'step';
  text: string;
  file: string;
  /** step: the session whose checklist it is. */
  sessionId?: string;
  /** Its place in the file's list (1 first). */
  n: number;
  /** Its When / How / Who / ETA lines ('' when it has none). */
  claude: { when: string; how: string; who: string; eta: string };
}
/**
 * What CodeWorks keeps for a plan row: the owner's want and the asks and answers about it. `gone`: a Check the list or
 * Handle it for me on it ended with the row no longer open in its file (ticked, reworded, or its session ended).
 */
export interface WonPlanRecord {
  title: string; file: string; source: 'plan' | 'step'; at: number; thread: WonThreadEntry[]; want?: WonWant;
  gone?: { at: number; kind: 'check' | 'handle' | 'refuse'; sessionId: string };
}
/** One session's part of a Check the list: the items sent to it, and when it had dealt with all of them. */
export interface WonCheckTo { sessionId: string; ids: string[]; reportedAt?: number }
/**
 * The last Check the list: when, which items went to which session, and the items it couldn't send (`none`: no session
 * of the project runs to take them; `skipped`: they already wait for Claude's answer to an earlier request).
 */
export interface WonCheck { at: number; to: WonCheckTo[]; none: string[]; skipped: string[] }
export interface WonFile { v: 1; project: string; next: number; tasks: WonTask[]; plan: Record<string, WonPlanRecord>; check?: WonCheck }
/** A session's part of the last check as the window gets it: with its label, whether it runs, and how many items are left. */
export type WonCheckToView = WonCheckTo & { label: string; state: WonSentState; left: number };
export type WonCheckView = Omit<WonCheck, 'to'> & { to: WonCheckToView[] };
/** A plan row a Check the list or Handle it for me took off the list in the last day (it is no longer open in its file). */
export interface WonGoneRow { id: string; title: string; file: string; source: 'plan' | 'step'; kind: 'check' | 'handle' | 'refuse'; at: number; sessionId: string; thread: WonThreadEntry[] }
/** A plan row as the window gets it: with the asks and answers about it (oldest first; [] when none). */
export type WonPlanListRow = WonPlanRow & { thread: WonThreadEntry[] };
/**
 * GET /api/waiting-on-you: open tasks first (oldest first), then done ones (newest first). The web window reads exactly
 * these fields (web/src/win/parts/waitingOnYou.ts WonState; server/test/waitingOnYou.test.ts pins the shape).
 */
export interface WonList {
  project: string;
  tasks: WonTask[];
  plan: WonPlanListRow[];
  /** The plan rows' open wants, by row id. */
  wants: Record<string, WonWant>;
  /** The last Check the list, for a day after it was pressed. */
  check?: WonCheckView;
  /** Plan rows a check or hand-over cleared in the last day, newest first. */
  gone: WonGoneRow[];
  hash: string;
}

export const ADD_TOOL = 'mcp__codeworks-bridge__waiting_on_you_add';
export const UPDATE_TOOL = 'mcp__codeworks-bridge__waiting_on_you_update';
export const LIST_TOOL = 'mcp__codeworks-bridge__waiting_on_you_list';

const HEAD = 'CodeWorks › Waiting On You:';
const ARGS = '{"id": "<id>", "answer": "<your answer>"}';
const answerWith = (id: string) => `${UPDATE_TOOL} {"id":"${id}","answer":"..."}`;
/**
 * The owner's own words, kept apart from the text around them: inside «», with no « or » of their own, and every text that
 * puts them in front of Claude says they are his words. Nothing else Claude is shown here is ever inside «».
 */
export const quoted = (s: string) => `«${s.replace(/[«»]/g, '"')}»`;
/**
 * A title or file path a session wrote (a task's title, a PLAN.md line, a folder's name), put in a text for Claude: its
 * « » and " become ', so it can neither pass itself off as the owner's own words (only those are inside «») nor end the
 * quotes around it.
 */
export const plain = (s: string) => s.replace(/[«»"]/g, "'");

/** One want as Claude reads it: the task (or plan row), what the owner pressed, and for a plan row its file. */
export interface WonHanded {
  id: string; title: string; want: WonWant; file?: string;
  /** A task's details, steps and links as they are now, so a session asked to check or do it sees what it says. */
  details?: string; steps?: string[]; urls?: WonLink[];
}

const named = (h: WonHanded) => `${h.id} "${plain(short(h.title, 200))}"`;
const needsAnswer = (h: WonHanded) => h.want.kind !== 'done';
/** Check the list, Handle it for me and a refusal are jobs for Claude (work, then a record), not questions to answer. */
const isJob = (h: WonHanded) => h.want.kind === 'check' || h.want.kind === 'handle' || h.want.kind === 'refuse';
const isCheck = (h: WonHanded) => h.want.kind === 'check';

/**
 * How the list works, spelled out here so every session gets it whatever its CLAUDE.md says.
 */
export const listRule = () => `The Waiting On You list's rule: it holds only what ${owner()} must do themselves, now. Anything a session or a helper can do, it does itself. Nothing that isn't actionable yet goes there. Each item is complete on first read, so Explain more is never needed: what it is and why in plain words, the exact numbered clicks (window names, button labels, what they will see), and what happens after. Questions never go there (ask them with AskUserQuestion). A checklist or plan Who line names ${owner()} only when the step really is theirs. Stale items are closed with a one-line reason.`;

/** How Claude closes a task, with a one-line answer. */
const doneWith = (id: string, what: string) => `${UPDATE_TOOL} {"id":"${id}","done":true,"answer":"${what}"}`;

/**
 * What a task says now (a session wrote it, so plain() keeps it from passing as the owner's words), cut short, for a session
 * asked to check or do it: it may not be the one that added it, or may have lost it from its context. '' for a plan row.
 */
export function itemNow(h: WonHanded, indent = '  '): string {
  if (h.file) return '';
  const parts: string[] = [];
  if (h.details?.trim()) parts.push(`${indent}What it says now: ${plain(short(h.details, 900))}`);
  if (h.steps?.length) parts.push(`${indent}Its steps now: ${h.steps.slice(0, 12).map((s, i) => `${i + 1}. ${plain(short(s, 200))}`).join(' ')}`);
  if (h.urls?.length) parts.push(`${indent}Its links now: ${h.urls.slice(0, 8).map((u) => plain(u.url)).join(' ')}`);
  return parts.length ? `\n${parts.join('\n')}` : '';
}

/** One item of a Check the list request, with what it says now. */
function checkItem(h: WonHanded): string {
  const done = h.want.done ? ` (${owner()} marked it done: tick it in its file if it is yours)` : '';
  return `- ${named(h)}${h.file ? ` (a plan or checklist item in ${plain(h.file)})` : ''}${done}${itemNow(h)}`;
}

/** A Check the list request: every item handed to this session at once, with what to do with each. */
export function checkBlock(hs: WonHanded[]): string {
  const plan = hs.some((h) => h.file);
  const tasks = hs.some((h) => !h.file);
  const lines = [
    `${HEAD} ${owner()} pressed Check the list in their Waiting On You window. Go through ${hs.length === 1 ? 'this item' : `these ${hs.length} items`} now and make the list current:\n${hs.map(checkItem).join('\n')}`,
    listRule(),
    'For each item, one of these:',
  ];
  const steps: string[] = [];
  if (tasks) {
    steps.push(`Stale, already done, not theirs, or a question: close it with ${doneWith('<id>', '<one line: why>')} (ask a real question with AskUserQuestion instead).`);
    steps.push(`Something you or a helper can do: do it, then close it with ${doneWith('<id>', '<what you did>')}.`);
    steps.push(`Truly theirs, now: rewrite it so it is complete (${UPDATE_TOOL} with new "details", "steps" and "urls", which replace what it says now, so keep what was right), with "answer": "<one line: still yours, and why>".`);
  }
  if (plan) {
    steps.push(`A plan or checklist item: tick it in its own file when it is done, do it yourself when you can, reword its Who line when the step isn't really theirs, or make the item complete in the file when it is theirs; an item no longer open leaves the list by itself. Then say what you did in one line with ${answerWith('<id>')}.`);
  }
  lines.push(steps.map((x, i) => `${i + 1}. ${x}`).join('\n'));
  lines.push(`Every item needs one of these before you finish. If an item belongs to another project's session, close it here with a one-line reason and give ${owner()} a ready-to-paste prompt for that session in your reply.`);
  return lines.join('\n\n');
}

export function wantLine(h: WonHanded): string {
  if (h.want.kind === 'done') {
    const asked = h.want.text ? ` Before that they had asked, in their own words, ${quoted(h.want.text)}, which you hadn't been shown yet; answer it with ${answerWith(h.id)} if it still matters.` : '';
    return `${HEAD} ${owner()} marked ${named(h)} done.${h.file ? ` Tick it in ${plain(h.file)} if it is yours.` : ''}${asked}`;
  }
  // A Done on a plan row that Claude hadn't been told about yet, carried along with the request that came after it.
  const done = h.want.done ? ` They also marked it done${h.file ? `: tick it in ${plain(h.file)} if it is yours` : ''}.` : '';
  if (h.want.kind === 'check') return checkBlock([h]);
  if (h.want.kind === 'handle') {
    const also = [
      h.want.text ? ` They also wrote, in their own words: ${quoted(h.want.text)}; answer that in the same answer.` : '',
      h.want.explain ? ' They had also asked for a fuller explanation of it.' : '',
    ].join('');
    const finish = h.file
      ? `Do it, then tick it in ${plain(h.file)} and say what you did with ${answerWith(h.id)}.`
      : `Do it, then mark it done with what you did: ${doneWith(h.id, '<what you did>')}.`;
    return `${HEAD} ${owner()} asks you to do ${named(h)} yourself instead of them, if at all possible. ${finish} If it truly needs them in person (a sign-in, a purchase, a human check, a device in their hand), say plainly why in one answer with ${answerWith(h.id)} and keep it open.${also}${done}${itemNow(h)}`;
  }
  if (h.want.kind === 'refuse') return refuseLine(h, done);
  if (h.want.kind === 'explain') {
    return `${HEAD} ${owner()} asks for a fuller explanation of ${named(h)}: more detail, exact steps, the why. Add it with ${answerWith(h.id)}${h.file ? '' : ' (and replace details/steps if they were thin)'}.${done}`;
  }
  const also = h.want.explain ? ' They also asked for a fuller explanation: more detail, exact steps, the why.' : '';
  return `${HEAD} ${owner()} asks about ${named(h)}, in their own words: ${quoted(h.want.text ?? '')}.${also}${done} Answer with ${answerWith(h.id)}.`;
}

/**
 * The owner refused an item (Refuse…): his words, and the two ways to settle it. A task is settled only by a rewrite or by
 * closing it (an answer alone leaves it marked refused); a plan row, which Claude changes in its own file, by the answer
 * that says what was done there (or by leaving the list once it is no longer open in its file).
 */
function refuseLine(h: WonHanded, done: string): string {
  const words = `Their words on why, or what they want changed: ${quoted(h.want.text ?? '')}.`;
  const also = h.want.explain ? ' They had also asked for a fuller explanation of it.' : '';
  if (h.file) {
    return `${HEAD} ${owner()} refused ${named(h)}, a plan or checklist item in ${plain(h.file)}: they don't want it as it is. ${words}${also}${done} Rework it in its file the way they asked: reword the item, take their name off its Who line when the step isn't really theirs (then do it yourself or give it to a helper), or tick it when it is done or stale. Then say what you did in one line with ${answerWith(h.id)}.`;
  }
  return [
    `${HEAD} ${owner()} refused ${named(h)}: they don't want it in their list as it is. ${words}${also}${done} Rework it now, one of two ways:`,
    `1. Rewrite it the way they asked: ${UPDATE_TOOL} {"id":"${h.id}","title":"...","details":"...","steps":["..."],"urls":["..."],"answer":"<one line: what you changed>"} (what you give replaces what it says now, so keep what was right; leave out a field that doesn't change).`,
    `2. If what they say means it shouldn't be in their list (you or a helper can do it, it is stale, or it isn't theirs): do what is needed, then close it with ${doneWith(h.id, '<one line: why>')}.`,
    `An answer alone doesn't settle it: it stays marked refused in their window until you rewrite it or close it. If you truly can't tell what they want, ask them with AskUserQuestion, then do one of the two.${itemNow(h)}`,
    listRule(),
  ].join('\n');
}

/** The wants as Claude reads them: each on its own line, but every Check the list item of the batch in one request. */
export function wantLines(hs: WonHanded[]): string {
  const checks = hs.filter(isCheck);
  const rest = hs.filter((h) => !isCheck(h)).map(wantLine);
  return [...rest, ...(checks.length ? [checkBlock(checks)] : [])].join('\n');
}

/** New wants, in full (after a step, or with a prompt). */
export function handText(hs: WonHanded[]): string {
  const lines = wantLines(hs);
  if (hs.some(isJob)) {
    return `${lines}\n${owner()}'s Check the list, Handle it for me and refusals are jobs for you now (any question or request for more among these still needs its answer): do them between the steps of your current work (or hand the work to a background helper and record its outcome when it reports back), record each one, then carry on with your current work.`;
  }
  return hs.some(needsAnswer)
    ? `${lines}\nThese are requests for an answer, not new jobs: answer now (or hand the digging to a background helper and record its answer when it reports back), then carry on with your current work.`
    : lines;
}
/** What an open request is, in a reminder. */
const askedAs = (h: WonHanded) => (h.want.kind === 'check' ? 'Check the list' : h.want.kind === 'handle' ? 'Handle it for me' : h.want.kind === 'refuse' ? 'refused' : 'asked');
/** A refused task in the batch: an answer alone doesn't settle it, so the closing line says what does. */
const refusedTask = (hs: WonHanded[]) => hs.some((h) => h.want.kind === 'refuse' && !h.file);
const REFUSED_HOW = 'a refused task by rewriting it (new "title", "details", "steps" or "urls") or closing it ("done": true with a one-line "answer"), never by an answer alone';
const recordWith = (hs: WonHanded[]) => `${hs.some(isJob) ? 'Deal with each as asked, and record it' : 'Answer'} with ${UPDATE_TOOL} (${ARGS}${refusedTask(hs) ? `; ${REFUSED_HOW}` : ''}).`;
/** "waiting for your answer to" (only questions), or "waiting for you on" (a check or hand-over among them). */
const waitsOn = (hs: WonHanded[], to: string) => (hs.some(isJob) ? 'waiting for you on' : `waiting for your answer ${to}`);
export const remindText = (hs: WonHanded[]) =>
  `${HEAD} still ${waitsOn(hs, 'to')} ${hs.map((h) => `${h.id} "${plain(short(h.title, 120))}" (${askedAs(h)} ${clock(h.want.at)})`).join('; ')}. ${recordWith(hs)}`;
export const summaryLine = (hs: WonHanded[]) =>
  `${HEAD} ${owner()} is still ${waitsOn(hs, 'on')} ${hs.map((h) => `${h.id} "${plain(short(h.title, 120))}"${isJob(h) ? ` (${askedAs(h)})` : ''}`).join('; ')}. ${recordWith(hs)}`;
export function idlePrompt(hs: WonHanded[], reminder: boolean): string {
  const ask = hs.filter(needsAnswer);
  const parts = [`[Waiting On You] ${reminder ? `Reminder: ${owner()} is still ${hs.some(isJob) ? 'waiting for you' : 'waiting for your answer'}` : `${owner()} pressed a button`} in their Waiting On You window:`, wantLines(hs)];
  if (hs.some(isJob)) {
    parts.push(`Do what ${hs.length === 1 ? 'it asks' : 'each asks'} now, and record each outcome with ${UPDATE_TOOL}${refusedTask(hs) ? ` (${REFUSED_HOW})` : ''}: that is the whole job for this turn.`);
    if (hs.some((h) => h.want.kind === 'done')) parts.push('For a task they marked done: if your work was waiting on it, carry on with that work too.');
    return parts.join('\n\n');
  }
  if (ask.length) parts.push(`Answer ${ask.length === 1 ? 'it' : 'each request'} with ${UPDATE_TOOL} (${ARGS}).`);
  if (ask.length === hs.length) parts.push("Only answer; don't start or continue other work in this turn.");
  else parts.push('For a task they marked done: if your work was waiting on it, carry on with that work now; if not, say in one line that you saw it.');
  return parts.join('\n\n');
}
/**
 * The end of a turn, sent back while one of the owner's requests waits for an answer (`open`, never empty): those, and any
 * done note not handed over yet. A done note alone never sends a turn back.
 */
export function stopText(open: WonHanded[], done: WonHanded[]): string {
  const jobs = open.some(isJob);
  const parts = [`${HEAD} before you finish, ${jobs ? `deal with what ${owner()} asked` : `answer ${owner()}`} in their Waiting On You window.`, wantLines(open)];
  if (done.length) parts.push(done.map(wantLine).join('\n'));
  parts.push(`Record each ${jobs ? 'one' : 'answer'} with ${UPDATE_TOOL} (${ARGS}${refusedTask(open) ? `; ${REFUSED_HOW}` : ''}); then you may finish.`);
  return parts.join('\n\n');
}

/** The add tool's reply. */
export const addResult = (id: string) => `Added ${id} to ${ownerPossessive()} Waiting On You window. Still tell them about it in your reply.`;
/**
 * The update tool's reply: what was recorded. `waitsFor`: the owner's open request on it was sent to another session (its
 * label), so this session's answer is shown but doesn't settle it.
 */
export function updateResult(id: string, did: { answer: boolean; fields: string[]; done: boolean; waitsFor?: string; refused?: boolean }): string {
  const said = [
    did.answer ? 'your answer' : '',
    did.fields.length ? `the new ${did.fields.join(', ')}` : '',
  ].filter(Boolean).join(' and ');
  const head = said ? `Recorded: ${owner()} sees ${said} under ${id} in their Waiting On You window.` : `Recorded for ${id} in ${ownerPossessive()} Waiting On You window.`;
  const waits = did.waitsFor ? ` Their request on ${id} was sent to another session (${plain(did.waitsFor)}), so it stays open until that session deals with it.` : '';
  // An answer alone doesn't settle a refusal of a task: the session is told what does.
  const refused = did.refused ? ` ${owner()} refused ${id}: it stays marked refused until you rewrite it the way they asked (a new title, details, steps or urls) or close it ("done": true, with a one-line answer saying why).` : '';
  return `${head}${did.done ? ` ${id} is marked done.` : ''}${waits}${refused}${refused ? '' : ' Carry on with what you were doing.'}`;
}
/** What the owner waits for from this session on a task, in the list tool's reply. */
function mineWant(w: WonWant): string {
  if (w.kind === 'ask') return `your answer: they asked ${quoted(short(w.text ?? '', 300))}`;
  if (w.kind === 'check') return 'you: they pressed Check the list, so close it, do it, or make it complete';
  if (w.kind === 'handle') return 'you: they asked you to do it yourself if at all possible';
  if (w.kind === 'refuse') return `you: they refused it, saying ${quoted(short(w.text ?? '', 300))}, so rewrite it the way they asked or close it with a one-line reason`;
  return 'your answer: they asked for a fuller explanation';
}
/** The list tool's reply: what is open in this project's window, so Claude doesn't add a task twice. */
export function listText(tasks: WonTask[], plan: WonPlanRow[], mine: string): string {
  if (!tasks.length && !plan.length) return `Nothing is waiting on ${owner()} in this project's Waiting On You window.`;
  const parts: string[] = [];
  if (tasks.length) {
    parts.push(`Open in ${ownerPossessive()} Waiting On You window:\n${tasks.map((t) => {
      // Only the session his request went to can settle it: any other is told so, not asked to answer.
      const want = !t.want || t.want.kind === 'done' ? ''
        : t.want.sessionId === mine ? ` (${owner()} is waiting for ${mineWant(t.want)})`
          : ` (${owner()} asked another session about this; that session settles it, so leave it to that one)`;
      return `- ${t.id} "${plain(short(t.title, 200))}" (added ${clock(t.addedAt)} by ${t.addedBy.sessionId === mine ? 'this session' : 'another session'})${want}`;
    }).join('\n')}`);
  }
  if (plan.length) parts.push(`From the plan and checklists (answer only, by id):\n${plan.map((r) => `- ${r.id} "${plain(short(r.text, 200))}" (${plain(r.file)})`).join('\n')}`);
  parts.push(`Change or answer one with ${UPDATE_TOOL}; add a new one with ${ADD_TOOL}.`);
  return parts.join('\n\n');
}

/** Where the message from one of the owner's buttons went: 'live' Claude there is listening, 'quiet' running but not heard lately, 'ended'. */
export type WonSentState = 'live' | 'quiet' | 'ended';
/** What each button did, as the line under the buttons starts. */
export const SENT_LEAD: Record<WonWantKind, string> = {
  done: 'Marked done.', explain: 'Asked for a fuller explanation.', ask: 'Question sent.', check: 'Check sent.', handle: 'Handed over.', refuse: 'Refusal sent.',
};
/**
 * The line under the buttons after Done, Explain more or Ask: what was done (when `action` is given) and where it went.
 * The window shows it as it is (web/src/win/parts/waitingOnYou.ts sentLine).
 */
export function sentNote(state: WonSentState, label: string, action?: WonWantKind): string {
  const lead = action ? `${SENT_LEAD[action]} ` : '';
  if (state === 'live') return `${lead}Sent to Claude in ${label}; it arrives at Claude's next step.`;
  if (state === 'quiet') return `${lead}Saved for Claude in ${label}. CodeWorks hasn't heard from Claude there in the last minute, so it arrives once Claude checks in again.`;
  return `${lead}That session (${label}) isn't running: it gets this when it runs again.`;
}
/** The line under Handle it for me: where it went, and what Claude does with it. */
export function handNote(state: WonSentState, label: string): string {
  const what = 'Claude does it itself if it can and marks it done with what it did, or says here why it needs you.';
  if (state === 'live') return `Handed to Claude in ${label}; it gets it at its next step. ${what}`;
  return `Handed to Claude in ${label}. CodeWorks hasn't heard from Claude there in the last minute, so it gets it once Claude checks in again. ${what}`;
}
/** The line under Refuse…'s Send: where it went, and what Claude does with it (`plan`: a plan or checklist row). */
export function refuseNote(state: WonSentState, label: string, plan = false): string {
  const what = plan
    ? 'Claude reworks it in its file the way you asked and says what it did here.'
    : 'Claude rewrites the task the way you asked, or closes it with a one-line reason. It stays in your list, marked refused, until then.';
  if (state === 'live') return `Refusal sent to Claude in ${label}; it gets it at its next step. ${what}`;
  return `Refusal saved for Claude in ${label}. CodeWorks hasn't heard from Claude there in the last minute, so it gets it once Claude checks in again. ${what}`;
}
/** No running session of the project can take a Check the list or Handle it for me (they are never parked on an ended one). */
export const NO_SESSION_NOTE = 'No session of this project is running to take it. Start a session in this project (or resume one), then press the button again.';
/** The note after Check the list: how many items went to which session, and any it couldn't send. */
export function checkNote(to: Array<{ label: string; n: number; state: WonSentState }>, none: number, skipped: number): string {
  const n = (k: number) => `${k} item${k === 1 ? '' : 's'}`;
  const parts: string[] = [];
  if (to.length) {
    parts.push(`Check sent: ${to.map((t) => `${n(t.n)} to ${t.label}${t.state === 'quiet' ? ' (it gets it once Claude there checks in again)' : ''}`).join(', ')}. Each session goes through its items, closes what's stale, does what it can itself and makes the rest complete; this window shows when each reports back.`);
  }
  if (skipped) parts.push(`${n(skipped)} left out: ${skipped === 1 ? 'it already waits' : 'they already wait'} for Claude's answer to your earlier request.`);
  if (none) parts.push(`${n(none)} not sent: no session of this project is running to take ${none === 1 ? 'it' : 'them'}. Start a session in this project, then press Check the list again.`);
  return parts.join(' ');
}
export const REOPEN_NOTE = 'Reopened. Nothing was sent to Claude.';
/** Reopen of a task whose Done carried a question (or Explain more) Claude hadn't been shown: that still goes, to `label`. */
export const reopenNote = (state: WonSentState, label: string, what: string) => `Reopened. Your earlier ${what} still goes to Claude. ${sentNote(state, label)}`;
