import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../config.js';

/**
 * Which state each question card went into, so a report like "the card locked up" can say which dead end it was (nothing
 * recorded that before). State
 * NAMES ONLY: never the question, an answer or anything else off the screen, so this file has nothing in it worth hiding.
 * One line of JSON per change in <state folder>/question-cards.log, which starts over after 1 MB (the older half is kept
 * as .old).
 */
export const CARD_STATES = new Set([
  'loading', 'ready', 'cutoff', 'scrolled', 'step', 'review', 'none', 'sent', 'stuck-sent', 'failed', 'cancelled',
  'approval-choices', 'approval-deadend', 'question-found',
]);
export const CARD_SOURCES = new Set(['events', 'log', 'screen', 'live', '']);

const MAX_BYTES = 1024 * 1024;
const fileOf = (dir: string) => path.join(dir, 'question-cards.log');

export function logCardState(entry: { tmux: string; state: string; from?: string; source?: string }, now = Date.now(), dir = STATE_DIR): boolean {
  if (!CARD_STATES.has(entry.state) || (entry.from && !CARD_STATES.has(entry.from)) || (entry.source !== undefined && !CARD_SOURCES.has(entry.source))) return false;
  if (!/^[\w.-]{1,120}$/.test(entry.tmux)) return false;
  const file = fileOf(dir);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.old`); } catch { /* not there yet */ }
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), tmux: entry.tmux, state: entry.state, ...(entry.from ? { from: entry.from } : {}), ...(entry.source ? { source: entry.source } : {}) })}\n`, { mode: 0o600 });
    return true;
  } catch { return false; }
}
