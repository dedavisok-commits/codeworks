import type { CwEvent } from '../../lib/events.js';
import { failedKind } from '../../lib/catchUp.js';
import { commandKind } from '../../lib/errorParse.js';
import { describeTool } from '../../lib/normalize.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { redact, touchesSecret } from '../../services/stepDetail.js';

/**
 * What one hook event adds to a project's work journal, as masked lines. Pure: no database, no clock, no files;
 * service.ts decides which events reach here and store.ts writes what comes back.
 *
 * The journal leaves the server when its owner downloads it, so everything in it goes through the same filter the
 * Conversation window's steps use (services/stepDetail.ts): `redact` for text (key shapes, NAME=value, logins in
 * addresses, lines that look like a key, very long lines), and a step whose input names a file that can hold keys is
 * kept only as "a step that touched a key file". Web addresses lose their query string and anything after `#` first,
 * since those can carry a token. A file's new contents (what Write and Edit wrote) and a command's output are never
 * kept: only the one-line label of each step. Over-hiding is fine; leaking is not.
 */

/** The kinds of line a journal holds, in the order the "What is inside" list shows them. */
export const JOURNAL_KINDS = ['session', 'prompt', 'answer', 'reply', 'step', 'commit', 'test', 'refusal', 'note'] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

/** Plain words for each kind (the dialog's "What is inside" list and the packet's headings). */
export const KIND_LABELS: Readonly<Record<JournalKind, string>> = {
  session: 'Sessions started and ended, with tokens used',
  prompt: 'Your prompts',
  answer: 'Your answers to question cards',
  reply: "Claude's replies",
  step: "Claude's steps (one line each)",
  commit: 'Commits',
  test: 'Test and build runs',
  refusal: 'Refused commands and permission asks',
  note: "The journal's own notes (paused, resumed, limits, the Learning level)",
};

/** One line to add, before store.ts gives it its number and fingerprint. */
export interface Draft {
  kind: JournalKind;
  text: string;
  /** Small, already-masked facts (a commit's hash, whether a test passed, a helper's step). */
  detail?: Record<string, unknown>;
  /** Claude Code's permission mode when it happened (default, plan, acceptEdits, bypassPermissions), when the event says. */
  mode?: string;
}

/** The most kept of one prompt or reply, in whole lines. */
export const TEXT_MAX = 4000;
/** The most kept of a step's label or a commit message. */
export const LABEL_MAX = 300;
/** Withheld step's text. */
export const HIDDEN_STEP = 'A step that touched a file that can hold keys or passwords (hidden)';

/** A commit line as git commit prints it (the same shape lib/catchUp.ts reads), one line at a time. */
const COMMIT_LINE = /^\[(detached HEAD|[^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.*)$/;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Web addresses without what can carry a token: the login part (user:pass@), the query string and the part after `#`.
 * The address itself stays, so "Fetching https://example.com/docs" still reads.
 */
export function stripQueries(text: string): string {
  return text.replace(/\b((?:https?|wss?|ftp):\/\/)(?:[^\s/@"'<>]*@)?([^\s?#"'<>)\]]*)(?:[?#][^\s"'<>)\]]*)?/gi, '$1$2');
}

/** capPayload's mark (lib/normalize.ts) on a string it cut when the event was stored. */
const CUT_MARK = /\n…\[truncated \d+ chars\]$/;
const LEFT_OUT = '[… the rest was left out of the journal]';

/**
 * A string as the event stored it, without the line capPayload may have cut in half: a key cut there would no longer
 * look like a key to `redact`, so the half line goes whole.
 */
export function dropCutLine(text: string): string {
  if (!CUT_MARK.test(text)) return text;
  const body = text.replace(CUT_MARK, '');
  const i = body.lastIndexOf('\n');
  return `${i >= 0 ? body.slice(0, i + 1) : ''}${LEFT_OUT}`;
}

/**
 * Text as the journal keeps it: addresses stripped, then masked, then cut to whole lines. Nothing is cut inside a line
 * before it is masked (a key split by a cut could slip past the patterns): a very long text is first cut at a line's end,
 * the half line dropped whole, and `redact` hides any single line over 1000 characters by itself.
 */
export function maskText(text: string, max = TEXT_MAX): string {
  return redactThenCut(dropCutLine(text), max, { pre: stripQueries, mark: LEFT_OUT, lineCut: 'drop' }).text;
}

/**
 * A one-line label (a step, a commit message, a card's answer): masked line by line first, so the checks that read a whole
 * line (a .pgpass or .netrc line, a hex dump, a line that is only a key) see each line as it was, then spaces folded and
 * cut. `redact` replaces a line over 1000 characters whole, so nothing is cut before it is masked.
 */
