import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { owner, ownerPossessive } from '../../lib/owner';

/**
 * The prompt the Conversation toolbar's Handoff button sends. The file goes next to the session's step checklist, which every CodeWorks session is told about
 * in its system prompt, so it works the same for a project and for a folder that isn't one.
 */
export function handoffFile(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `handoff-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.md`;
}

/**
 * Which way a handoff goes ("Handoff: continue here, fresh"): `fresh` clears this very session once the
 * file is written and carries on in it (the context drops to almost nothing, same tab, windows and checklist), `new` is
 * the older way, a new session started from the file. Fresh is what one click on Handoff does.
 */
export type HandoffMode = 'fresh' | 'new';
export const DEFAULT_HANDOFF_MODE: HandoffMode = 'fresh';

export function handoffPrompt(now: Date, mode: HandoffMode = 'new'): string {
  const file = handoffFile(now);
  if (mode === 'fresh') return [
    `Handoff, please (${owner()} pressed Handoff in CodeWorks): this session's context is getting full. CodeWorks will clear it (/clear) as soon as your turn ends, and the work continues here in this same session, starting from the handoff file.`,
    '',
    '1. Stop at a safe point: finish the step you are on if it takes only a few minutes, otherwise pause it cleanly. Leave no half-edited files, and no builds or background helpers running that nobody will check.',
    `2. Write ${file} in the same folder as the step checklist file named in your system prompt, for a fresh start of this session that remembers nothing of this conversation. In plain words:`,
    `   - the goal, in ${ownerPossessive()} own words where you have them;`,
    '   - what is done: commits (with ids), what is deployed, what was tested and how;',
    '   - what is in progress or uncommitted, and exactly where it stands;',
    '   - the next steps, as a checklist with When / How / Who / ETA lines;',
    `   - decisions made and why, ${ownerPossessive()} rules and preferences that matter here, and anything that must not be touched;`,
    `   - open questions for ${owner()}, and known problems or risks;`,
    '   - how to check the work (commands, tests, pages to open).',
    '3. Bring the step checklist up to date. Don\'t commit only because of the handoff; list what is uncommitted instead.',
    `4. End your reply with the handoff file's full path, and stop there: start nothing new, and don't type /clear yourself. CodeWorks clears this session after your reply and sends it the file as the first message, so you needn't write a first prompt for it.`,
  ].join('\n');
  return [
    `Handoff, please (${owner()} pressed Handoff in CodeWorks): this session's context is getting full, so the work continues in a new session.`,
    '',
    '1. Stop at a safe point: finish the step you are on if it takes only a few minutes, otherwise pause it cleanly. Leave no half-edited files, and no builds or background helpers running that nobody will check.',
    `2. Write ${file} in the same folder as the step checklist file named in your system prompt, for a new session that knows nothing about this one. In plain words:`,
    `   - the goal, in ${ownerPossessive()} own words where you have them;`,
    '   - what is done: commits (with ids), what is deployed, what was tested and how;',
    '   - what is in progress or uncommitted, and exactly where it stands;',
    '   - the next steps, as a checklist with When / How / Who / ETA lines;',
    `   - decisions made and why, ${ownerPossessive()} rules and preferences that matter here, and anything that must not be touched;`,
    `   - open questions for ${owner()}, and known problems or risks;`,
    '   - how to check the work (commands, tests, pages to open).',
    '3. Bring the step checklist up to date. Don\'t commit only because of the handoff; list what is uncommitted instead.',
    `4. End your reply with the handoff file's full path and, in its own code block, the exact first prompt for the new session, starting with "Read <that path> first."`,
  ].join('\n');
}

/* ---------------- Handoff in one flow ---------------- */

/** The first message of a session started from a handoff. */
export const fromHandoffPrompt = (file: string) =>
  `Read ${/\s/.test(file) ? `"${file}"` : file} first: it is the handoff from the session before this one. Carry on from where it stops, starting with its next steps.`;

/** A path's last part (the handoff file's name). */
export const fileName = (p: string) => p.split('/').pop() || p;

/** How long "Continued fresh in this session" stays in the Conversation window. */
export const FRESH_NOTE_MS = 3600_000;

