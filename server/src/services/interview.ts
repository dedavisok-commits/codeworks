import fs from 'node:fs';
import path from 'node:path';
import { owner } from '../lib/owner.js';
import { profile } from '../profile/index.js';
import { DEFAULT_SIZE, SIZE_ROWS, type SpecSize } from '../features/right-sized-specs/sizes.js';

/**
 * Interview mode (feature #4): "Interview me" starts a session whose only job is to ask the owner about
 * a rough idea, one question at a time as clickable cards (his choice: options with a "type something else" box, plus
 * "Not sure, you decide"), while it keeps a spec at docs/specs/<idea>.md up to date. When it's finished, "Send to
 * planning" has the same session turn the spec into PLAN.md (his choice). CodeWorks reads the questions and answers
 * back from the transcript and the spec from the file; nothing here types into the session.
 */

/** What the "Not sure, you decide" button answers with. */
export const DECIDE_FOR_ME = 'Not sure, you decide';
/** The spec's own line while Claude is still asking, and once it's done (the Interview window reads it). */
export const STATUS_DRAFT = 'Status: draft';
export const STATUS_FINISHED = 'Status: finished';
export const MAX_IDEA = 4000;
const MAX_SPEC_BYTES = 512 * 1024;

/** docs/specs/<first words of the idea>.md, numbered when that name is taken (several interviews never overwrite each other). */
export function specPathFor(cwd: string, idea: string, exists: (p: string) => boolean = fs.existsSync): string {
  const words = idea.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s-]+/g, ' ').split(/[\s-]+/).filter(Boolean);
  let slug = '';
  for (const w of words.slice(0, 6)) { if ((slug + '-' + w).length > 48) break; slug = slug ? `${slug}-${w}` : w; }
  slug ||= 'interview';
  const dir = path.join(cwd, 'docs', 'specs');
  for (let n = 1; n < 100; n++) {
    const p = path.join(dir, `${slug}${n > 1 ? `-${n}` : ''}.md`);
    if (!exists(p)) return p;
  }
  return path.join(dir, `${slug}-${Date.now().toString(36)}.md`);
}

/**
 * Appended to the interview session's system prompt (after the checklist note, which names the checklist file). `size`
 * (features/right-sized-specs/sizes.ts) picks the rows that depend on depth; standard is the interview as it
 * has always been.
 */
export function interviewNote(specRel: string, size: SpecSize = DEFAULT_SIZE): string {
  const rows = SIZE_ROWS[size] ?? SIZE_ROWS[DEFAULT_SIZE];
  return [
    `INTERVIEW MODE. ${owner()} started this session with the "Interview me" button in CodeWorks. Their first message is a rough idea.`,
    'Your job in this session is to interview them about it, one question at a time, and write a spec. Do not build anything,',
    `and do not change any file except the spec (\`${specRel}\`) and your step checklist. Don't consult other AI models or services during the interview.`,
    `One exception: when ${owner()} states a rule or preference that goes beyond this idea ("never X", "I don't want Y anywhere"), write it`,
    'down the way ~/.claude/CLAUDE.md says (its standing-rules list or the project CLAUDE.md, and memory) as well as in the spec.',
    '',
    'How to ask:',
    '- First look around the project (read only) so your questions fit what already exists. Never ask what the code already answers.',
    `- Look and write with the Read, Glob, Grep and Write tools only, not Bash: they need no permission here, so ${owner()} is not`,
    ...profile().interviewBashLines,
    '- Ask every question with the AskUserQuestion tool: exactly one question per call, with 2 to 4 short options. Put the option you',
    '  recommend first and end its label with " (Recommended)". CodeWorks shows a box for their own answer and a "Not sure, you decide" button.',
    '- Set the question\'s header to "<n> of ~<total>": the question\'s number and your current estimate of the total, e.g. "3 of ~12".',
    '  CodeWorks draws the progress bar from it. Change the estimate whenever you learn more.',
    `- If they answer "${DECIDE_FOR_ME}", choose yourself and list the choice in the spec under "Decided by Claude", with the reason.`,
    '- If they say they are changing an earlier answer, update the spec and carry on from where you were (ask again what was left open).',
    ...rows.topics,
    '',
    rows.progress,
    '',
    `The spec: create \`${specRel}\` before your first question and update it after every answer (create the folder if needed). ${owner()}`,
    'watches it live next to the questions. Markdown: a title, then the line "' + STATUS_DRAFT + '", then a one-paragraph summary, then the',
    ...rows.sections,
    '',
    `When every topic is covered: finish the spec, change its status line to "${STATUS_FINISHED}", tick the last step, and tell ${owner()} in`,
    'one or two sentences that it is ready. Then wait: CodeWorks gives them a "Send to planning" button. Do not plan or build until they ask.',
  ].join('\n');
}

/** The first message of an interview session: the owner's idea, as he typed or dictated it. */
export const interviewPrompt = (idea: string) => `Interview me about this idea, then write the spec:\n\n${idea}`;

/** The start of planningPrompt(): a user message beginning with it means "Send to planning" was sent. */
export const PLAN_PREFIX = 'Plan the build from the spec in ';

/** What "Send to planning" sends to the interview session once the spec is finished. */
export const planningPrompt = (specRel: string) =>
  `${PLAN_PREFIX}${specRel}. Write PLAN.md in the project root as a Markdown checklist (- [ ] step), grouped by phase, ` +
  'in the order to build it. If PLAN.md already exists, add a new section for this spec and leave the rest as it is. ' +
  "This is the one other file you may change. Don't start building.";