export function maskLabel(text: string, max = LABEL_MAX): string {
  const masked = redact(stripQueries(dropCutLine(text))).replace(/\s+/g, ' ').trim();
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
}

/** Is this prompt one CodeWorks typed itself (Handoff's request or a cleared session's first message), not the person's? */
export const isCodeworksPrompt = (prompt: string) => CODEWORKS_PROMPTS.some((r) => r.test(prompt));

/**
 * Prompts CodeWorks itself types in on a press of the owner's (Handoff's request, and the cleared session's first message:
 * services/handoffFresh.ts), so the packet doesn't show them as the person's own words. record.test keeps these in step.
 */
export const CODEWORKS_PROMPTS: readonly RegExp[] = [/^Handoff, please \(.{1,80} pressed Handoff in CodeWorks\)/, /^Read .{1,600} first: it is the handoff from the session before this one\./];

/** A file-writing tool's own text: never searched past its start, never kept. */
const FILE_TEXT = new Set(['content', 'new_string', 'old_string', 'new_source']);
const SEARCH_CHARS = 64_000;
const SEARCH_STRINGS = 5000;

/** Every string of a tool call's input (keys too), with a file's new text cut to its start. Too deep counts as too long. */
function inputStrings(v: unknown, out: string[], depth = 0, key = ''): void {
  if (typeof v === 'string') out.push(FILE_TEXT.has(key) ? v.slice(0, SEARCH_CHARS) : v);
  else if (v && typeof v === 'object' && depth >= 12) out.push('x'.repeat(SEARCH_CHARS + 1));
  else if (Array.isArray(v)) for (const x of v) inputStrings(x, out, depth + 1, key);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); inputStrings(x, out, depth + 1, k); }
}

/** Does this step's input (or the folder it ran in) name a key file, or is it too big to vouch for? Every doubt hides it. */
export function stepTouchesSecret(input: unknown, cwd = '', words?: string[]): boolean {
  const all: string[] = [];
  inputStrings(input, all);
  if (cwd) all.push(cwd);
  if (all.length > SEARCH_STRINGS || all.some((t) => t.length > SEARCH_CHARS)) return true;
  return all.some((t) => touchesSecret(t, words));
}

/** A step's label as the journal keeps it (withheld whole when its input names a key file). */
export function stepLabel(tool: string, input: Record<string, unknown>, cwd: string, words?: string[]): string {
  if (stepTouchesSecret(input, cwd, words)) return HIDDEN_STEP;
  // describeTool cuts a command to its first 120 characters: mask every field whole first, so the cut never splits a key.
  const masked: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (FILE_TEXT.has(k)) continue;
    masked[k] = typeof v === 'string' ? redact(stripQueries(dropCutLine(v))) : v;
  }
  return maskLabel(describeTool(tool, masked, cwd));
}

/** The answers of a question card (AskUserQuestion), as "question → answer" lines, from whichever field carries them. */
function cardAnswers(p: Record<string, unknown>): Array<{ question: string; answer: string }> {
  const res = (p.tool_response && typeof p.tool_response === 'object' ? p.tool_response : {}) as Record<string, unknown>;
  const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
  const answers = (res.answers && typeof res.answers === 'object' ? res.answers : input.answers && typeof input.answers === 'object' ? input.answers : null) as Record<string, unknown> | null;
  if (!answers || Array.isArray(answers)) return [];
  return Object.entries(answers).slice(0, 10).map(([q, a]) => ({ question: q, answer: Array.isArray(a) ? a.map(str).join(', ') : str(a) }));
}

/**
 * The lines one event adds. `opts.tokens`: the session's tokens so far, for a Stop (service.ts looks it up). Events of
 * other kinds add nothing.
 */
