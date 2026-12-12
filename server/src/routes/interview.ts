import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { transcriptFor } from '../services/transcripts.js';
import { boxOfView, notOnBoxes } from '../services/remote/sessionBox.js';
import { isAccountId } from '../services/accounts.js';
import { callingPaneOf } from '../services/callerProcess.js';
import { personRefusal } from '../lib/personCheck.js';
import { featureOn } from '../features/loader.js';
import { DEFAULT_SIZE, parseSize } from '../features/right-sized-specs/sizes.js';
import { DECIDE_FOR_ME, InterviewReader, MAX_IDEA, planningPrompt, progressOf, readSpec, specFinished, type InterviewQuestion } from '../services/interview.js';

/** Interview mode (services/interview.ts): start an interview session, and read back its questions, answers and spec. */

/** A transcript longer than this is read from its last part only (the questions are near the start, but so be it). */
const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
const MAX_CACHED = 50;

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * One transcript, read as it grows: the Interview window polls every few seconds, so only what was appended since the
 * last poll is read and parsed.
 */
class Tail {
  reader = new InterviewReader();
  private offset = -1;
  private ino = 0;
  constructor(readonly file: string) {}
  async update(): Promise<void> {
    const st = await fs.promises.stat(this.file);
    if (st.ino !== this.ino || st.size < this.offset) { this.reader = new InterviewReader(); this.offset = -1; this.ino = st.ino; }
    if (this.offset < 0) {
      this.offset = Math.max(0, st.size - MAX_TRANSCRIPT_BYTES);
      if (this.offset > 0) this.reader.feed('\u0000'); // starting mid-line: the cut first line is dropped as unparseable
    }
    if (st.size === this.offset) return;
    const fh = await fs.promises.open(this.file, 'r');
    try {
      const buf = Buffer.alloc(st.size - this.offset);
      const { bytesRead } = await fh.read(buf, 0, buf.length, this.offset);
      // Only whole lines: an unfinished last line (and a split UTF-8 character) waits for the next poll.
      const end = buf.lastIndexOf(0x0a, bytesRead - 1) + 1;
      if (end > 0) { this.reader.feed(buf.subarray(0, end).toString('utf8')); this.offset += end; }
    } finally { await fh.close(); }
  }
}

