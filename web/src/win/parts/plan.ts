import { nameOfDiagramPath } from '../diagramRequests';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { openPanel } from '../../layout/dock';
import type { Idea } from './ideas';
import { inCategory, type IdeaSort } from './ideaView';

/**
 * The Plan window: the project's roadmap board and its
 * requirements, which the server keeps in <project>/.codeworks/plan/board.md and requirements.md, with the Idea column
 * read from <project>/.codeworks/ideas.md (the Future ideas list). These types mirror the server's answers
 * (server/src/routes/plan.ts).
 */

export type Column = 'idea' | 'planned' | 'building' | 'done';
export type BoardColumn = Exclude<Column, 'idea'>;
export const COLUMNS: readonly Column[] = ['idea', 'planned', 'building', 'done'];
export const COLUMN_LABEL: Record<Column, string> = { idea: 'Idea', planned: 'Planned', building: 'Building', done: 'Done' };

export interface PlanLink { kind: 'diagram' | 'file' | 'session'; target: string }
export interface Card {
  /** Names the card's content: with its column and place it aims a change at exactly this card. */
  key: string;
  title: string;
  /** The note line as written, without the _ or * around it (its milestone part included); '' when there is none. */
  note: string;
  by: string | null;
  added: string | null;
  kept: string | null;
  size: string | null;
  milestone: string | null;
  links: PlanLink[];
  /** The text after the link lines. */
  details: string;
  /** Ids ("R3", or "#2" for an unnumbered one by its place) of the requirements that link to this card. */
  requirements: string[];
}
export interface Milestone { key: string; title: string; due: string | null; note: string; details: string }
export type ReqStatus = 'met' | 'not met' | 'unclear';
export interface Requirement {
  key: string;
  /** "R3"; null when its heading has no number. */
  id: string | null;
  title: string;
  /** Written by Claude only (Check the work); null: not checked yet. */
  status: ReqStatus | null;
  checked: string | null;
  reason: string;
  /** Titles of the cards it is linked to. */
  features: string[];
  details: string;
  /** Feature titles that match no card on the board and no idea. */
  missing: string[];
}
/** What a file has that the window can't show as cards (as Future ideas reports it). */
export interface Notice {
  loose: { lines: number; where: string; first: string } | null;
  stray: { line: number; kind: 'code' | 'comment'; text: string; count: number; where: string | null } | null;
  /** Headings of sections the window doesn't show; their lines are kept as they are. */
  other: string[];
}
export interface PlanState {
  project: string;
  /** Of all three files together: the poll's change check. */
  hash: string;
  ideas: { path: string; exists: boolean; hash: string | null; mine: Idea[]; suggested: Idea[]; notice: Notice; error?: string };
  board: { path: string; exists: boolean; hash: string | null; milestones: Milestone[]; planned: Card[]; building: Card[]; done: Card[]; notice: Notice; error?: string };
  requirements: { path: string; exists: boolean; hash: string | null; items: Requirement[]; notice: Notice; error?: string };
  /** Every diagram and file link on the board: there, missing, or pointing outside the project. */
  links: Record<string, 'ok' | 'missing' | 'outside'>;
  /** Project-relative path of the ideas.md backup made at the first open, or null. */
  backup: string | null;
  /** A change's answer: the version it replaced, which planUndo puts back. */
  undo?: { file: 'board' | 'requirements' | 'ideas'; version: string; hash: string };
  /** A side note from the change ("Renamed the feature in 2 requirements too."). */
  note?: string;
}

export type CardAt =
  | { column: BoardColumn; index: number; key: string }
  | { column: 'idea'; group: 'mine' | 'suggested'; index: number; key: string };