export interface InterviewQuestion {
  id: string;
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  /** The owner's answer as Claude Code recorded it; null while open, or when he declined (`declined`). */
  answer: string | null;
  declined?: boolean;
  /** The owner changed the answer later (Change in the Interview window): `answer` is the new one, this the first. */
  original?: string | null;
}

/** "3 of ~12" (the header the interview note asks for) → 3 and 12. */
export function progressOf(header: string | undefined): { n: number; total: number } | null {
  const m = /(\d+)\s*(?:of|\/)\s*~?\s*(\d+)/i.exec(header ?? '');
  if (!m) return null;
  const n = Number(m[1]), total = Number(m[2]);
  return n >= 1 && total >= 1 && n <= 200 && total <= 200 ? { n, total: Math.max(n, total) } : null;
}

/**
 * Every AskUserQuestion of the session's main thread with its answer, in order, read from the transcript (JSONL) as it
 * grows: feed() takes new text and keeps an unfinished last line for the next call, so a poll only parses what was
 * appended. Claude Code records the answers on the result line (`toolUseResult.answers`, keyed by question text); Esc
 * in the picker gives an error result ("declined"). One call with several questions gives one entry per question.
 */
export class InterviewReader {
  questions: InterviewQuestion[] = [];
  /** "Send to planning" was sent in this transcript. */
  planned = false;
  private byTool = new Map<string, InterviewQuestion[]>();
  private open = new Set<string>(); // tool ids still waiting for their result
  private rest = '';

  feed(text: string): this {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) this.line(line);
    return this;
  }
  /** The end of the file: a last line without its newline counts too. */
  end(): this { const r = this.rest; this.rest = ''; if (r) this.line(r); return this; }

  private line(line: string) {
    // Cheap checks first: most lines are neither a question, its answer, nor the owner's planning message.
    const ask = line.includes('AskUserQuestion');
    const result = this.open.size > 0 && line.includes('tool_use_id') && [...this.open].some((id) => line.includes(id));
    const plan = !this.planned && line.includes(PLAN_PREFIX);
    if (!ask && !result && !plan) return;
    let d: { type?: string; isSidechain?: boolean; message?: { content?: unknown }; toolUseResult?: unknown };
    try { d = JSON.parse(line); } catch { return; }
    // Only the conversation's own lines: Claude Code 2.1.300 also logs each request it sends ("api-request-blob"),
    // which carries the question's result again before the real result line, without the answers.
    if (d.isSidechain || (d.type !== 'user' && d.type !== 'assistant')) return;
    const raw = d.message?.content;
    if (plan && d.type === 'user') {
      const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((c: { type?: string; text?: string }) => (c?.type === 'text' ? c.text ?? '' : '')).join('') : '';
      if (text.trimStart().startsWith(PLAN_PREFIX)) this.planned = true;
    }
    const content = Array.isArray(raw) ? raw as Array<Record<string, unknown>> : [];
    for (const c of content) {
      if (c.type === 'tool_use' && c.name === 'AskUserQuestion' && typeof c.id === 'string') {
        const qs = (c.input as { questions?: unknown } | undefined)?.questions;
        if (!Array.isArray(qs)) continue;
        const list: InterviewQuestion[] = [];
        qs.forEach((q: Record<string, unknown>, i) => {
          if (!q || typeof q.question !== 'string' || !Array.isArray(q.options)) return;
          const options = (q.options as Array<Record<string, unknown>>).filter((o) => o && typeof o.label === 'string')
            .map((o) => ({ label: String(o.label), ...(typeof o.description === 'string' ? { description: o.description } : {}) }));
          list.push({ id: `${c.id}:${i}`, question: q.question, ...(typeof q.header === 'string' ? { header: q.header } : {}), options, ...(q.multiSelect === true ? { multiSelect: true } : {}), answer: null });
        });
        this.byTool.set(c.id, list);
        this.open.add(c.id);
        this.questions.push(...list);
      } else if (c.type === 'tool_result' && typeof c.tool_use_id === 'string' && this.byTool.has(c.tool_use_id)) {
        const list = this.byTool.get(c.tool_use_id)!;
        this.open.delete(c.tool_use_id);
        const answers = (d.toolUseResult as { answers?: Record<string, unknown> } | undefined)?.answers;
        if (answers && typeof answers === 'object') {
          for (const q of list) { const a = answers[q.question]; if (typeof a === 'string') q.answer = a; }
        }
        if (c.is_error === true || list.every((q) => q.answer === null)) for (const q of list) if (q.answer === null) q.declined = true;
      }
    }
  }
}

/** The whole transcript at once (tests, small files). */
export const readInterviewQuestions = (jsonl: string): InterviewQuestion[] => new InterviewReader().feed(jsonl).end().questions;

/** The spec file's text, if it's there and inside the project (a link pointing elsewhere is not followed). */
export function readSpec(cwd: string, spec: string): { text: string; at: number } | null {
  try {
    const real = fs.realpathSync(spec);
    const root = fs.realpathSync(cwd);
    if (!real.startsWith(root + path.sep)) return null;
    const st = fs.statSync(real);
    if (!st.isFile()) return null;
    const fd = fs.openSync(real, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, MAX_SPEC_BYTES));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return { text: buf.toString('utf8'), at: st.mtimeMs };
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/** The spec says it's finished (the status line the interview note asks for). */
export const specFinished = (text: string | null | undefined) => !!text && /^\s*\**Status:?\**:?\s*finished\b/im.test(text);
