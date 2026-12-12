import { requirementOf, type Card, type PlanState, type Requirement } from './plan';

/**
 * The texts the Plan window's Claude buttons put in the message box:
 * Hand to Claude on a board card, Check the work (every requirement) and Check this one. They are pure functions so they
 * can be tested word for word. None of them contains the word "go": the owner adds that himself, and a text the window
 * inserts never counts as one (CLAUDE.md, the go rule). The files are named by the full paths the server reports
 * (plan.board.path, plan.requirements.path), since the session's folder may be a subfolder of the project.
 */

/** Today's date where the browser is, as YYYY-MM-DD (not the UTC date: a check made at 9 pm is dated that day). */
export function today(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "R3", or "#2" for a requirement with no number (its place in the file), as the board's chips name it. */
export function reqLabel(r: Pick<Requirement, 'id'>, index: number): string { return r.id ?? `#${index + 1}`; }

/** The requirement's heading rebuilt from its number and title, without the "## ": "R3. title", or just the title when it has no number (the file's own spacing may differ). */
function reqName(r: Pick<Requirement, 'id' | 'title'>): string { return r.id ? `${r.id}. ${r.title}` : r.title; }

/** The status line Claude writes under a requirement's heading; `met` is the example, any of the three goes there. */
const statusLine = (today: string) => `_Status: met · checked ${today} · <one-line reason naming the file that shows it>_`;
const WORDS = 'Write "met", "not met" or "unclear" in place of "met".';

/**
 * Hand to Claude: build this board card. Names the card and its milestone and size, its details, its diagram and file
 * links, the requirements that point at it (the ones its chips show, found the way the chips find them: by their ids),
 * and how to keep the board current.
 */
export function handText(card: Card, plan: PlanState): string {
  const lines: string[] = [`Let's build this feature from the Plan board (${plan.board.path}): ${card.title}`];
  const facts = [card.milestone ? `Milestone: ${card.milestone}.` : '', card.size ? `Size: ${card.size}.` : ''].filter(Boolean);
  if (facts.length) lines.push(facts.join(' '));
  const details = card.details.trim();
  if (details) lines.push('', details);

  const links = card.links.filter((l) => l.kind === 'diagram' || l.kind === 'file').map((l) => `${l.kind} ${l.target}`);
  const reqs = card.requirements.flatMap((id) => { const r = requirementOf(plan, id); return r ? [`- ${id}. ${r.title}`] : []; });
  if (links.length || reqs.length) lines.push('');
  if (links.length) lines.push(`Linked: ${links.join('; ')}`);
  if (reqs.length) lines.push(`It has to meet these requirements (${plan.requirements.path}):`, ...reqs);

  lines.push('', `Keep the board current as you work: when you start, move its "## ${card.title}" section under "# Building"; when it is built and tested, move it under "# Done" (move the whole section, change nothing else).${reqs.length ? ' Then check it against the requirements above.' : ''}`);
  return lines.join('\n').trim();
}

/** Check the work: check the code against every requirement and write each one's status line. `file`: the requirements file's path (plan.requirements.path). */
export function checkAllText(today: string, file: string): string {
  return [
    `Please check the work against every requirement in ${file}.`,
    '',
    'For each requirement, look at the code and decide whether it is met, not met or unclear. Then write this line right under its "## " heading, replacing an earlier status line if it has one:',
    statusLine(today),
    WORDS,
    '',
    'Change nothing else in that file, and change no code while you are checking.',
    '',
    'When you are done, end with the counts: how many requirements are met, how many are not met and how many are unclear.',
  ].join('\n');
}

/** Check this one: the same for one requirement, named by its number and title. `file`: the requirements file's path. */
export function checkOneText(req: Pick<Requirement, 'id' | 'title'>, today: string, file: string): string {
  return [
    `Please check the work against this requirement in ${file}: ${reqName(req)}`,
    '',
    'Look at the code and decide whether it is met, not met or unclear. Then write this line right under its "## " heading, replacing an earlier status line if it has one:',
    statusLine(today),
    WORDS,
    '',
    'Change nothing else in that file, and change no code while you are checking.',
    '',
    'When you are done, end with the result: met, not met or unclear, and why.',
  ].join('\n');
}

/** "4 met · 1 not met · 2 unclear · 3 not checked" (a part with none is left out); "No requirements yet" when there are none. */
export function statusSummary(items: Pick<Requirement, 'status'>[]): string {
  if (!items.length) return 'No requirements yet';
  const n = (s: Requirement['status']) => items.filter((r) => r.status === s).length;
  return [[n('met'), 'met'], [n('not met'), 'not met'], [n('unclear'), 'unclear'], [n(null), 'not checked']]
    .filter(([c]) => c !== 0).map(([c, w]) => `${c} ${w}`).join(' · ');
}