export function eventDrafts(e: Pick<CwEvent, 'kind' | 'agent' | 'payload'>, opts: { tokens?: number | null; words?: string[]; helperSession?: boolean } = {}): Draft[] {
  const p = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Record<string, unknown>;
  const mode = str(p.permission_mode) || undefined;
  const helper = e.agent && e.agent !== 'main' ? { helper: true } : undefined;
  const tool = str(p.tool_name);
  const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
  const cwd = str(p.cwd);
  const withMode = (d: Draft): Draft => (mode ? { ...d, mode } : d);

  switch (e.kind) {
    case 'session_start': {
      const source = str(p.source) || 'startup';
      const model = str(p.model);
      return [withMode({ kind: 'session', text: `Session started (${maskLabel(source, 40)})`, detail: { start: true, ...(model ? { model: maskLabel(model, 80) } : {}) } })];
    }
    case 'cw_learning_level': {
      // The Learning dial logs the level a session started with, or the level the person changed it to.
      const level = str(p.level);
      const known: Record<string, string> = { 'just-do-it': 'Just do it', explain: 'Explain', pair: 'Pair', coach: 'Coach', off: 'Off' };
      if (!Object.hasOwn(known, level)) return [];
      const was = Object.hasOwn(known, str(p.was)) ? known[str(p.was)] : '';
      return [{ kind: 'note', text: `Learning level: ${known[level]}${was && was !== known[level] ? ` (was ${was})` : ''}`, detail: { learning: level } }];
    }
    case 'session_end':
      return [{ kind: 'session', text: `Session ended (${maskLabel(str(p.reason) || 'exit', 40)})`, detail: { end: true } }];
    case 'prompt': {
      const prompt = str(p.prompt);
      // A background task's own report reaches Claude as a prompt; it isn't the person's.
      if (!prompt.trim() || prompt.startsWith('<task-notification>')) return [];
      // Who typed it: another Claude session (a helper session it opened), CodeWorks on a press of the owner's, or the person.
      const from = opts.helperSession ? 'helper' : CODEWORKS_PROMPTS.some((r) => r.test(prompt)) ? 'codeworks' : undefined;
      return [withMode({ kind: 'prompt', text: maskText(prompt), ...(from ? { detail: { from } } : {}) })];
    }
    case 'stop': {
      const reply = str(p.last_assistant_message);
      const tokens = typeof opts.tokens === 'number' && Number.isFinite(opts.tokens) ? Math.round(opts.tokens) : undefined;
      // A turn with no reply text adds no line (its tokens show on the next reply's line).
      if (!reply.trim()) return [];
      return [withMode({ kind: 'reply', text: maskText(reply), ...(tokens !== undefined ? { detail: { tokens } } : {}) })];
    }
    case 'guard_refused':
      return [withMode({ kind: 'refusal', text: `The session guard refused: ${stepTouchesSecret(input, cwd, opts.words) ? HIDDEN_STEP : maskLabel(str(input.command) || tool || 'a command')}` })];
    case 'permission_request':
      return [withMode({ kind: 'refusal', text: `Claude asked permission: ${stepLabel(tool, input, cwd, opts.words)}`, detail: { asked: true } })];
    case 'tool_failure': {
      if (!tool) return [];
      const out: Draft[] = [withMode({ kind: 'step', text: `${stepLabel(tool, input, cwd, opts.words)} (failed${p.is_interrupt === true ? ': stopped' : ''})`, detail: { failed: true, ...helper } })];
      if (tool === 'Bash' && p.is_interrupt !== true && !helper) {
        const kind = failedKind(str(input.command), str(p.error));
        if (kind) out.push(withMode({ kind: 'test', text: `${kind === 'test' ? 'Tests' : 'Build'} failed: ${stepLabel(tool, input, cwd, opts.words)}`, detail: { what: kind, passed: false } }));
      }
      return out;
    }
    case 'post_tool_use': {
      if (!tool) return [];
      if (tool === 'AskUserQuestion') {
        const qa = cardAnswers(p);
        if (!qa.length) return [withMode({ kind: 'answer', text: 'Answered a question card' })];
        return [withMode({ kind: 'answer', text: qa.map((x) => `${maskLabel(x.question, 200)} → ${maskLabel(x.answer || '(no answer)', 200)}`).join('\n') })];
      }
      const label = stepLabel(tool, input, cwd, opts.words);
      const out: Draft[] = [withMode({ kind: 'step', text: label, ...(helper ? { detail: helper } : {}) })];
      if (tool === 'Bash' && label !== HIDDEN_STEP) {
        const command = str(input.command);
        const res = (p.tool_response && typeof p.tool_response === 'object' ? p.tool_response : {}) as Record<string, unknown>;
        const stdout = str(res.stdout);
        if (stdout && /(^|[\s;&|(])git(\s|$)/.test(command)) {
          const seen = new Set<string>();
          for (const line of dropCutLine(stdout).split('\n')) {
            const m = COMMIT_LINE.exec(line);
            if (!m || seen.has(m[2])) continue;
            seen.add(m[2]);
            const branch = maskLabel(m[1], 80);
            out.push(withMode({ kind: 'commit', text: `Commit ${m[2].slice(0, 12)} on ${branch}: ${maskLabel(m[3], 200)}`, detail: { hash: m[2], branch } }));
          }
        }
        const kind = !helper ? commandKind(command) : null;
        if (kind) out.push(withMode({ kind: 'test', text: `${kind === 'test' ? 'Tests' : 'Build'} passed: ${label}`, detail: { what: kind, passed: true } }));
      }
      return out;
    }
    default:
      return [];
  }
}
