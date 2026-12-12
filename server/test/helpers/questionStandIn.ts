import fs from 'node:fs';
import path from 'node:path';
import { FakeAskPicker } from './fakeAskPicker.js';
import type { AskQuestion } from '../../src/lib/prompt.js';

// A stand-in for Claude Code in a test copy's sessions (e2e/question-cards-tablet.spec.ts runs it): a real program in a real tmux
// session that draws the picker the way Claude Code 2.1.311 does, through the same stand-in the server's tests use, at the
// size tmux gives it, cut off at the top when it doesn't fit, as a real picker is. The spec drops a file to make it ask.
// It writes Claude's log and sends no hooks, so a card can only get its question from the log or the screen.

const argv = process.argv.slice(2);
if (argv[0] === 'agents') { process.stdout.write('[]\n'); process.exit(0); }
if (argv.includes('-p') || argv.includes('--version') || !argv.includes('--session-id')) process.exit(0);

const FAKE = process.env.CW_FAKE_DIR!;
const id = argv[argv.indexOf('--session-id') + 1];
const logDir = path.join(process.env.CODEWORKS_TRANSCRIPTS_DIR!, 'stand-in');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, `${id}.jsonl`);
const log = (o: unknown) => fs.appendFileSync(logFile, `${JSON.stringify(o)}\n`);
const now = () => new Date().toISOString();

log({ type: 'user', message: { role: 'user', content: 'Start of the stand-in session' }, timestamp: now(), cwd: process.cwd(), sessionId: id });

interface Ask { tool: string; questions?: AskQuestion[]; noLog?: boolean; garbled?: boolean; lines?: unknown[] }
let ask: Ask | null = null;
let picker: FakeAskPicker | null = null;
let said = '';
let garbled = false;

const R = () => '─'.repeat(Math.min(process.stdout.columns ?? 80, 200));
/** Two columns less for the picker: its long questions' "│ " gutter comes on top of its wrapping. */
function draw() {
  const rows = process.stdout.rows ?? 24, cols = process.stdout.columns ?? 80;
  let text: string;
  if (garbled) text = ['  3. Blue', R(), '  5. Chat about this', '', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel', '', R()].join('\n');
  else if (picker) { picker.resize(cols - 2, rows); text = picker.render(); } else text = ['● stand-in', '', ...(said ? [`● ${said}`, ''] : []), R(), '❯ ', R(), '  ⏸ manual mode on'].join('\n');
  const lines = text.split('\n').map((l) => l.slice(0, cols));
  process.stdout.write(`\x1b[2J\x1b[H${lines.slice(-rows).join('\r\n')}`);
}

function closed(result: 'answered' | 'declined') {
  if (!ask) return;
  if (!ask.noLog) {
    const answers = Object.fromEntries((ask.questions ?? []).map((q, i) => [q.question, picker?.answers[i] ?? '']));
    log(result === 'answered'
      ? { type: 'user', toolUseResult: { answers }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ask.tool, content: 'answered' }] }, timestamp: now() }
      : { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ask.tool, content: 'declined', is_error: true }] }, timestamp: now() });
  }
  said = result === 'answered' ? `Thanks: ${(picker?.answers ?? []).join(' / ')}` : 'You declined.';
  fs.writeFileSync(path.join(FAKE, `${id}.said`), said); // a short terminal may not have room for it
  ask = null; picker = null; garbled = false;
}

function step() {
  if (picker && picker.state !== 'question' && picker.state !== 'review') closed(picker.state === 'submitted' ? 'answered' : 'declined');
  draw();
}

const toKey = (s: string): string | null => {
  if (s === '\x1b[A' || s === '\x1bOA') return 'Up';
  if (s === '\x1b[B' || s === '\x1bOB') return 'Down';
  if (s === '\r' || s === '\n') return 'Enter';
  if (s === '\x1b') return 'Escape';
  if (s === '\t') return 'Tab';
  if (/^\d$/.test(s) || s === 'n') return s;
  return null;
};

process.stdout.write('\x1b[?2004h'); // bracketed paste, as Claude Code asks for
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (d: string) => {
  if (garbled) { if (d === '\x1b') closed('declined'); draw(); return; }
  const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(d);
  if (picker) {
    if (pasted) await picker.paste(pasted[1]);
    else for (const piece of d.match(/\x1b\[200~[\s\S]*?\x1b\[201~|\x1b[[O].|[\s\S]/g) ?? []) {
      const k = toKey(piece);
      if (k) await picker.keys([k]);
    }
    step();
  }
});
process.stdout.on('resize', draw);

// Asked to ask: <fake dir>/<session id>.json, once.
const file = path.join(FAKE, `${id}.json`);
setInterval(() => {
  if (!fs.existsSync(file)) return;
  ask = JSON.parse(fs.readFileSync(file, 'utf8')) as Ask;
  fs.rmSync(file, { force: true });
  for (const l of ask.lines ?? []) log(l);
  if (ask.garbled) garbled = true;
  else if (ask.questions) {
    picker = new FakeAskPicker(ask.questions, { cols: process.stdout.columns ?? 80, rows: process.stdout.rows ?? 24 });
    if (!ask.noLog) log({ type: 'assistant', message: { id: `m-${ask.tool}`, model: 'claude-test', role: 'assistant', content: [{ type: 'tool_use', id: ask.tool, name: 'AskUserQuestion', input: { questions: ask.questions } }] }, timestamp: now() });
  } else ask = null;
  draw();
}, 200);
draw();
setInterval(() => undefined, 60_000);