export default async function interviewRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Per session: its transcripts (earlier ones first, after /clear) as they were last read. */
  const cache = new Map<string, Tail[]>();
  async function readAll(ids: string[], key: string): Promise<InterviewReader[]> {
    let tails = cache.get(key) ?? [];
    const out: InterviewReader[] = [];
    const next: Tail[] = [];
    for (const id of ids) {
      let t = tails.find((x) => path.basename(x.file, '.jsonl') === id);
      if (!t) { const f = transcriptFor(ctx, id); if (!f) continue; t = new Tail(f); }
      try { await t.update(); } catch { continue; } // not written yet, or gone
      next.push(t); out.push(t.reader);
    }
    tails = next;
    cache.delete(key); cache.set(key, tails);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return out;
  }

  /** "Interview me": a new session in the project whose only job is the interview (accept-edits mode: it writes the spec). */
  app.post('/api/interviews', async (req) => {
    const b = (req.body ?? {}) as { project?: unknown; idea?: unknown; model?: unknown; effort?: unknown; remoteControl?: unknown; snapshot?: unknown; account?: unknown; coordinator?: unknown; parts?: unknown };
    if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) throw bad(400, 'project must be an absolute folder path');
    const idea = typeof b.idea === 'string' ? b.idea.trim() : '';
    if (!idea) throw bad(400, 'Describe your idea first');
    if (idea.length > MAX_IDEA) throw bad(400, `Keep the idea under ${MAX_IDEA} characters; the details come out in the interview`);
    // An interview writes docs/specs and later PLAN.md in its folder: projects only, never a folder session.
    if (ctx.sessions.folderOf(b.project).kind !== 'project') throw bad(400, 'Interviews start in a project folder.');
    // The Claude account on this server ('1' Main, '2' claude2); an interview never runs on a box, so it always applies.
    if (b.account !== undefined && b.account !== null && !isAccountId(b.account)) throw bad(400, 'account must be 1 or 2');
    const account = isAccountId(b.account) ? b.account : undefined;
    // Right-sized specs: the dialog's row sends parts['right-sized-specs'] = { size }. Only while the feature is on;
    // off, or no size, is the standard interview. A size that is not one of the three is refused before anything starts.
    let size = DEFAULT_SIZE;
    if (featureOn('right-sized-specs')) {
      const mine = b.parts && typeof b.parts === 'object' ? (b.parts as Record<string, unknown>)['right-sized-specs'] : undefined;
      try { size = parseSize(mine && typeof mine === 'object' ? (mine as { size?: unknown }).size : undefined); } catch (e) { throw bad(400, (e as Error).message); }
    }
    const flat = idea.replace(/\s+/g, ' ');
    const starter = await callingPaneOf(ctx.sessions, req); // a Claude session opening it makes it a helper (services/helperEnd.ts)
    try {
      return await ctx.sessions.start({
        ...(starter ? { starter } : {}), project: b.project, model: typeof b.model === 'string' ? b.model : undefined, permissionMode: 'acceptEdits',
        effort: typeof b.effort === 'string' ? b.effort : undefined, remoteControl: b.remoteControl === true,
        snapshot: b.snapshot !== false, // The owner's "Take a snapshot at start" box, ticked unless he unticks it
        name: `Interview: ${flat.slice(0, 40).trim()}${flat.length > 40 ? '…' : ''}`, interview: { idea, ...(size !== DEFAULT_SIZE ? { size } : {}) }, ...(account ? { account } : {}),
        // A coordinator interview (services/coordinator.ts): the coordinator asks the questions; the main coder builds later.
        ...(b.coordinator === true ? { coordinator: true } : {}),
      });
    } catch (e) { throw bad(400, (e as Error).message); }
  });

  const interviewSession = (id: string) => {
    const v = ctx.sessions.get(id);
    const r = v ? ctx.sessions.interviewOf(v.id) ?? (v.interview && { ...v.interview, at: 0 }) : undefined;
    if (!v || !r) throw bad(404, 'That session is not an interview');
    // Its spec is a file on the box: the same path here would be another project's file (or nothing).
    const box = boxOfView(v);
    if (box) throw notOnBoxes(box);
    return { v, r };
  };

  /** The interview so far: every question with its answer (changes applied), the progress Claude gave, and the spec. */
  app.get('/api/interviews/:id', async (req) => {
    const { v, r } = interviewSession((req.params as { id: string }).id);
    const ids = [...(r.prev ?? []), v.id];
    const readers = await readAll(ids, v.id);
    const questions: InterviewQuestion[] = readers.flatMap((x) => x.questions).map((q) => {
      const changed = r.changes?.[q.id];
      return changed !== undefined && changed !== q.answer ? { ...q, answer: changed, original: q.answer, declined: undefined } : { ...q };
    });
    const spec = readSpec(v.cwd, r.spec);
    let progress: { n: number; total: number } | null = null;
    for (let i = questions.length - 1; i >= 0 && !progress; i--) progress = progressOf(questions[i].header);
    const specPath = path.relative(v.cwd, r.spec);
    return {
      idea: r.idea, size: r.size ?? DEFAULT_SIZE, ...(r.mode ? { mode: r.mode } : {}), specPath,
      // Explain it back is a quiz: "you decide" makes no sense there, so the card has no such button ("Don't answer" skips).
      decideLabel: r.mode === 'explain' ? null : DECIDE_FOR_ME, planPrompt: planningPrompt(specPath), planned: readers.some((x) => x.planned),
      spec: spec?.text ?? null, specAt: spec?.at ?? null, finished: specFinished(spec?.text), questions, progress,
    };
  });

  /**
   * Change: remember the owner's new answer to an earlier question (the window sends Claude the message itself). The answer is the
   * owner's own, so it needs proof that it came from their browser (lib/personCheck.ts personRefusal: the login and its CSRF
   * token, Apache's device stamp on a connection Apache owns, or the Access pass on a clean server, and not a Claude session's
   * programs); "can't tell" is a 403 and nothing is kept. Honest limit (as for the Done gate): a session that can use sudo, or
   * run code as www-data, can get past it.
   */
  app.post('/api/interviews/:id/change', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can change an answer, in the Interview window, from your browser. ${no}` });
    const { v, r } = interviewSession((req.params as { id: string }).id);
    if (r.mode === 'explain') throw bad(400, 'An answer to a practice question is not changed afterwards.');
    const b = (req.body ?? {}) as { questionId?: unknown; answer?: unknown };
    if (typeof b.questionId !== 'string' || !/^[\w-]{1,128}:\d{1,2}$/.test(b.questionId)) throw bad(400, 'questionId is required');
    if (typeof b.answer !== 'string' || !b.answer.trim()) throw bad(400, 'answer is required');
    ctx.sessions.setInterviewChange(v.id, b.questionId, b.answer.trim());
    return { ok: true };
  });
}
