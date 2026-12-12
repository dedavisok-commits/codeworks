import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { maskLabel } from '../work-journal/record.js';
import { resolveLevel } from './assignment.js';
import { projectOfSession } from './rule.js';

/**
 * "Your turn" (Pair): when a session's edit leaves a gap marked TODO(human), CodeWorks adds one Waiting On You task
 * with the file and line. It triggers on that text in the file, never on words on the screen (Claude Code's wording changes).
 * Only at the Pair level; one task per file and line; at most MAX_OPEN open at once, so the list never fills with gaps.
 * When the person presses Done, Waiting On You's own hand-over tells the session at its next step (assumption: that is the
 * "message through Up next" the idea names; nothing types over the person). Nothing here edits a file.
 */
export const MARK = 'TODO(human)';
export const MAX_OPEN = 5;
const MAX_FILE_BYTES = 1024 * 1024;
const TITLE = 'Your turn: ';

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** The text an edit put in (new_string, content, each MultiEdit piece, a notebook cell), cut to 200 KB. */
export function writtenText(tool: string, input: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of ['new_string', 'content', 'new_source']) if (typeof input[k] === 'string') parts.push(input[k] as string);
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) for (const e of input.edits.slice(0, 50)) if (e && typeof (e as { new_string?: unknown }).new_string === 'string') parts.push((e as { new_string: string }).new_string);
  return parts.join('\n').slice(0, 200_000);
}

/** The first line numbers (1-based) in the file at `file` that hold the mark, or [] when it cannot be read safely. */
export function markLines(project: string, file: string): number[] {
  try {
    const rootReal = fs.realpathSync(project);
    const abs = path.resolve(file);
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return [];
    const real = fs.realpathSync(abs);
    if (real !== abs || !real.startsWith(rootReal + path.sep)) return [];
    const out: number[] = [];
    fs.readFileSync(real, 'utf8').split('\n').forEach((l, i) => { if (l.includes(MARK) && out.length < 3) out.push(i + 1); });
    return out;
  } catch { return []; }
}

export function onEvent(ctx: Ctx, e: CwEvent): void {
  if (e.kind !== 'post_tool_use' || e.host || !e.session_id) return;
  const p = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Record<string, unknown>;
  const tool = typeof p.tool_name === 'string' ? p.tool_name : '';
  if (!EDITS.has(tool)) return;
  const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
  if (!writtenText(tool, input).includes(MARK)) return;
  const at = projectOfSession(ctx, e.session_id);
  if (!at || resolveLevel(ctx, at.project).level !== 'pair') return;
  const raw = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : '';
  if (!raw) return;
  const abs = path.resolve(at.cwd, raw);
  const lines = markLines(at.project, abs);
  if (!lines.length) return;
  const rawRel = path.relative(at.project, abs).split(path.sep).join('/');
  // The path is shown in a task and goes into the session's hand-over: a key-like name is masked.
  const rel = maskLabel(rawRel, 160);
  const won = waitingOnYou(ctx);
  try {
    const open = won.openTasks(fs.realpathSync(at.project)).filter((t) => t.title.startsWith(TITLE)).length;
    if (open >= MAX_OPEN) return;
    won.add(e.session_id, {
      title: `${TITLE}${rel} line ${lines[0]}`.slice(0, 190),
      details: `Claude left a gap for you in ${rel} (line ${lines[0]}${lines.length > 1 ? `, and ${lines.length - 1} more place${lines.length > 2 ? 's' : ''} in the file` : ''}), marked ${MARK}. Your learning level for this project is Pair: Claude writes the parts that teach you least and leaves the parts worth writing yourself. Read the comment at the mark, write that part, then press Done here so Claude carries on from your code.`,
      steps: [`Open ${rel} in the Code or Files window and go to line ${lines[0]}.`, `Read the ${MARK} comment: it says in one sentence what to write.`, 'Write the code, save the file, and run it or its tests if you can.', 'Come back to this task and press Done. Claude is told at its next step.'],
    });
  } catch { /* a duplicate title, a full list or a session that is not running: no task, nothing else changes */ }
}

export function startYourTurn(ctx: Ctx): () => void {
  let stopped = false;
  const listener = (e: CwEvent) => { if (!stopped) { try { onEvent(ctx, e); } catch { /* never disturbs the event's own handling */ } } };
  ctx.bus.on('event', listener);
  return () => { stopped = true; ctx.bus.off('event', listener); };
}
