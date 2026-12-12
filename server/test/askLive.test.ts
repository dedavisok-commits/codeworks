import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sendPastPicker } from '../src/services/pickerReply.js';
import type { Typist } from '../src/services/submit.js';
import { parseAsk, stripSidePanel, type AskQuestion } from '../src/lib/prompt.js';
import { ASK_MIN_SIZE, cancelAsk, driveAsk, settleScreen, validateAsk, type TuiIO } from '../src/routes/v2.js';
import { TermSizes, type Cells } from '../src/services/termBridge.js';

/**
 * OPT-IN live test (skipped unless CODEWORKS_LIVE_ASK=1): a throwaway `claude --model haiku` in ~/projects/test, on its own
 * tmux socket (never the codeworks one), is told to call AskUserQuestion with four questions (sketches, a normal one,
 * a several-choice one, a typed answer, notes), and the real driveAsk answers them at 165x60, 80x24 and 72x40. Two more
 * run at 230x60 with Claude Code's diff panel open beside the conversation (a throwaway git folder under ~/projects/test
 * with files changed, then /diff): a message sent over the owner's kind of question goes in as its answer, and one sent over
 * the four questions picks "Chat about this" and then goes as a normal message (services/pickerReply.ts).
 *
 *   cd server && CODEWORKS_LIVE_ASK=1 NODE_ENV=test npx vitest run test/askLive.test.ts
 *
 * Needs the claude CLI signed in. It uses the haiku model (a few tiny turns per run). Its hook events reach the live
 * CodeWorks (the test project is ~/projects/test). It kills only its own tmux session and server, even on failure.
 */
const LIVE = process.env.CODEWORKS_LIVE_ASK === '1';
const SOCK = `askfix-live-${process.pid}`;
const SESSION = 'live';
const CWD = '/srv/www/test';

