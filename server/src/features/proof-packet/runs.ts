import fs from 'node:fs';
import readline from 'node:readline';
import { buildFailed, commandKind, testsPassed } from '../../lib/errorParse.js';
import { EDIT_TOOLS } from '../../lib/catchUp.js';
import { redact, resultText } from '../../services/stepDetail.js';
import { stepLabel } from '../work-journal/record.js';

/**
 * The test and build runs of one session, read from its own Claude Code log: each test or build command's LAST run,
 * when it ran, whether it passed, and the end of what it printed; and when the last edit was made, so a test that ran before
 * it can be called stale. Masked before anything leaves: the command as the work journal labels a step (a command naming a
 * key file is withheld), and the output's last lines through `redact` line by line. No pattern runs over a long text: an
 * output is first cut to its last 64 KB at a line's end.
 */

export type RunResultWord = 'passed' | 'failed' | 'unknown';
export interface Run {
  /** The command as a one-line, masked label. */
  label: string;
  kind: 'test' | 'build';
  at: number;
  result: RunResultWord;
  /** The last lines it printed, masked. */
  tail: string;
  /** How many times this command ran in the session. */
  times: number;
}
export interface SessionRuns {
  runs: Run[];
  lastEditAt: number | null;
  edits: number;
  /** The log was found and read. */
  read: boolean;
}

/** The most of an output read at all (its end), the lines kept and their characters. */
const OUTPUT_READ = 64 * 1024;
const TAIL_LINES = 30;
const TAIL_CHARS = 4000;
/** The most distinct commands kept. */
const MAX_RUNS = 30;

/** The end of a text, whole lines only (a half line goes), at most `max` characters. */
export function lastWholeLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const start = text.length - max;
  const nl = text.indexOf('\n', start);
  return nl < 0 ? '' : text.slice(nl + 1);
}

/** The masked tail of an output: its last lines, masked line by line, then trimmed to TAIL_CHARS from the end. */
export function maskedTail(output: string): string {
  const lines = lastWholeLines(output, OUTPUT_READ).split('\n');
  const masked = redact(lines.slice(-TAIL_LINES).join('\n')).split('\n');
  const out: string[] = [];
  let used = 0;
  for (let i = masked.length - 1; i >= 0; i--) {
    if (used + masked[i].length + 1 > TAIL_CHARS) break;
    out.unshift(masked[i]);
    used += masked[i].length + 1;
  }
  return out.join('\n').trimEnd();
}

/** A run's result from its output (cut to its end first) and whether the tool said it failed. */
export function resultOf(kind: 'test' | 'build', output: string, isError: boolean): RunResultWord {
  const end = lastWholeLines(output, OUTPUT_READ);
  if (kind === 'build') return isError || buildFailed(end) ? 'failed' : 'passed';
  if (isError) return 'failed';
  return testsPassed(end) ? 'passed' : 'unknown';
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Read a session's log (the file the caller found by its own id) line by line. */
export async function readRuns(file: string | null): Promise<SessionRuns> {
  if (!file) return { runs: [], lastEditAt: null, edits: 0, read: false };
  const pending = new Map<string, { key: string; label: string; kind: 'test' | 'build'; at: number }>();
  const byCommand = new Map<string, Run>();
  let lastEditAt: number | null = null;
  let edits = 0;
  let stream: fs.ReadStream;
  try { stream = fs.createReadStream('', { fd: fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW), encoding: 'utf8' }); } catch { return { runs: [], lastEditAt: null, edits: 0, read: false }; }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
      let d: { type?: string; timestamp?: string; cwd?: unknown; message?: { content?: unknown } };
      try { d = JSON.parse(line) as typeof d; } catch { continue; }
      const at = Date.parse(str(d.timestamp)) || 0;
      const content = Array.isArray(d.message?.content) ? d.message.content as Array<Record<string, unknown>> : [];
      for (const c of content) {
        if (c.type === 'tool_use') {
          const name = str(c.name);
          const input = (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>;
          if (EDIT_TOOLS.has(name)) { edits++; lastEditAt = Math.max(lastEditAt ?? 0, at); continue; }
          if (name !== 'Bash') continue;
          const command = str(input.command).slice(0, 2000);
          const kind = commandKind(command);
          if (!kind || typeof c.id !== 'string') continue;
          pending.set(c.id, { key: command.replace(/\s+/g, ' ').trim(), label: stepLabel('Bash', { command, ...(input.description ? { description: input.description } : {}) }, str(d.cwd)), kind, at });
        } else if (c.type === 'tool_result' && typeof c.tool_use_id === 'string') {
          const p = pending.get(c.tool_use_id);
          if (!p) continue;
          pending.delete(c.tool_use_id);
          const output = resultText(c.content);
          const had = byCommand.get(p.key);
          byCommand.delete(p.key); // re-added last, so the order is by last run
          byCommand.set(p.key, { label: p.label, kind: p.kind, at: p.at, result: resultOf(p.kind, output, c.is_error === true), tail: maskedTail(output), times: (had?.times ?? 0) + 1 });
        }
      }
    }
  } catch { return { runs: [], lastEditAt, edits, read: false }; } finally { rl.close(); stream.destroy(); }
  return { runs: [...byCommand.values()].slice(-MAX_RUNS), lastEditAt, edits, read: true };
}
