import type { Ctx } from '../../ctx.js';
import type { LaunchInput, LaunchPiece } from '../types.js';
import { resolveLevel } from './assignment.js';
import { LEARNING_DIR, learningProblems } from './check.js';
import { LEVEL_LABELS, type Level } from './levels.js';

/**
 * The Learning dial's part of a session's launch. The level comes from the project (or its assignment); the
 * New session row only changes the project's level through the person-only route before the start, so a session cannot
 * start another with a lower level. Just do it adds nothing at all (the launch stays as before).
 *
 * Settings, merged into the session's one --settings file (Claude Code reads it above the user's own settings):
 *  - Explain: outputStyle "Explanatory" and Pair: "Learning" (Claude Code's built-in styles); Coach: "Coach" (this feature's
 *    plugin style). Off adds no settings: a deny rule on the whole edit tools would also stop the session keeping its step checklist, so Off is held by the bridge part alone (rule.ts), which lets the .codeworks folder through.
 * Plus a neutral note in the system prompt, so the rule holds even if a style name does not resolve. Assumptions, not tested:
 * whether a plugin style is named with or without its plugin's prefix in outputStyle; what /output-style does mid-session while
 * a command-line value is set. A wrong name leaves Claude Code's default style, and the note and the refusals still hold.
 *
 * Coordinator sessions: the coder they hand work to is a background helper that a style does not reach; the refusals still
 * hold for it (the tool hook fires for helpers). The part never refuses a start.
 */
export const STYLE: Partial<Record<Level, string>> = { explain: 'Explanatory', pair: 'Learning', coach: 'Coach' };

export const NOTES: Record<Level, string> = {
  'just-do-it': '',
  explain: 'Learning level: Explain. This project belongs to a student who is learning. Give the reasons for what you do, in plain words, as you do it. Do the work.',
  pair: 'Learning level: Pair. This project belongs to a student who is learning. Do not fill in every part yourself: where a part is a good one for the student to write, leave a comment marked TODO(human) with one sentence saying what to write, and stop there so the student can do it. Explain what you did write.',
  coach: 'Learning level: Coach. This project belongs to a student who is learning. Ask short questions and give hints instead of writing the solution. Do not edit the files the student named (CodeWorks will refuse the edit) and do not paste a full answer into the chat. You may read files, run the program and explain errors.',
  off: 'Learning level: Off. In this project you may read files, look things up and plan, but you edit nothing (CodeWorks will refuse every edit, except to your step checklist in the .codeworks folder). Say what you would change and let the student decide.',
};

export function learningLaunch(input: LaunchInput, ctx: Ctx): LaunchPiece | null {
  if (input.kind !== 'project' || !input.project) return null;
  const r = resolveLevel(ctx, input.project);
  const carried = input.carried && typeof input.carried === 'object' ? (input.carried as { level?: unknown }).level : undefined;
  if (r.level === 'just-do-it') {
    // Back to Just do it after another level: carry it so the change shows once, and add nothing to the launch.
    if (typeof carried === 'string' && carried !== 'just-do-it') logLevel(ctx, input, r.level);
    return typeof carried === 'string' && carried !== 'just-do-it' ? { carry: { level: r.level } } : null;
  }
  const piece: LaunchPiece = { promptNote: NOTES[r.level], carry: { level: r.level, files: r.files, source: r.source } };
  const settings: Record<string, unknown> = {};
  const style = STYLE[r.level];
  if (style) settings.outputStyle = style;
  if (r.level === 'coach') {
    const problems = learningProblems();
    if (problems.length) {
      delete settings.outputStyle;
      (piece.carry as Record<string, unknown>).styleProblem = problems.slice(0, 3).join('; ').slice(0, 300);
    } else piece.pluginDirs = [LEARNING_DIR];
  }
  if (Object.keys(settings).length) piece.settings = settings;
  logLevel(ctx, input, r.level, r.source, carried);
  return piece;
}

/** The journal's line: a cw_learning_level event on the session's timeline (the Work journal turns it into a note). */
export function logLevel(ctx: Ctx, input: Pick<LaunchInput, 'sessionId' | 'cwd' | 'project'>, level: Level, source = 'project', was?: unknown): void {
  try {
    ctx.sessions.ingest({
      ts: Date.now(), session_id: input.sessionId, project: input.project ?? '', agent: 'main', kind: 'cw_learning_level',
      summary: `Learning level: ${LEVEL_LABELS[level]}`, payload: { cwd: input.cwd, level, source, ...(typeof was === 'string' ? { was } : {}) },
    });
  } catch { /* the launch goes on without its timeline line */ }
}