const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCK, ...args], { encoding: 'utf8' });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const screen = () => tmux('capture-pane', '-p', '-t', SESSION);
const io: TuiIO = {
  screen: async () => screen(),
  keys: async (k) => { tmux('send-keys', '-t', SESSION, ...k); },
  paste: async (text) => { tmux('set-buffer', '-b', 'askfix', text); tmux('paste-buffer', '-p', '-b', 'askfix', '-t', SESSION); },
  sleep,
};
const size = (): Cells => { const [c, r] = tmux('display-message', '-p', '-t', SESSION, '#{window_width} #{window_height}').trim().split(' ').map(Number); return { cols: c, rows: r }; };
async function waitFor(what: string, ok: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s. Screen:\n${screen()}`); await sleep(500); }
}
const flat = (t: string) => t.replace(/\s+/g, ' ');

const sk = (label: string, preview: string) => ({ label, description: `${label} layout`, preview });
const QUESTIONS = [
  { question: 'Which layout?', header: 'Layout', multiSelect: false, options: [sk('Left', '+------+-------+\n| side | main  |\n+------+-------+'), sk('Right', '+-------+------+\n| main  | side |\n+-------+------+'), sk('Top', '+--------------+\n|     bar      |\n+--------------+\n|     main     |\n+--------------+')] },
  { question: 'Which color do you prefer?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Green', description: 'Fresh' }, { label: 'Blue', description: 'Calm' }] },
  { question: 'Which sides do you want?', header: 'Sides', multiSelect: true, options: [{ label: 'Fries', description: 'Crispy' }, { label: 'Salad', description: 'Green' }, { label: 'Soup', description: 'Hot' }] },
  { question: 'Which theme?', header: 'Theme', multiSelect: false, options: [sk('Dark', '[#######]\n[#######]'), sk('Light', '[       ]\n[       ]')] },
];
const PROMPT = `Testing a UI. Do nothing else: call the AskUserQuestion tool exactly once with exactly this input JSON (keep every preview exactly), then after the answers come back reply with just the word done. Input: ${JSON.stringify({ questions: QUESTIONS })}`;
const QUOTE = 'Quote verbatim, in a code block, the full tool result text that the AskUserQuestion call returned to you (every character, including any notes). Nothing else.';
const ANSWERS = [
  { picks: [1], notes: 'bar should be blue' },
  { picks: [], other: 'teal green' },
  { picks: [0, 2], other: 'garlic bread' },
  { picks: [0], notes: 'a long note about the theme so that the notes box has to wrap or scroll when the terminal is narrow, with several more words after it' },
];

async function startClaude(cols: number, rows: number, cwd = CWD) {
  // remain-on-exit: a Claude Code that quits at once leaves its last words on screen for the error below.
  tmux('new-session', '-d', '-s', SESSION, '-x', String(cols), '-y', String(rows), '-c', cwd, 'claude --model haiku', ';', 'set-option', '-t', SESSION, 'remain-on-exit', 'on');
  await waitFor('Claude Code ready', () => /auto mode|\? for shortcuts|Yes, I trust this folder/.test(screen()), 90_000);
  if (/Yes, I trust this folder/.test(screen())) { // a new folder: trust it (Down to "Yes, I trust this folder", Enter)
    await io.keys(['Down']); await sleep(500); await io.keys(['Enter']);
    await waitFor('Claude Code ready', () => /auto mode|\? for shortcuts/.test(screen()), 90_000);
  }
}
async function askFour() {
  await io.paste(PROMPT);
  await sleep(500);
  await io.keys(['Enter']);
  await waitFor('the picker', () => !!parseAsk(screen()), 180_000);
  await sleep(1500); // let it finish drawing
}
async function answerAndCheck() {
  const questions = validateAsk(QUESTIONS, ANSWERS);
  if ('error' in questions) throw new Error(questions.error);
  return questions;
}
async function expectClaudeGot() {
  await waitFor('Claude to carry on', () => /User answered|done/.test(screen()) && !parseAsk(screen()), 60_000);
  await sleep(4000);
  await io.paste(QUOTE);
  await sleep(500);
  await io.keys(['Enter']);
  await waitFor('the quoted tool result', () => flat(screen()).includes('notes: ') && /Read the answers carefully/.test(flat(screen())), 90_000);
  const got = flat(screen());
  expect(got).toContain('"Which layout?"="Right"');
  expect(got).toContain('notes: bar should be blue');
  expect(got).toContain('"Which color do you prefer?"="teal green"');
  expect(got).toMatch(/"Which sides do you want\?"="[^"]*Fries[^"]*Soup[^"]*garlic bread[^"]*"|"Which sides do you want\?"="[^"]*garlic bread[^"]*"/);
  expect(got).toContain('"Which theme?"="Dark"');
  expect(got).toContain('a long note about the theme');
}

afterEach(() => {
  // Only our own tmux session and server (the socket is ours alone).
  try { tmux('kill-session', '-t', SESSION); } catch { /* none */ }
});

/** The throwaway git folders the diff panel tests run in (a new one each, made by them, removed after). */
const panelDirs: string[] = [];
afterAll(() => { for (const d of panelDirs) fs.rmSync(d, { recursive: true, force: true }); });
const typist: Typist = { screen: async () => screen(), sendKeys: async (_id, k) => io.keys(k), paste: async (_id, text) => io.paste(text) };
/** Claude Code in a git folder at 230 x 60 with files changed during the session and the diff panel opened (/diff). */
async function startWithPanel() {
  const PANEL_CWD = path.join(CWD, `askfix-panel-${process.pid}-${panelDirs.length + 1}`);
  panelDirs.push(PANEL_CWD);
  fs.mkdirSync(PANEL_CWD, { recursive: true });
  fs.copyFileSync(path.join(CWD, 'CLAUDE.md'), path.join(PANEL_CWD, 'CLAUDE.md')); // the folder rules every session folder carries
  const git = (...a: string[]) => execFileSync('git', ['-C', PANEL_CWD, '-c', 'user.email=test@localhost', '-c', 'user.name=test', ...a]);
  git('init', '-q');
  for (const n of [1, 2, 3]) fs.writeFileSync(path.join(PANEL_CWD, `f${n}.txt`), `line ${n}\n`);
  git('add', '-A'); git('commit', '-qm', 'start');
  await startClaude(230, 60, PANEL_CWD);
  for (const n of [1, 2, 3]) fs.appendFileSync(path.join(PANEL_CWD, `f${n}.txt`), 'changed\n');
  for (const n of [4, 5, 6, 7]) fs.writeFileSync(path.join(PANEL_CWD, `g${n}.txt`), 'new\n');
  await io.paste('/diff'); await sleep(800); await io.keys(['Enter']);
  await waitFor('the diff panel', () => /files? changed|not yet staged|No changes this session/.test(screen()), 30_000);
}
const PLAY = { questions: [{ question: "Two flashcard sets in the Thai class play audio by their first speaker. It sometimes skips the final word while the Korean decks already have the clean take. What do you want?", header: 'Thai clip', multiSelect: false, options: [
  { label: 'Leave it (Recommended)', description: 'Nothing to do. The set plays out loud, and most of your learners will not mind that little slip but one is a partial match to what the app currently says.' },
  { label: 'Record the clip again', description: 'I contact the voice-actors, record new soundtracks and trim each track of leading air; you check the spectrograms, listen for clipping and pick a single volume-setting once so levels sync. Then phones refresh all lessons a day later' }] }] };
const PLAY_PROMPT = `Testing a UI. Do nothing else: call the AskUserQuestion tool exactly once with exactly this input JSON, then after the answer comes back reply with just the word done. Input: ${JSON.stringify(PLAY)}`;

describe.skipIf(!LIVE)('driveAsk against a real Claude Code (haiku)', () => {
  const T = 420_000;

  it('165 x 60: four questions (sketches, normal, several-choice, typed answer, notes)', async () => {
    await startClaude(165, 60);
    await askFour();
    const v = await answerAndCheck();
    const r = await driveAsk(io, v.questions, v.answers);
    expect(r, `${JSON.stringify(r)}\n${screen()}`).toEqual({ ok: true });
    await expectClaudeGot();
  }, T);

  for (const [cols, rows] of [[80, 24], [72, 40]] as const) {
    it(`${cols} x ${rows}: held at ${ASK_MIN_SIZE.cols} x ${ASK_MIN_SIZE.rows} while it drives (as the route does), then given back`, async () => {
      await startClaude(cols, rows);
      await askFour();
      const v = await answerAndCheck();
      const sizes = new TermSizes(async (_s, c, r) => { tmux('resize-window', '-t', SESSION, '-x', String(c), '-y', String(r)); }, async () => size());
      expect(size()).toEqual({ cols, rows });
      const held = await sizes.hold(SESSION, ASK_MIN_SIZE);
      expect(held.resized).toBe(true);
      expect(size()).toEqual({ cols: Math.max(cols, ASK_MIN_SIZE.cols), rows: Math.max(rows, ASK_MIN_SIZE.rows) });
      let r;
      try { await settleScreen(io); r = await driveAsk(io, v.questions, v.answers); } finally { await held.release(); }
      expect(r, `${JSON.stringify(r)}\n${screen()}`).toEqual({ ok: true });
      expect(size()).toEqual({ cols, rows });
      await expectClaudeGot();
    }, T);
  }

  it('72 x 40 with no hold at all: the wrapped hint lines are read (the card failed here before)', async () => {
    await startClaude(72, 40);
    await askFour();
    const v = await answerAndCheck();
    const r = await driveAsk(io, v.questions, v.answers);
    expect(r, `${JSON.stringify(r)}\n${screen()}`).toEqual({ ok: true });
    await expectClaudeGot();
  }, T);

  it('Cancel the question works on a part-answered picker at 72 x 40 (the free-text row typed into)', async () => {
    await startClaude(72, 40);
    await askFour();
    await io.keys(['1']); // 1 on the sketches question: only moves
    await io.keys(['Enter']);
    await sleep(1500);
    await io.keys(['Down', 'Down', 'Down']);
    await sleep(800);
    await io.paste('half an answer');
    await sleep(800);
    const q = QUESTIONS as unknown as AskQuestion[];
    const r = await cancelAsk(io, q);
    expect(r, `${JSON.stringify(r)}\n${screen()}`).toEqual({ ok: true });
    await sleep(1000);
    expect(parseAsk(screen())).toBeNull();
  }, T);

  it('230 x 60 with the diff panel open: a message sent over the question goes in as its answer', async () => {
    await startWithPanel();
    await io.paste(PLAY_PROMPT); await sleep(500); await io.keys(['Enter']);
    await waitFor('the picker, read through the diff panel', () => !!parseAsk(screen()), 180_000);
    await sleep(1500);
    expect(screen()).toMatch(/files? changed|not yet staged|\(untracked\)/); // the panel is really there, beside the picker
    const msg = 'so mute those two on Tuesday and check them slowly in the app for me';
    const r = await sendPastPicker(typist, SESSION, msg, { sleep });
    expect(r, `${JSON.stringify(r)}\n${screen()}`).toMatchObject({ ok: true, how: 'answered', sent: true });
    await waitFor('the answer in the conversation', () => flat(stripSidePanel(screen())).includes(`→ ${msg.slice(0, 40)}`), 60_000);
  }, T);

  it('230 x 60 with the diff panel open: over four questions with sketches, "Chat about this", then the message', async () => {
    await startWithPanel();
    await askFour();
    expect(screen()).toMatch(/files? changed|not yet staged|\(untracked\)/);
    const msg = 'Never mind those. Reply with only the word PINEAPPLE.';
    const r = await sendPastPicker(typist, SESSION, msg, { sleep });
    expect(r, `${JSON.stringify(r)}\n${screen()}`).toMatchObject({ ok: true, how: 'chat', sent: true });
    await waitFor('the message in the conversation', () => flat(stripSidePanel(screen())).includes(`❯ ${msg}`), 60_000);
    await waitFor('the reply', () => /^● PINEAPPLE\s*$/m.test(stripSidePanel(screen())), 120_000);
  }, T);
});
