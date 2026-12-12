import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { redact } from '../../services/stepDetail.js';
import { isTestFolder } from '../../lib/testRuns.js';
import { profile } from '../../profile/index.js';
import { callerRefusal } from '../../services/bridgeCaller.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import { handsOffOf } from '../../services/tempSpace.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { MAX_PROMPT, MAX_TITLE, type DeskEnd } from './store.js';

/**
 * Handoff Desk: the checks a request goes through, when a session drops it and again just before the owner's
 * Send (the way Temp space's job is checked again before it goes). All of them refuse; none of them changes anything.
 *
 *  - Hands off as a target: the profile's automatic folders (sessions machines run) and CodeWorks' own test project; and,
 *    at Send, a target session that services/tempSpace.ts handsOffOf names.
 *  - A target must be a project (a folder in a project root), not the source's own project, and a target session must be
 *    one CodeWorks started, running now on this server, started in that project.
 *  - Texts: control characters (and the marks that turn text right to left) are taken out, nothing is cut before it is
 *    masked; a title or prompt over its limit, before or after masking, is refused, never cut. Masking (redactThenCut) runs on every text before it
 *    is saved, shown or sent.
 */

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Control characters other than a new line and a tab, and the invisible marks that reorder or hide text. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

export const handsOffWords = 'The Handoff Desk never sends to that project: CodeWorks keeps its sessions hands off (sessions machines run, or its own test project).';

/** A text with its line ends made plain and control characters taken out; nothing cut. Not a string: ''. */
export function plainText(x: unknown): string {
  if (typeof x !== 'string') return '';
  return x.replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/** A title: one line, at most MAX_TITLE characters (refused over that, never cut), masked. */
export function cleanTitle(x: unknown): string {
  // A title far over the limit is refused before any other work on it.
  if (typeof x === 'string' && x.length > MAX_TITLE * 4) throw httpError(400, `The title is over ${MAX_TITLE} characters. Give a shorter one; nothing was saved.`);
  const t = plainText(x).replace(/\s+/g, ' ').trim();
  if (!t) throw httpError(400, 'Give a short title for the request; nothing was saved.');
  if (t.length > MAX_TITLE) throw httpError(400, `The title is over ${MAX_TITLE} characters. Give a shorter one; nothing was saved.`);
  return redact(t).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
}

/** A prompt: at most MAX_PROMPT characters (refused over that, never cut), masked whole lines first. */
export function cleanPrompt(x: unknown): { prompt: string; masked: boolean } {
  if (typeof x === 'string' && x.length > MAX_PROMPT * 2) throw httpError(400, `The prompt is over ${MAX_PROMPT.toLocaleString('en-US')} characters. Shorten it; nothing was saved.`);
  const t = plainText(x).trim();
  if (!t) throw httpError(400, 'Give the full prompt for the other project\'s session; nothing was saved.');
  if (t.length > MAX_PROMPT) throw httpError(400, `The prompt is over ${MAX_PROMPT.toLocaleString('en-US')} characters. Shorten it; nothing was saved.`);
  const r = redactThenCut(t, MAX_PROMPT, { mark: '[Cut after masking.]' });
  // Masking can make a text longer ("PASS=a" becomes "PASS=••••"): refused then too, never cut, so what is kept always
  // passes this check again at Send.
  if (r.cut) throw httpError(400, `The prompt is over ${MAX_PROMPT.toLocaleString('en-US')} characters once keys and passwords are masked. Shorten it; nothing was saved.`);
  if (!r.text.trim()) throw httpError(400, 'Nothing of the prompt was left once keys and passwords were masked; nothing was saved.');
  return { prompt: r.text, masked: r.text !== t };
}

/** A folder sessions machines run (the profile's automatic folders) or CodeWorks' own test project. */
export function handsOffFolder(dir: string): boolean {
  const inside = (d: string, top: string) => d === top || d.startsWith(`${top.replace(/\/+$/, '')}/`);
  return isTestFolder(dir) || profile().automaticFolders.some((f) => inside(dir, f));
}

/** The source end: the calling session's own project, checked. Refusals written for Claude. */
export function sourceOf(ctx: Ctx, v: SessionView | undefined): DeskEnd {
  const won = waitingOnYou(ctx);
  if (!v || callerRefusal(v)) throw httpError(403, "CodeWorks didn't start this session, or it isn't running on this server now, so nothing was added. Give the prompt in your reply instead.");
  // Not refused for its own project, whatever it is (CodeWorks never refuses a project's
  // own session).
  const p = won.projectOf(v);
  if (!p) throw httpError(409, 'The Handoff Desk takes requests from sessions in a CodeWorks project; this one is not in one, so nothing was added. Give the prompt in your reply instead.');
  return { project: p.name, projectPath: p.path };
}

/** The target project: an absolute folder, or a project's name as Home shows it (one match, any case), on its real path. */
export function targetOf(ctx: Ctx, x: unknown): DeskEnd {
  if (typeof x !== 'string' || !x.trim() || x.length > 4096 || x.includes('\0')) throw httpError(400, 'Give the target project: its folder (an absolute path) or its name as CodeWorks shows it. Nothing was added.');
  const given = x.trim();
  let dir = given;
  if (!path.isAbsolute(given)) {
    const all = listProjectDirs(scanRootsOf(ctx.settings.get()));
    const hits = all.filter((p) => p.name.toLowerCase() === given.toLowerCase());
    if (hits.length !== 1) throw httpError(404, hits.length ? `More than one project is called ${given}: give its folder (an absolute path) instead. Nothing was added.` : `No CodeWorks project is called ${given}: give its folder (an absolute path) or its name as CodeWorks shows it. Nothing was added.`);
    dir = hits[0].path;
  }
  let p: { name: string; path: string };
  try { p = waitingOnYou(ctx).resolveProject(dir); } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404) throw httpError(404, 'That project folder does not exist. Nothing was added.');
    throw httpError(400, "That folder isn't a CodeWorks project (a folder in one of the project roots). Nothing was added.");
  }
  if (handsOffFolder(p.path) || handsOffFolder(dir)) throw httpError(403, handsOffWords);
  return { project: p.name, projectPath: p.path };
}

