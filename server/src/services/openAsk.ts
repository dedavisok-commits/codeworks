import fs from 'node:fs';
import type { Ctx } from '../ctx.js';
import { askFromScreen, askIsAbout, parseAsk, pickerHintShown, type AskQuestion } from '../lib/prompt.js';
import type { CwEvent } from '../lib/events.js';
import { transcriptFor } from './transcripts.js';

/**
 * The question Claude has open in a session, for a question card that has lost it. The card is built from the browser's
 * rolling list of recent events, and a long-open question falls off that list (a reload brings back only the newest 500
 * events across all sessions; about 1 question in 3 stays open past 5 minutes, measured 2026-10-30), or never reached it (a
 * restart at the wrong moment, a session whose hooks are refused). The terminal is the truth about whether a question is
 * open; this says what it asks, from the best place that still has it:
 *  1. the session's stored events (they keep the whole question, with descriptions and sketches);
 *  2. Claude's log of the session (the same, and it doesn't depend on hooks at all);
 *  3. the screen itself (labels only, and one question at a time).
 * What 1 or 2 found is only used while the screen doesn't show a different question.
 */
export interface OpenAsk { id: string; questions: AskQuestion[]; source: 'events' | 'log' | 'screen' }

/** How much of the end of a session's log is read: a question can carry long sketches, and what follows it is short. */
const LOG_TAIL_BYTES = 4 * 1024 * 1024;
/** Stored events read, newest first. What is after an open question is what subagents do meanwhile. */
const EVENTS_READ = 2000;

/** The questions of an AskUserQuestion call, when every one is well formed: they label buttons that press keys. */
export function wellFormedAsk(qs: unknown): AskQuestion[] {
  if (!Array.isArray(qs) || !qs.length) return [];
  const ok = qs.filter((q): q is AskQuestion => !!q && typeof (q as AskQuestion).question === 'string' && Array.isArray((q as AskQuestion).options) && (q as AskQuestion).options.length > 0
    && (q as AskQuestion).options.every((o: unknown) => !!o && typeof (o as { label?: unknown }).label === 'string'));
  return ok.length === qs.length ? ok : [];
}

const CLOSES = new Set(['post_tool_use', 'tool_failure', 'prompt', 'stop', 'stop_failure', 'session_start', 'session_end']);

/** The open question in one session's events, oldest first (the same reading as the card's pendingAskEvent). */
export function askInEvents(events: CwEvent[]): { id: string; questions: AskQuestion[] } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.agent !== 'main') continue;
    const p = (e.payload ?? {}) as { tool_name?: string; tool_use_id?: string; tool_input?: { questions?: unknown } };
    if (e.kind === 'pre_tool_use') {
      if (p.tool_name !== 'AskUserQuestion') return null;
      const questions = wellFormedAsk(p.tool_input?.questions);
      return questions.length ? { id: String(p.tool_use_id ?? e.id), questions } : null;
    }
    if (CLOSES.has(e.kind)) return null;
  }
  return null;
}

/**
 * The open question at the end of a Claude log: its newest AskUserQuestion on the main thread with no result yet. Only
 * "user" and "assistant" lines count: Claude Code also logs each request it sends ("api-request-blob"), which repeats
 * tool calls and results.
 */
export function askInLog(jsonl: string): { id: string; questions: AskQuestion[] } | null {
  let open: { id: string; questions: AskQuestion[] } | null = null;
  for (const line of jsonl.split('\n')) {
    if (!line.includes('AskUserQuestion') && !(open && line.includes(open.id))) continue;
    let d: { type?: string; isSidechain?: boolean; message?: { content?: unknown } };
    try { d = JSON.parse(line) as typeof d; } catch { continue; } // the first line of a tail is cut short
    if (d.isSidechain || (d.type !== 'user' && d.type !== 'assistant')) continue;
    const content = Array.isArray(d.message?.content) ? d.message.content as Array<Record<string, unknown>> : [];
    for (const c of content) {
      if (c.type === 'tool_use' && c.name === 'AskUserQuestion' && typeof c.id === 'string') {
        const questions = wellFormedAsk((c.input as { questions?: unknown } | undefined)?.questions);
        open = questions.length ? { id: c.id, questions } : null;
      } else if (c.type === 'tool_result' && open && c.tool_use_id === open.id) open = null;
    }
  }
  return open;
}

/** The end of a log file ('' when it can't be read). */
function logTail(file: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, len = Math.min(size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}

/** Is a picker on this screen, readable or not? */
export const pickerOnScreen = (screen: string) => !!parseAsk(screen) || pickerHintShown(screen);

/** What the screen says about a found question: it stands unless the screen plainly shows another one. */
const fits = (screen: string, qs: AskQuestion[]) => { const a = parseAsk(screen); return !a || askIsAbout(a, qs); };

export function openAskFrom(screen: string, sources: { events: () => CwEvent[]; log: () => string }): OpenAsk | null {
  if (!pickerOnScreen(screen)) return null;
  const inEvents = askInEvents(sources.events());
  if (inEvents && fits(screen, inEvents.questions)) return { ...inEvents, source: 'events' };
  const inLog = askInLog(sources.log());
  if (inLog && fits(screen, inLog.questions)) return { ...inLog, source: 'log' };
  const a = parseAsk(screen);
  if (a?.kind === 'question') return { id: `screen:${a.question.slice(0, 200)}`, questions: [askFromScreen(a)], source: 'screen' };
  return null;
}

/** The open question of a session, given its screen. `sessionId`: Claude's id for it (its events and its log are under that). */
export function openAskOf(ctx: Pick<Ctx, 'events'> & Parameters<typeof transcriptFor>[0], sessionId: string, screen: string): OpenAsk | null {
  return openAskFrom(screen, {
    events: () => { try { return ctx.events.query({ session: sessionId, limit: EVENTS_READ }); } catch { return []; } },
    log: () => { const f = transcriptFor(ctx, sessionId); return f ? logTail(f) : ''; },
  });
}