export interface ItemAt { index: number; key: string }
export interface CardFields { title: string; details: string; size: string; milestone?: string; links?: PlanLink[] }
export interface MilestoneFields { title: string; due: string; details: string }
export interface RequirementFields { title: string; details: string; features: string[] }
export type PlanChange =
  | { op: 'card.add'; column: Column; fields: CardFields }
  | { op: 'card.edit'; at: CardAt; fields: CardFields }
  | { op: 'card.remove'; at: CardAt }
  | { op: 'card.move'; at: CardAt; to: Column; index: number }
  | { op: 'idea.keep' | 'idea.drop'; at: CardAt }
  | { op: 'milestone.add'; fields: MilestoneFields }
  | { op: 'milestone.edit'; at: ItemAt; fields: MilestoneFields }
  | { op: 'milestone.remove'; at: ItemAt }
  | { op: 'milestone.move'; at: ItemAt; dir: 'up' | 'down' }
  | { op: 'req.add'; fields: RequirementFields }
  | { op: 'req.edit'; at: ItemAt; fields: RequirementFields }
  | { op: 'req.remove'; at: ItemAt }
  | { op: 'req.move'; at: ItemAt; dir: 'up' | 'down' };

/** The Requirement form that is open (the window keeps its text across a reload): what it is for, and after a clash the requirement as it is on disk now (null: gone). */
export type ReqDraft =
  | { mode: 'add'; fields: RequirementFields }
  | { mode: 'edit'; at: ItemAt; orig: { key: string; id: string | null; title: string; details: string; features: string[]; checked: boolean }; fields: RequirementFields; clash?: RequirementFields | null; big?: true };
/** The Milestone form that is open: a new one, or the one at `at` (`orig`: its key and name when the form was opened, to find it again; `base`: the fields it was opened with, to tell something was typed). */
export interface MsDraft { at?: ItemAt; orig?: { key: string; title: string }; fields: MilestoneFields; base: MilestoneFields; clash?: MilestoneFields | null; big?: true }

export const LIMITS = { title: 200, size: 80, details: 20_000, milestone: 200, link: 500, links: 30, features: 50 } as const;

const enc = encodeURIComponent;
export const planUrl = (project: string, hashOnly = false) => `/api/plan?project=${enc(project)}${hashOnly ? '&hashOnly=1' : ''}`;
export const downloadUrl = (project: string, file: 'board' | 'requirements') => `/api/plan/download?project=${enc(project)}&file=${file}`;
export const planChange = (project: string, change: PlanChange) => api<PlanState>('/api/plan/change', { body: { project, change } });
export const planUndo = (project: string, u: NonNullable<PlanState['undo']>) => api<PlanState>('/api/plan/undo', { body: { project, ...u } });
export const planLoad = (project: string, file: 'board' | 'requirements', text: string) => api<PlanState>('/api/plan/load', { body: { project, file, text } });

/** How often an open window checks the files for changes made on disk (as Future ideas and the Notepad do). */
export const POLL_MS = 5000;

/** Where a card is aimed, for a change. */
export const boardAt = (column: BoardColumn, index: number, card: Pick<Card, 'key'>): CardAt => ({ column, index, key: card.key });
export const ideaAt = (group: 'mine' | 'suggested', index: number, idea: Pick<Idea, 'key'>): CardAt => ({ column: 'idea', group, index, key: idea.key });

