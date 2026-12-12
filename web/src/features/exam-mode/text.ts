import type { ExamNow } from './useExam';

/** The top bar's words and the line under them; the New session row uses the second. */
export function examLines(e: ExamNow): { short: string; full: string } {
  return {
    short: `Exam until ${e.untilText}`,
    full: e.held
      ? `${e.heldWhy || 'Exam mode is held for now.'} The exam ends by itself at ${e.untilText}.`
      : `New and restarted sessions start as read-only study sessions until ${e.untilText}: Claude's built-in tools for commands, edits and the web are off, and so are your own ! shell commands and the prompt editor (Ctrl+G, /memory); it can read, search and list this project's files. Sessions already open keep what they had until they are restarted. Sessions on another box can't start until it ends: the study session is made on this server only. It ends by itself at ${e.untilText}.`,
  };
}
