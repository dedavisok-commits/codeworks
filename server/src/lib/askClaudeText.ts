import { owner, ownerPossessive } from './owner.js';
/**
 * Ask Claude: the question list's data model and every text Claude sees about it. The
 * server owns the model (services/askClaude.ts keeps the list beside the session's step checklist); the web copies
 * the types. The texts are exact: the bridge mod passes them on unchanged.
 */

export type AskClaudeStatus = 'open' | 'helper' | 'answered' | 'accepted';
/** What the owner wants this round: a first answer, a fuller one (Dig deeper), or one to his new wording (Edit & resubmit). */
export type AskClaudeWant = 'ask' | 'deeper' | 'reworded';
export interface AskClaudeAnswer {
  text: string;
  at: number;
  round: number;
  /** The wording this answer was given to. */
  question: string;
  /** Recorded while a helper (a background sub-agent) was looking into it. */
  helper: boolean;
}
export interface AskClaudeQuestion {
  id: string;
  text: string;
  askedAt: number;
  status: AskClaudeStatus;
  round: number;
  want: AskClaudeWant;
  roundAt: number;
  previousText?: string;
  /** First handed to Claude this round. */
  handedAt?: number;
  /** Last put in front of Claude (any hand-over, reminder or summary). */
  remindedAt?: number;
  /** The one idle wake-up retry of this round. */
  idleRetryAt?: number;
  helperAt?: number;
  /** Oldest first. */
  answers: AskClaudeAnswer[];
  acceptedAt?: number;
  /** When the owner last had its answer in front of them in the Ask AI window (Home's Needs you lists answers newer than this). */
  seenAt?: number;
}
export interface AskClaudeFile { v: 1; next: number; questions: AskClaudeQuestion[] }
/**
 * GET /api/sessions/:id/ask-claude. list null: not a CodeWorks-started session (reason 'not-codeworks'), or a session on
 * another box (reason 'other-box': not available there yet).
 */
export interface AskClaudeList { list: AskClaudeQuestion[] | null; connected: boolean; reason?: string }

export const ANSWER_TOOL = 'mcp__codeworks-bridge__ask_claude_answer';
/** CodeWorks' own connectors (MCP servers) in every session it starts: never offered for removal, whatever their call counts. */
export const CODEWORKS_SERVERS: readonly string[] = ['codeworks-bridge'];
export const HELPER_TOOL = 'mcp__codeworks-bridge__ask_claude_helper';
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const short = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ARGS = '{"id": "<id>", "answer": "<your answer>"}';
export function questionBlock(q: AskClaudeQuestion): string {
  const head = `${q.id} (asked ${clock(q.askedAt)}): "${q.text}"`;
  if (q.want === 'deeper') return `${head}\n  ${owner()} read your answer and pressed Dig deeper: they think it didn't explain enough. Your last answer: "${short(q.answers.at(-1)?.text ?? '', 600)}". Give a fuller explanation: the why, an example, and where it lives in the code or on the system.`;
  if (q.want === 'reworded') return `${head}\n  ${owner()} reworded it because your answer missed what they meant (before: "${short(q.previousText ?? '', 300)}"). Answer the new wording.`;
  return head;
}
export const handText = (qs: AskClaudeQuestion[]) =>
  `CodeWorks › Ask AI: ${owner()} asked you ${qs.length === 1 ? 'a question' : `${qs.length} questions`} in their Ask AI window. These are questions, not new jobs.\n\n${qs.map(questionBlock).join('\n')}\n\n` +
  `If you can answer from what you know or with a quick look, answer now with ${ANSWER_TOOL} (${ARGS}), then carry on with your current work. If it needs real digging, start a background helper for it (the Agent tool with run_in_background: true), call ${HELPER_TOOL} ({"id": "<id>"}), carry on, and record the helper's answer with ${ANSWER_TOOL} when it reports back. Don't drop or restart your current task for it.`;
export const remindText = (qs: AskClaudeQuestion[]) =>
  `CodeWorks › Ask AI: still waiting for your answer to ${qs.map((q) => `${q.id} "${short(q.text, 200)}" (asked ${clock(q.askedAt)})`).join('; ')}. Answer with ${ANSWER_TOOL}, or hand it to a background helper and call ${HELPER_TOOL}.`;
export const summaryLine = (qs: AskClaudeQuestion[]) =>
  `CodeWorks › Ask AI: ${qs.length === 1 ? `1 of ${ownerPossessive()} questions is` : `${qs.length} of ${ownerPossessive()} questions are`} waiting: ${qs.map((q) => `${q.id} "${short(q.text, 120)}" (${q.status === 'helper' ? 'a helper is on it' : 'open'})`).join('; ')}. Record answers with ${ANSWER_TOOL}.`;
export const idlePrompt = (qs: AskClaudeQuestion[], reminder: boolean) =>
  `[Ask AI] ${reminder ? `Reminder: ${owner()} is still waiting for an answer` : `${owner()} asked ${qs.length === 1 ? 'a question' : `${qs.length} questions`}`} in their Ask AI window:\n\n${qs.map(questionBlock).join('\n')}\n\n` +
  `Answer ${qs.length === 1 ? 'it' : 'each one'} and record the answer with ${ANSWER_TOOL} (${ARGS}). If one needs real digging, start a background helper for it, call ${HELPER_TOOL}, and record its answer when it reports back. Only answer; don't start or continue other work in this turn.`;
export function stopText(open: AskClaudeQuestion[], orphans: AskClaudeQuestion[]): string {
  const parts = [`CodeWorks › Ask AI: before you finish, deal with ${ownerPossessive()} question${open.length + orphans.length === 1 ? '' : 's'} from their Ask AI window.`];
  if (open.length) parts.push(`Open:\n${open.map(questionBlock).join('\n')}`);
  if (orphans.length) parts.push(`Marked as being looked into by a helper, but no helper is running now: ${orphans.map((q) => `${q.id} "${short(q.text, 200)}"`).join('; ')}. If the helper reported back, record its answer; if not, answer it yourself.`);
  parts.push(`Record each answer with ${ANSWER_TOOL} (${ARGS}). If an open one truly needs more digging, start a background helper for it and call ${HELPER_TOOL}; then you may finish.`);
  return parts.join('\n\n');
}
export const answerResult = (q: AskClaudeQuestion) => `Recorded: ${owner()} sees your answer under ${q.id} in their Ask AI window. Carry on with what you were doing (if this turn was only for their question, you're done).`;
export const helperResult = (q: AskClaudeQuestion) => `Noted: ${ownerPossessive()} window shows ${q.id} as being looked into by a helper. Carry on with your work; when the helper reports back, record its answer with ${ANSWER_TOOL} (id "${q.id}").`;
