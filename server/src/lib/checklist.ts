/**
 * The step checklist with Claude's details. Pure functions.
 *
 * A plain `- [ ] step` line stays a step, exactly as lib/plan.ts parsePlan counts it. Under a step, Claude may write
 * indented detail lines that say when the step falls, how it is done, who does it and how long it should take:
 *
 *   - [ ] Add the nightly cleanup script
 *     - When: after step 2
 *     - How: a bash script scripts/cleanup.sh, run by cron every night at 02:00
 *     - Who: Claude, with an Opus subagent writing its tests
 *     - ETA: 20 min
 */
import { ownerPattern } from './owner.js';

/** Claude's own lines for a step, '' when it wrote none. */
export interface StepClaude { when: string; how: string; who: string; eta: string }
export interface ChecklistStep {
  text: string;
  done: boolean;
  section?: string;
  claude: StepClaude;
  /** Claude's ETA line in minutes (parseMinutes), null without one. */
  estimateMin: number | null;
  /** The Who line names the owner and not Claude: the step waits on him, so it is left out of work estimates. */
  waitsOnOwner: boolean;
}
export interface ChecklistDoc { steps: ChecklistStep[]; done: number; total: number; percent: number; sections: Array<{ name: string; done: number; total: number }> }

const MAX_TEXT = 300;
const MAX_DETAIL = 400;

/** The same heading and step patterns as parsePlan, so both count the same steps. */
const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const STEP = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/;
/**
 * A detail line: optional bullet, the key (any case, bold or not: `ETA: x`, `**ETA:** x`, `**ETA**: x`), a colon, the
 * value. Groups: 1 indent, 2 emphasis before the key, 3 key, 4 emphasis after the key, 5 emphasis after the colon, 6 value.
 */
const DETAIL = /^(\s*)(?:[-*+]\s+)?([*_]{0,2})(when|how|who|eta|estimate|takes)([*_]{0,2})\s*:([*_]{0,2})\s*(.*)$/i;
const KEY: Record<string, keyof StepClaude> = { when: 'when', how: 'how', who: 'who', eta: 'eta', estimate: 'eta', takes: 'eta' };

/** Indent width of a line's leading whitespace (a tab counts as 4). */
function indentOf(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === '\t') n += 4;
    else if (/\s/.test(c)) n += 1;
    else break;
  }
  return n;
}

export function parseChecklist(md: string): ChecklistDoc {
  const steps: ChecklistStep[] = [];
  const sections = new Map<string, { done: number; total: number }>();
  let section: string | undefined;
  let cur: { step: ChecklistStep; indent: number } | null = null;
  for (const line of md.split(/\r?\n/)) {
    const h = HEADING.exec(line);
    if (h) { section = h[1].trim(); cur = null; continue; }
    const m = STEP.exec(line);
    if (m) {
      const done = m[2].toLowerCase() === 'x';
      const step: ChecklistStep = { text: m[3].trim().slice(0, MAX_TEXT), done, section, claude: { when: '', how: '', who: '', eta: '' }, estimateMin: null, waitsOnOwner: false };
      steps.push(step);
      if (section) {
        const s = sections.get(section) ?? { done: 0, total: 0 };
        s.total++; if (done) s.done++;
        sections.set(section, s);
      }
      cur = { step, indent: indentOf(m[1]) };
      continue;
    }
    if (!cur || !line.trim()) continue; // blank lines don't end a step
    const indent = indentOf(line);
    const d = DETAIL.exec(line);
    if (d && indent > cur.indent) {
      let value = d[6].trim();
      // `**ETA: 20 min**`: the bold opened before the key closes after the value.
      if (d[2] && !d[4] && !d[5]) value = value.replace(/\s*[*_]{1,2}$/, '');
      const key = KEY[d[3].toLowerCase()];
      const c = cur.step.claude;
      if (value) c[key] = (c[key] ? `${c[key]} ${value}` : value).slice(0, MAX_DETAIL);
      continue;
    }
    if (indent <= cur.indent) cur = null; // any other line at or left of the step's indent ends it
  }
  for (const s of steps) {
    s.estimateMin = parseMinutes(s.claude.eta);
    s.waitsOnOwner = waitsOnOwner(s.claude.who);
  }
  const done = steps.filter((s) => s.done).length;
  return {
    steps, done, total: steps.length, percent: steps.length ? Math.round((done / steps.length) * 100) : 0,
    sections: [...sections.entries()].map(([name, v]) => ({ name, ...v })),
  };
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;
/** A number (or a range a-b, a–b, a to b: the larger end counts), then an optional unit that isn't the start of a longer word. */
const TOKEN = new RegExp(String.raw`${NUM}(?:\s*(?:-|–|to)\s*${NUM})?\s*(hours?|hrs?|h|days?|d|minutes?|mins?|m|seconds?|secs?|s)?(?![a-z])`, 'gi');

/**
 * Minutes in an ETA line: `10 min` 10, `1 h 30 min` 90, `1h30` 90, `1.5 h` 90, `90` 90, `10-15 min` 15, `2 days` 960 (a
 * work day is 8 h), `20 min (plus 5 min review)` 20. Only the text before the first `(`, `;` or `,` counts; a number
 * without a unit is minutes. Rounded, at least 1; null when there is no number (`soon`).
 */
export function parseMinutes(s: string): number | null {
  const head = s.split(/[(;,]/)[0];
  let total = 0;
  let any = false;
  for (const m of head.matchAll(TOKEN)) {
    const n = Number(m[2] ?? m[1]);
    if (!Number.isFinite(n)) continue;
    const unit = (m[3] ?? '').toLowerCase();
    const per = /^h/.test(unit) ? 60 : /^d/.test(unit) ? 480 : /^s/.test(unit) ? 1 / 60 : 1;
    total += n * per;
    any = true;
  }
  return any ? Math.max(1, Math.round(total)) : null;
}

/** `Who: the owner` (and no Claude in the line): a step that waits on the owner, not on Claude's work. */
export function waitsOnOwner(who: string): boolean {
  return new RegExp(`\\b${ownerPattern()}\\b`, 'i').test(who) && !/\bclaude\b/i.test(who);
}