/** How long CodeWorks watches for a handoff it asked for (server's routes/handoffs.ts HANDOFF_WATCH_MS). */
export const HANDOFF_WATCH_MS = 24 * 3600_000;

/**
 * Where a session's handoff stands: asked (CodeWorks is watching for the file, for a day), written (the file is there;
 * the new session can start, for a day after it was written), continued (a session was started from it), or none. A
 * written handoff nobody started from is stale after that day (the owner kept going, or compacted instead): the Conversation
 * window drops its line and the context alert offers a fresh Handoff alone again.
 */
export type HandoffStage = 'asked' | 'written' | 'continued' | null;
export function handoffStage(v: Pick<SessionView, 'handoff'> | undefined, now = Date.now()): HandoffStage {
  const h = v?.handoff;
  if (!h) return null;
  // Continue here, fresh went through: this session was cleared and carries on. Its line stays for an hour, then goes (the
  // session itself carries on, so there is no "End this one" to wait for).
  if (h.fresh?.state === 'done') return now - h.fresh.at <= FRESH_NOTE_MS ? 'continued' : null;
  if (h.next) return 'continued';
  if (h.writtenAt) return now - h.writtenAt <= HANDOFF_WATCH_MS ? 'written' : null;
  return now - h.askedAt <= HANDOFF_WATCH_MS ? 'asked' : null;
}

/**
 * A session being cleared by "Continue here, fresh" right now, or cleared within the last hour (FRESH_NOTE_MS): the context
 * alert leaves it out, since its numbers are the old conversation's. After that hour the continued conversation is an
 * ordinary session again and its context alert works (its handoff stays `done` for good, so the hour has to be counted).
 */
export function freshJustNow(v: Pick<SessionView, 'handoff'> | undefined, now = Date.now()): boolean {
  const f = v?.handoff?.fresh;
  if (!f) return false;
  if (f.state === 'clearing') return true;
  return f.state === 'done' && now - f.at <= FRESH_NOTE_MS;
}

/**
 * Tell CodeWorks which file the Handoff request is about to name, so it watches for it. Done BEFORE the request is typed
 * into the session: if CodeWorks refuses (no step checklist to put the file beside, a session it can't clear), nothing was
 * typed, and the error (the server's words) reaches the owner instead of a request Claude would act on with nobody watching.
 */
export async function noteHandoff(sessionId: string, file: string, mode: HandoffMode = 'new'): Promise<number | undefined> {
  const r = await api<{ handoff?: { askedAt?: number } }>(`/api/sessions/${encodeURIComponent(sessionId)}/handoff`, { body: { file, mode } });
  return typeof r?.handoff?.askedAt === 'number' ? r.handoff.askedAt : undefined;
}

/**
 * The Handoff request noted at `askedAt` never reached the session (its send failed): CodeWorks forgets it, so the
 * Conversation window doesn't say "waiting for Claude to write…" for a day and Up next doesn't hold the session's jobs.
 * Only that very request goes (the server checks the time). Never throws: the send's own error is what the owner sees.
 */
export async function forgetHandoff(sessionId: string, askedAt: number | undefined): Promise<void> {
  if (askedAt === undefined) return;
  try { await api(`/api/sessions/${encodeURIComponent(sessionId)}/handoff?askedAt=${askedAt}`, { method: 'DELETE' }); } catch { /* it lapses by itself after a day */ }
}

/**
 * Handoff from the title bar's context alert: send the same request the Conversation window's Handoff button sends (by
 * default the "continue here, fresh" one), after noting its file and way (a refusal there sends nothing and throws). '' when it
 * went in; otherwise what to tell the owner.
 */