/** Open a diagram link in the worksheet's Flowchart window (one is added, floating, if there is none); a file that isn't one of its diagrams opens in Files. */
export function openDiagram(project: string, rel: string): void {
  const path = rel.replace(/^\.\//, '');
  if (nameOfDiagramPath(path)) openPanel('flowchart', { project, path });
  else openLinkedFile(project, rel);
}
/** Open a file link (project-relative) in the worksheet's Files window (one is added, floating, if there is none). */
export function openLinkedFile(project: string, rel: string): void {
  openPanel('files', { cwd: project, path: `${project}/${rel.replace(/^\.\//, '')}` });
}

/**
 * The project's plan: read when the window opens, and again within POLL_MS whenever one of its files changes on disk
 * (Claude moved a card, or another window did), checked by the combined hash while the page is showing; until a first
 * read succeeds, each check reads again. `onDisk` is told when a change made elsewhere came in. `change` runs one call
 * and shows the state it answers; no check runs meanwhile, and an answer that comes back after a newer read or change,
 * or after the project changed, is dropped. (The same rules as useIdeas in ./ideas.ts.)
 */
export function usePlan(project: string, { onDisk }: { onDisk?: () => void } = {}) {
  const [state, setState] = useState<{ project: string; data: PlanState | null; error: string }>({ project, data: null, error: '' });
  const seq = useRef(0);
  const pending = useRef(0);
  const reading = useRef(0);
  const shown = useRef<{ project: string; hash: string } | null>(null);
  const now = useRef(project);
  now.current = project;
  const told = useRef(onDisk);
  told.current = onDisk;
  const show = useCallback((data: PlanState) => { shown.current = { project, hash: data.hash }; setState({ project, data, error: '' }); }, [project]);

  const reload = useCallback(async (): Promise<PlanState | null> => {
    const n = ++seq.current;
    reading.current++;
    try {
      const data = await api<PlanState>(planUrl(project));
      if (n === seq.current) show(data);
      return data;
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ project, data: cur.project === project ? cur.data : null, error: (e as Error).message }));
      return null;
    } finally { reading.current--; }
  }, [project, show]);

  /** Run one call that answers the plan (a change, an undo, a load) and show what it answers. */
  const change = useCallback(async (call: () => Promise<PlanState>): Promise<PlanState> => {
    pending.current++;
    seq.current++;
    try {
      const data = await call();
      if (now.current !== project) return data;
      seq.current++;
      show(data);
      return data;
    } finally { pending.current--; }
  }, [project, show]);

  useEffect(() => { shown.current = null; void reload(); }, [reload]);
  useEffect(() => {
    const h = setInterval(() => {
      const was = shown.current;
      if (document.visibilityState !== 'visible' || pending.current) return;
      if (!was || was.project !== project) { if (!reading.current) void reload(); return; }
      const n = seq.current;
      void api<{ hash: string }>(planUrl(project, true)).then(async (r) => {
        if (n !== seq.current || pending.current || r.hash === was.hash) return;
        const data = await reload();
        if (data && data.hash !== was.hash && shown.current?.hash === data.hash) told.current?.();
      }).catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(h);
  }, [project, reload]);

  const mine = state.project === project;
  return { data: mine ? state.data : null, error: mine ? state.error : '', reload, change };
}

/* ---------------- the board's filters, moves and notices (pure; tested in plan.test.ts) ---------------- */

/**
 * The board's filters: milestone is 'all', 'none' (cards with no milestone) or 'm:<milestone title>'; a search over titles and
 * details; Claude's suggestions on or off. The Idea column's own two: `category` and `sort`, as in ideaView.ts.
 */
export interface PlanFilter { milestone: string; q: string; suggestions: boolean; category: string; sort: IdeaSort }
export const DEFAULT_FILTER: PlanFilter = { milestone: 'all', q: '', suggestions: true, category: 'all', sort: 'mine' };
export const milestoneValue = (title: string) => `m:${title}`;

/** The server's name match (server/src/lib/planFile.ts sameName): case and runs of spaces don't matter. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
export const sameName = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && oneLine(a).toLowerCase() === oneLine(b).toLowerCase();

/** Does this card or idea show under the filter? Ideas have no milestone, so a milestone filter never hides them; only they have a category. */
export function matchesFilter(item: { title: string; details: string; milestone?: string | null }, f: PlanFilter, isIdea = false): boolean {
  const q = f.q.trim().toLowerCase();
  if (q && !item.title.toLowerCase().includes(q) && !item.details.toLowerCase().includes(q)) return false;
  if (isIdea) return inCategory(item.title, f.category);
  if (f.milestone === 'all') return true;
  if (f.milestone === 'none') return !item.milestone;
  return f.milestone.startsWith('m:') ? sameName(item.milestone, f.milestone.slice(2)) : true;
}

/** Each milestone with how many cards are in it and how many of those are done. */
export function milestoneStats(p: PlanState): Array<{ milestone: Milestone; index: number; total: number; done: number }> {
  return p.board.milestones.map((m, index) => {
    const all = [...p.board.planned, ...p.board.building, ...p.board.done].filter((c) => sameName(c.milestone, m.title));
    return { milestone: m, index, total: all.length, done: p.board.done.filter((c) => sameName(c.milestone, m.title)).length };
  });
}

/** The requirement a card's chip ("R3", "#2") names; null when the file has none by that name. */
export function requirementOf(p: PlanState, id: string): Requirement | null {
  return p.requirements.items.find((r, i) => (r.id ?? `#${i + 1}`) === id) ?? null;
}

/**
 * Where a card lands when dropped in a column. `visible`: the real places (in the full list) of the cards the filters
 * show; `slot`: the gap among them the pointer is in (0 to visible.length); `full`: the column's whole length; `from`:
 * the card's own place when it comes from this same column. The answer is the index after the card is taken out, as
 * card.move wants it; a gap past the last shown card is the end of the whole column.
 */
export function dropIndex(visible: readonly number[], slot: number, full: number, from: number | null): number {
  const real = slot < visible.length ? visible[Math.max(0, slot)] : full;
  return from !== null && from < real ? real - 1 : real;
}
/** The index card.move wants to put the card at place `i` one shown card up or down (the neighbour among `visible`); null at the end. */
export function stepIndex(visible: readonly number[], i: number, dir: 'up' | 'down'): number | null {
  if (dir === 'up') { const before = visible.filter((v) => v < i); return before.length ? before[before.length - 1] : null; }
  const after = visible.find((v) => v > i);
  return after === undefined ? null : after;
}

/** An idea as the board's card view has it (it has no milestone, links or requirements), so one card view shows both. */
export const ideaAsCard = (i: Idea): Card => ({ key: i.key, title: i.title, note: i.note, by: i.by, added: i.added, kept: i.kept, size: i.size, milestone: null, links: [], details: i.details, requirements: [] });

/** Where a card is in the plan: its column (Idea: also whose list), its place and the card. */
export interface CardFound { column: Column; group: 'mine' | 'suggested' | null; index: number; card: Card }
/** The card an edit was opened on, as far as it can be told again. */
export interface CardBefore { title: string; key: string; by?: string | null; added?: string | null; kept?: string | null }

/** The card's address for a change. */
export const atOfFound = (f: CardFound): CardAt => (f.column === 'idea' ? ideaAt(f.group ?? 'mine', f.index, f.card) : boardAt(f.column, f.index, f.card));

/**
 * Where a card is now after the plan changed under an edit, in any column (the Idea column too, so a card Claude moved
 * reads as moved and not as gone): the same card unchanged (only moved), nearest to where it was (`near`); else the one
 * card with its title, added by the same one on the same day (as ideas.ts findAgain). null when there is none, or more
 * than one (it was removed, renamed or copied on disk), so an edit never lands on another card with the same title.
 */
export function findCardAgain(p: PlanState, before: CardBefore, near?: { column: Column; index: number }): CardFound | null {
  const all: CardFound[] = [
    ...(['planned', 'building', 'done'] as const).flatMap((column) => p.board[column].map((card, index): CardFound => ({ column, group: null, index, card }))),
    ...p.ideas.mine.map((idea, index): CardFound => ({ column: 'idea', group: 'mine', index, card: ideaAsCard(idea) })),
    ...p.ideas.suggested.map((idea, index): CardFound => ({ column: 'idea', group: 'suggested', index, card: ideaAsCard(idea) })),
  ];
  const away = (x: CardFound) => (near ? (x.column === near.column ? 0 : 100_000) + Math.abs(x.index - near.index) : 0);
  const same = all.filter((x) => x.card.key === before.key);
  if (same.length) return same.reduce((a, b) => (away(b) < away(a) ? b : a));
  const like = all.filter((x) => x.card.title === before.title && x.card.by === (before.by ?? null) && x.card.added === (before.added ?? null) && x.card.kept === (before.kept ?? null));
  return like.length === 1 ? like[0] : null;
}

/** Where a requirement is now after the file changed under an edit: the same one (key, nearest to `near`), else the one with its number, else the one with its title; null when it can't be told. (Claude's status line is part of a requirement's key, so a check changes it.) */
export function findRequirementAgain(items: Requirement[], before: { key: string; id: string | null; title: string }, near: number): number | null {
  const at = (ok: (r: Requirement) => boolean) => items.flatMap((r, k) => (ok(r) ? [k] : []));
  const same = at((r) => r.key === before.key);
  if (same.length) return same.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
  const byId = before.id ? at((r) => r.id === before.id) : [];
  if (byId.length === 1) return byId[0];
  const byTitle = at((r) => r.title === before.title);
  return byTitle.length === 1 ? byTitle[0] : null;
}

/** Where a milestone is now: the same one (key, nearest to `near`), else the one with its name (as the server matches names); null when it can't be told. */
export function findMilestoneAgain(list: Milestone[], before: { key: string; title: string }, near: number): number | null {
  const at = (ok: (m: Milestone) => boolean) => list.flatMap((m, k) => (ok(m) ? [k] : []));
  const same = at((m) => m.key === before.key);
  if (same.length) return same.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
  const like = at((m) => sameName(m.title, before.title));
  return like.length === 1 ? like[0] : null;
}

/** A card's fields as an edit sends them (milestone '' is none). */
export function fieldsOf(card: Card, links: PlanLink[] = card.links): CardFields {
  return { title: card.title, details: card.details, size: card.size ?? '', milestone: card.milestone ?? '', links };
}

/** Which plan file a text is, from its "# " headings (outside code blocks and comments); null when it is both or neither. */
export function guessPlanFile(text: string): 'board' | 'requirements' | null {
  let fence: string | null = null;
  let comment = false;
  const heads: string[] = [];
  for (const raw of (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (comment) { if (line.includes('-->')) comment = false; continue; }
    if (fence) { if (line.startsWith(fence)) fence = null; continue; }
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) { fence = f[1]; continue; }
    if (line.startsWith('<!--')) { if (!line.includes('-->')) comment = true; continue; }
    const h = /^#\s+(.+)$/.exec(line);
    if (h) heads.push(h[1].toLowerCase().replace(/[^a-z ]/g, '').trim());
  }
  const board = heads.some((h) => /^(milestones?|planned|building|done)\b/.test(h));
  const req = heads.some((h) => /^requirements?\b/.test(h));
  return board && !req ? 'board' : req && !board ? 'requirements' : null;
}

/** What the window says of what a file has that it can't show as cards (worded as Future ideas words it). `what`: "the board", "the requirements", "the ideas list". */
export function noticeLines(n: Notice, what: string): string[] {
  const out: string[] = [];
  const cap = what[0].toUpperCase() + what.slice(1);
  if (n.loose) {
    const one = n.loose.lines === 1;
    out.push(`${one ? 'A line' : `${n.loose.lines} lines`} in ${what} ${one ? "isn't an item, so it doesn't" : "aren't items, so they don't"} show here: each one starts with a "## " heading.`
      + ` The first, ${n.loose.where}: "${n.loose.first}". Ask Claude to make ${one ? 'it an item' : 'them items'}.`);
  }
  if (n.stray) {
    const s = n.stray;
    out.push(`${cap} has ${s.kind === 'code' ? 'a code block' : 'a comment'} opened at line ${s.line}${s.where ? ` (${s.where})` : ''} and never closed ("${s.text}"), so the text after it is read as plain text`
      + `${s.count > 1 ? ` (${s.count} like it in all)` : ''}. A change that would close it is refused until you close it: ask Claude, or edit the file.`);
  }
  if (n.other.length) {
    const named = n.other.slice(0, 10).join(', ') + (n.other.length > 10 ? ` and ${n.other.length - 10} more` : '');
    out.push(`${cap} also has ${n.other.length === 1 ? 'a section' : 'sections'} this window doesn't show (${named}); ${n.other.length === 1 ? 'it stays' : 'they stay'} as written.`);
  }
  return out;
}

/** The last part of a path, for a chip. */
export const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