/** Both ends together: the target isn't hands off, and the source may not hand work to its own project. */
export function checkEnds(from: DeskEnd, to: DeskEnd): void {
  if (handsOffFolder(to.projectPath)) throw httpError(403, handsOffWords);
  if (from.projectPath === to.projectPath) throw httpError(400, `That is this session's own project (${to.project}): do the work here, or add it to the project's Up next yourself. The Handoff Desk is for another project's work. Nothing was added.`);
}

/** Why a session can't take a request for this project now, or null when it can (the Send's last check). */
export function targetSessionProblem(ctx: Ctx, v: SessionView | undefined, to: DeskEnd): string | null {
  if (!v) return 'CodeWorks does not know that session.';
  if (boxOfView(v)) return "That session runs on another server: Up next works only for sessions on this one.";
  if (callerRefusal(v)) return "That session isn't one CodeWorks started, or it has ended.";
  if (v.test || handsOffOf(v, v.id, '', { nameOf: () => undefined })) return handsOffWords;
  if (waitingOnYou(ctx).projectOf(v)?.path !== to.projectPath) return `That session wasn't started in ${to.project}.`;
  return null;
}

/** The sessions that could take a request for this project now: the one the owner last typed in first, then the most recently busy. */
export function targetSessions(ctx: Ctx, to: DeskEnd, lastTyped?: string): SessionView[] {
  return ctx.sessions.list()
    .filter((v) => !v.hidden && targetSessionProblem(ctx, v, to) === null)
    .sort((a, b) => Number(b.id === lastTyped) - Number(a.id === lastTyped) || b.lastEventAt - a.lastEventAt);
}