export async function sendHandoff(v: SessionView, now = new Date(), mode: HandoffMode = DEFAULT_HANDOFF_MODE): Promise<string> {
  if (!v.tmux) return 'Handoff works only for sessions running in CodeWorks.';
  const askedAt = await noteHandoff(v.id, handoffFile(now), mode); // first: a refusal throws, and then nothing has been typed
  let r: { sent?: boolean; warning?: string } | undefined;
  // A send that failed (busy, the pane gone) typed nothing: the handoff just noted is forgotten again. One that is in the
  // input line but didn't go (sent: false) stays noted: Enter in the Terminal window still sends it.
  try { r = await api<{ sent?: boolean; warning?: string }>(`/api/sessions/${encodeURIComponent(v.tmux)}/input`, { body: { text: handoffPrompt(now, mode), submit: true, auto: true } }); }
  catch (e) { await forgetHandoff(v.id, askedAt); throw e; }
  return r?.sent === false ? r.warning ?? "The Handoff request is in Claude's input line but didn't send: press Enter in the Terminal window." : '';
}

/** What Shell's 'cw-new-session' event carries for a session started from a handoff (Home › New session, filled in). */
export interface FromHandoff { folder: string; prompt: string; handoff: string; from?: string }

/** The details New session opens with for a handoff, from the session that wrote it when CodeWorks knows it. */
export const fromHandoff = (file: string, folder: string, from?: string): FromHandoff => ({ folder, prompt: fromHandoffPrompt(file), handoff: file, ...(from ? { from } : {}) });

/** "Start the new session": Home, with New session filled in from this session's handoff. */
export function startFromHandoff(v: SessionView) {
  if (!v.handoff) return;
  window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { home: true, ...fromHandoff(v.handoff.file, v.cwd, v.id) } }));
}

/**
 * What `POST /api/sessions/:id/handoff/continued` answers: the Ask AI questions moved and left, and `jobs`, the same
 * for Up next with why the ones that stayed did (server's routes/handoffs.ts CarriedJobs); `elsewhere` when the new
 * session runs on another box, so nothing moved.
 */
export interface CarriedOn {
  moved?: number; left?: number; elsewhere?: boolean;
  jobs?: { moved?: number; left?: number; full?: number; unsaved?: number; began?: number; error?: string };
}

/**
 * The note New session shows once the new session started from a handoff, when some of the old session's open Ask Claude
 * questions or Up next jobs stayed behind; null when all moved. Questions stay only when the new list is full (20 can
 * wait); jobs stay when the new list is full (50 can wait), when CodeWorks couldn't save the move, or when one began to
 * go in the old session at that moment, and the note names each cause the server gave. A server that gives no cause
 * gets no cause named.
 */
export function carriedOnNote(m: CarriedOn | null | undefined): string | null {
  if (m?.elsewhere === true) {
    return "The new session started. It runs on another box, so the old session's open Ask AI questions and Up next jobs stayed with the old session.";
  }
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  const q = count(m?.left), jobs = m?.jobs;
  const error = typeof jobs?.error === 'string' && jobs.error.trim() ? jobs.error.trim() : '';
  const j = count(jobs?.left);
  if (!q && !j && !error) return null;
  const parts = ['The new session started.'];
  if (q) parts.push(`${q} of the old session's Ask AI questions didn't fit in the new list (20 can wait at once) and stayed with the old session.`);
  const look = (n: number) => `Look at ${n === 1 ? 'it' : 'them'} in the old session's Up next window.`;
  if (error) {
    parts.push(error, j ? look(j) : "Look in the old session's Up next window.");
  } else if (j) {
    const full = Math.min(count(jobs?.full), j);
    const unsaved = Math.min(count(jobs?.unsaved), j - full);
    const began = Math.min(count(jobs?.began), j - full - unsaved);
    const other = j - full - unsaved - began;
    const jobsOf = (n: number) => `${n} of the old session's Up next jobs`;
    if (full) parts.push(`${jobsOf(full)} didn't fit in the new session's Up next list (50 can wait at once) and stayed with the old session.`);
    if (unsaved) parts.push(`${jobsOf(unsaved)} couldn't be moved (CodeWorks couldn't save the Up next lists) and stayed with the old session.`);
    if (began) parts.push(`${jobsOf(began)} began to go in the old session as the others moved, so ${began === 1 ? 'it stays' : 'they stay'} there.`);
    if (other) parts.push(`${jobsOf(other)} didn't move to the new session and stayed with the old session.`);
    parts.push(look(j));
  }
  return parts.join(' ');
}
