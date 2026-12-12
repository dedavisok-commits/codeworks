/**
 * Exam mode's hold, in ONE place, read by both sides: the owner's Exam action (homeFeatures/clients/exam.ts)
 * refuses to start an exam while it holds, and this server's study start (study.ts) leaves sessions as they are.
 *
 * Why it held (fail closed): a study session starts Claude Code with --restricted, which ignores the user, project and
 * local settings files, where CodeWorks' hooks live. CodeWorks passes the hook block through --settings instead, and
 * until a person had watched a real interactive --restricted session under tmux, a study session could have been
 * invisible to CodeWorks (no Activity, no Needs you, no restore points).
 *
 * Lifted after the run on the real test server on 2026-11-11 (Claude Code 2.1.316, then 2.1.322), which checked:
 *  1. CodeWorks hears the session: its hooks (passed in --settings) reached CodeWorks (session start, prompt, tool use,
 *     stop, usage, notification), and the bridge mod loaded.
 *  2. What is reachable: only Read, Grep, Glob and the bridge's three read-only tools (editor_state, error_inbox_list,
 *     waiting_on_you_list; --strict-mcp-config does not drop them, as they come from the bridge's own plugin folder). The
 *     refused bridge tools are refused under their real names, and the claude.ai connectors are gone.
 *  3. The file tools stay inside the working folders (a read of /etc/hostname was refused; an @ mention attached nothing).
 * It also found two gaps, fixed before the lift (study.ts and Sessions.startHere): the person's own `!` shell commands
 * still ran (now refused by the study session's shell guard), and a resumed conversation kept the system prompt it was
 * first sent (now --system-prompt-snapshot off on study starts). Putting the hold back is this one line.
 */
export const STUDY_SESSION_HELD = false;

/** The reason, in plain words, wherever the hold shows (the Exam question, the 409, this server's exam line). */
export const STUDY_HELD_WHY = 'Exam mode is held for now: its read-only study session (one started with --restricted) is being checked again on a '
  + 'test server. Until then, no exam is started and sessions start as usual.';

let override: boolean | null = null;

/** Whether the study session is held now. */
export function studyHeld(): boolean { return override ?? STUDY_SESSION_HELD; }

/** Tests only: lift the hold (false), put it back (true), or go back to the constant (null). Returns what was set before. */
export function setStudyHoldForTests(v: boolean | null): boolean | null {
  if (!process.env.VITEST || process.env.NODE_ENV !== 'test') throw new Error('setStudyHoldForTests is for tests only');
  const was = override;
  override = v;
  return was;
}
