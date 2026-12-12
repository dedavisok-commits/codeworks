import type { Ctx } from '../ctx.js';
import { historyIndex, isUuid } from '../services/transcripts.js';
import { maskedLabel, redact } from '../services/stepDetail.js';
import type { TranscriptMessage } from './transcript.js';

/**
 * A session's conversation, read with every secret taken out: the one reader for anything that shows a session to a person
 * or a file outside the Conversation window (the hand-in packet, the work journal, a proof or office-hours packet, replay).
 * Tool output and the text around it can hold keys and passwords, so nothing leaves here that did not go through
 * services/stepDetail.ts (`redact` for text, `maskedLabel` for a step's one-line label). The same masking is what
 * GET /api/history/:id applies to a notice and to a step label (maskMessages).
 *
 * `redact` is meant for tool output: it also hides every line over 1000 characters and any long run of letters and digits,
 * so a pasted blob or a long path in a message shows as a hidden line. Over-hiding is the point here; leaking is not.
 *
 * Reading is by the session's own id, found through its log: no path from outside is ever read. Returns null when the
 * session has no log.
 */
export interface MaskedSessionOptions {
  /** The newest messages to keep (default 2000, at most 5000), oldest first. */
  limit?: number;
  /** Include helper and compaction notices (default no). */
  notices?: boolean;
  /** Mask the messages' own text as well as notices and step labels (default yes). Only the Conversation window shows it unmasked. */
  maskText?: boolean;
}

export interface MaskedSession {
  id: string;
  model: string;
  /** Messages in the whole session, before `limit` cut it. */
  total: number;
  messages: TranscriptMessage[];
}

/** A message with its notice and step labels masked (and its text, unless `maskText` is false). New objects; the input is not changed. */
export function maskMessage(m: TranscriptMessage, maskText = true): TranscriptMessage {
  return {
    ...m,
    ...(maskText ? { text: redact(m.text) } : {}),
    ...(m.notice ? { notice: { ...m.notice, title: redact(m.notice.title), ...(m.notice.detail ? { detail: redact(m.notice.detail) } : {}), ...(maskText && m.notice.task ? { task: redact(m.notice.task) } : {}) } } : {}),
    ...(m.asks ? { asks: m.asks.map((a) => ({
      ...a,
      question: maskText ? redact(a.question) : a.question,
      ...(a.header !== undefined ? { header: maskText ? redact(a.header) : a.header } : {}),
      ...(a.answer !== undefined ? { answer: maskText ? redact(a.answer) : a.answer } : {}),
      ...(a.options ? { options: a.options.map((o) => ({ label: maskText ? redact(o.label) : o.label, ...(o.description !== undefined ? { description: maskText ? redact(o.description) : o.description } : {}) })) } : {}),
    })) } : {}),
    // A sent file's name, path and caption: a path can name a key file and a caption is free text.
    ...(maskText && m.files ? { files: m.files.map((f) => ({ ...f, name: redact(f.name), path: redact(f.path), ...(f.caption !== undefined ? { caption: redact(f.caption) } : {}) })) } : {}),
    tools: m.tools.map((t) => ({ ...t, summary: maskedLabel(t.summary) })),
  };
}

export function maskMessages(messages: TranscriptMessage[], maskText = true): TranscriptMessage[] {
  return messages.map((m) => maskMessage(m, maskText));
}

export async function readMaskedSession(ctx: Ctx, sessionId: string, opts: MaskedSessionOptions = {}): Promise<MaskedSession | null> {
  if (!isUuid(sessionId)) return null;
  const asked = Number.isFinite(opts.limit) ? Math.floor(opts.limit as number) : 2000;
  const limit = Math.min(5000, Math.max(1, asked));
  const d = await historyIndex(ctx).detail(sessionId, limit, { notices: opts.notices === true });
  if (!d) return null;
  return { id: sessionId, model: d.model, total: d.total, messages: maskMessages(d.messages, opts.maskText !== false) };
}
