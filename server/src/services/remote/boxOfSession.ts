import type { SessionView } from '../../lib/state.js';
import { boxOfTranscript, findTranscript, transcriptDirsOf, type TranscriptCtx } from '../transcripts.js';
import { BOX_ID } from './boxes.js';
import { boxOfView } from './sessionBox.js';

/**
 * The box a conversation belongs to, or undefined for one of this server's own. Its view says
 * so while CodeWorks still shows it (SessionView.host); once the view is gone (a past session in History), a copy of its
 * log under STATE_DIR/remote/<box>/ (remote/logs.ts) says it ran on that box. Only the copies are searched, never
 * this server's own folder, so a conversation is taken for a box's whenever any box's copy holds it.
 *
 * What it is for: nothing taken from such a conversation (a path in its log, its folder, a resume) is ever used on
 * this server's disk or started on this server.
 */
export function boxOfSession(ctx: TranscriptCtx & { sessions?: { get(id: string): SessionView | undefined } }, id: string): string | undefined {
  const fromView = boxOfView(ctx.sessions?.get(id));
  if (fromView) return fromView;
  const copies = transcriptDirsOf(ctx).slice(1); // [0] is this server's own folder
  if (!copies.length) return undefined;
  const f = findTranscript(copies, id);
  return f ? boxOfTranscript(ctx, f) : undefined;
}

/** A box project as the windows name it, '<box id>:<project>' (Sessions.startOnBox), never a path. */
const BOX_PROJECT = /^([a-z][a-z0-9-]{0,15}):[^/]/;

/**
 * The box a request is about, from the session it names (its id or tmux name: the session's box, or a box's log copy of
 * that id) or a box project string '<box>:<name>'; undefined for this server. For routes that would otherwise answer from
 * this server's own folders (/api/commands, /api/subagents).
 */
export function boxOfRequest(ctx: TranscriptCtx & { sessions?: { get(id: string): SessionView | undefined } }, q: { session?: unknown; project?: unknown }): string | undefined {
  if (typeof q.session === 'string' && q.session && q.session.length <= 80) {
    const box = boxOfView(ctx.sessions?.get(q.session)) ?? boxOfSession(ctx, q.session);
    if (box) return box;
  }
  if (typeof q.project === 'string') {
    const m = BOX_PROJECT.exec(q.project);
    if (m && BOX_ID.test(m[1]) && m[1] !== 'local') return m[1];
  }
  return undefined;
}
