import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Menu, MenuDivider, MenuItem, MenuList, MenuPopover,
  MenuTrigger, MessageBar, MessageBarActions, MessageBarBody, ProgressBar, Text, Textarea, Tooltip, makeStyles, mergeClasses, shorthands, tokens,
} from '@fluentui/react-components';
import {
  Add16Regular, ArrowDown16Regular, ArrowUp16Regular, Checkmark16Regular, Delete16Regular, Dismiss16Regular, Edit16Regular, MoreHorizontal16Regular,
  Open16Regular, Send16Regular,
} from '@fluentui/react-icons';
import { openTerminal } from '../../layout/dock';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { RichText } from '../views';
import { VIEWS } from '../workbook';
import { useDiscardGuard, type FormFields } from './PlanCardDialog';
import { putInMessageBox } from './messageBox';
import { sendText } from './ideas';
import { IdeaViewPicks } from './IdeaViewPicks';
import { arrange, isPlainView, type IdeaViewChoice } from './ideaView';
import {
  COLUMN_LABEL, COLUMNS, atOfFound, baseName, boardAt, dropIndex, fieldsOf, findCardAgain, findMilestoneAgain, ideaAsCard, ideaAt, matchesFilter, milestoneStats, milestoneValue,
  openDiagram, openLinkedFile, requirementOf, sameName, stepIndex,
  type Card, type CardAt, type Column, type ItemAt, type Milestone, type MilestoneFields, type MsDraft, type PlanChange, type PlanFilter, type PlanLink, type PlanState,
} from './plan';
import { handText } from './planText';

/**
 * The Plan window's Board tab: the milestones with their progress, then four columns,
 * Idea, Planned, Building and Done. A card moves by dragging it (a line shows where it will land) or without a mouse, from
 * its menu (Move to…, Move up, Move down) or with Alt and the arrow keys. A card opens on a click to its details, links and
 * buttons. Every change goes through `change` (which says what went wrong) or `tryChange` (for a dialog, which shows it itself).
 */

export type ChangeFn = (c: PlanChange, label?: string) => Promise<PlanState | null>;
/**
 * A refused change: `error` is what to show (the reason, then what to do), `reason` the reason alone; `stale` that it was
 * aimed at something that changed on disk meanwhile (409), `fresh` the plan read again after a refusal (null: it couldn't be).
 */
export type TryFn = (c: PlanChange, label?: string) => Promise<
  { ok: true; state: PlanState } | { ok: false; error: string; reason: string; warn: boolean; stale: boolean; fresh: PlanState | null }>;
/** What the window's edit dialog is opened with: the card, where it is and its fields. */
export interface EditTarget { column: Column; at: CardAt; card: Card; fields: FormFields }

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', height: '100%', minHeight: 0 },
  strip: { display: 'flex', gap: '8px', alignItems: 'stretch', padding: '8px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, overflowX: 'auto', flexWrap: 'nowrap' },
  ms: {
    flex: '0 0 auto', width: '190px', display: 'grid', gap: '3px', padding: '6px 8px', margin: 0, textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase200,
    color: 'inherit', background: tokens.colorNeutralBackground2, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px', cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '1px' },
  },
  msOn: { ...shorthands.borderColor(VIEWS.plan.color), ...shorthands.borderWidth('2px'), padding: '5px 7px' },
  msTitle: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  body: { overflow: 'auto', padding: '8px 10px 12px', minHeight: 0 },
  cols: { display: 'grid', gap: '8px', alignItems: 'start' },
  col: {
    display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0, minHeight: '140px', padding: '6px', borderRadius: '8px', background: tokens.colorNeutralBackground2,
    border: `2px solid transparent`,
  },
  colOver: { ...shorthands.borderColor(VIEWS.plan.color) },
  colHead: { display: 'flex', alignItems: 'center', gap: '6px', padding: '0 2px 2px' },
  count: { color: tokens.colorNeutralForeground3, fontVariantNumeric: 'tabular-nums', fontSize: tokens.fontSizeBase200 },
  card: {
    display: 'flex', flexDirection: 'column', borderRadius: '6px', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0,
    ':hover': { ...shorthands.borderColor(tokens.colorNeutralStroke1) },
  },
  cardRow: { display: 'flex', alignItems: 'flex-start', gap: '2px', minWidth: 0 },
  suggestTools: { display: 'flex', flexWrap: 'wrap', gap: '3px', padding: '0 8px 6px' },
  suggested: { border: `1px dashed ${tokens.colorNeutralStroke1}` },
  dragging: { opacity: 0.45 },
  main: {
    flex: '1 1 auto', minWidth: 0, display: 'grid', gap: '3px', padding: '6px 6px 6px 8px', borderRadius: '6px', cursor: 'pointer', textAlign: 'left',
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  title: { fontWeight: tokens.fontWeightSemibold, overflowWrap: 'anywhere', fontSize: tokens.fontSizeBase300 },
  note: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '3px' },
  chip: {
    display: 'inline-flex', alignItems: 'center', gap: '3px', maxWidth: '100%', padding: '0 6px', borderRadius: '9px', fontSize: tokens.fontSizeBase100, lineHeight: '16px',
    background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  chipMs: { background: tokens.colorBrandBackground2, color: tokens.colorBrandForeground2 },
  chipStruck: { textDecorationLine: 'line-through', color: tokens.colorNeutralForeground3 },
  met: { background: tokens.colorPaletteGreenBackground2, color: tokens.colorPaletteGreenForeground2 },
  notMet: { background: tokens.colorPaletteRedBackground2, color: tokens.colorPaletteRedForeground2 },
  unclear: { background: tokens.colorPaletteYellowBackground2, color: tokens.colorPaletteYellowForeground2 },
  cardTools: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', padding: '3px 3px 3px 0', flexShrink: 0 },
  dropLine: { height: '3px', borderRadius: '2px', background: VIEWS.plan.color, margin: '0 2px', flexShrink: 0 },
  placeholder: { padding: '10px 6px', textAlign: 'center', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, border: `1px dashed ${tokens.colorNeutralStroke2}`, borderRadius: '6px' },
  group: { display: 'grid', gap: '6px', marginTop: '4px', paddingTop: '6px', borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  detail: { display: 'grid', gap: '10px', minWidth: 0 },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  linkRow: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
  msRow: { display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 6px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}` },
});

/** One card on the board, with where it is. */
interface Item { rowKey: string; column: Column; group: 'mine' | 'suggested' | null; index: number; card: Card; suggested: boolean }
const atOf = (it: Item): CardAt => (it.column === 'idea' ? ideaAt(it.group ?? 'mine', it.index, it.card) : boardAt(it.column, it.index, it.card));
const fieldsFor = (it: Item): FormFields => ({ title: it.card.title, details: it.card.details, size: it.card.size ?? '', milestone: it.card.milestone ?? '', links: it.card.links });

/** The columns' items, each with a row key (its column, content and which of several identical ones it is). */
function itemsOf(p: PlanState): Record<Column, Item[]> {
  const seen = new Map<string, number>();
  const make = (column: Column, group: Item['group'], card: Card, index: number, suggested: boolean): Item => {
    const base = `${column}:${group ?? ''}:${card.key}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { rowKey: `${base}#${n}`, column, group, index, card, suggested };
  };
  return {
    idea: [...p.ideas.mine.map((i, k) => make('idea', 'mine', ideaAsCard(i), k, false)), ...p.ideas.suggested.map((i, k) => make('idea', 'suggested', ideaAsCard(i), k, true))],
    planned: p.board.planned.map((c, k) => make('planned', null, c, k, false)),
    building: p.board.building.map((c, k) => make('building', null, c, k, false)),
    done: p.board.done.map((c, k) => make('done', null, c, k, false)),
  };
}

/** A requirement's chip: "R1", coloured by its status, with a symbol too (colour is never the only sign). */
function ReqChip({ plan, id }: { plan: PlanState; id: string }) {
  const s = useStyles();
  const r = requirementOf(plan, id);
  const st = r?.status ?? null;
  const word = st ?? 'not checked yet';
  return (
    <span className={mergeClasses(s.chip, st === 'met' && s.met, st === 'not met' && s.notMet, st === 'unclear' && s.unclear)} data-testid="plan-req-chip" data-status={st ?? 'unchecked'} title={`${id}: ${word}${r ? ` (${r.title})` : ''}`} aria-label={`Requirement ${id}: ${word}`}>
      {id} {st === 'met' ? '✓' : st === 'not met' ? '✗' : st === 'unclear' ? '?' : '○'}
    </span>
  );
}

/** What a link chip says and whether it is struck through (a file or diagram that isn't there, or is outside the project). */
function linkState(plan: PlanState, l: PlanLink, sessions: SessionView[]): { text: string; bad: boolean; note: string } {
  if (l.kind === 'session') {
    const s = sessions.find((x) => x.tmux === l.target);
    const running = !!s && s.status !== 'done' && s.status !== 'failed';
    return { text: s?.name ?? l.target, bad: false, note: s ? (running ? 'running' : 'ended') : 'not running' };
  }
  // A link the server has no word on is never opened.
  const st = plan.links[l.target];
  return { text: baseName(l.target), bad: st !== 'ok', note: st === 'missing' ? 'not found' : st === 'outside' ? 'outside the project' : st === undefined ? 'not checked yet' : '' };
}

/** What the Milestones dialog is given to keep its open form (Plan keeps it across a reload). */
export interface MilestoneForm {
  open: boolean; setOpen(v: boolean): void; draft: MsDraft | null; setDraft(d: MsDraft | null): void; typed(fields: MilestoneFields): void;
  /** The text typed so far (the window keeps it apart from `draft`, which is the form as it was opened): a dialog that comes back mid-typing starts from it. */
  typedNow(): MilestoneFields | null;
}

export default function PlanBoard({ session, project, plan, filter, setFilter, change, tryChange, fresh, say, busy, onAdd, onEdit, milestoneForm, undoBar }: {
  session: SessionView; project: string; plan: PlanState; filter: PlanFilter; setFilter(f: PlanFilter): void;
  change: ChangeFn; tryChange: TryFn; say(intent: 'success' | 'error' | 'info' | 'warning', text: string): void; busy: boolean;
  /** Reads the plan again now (null: it couldn't be read). */
  fresh(): Promise<PlanState | null>;
  onAdd(column: Column): void; onEdit(t: EditTarget): void;
  milestoneForm: MilestoneForm;
  /** The window's Undo note, shown in the Milestones dialog while it is open (the one at the top is behind it). */
  undoBar: ReactNode;
}) {
  const s = useStyles();
  const sessions = useApp((a) => a.sessions);
  const items = useMemo(() => itemsOf(plan), [plan]);
  const stats = useMemo(() => milestoneStats(plan), [plan]);
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ kind: 'remove' | 'drop'; item: Item } | null>(null);
  const [over, setOver] = useState<{ column: Column; slot: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const drag = useRef<Item | null>(null);
  const [refocus, setRefocus] = useState<{ column: Column; key: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(4);
  // Four columns side by side; two rows of two (or one column) in a narrow window.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const fit = () => { const w = el.clientWidth; if (w) setCols(w < 420 ? 1 : w < 760 ? 2 : 4); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Which items show under the filters, per column, and in what order; each item keeps its real place in the list (`index`).
  // The Idea column's slots (where a drop can land) are the owner's ideas only.
  const ideaView: IdeaViewChoice = { category: filter.category, sort: filter.sort };
  /** The Idea column shows the whole list in its own order: only then does a place in it mean a place in the list. */
  const ideaOrder = isPlainView(ideaView) && !filter.q.trim();
  const visible = useMemo(() => {
    const pick = (c: Column) => items[c].filter((it) => matchesFilter(it.card, filter, c === 'idea') && (!it.suggested || filter.suggestions));
    const ideas = pick('idea');
    return {
      idea: [...arrange(ideas.filter((it) => !it.suggested), ideaView, (it) => it.card), ...arrange(ideas.filter((it) => it.suggested), ideaView, (it) => it.card)],
      planned: pick('planned'), building: pick('building'), done: pick('done'),
    };
  }, [items, filter]);
  const shown = (c: Column) => visible[c];
  const slotted = (c: Column) => shown(c).filter((it) => !it.suggested);
  const ideaPicks = useMemo(() => (filter.suggestions ? [...plan.ideas.mine, ...plan.ideas.suggested] : plan.ideas.mine), [plan, filter.suggestions]);
  const fullLength = (c: Column) => (c === 'idea' ? plan.ideas.mine.length : plan.board[c].length);

  // After a keyboard or menu move the card keeps the keyboard focus, wherever it went; when it isn't shown there (a filter hides it,
  // or it went back to Idea and lost its milestone), the column does.
  useEffect(() => {
    if (!refocus || busy) return;
    const col = root.current?.querySelector<HTMLElement>(`[data-column="${refocus.column}"]`);
    const el = [...(col?.querySelectorAll<HTMLElement>('[data-card-key]') ?? [])].find((e) => e.dataset.cardKey === refocus.key);
    (el?.querySelector<HTMLElement>('[data-main]') ?? col)?.focus();
    setRefocus(null);
  }, [refocus, busy, plan]);
  // The open card's dialog closes when the card is gone or changed (its key is its content).
  const openItem = open ? Object.values(items).flat().find((it) => it.rowKey === open) ?? null : null;

  const moveTo = async (it: Item, to: Column, index: number, how: string) => {
    if (it.suggested) return;
    const after = await change({ op: 'card.move', at: atOf(it), to, index });
    if (after) {
      const hidden = to === 'idea' && !matchesFilter(it.card, filter, true);
      say('success', `Moved "${it.card.title}" ${how}.${hidden ? " It isn't shown here because of the category filter or the search." : ''}`);
      setRefocus({ column: to, key: it.card.key });
    }
  };
  /** A place in the Idea column can be picked only in the list's own order. */
  const placeable = (it: Item) => it.column !== 'idea' || ideaOrder;
  const step = (it: Item, dir: 'up' | 'down') => {
    if (!placeable(it)) return;
    const j = stepIndex(slotted(it.column).map((x) => x.index), it.index, dir);
    if (j !== null) void moveTo(it, it.column, j, dir === 'up' ? 'up' : 'down');
  };
  const canStep = (it: Item, dir: 'up' | 'down') => !it.suggested && placeable(it) && stepIndex(slotted(it.column).map((x) => x.index), it.index, dir) !== null;
  const toColumn = (it: Item, to: Column) => void moveTo(it, to, fullLength(to), `to ${COLUMN_LABEL[to]}`);
  const sideways = (it: Item, dir: -1 | 1) => { const to = COLUMNS[COLUMNS.indexOf(it.column) + dir]; if (to) toColumn(it, to); };

  /** Where in the column's shown cards the pointer is: the gap before the first card whose middle is below it. */
  const slotAt = (el: HTMLElement, y: number): number => {
    const cards = [...el.querySelectorAll<HTMLElement>('[data-slot-card]')];
    const k = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
    return k < 0 ? cards.length : k;
  };
  /** Where the pointer lands in a column: in a sorted or filtered Idea column there are no places, so a card from elsewhere goes to the end of the list. */
  const slotIn = (column: Column, el: HTMLElement, y: number) => (column === 'idea' && !ideaOrder ? slotted('idea').length : slotAt(el, y));
  /** Dragging an idea within a sorted or filtered Idea column would change an order that isn't showing: no drop there. */
  const noDrop = (column: Column, it: Item) => column === 'idea' && it.column === 'idea' && !ideaOrder;
  const dropOn = (column: Column) => (e: React.DragEvent<HTMLElement>) => {
    const it = drag.current;
    drag.current = null; setDragging(null); setOver(null);
    if (!it || noDrop(column, it)) return;
    e.preventDefault();
    const slot = slotIn(column, e.currentTarget, e.clientY);
    const vis = slotted(column).map((x) => x.index);
    const index = dropIndex(vis, slot, fullLength(column), it.column === column ? it.index : null);
    if (it.column === column && index === it.index) return; // dropped where it already is
    void moveTo(it, column, index, it.column === column ? `within ${COLUMN_LABEL[column]}` : `to ${COLUMN_LABEL[column]}`);
  };

  /**
   * Hand to Claude / Send to Claude: reads the plan again first, so what goes in the message box is the card as it is on disk now
   * (a card that changed or went meanwhile is not handed over: nothing is typed anywhere), and a board card then gets a link to
   * this session when it is running. The job is in the message box before the link is tried, so a link that fails is said
   * apart from it ("It is in your message box, but...") and never asks for the hand-over to be done again.
   */
  const giving = useRef(false);
  const give = async (it: Item) => {
    if (giving.current) return;
    giving.current = true;
    try {
      const now = await fresh();
      if (!now) { say('error', "The plan couldn't be read just now, so nothing was put in your message box. Try again in a moment."); return; }
      const found = findCardAgain(now, { title: it.card.title, key: it.card.key, by: it.card.by, added: it.card.added, kept: it.card.kept }, { column: it.column, index: it.index });
      if (!found || found.card.key !== it.card.key) {
        say('warning', `"${it.card.title}" ${found ? 'changed' : 'is not on the plan any more'} on disk since you opened it (Claude may have edited it), so nothing was put in your message box. The window shows the plan as it is now: try again if you still want to.`);
        return;
      }
      let went: { clause: string; tail: string };
      try {
        const where = await putInMessageBox(session, found.column === 'idea' ? sendText(found.card) : handText(found.card, now));
        went = where === 'conversation' ? { clause: 'It is in your message box', tail: ' (Conversation window). Add anything and press Send.' }
          : where === 'other-tab' ? { clause: "It is in this session's message box", tail: ', in its Conversation window. Add anything and press Send.' }
          : { clause: "It was typed into Claude's input line in the terminal", tail: ' (not sent).' };
      } catch (e) { say('error', (e as Error).message); return; }
      const done = `${went.clause}${went.tail}`;
      // A card handed to the session gets a link to it, so the board shows who is on it: only a session that is running and has a name to link.
      const tmux = session.tmux;
      if (found.column === 'idea' || found.card.links.some((l) => l.kind === 'session' && l.target === tmux)) { say('success', done); return; }
      if (!tmux) { say('success', `${done} This session has no terminal name, so it isn't linked to the card.`); return; }
      if (session.status === 'done' || session.status === 'failed') { say('success', `${done} This session has ended, so it isn't linked to the card.`); return; }
      say('success', done);
      const r = await tryChange({ op: 'card.edit', at: atOfFound(found), fields: fieldsOf(found.card, [...found.card.links, { kind: 'session', target: tmux }]) });
      if (!r.ok) say('warning', `${went.clause}, but the session link couldn't be added: ${r.reason.replace(/[.\s]+$/, '')}.`);
    } finally { giving.current = false; }
  };
  const sendLabel = (it: Item) => (it.column === 'idea' ? 'Send to Claude' : 'Hand to Claude');
  const sendTip = (it: Item) => (it.column === 'idea' ? 'Put it in your message box for Claude (not sent)' : 'Put the job in your message box for Claude (not sent) and link this session to the card if it is running');
  const edit = (it: Item) => { setOpen(null); onEdit({ column: it.column, at: atOf(it), card: it.card, fields: fieldsFor(it) }); };
  const confirmTakeOut = () => {
    const a = asking;
    setAsking(null);
    if (!a) return;
    void change(a.kind === 'drop' ? { op: 'idea.drop', at: atOf(a.item) } : { op: 'card.remove', at: atOf(a.item) },
      a.kind === 'drop' ? `Dropped Claude's suggestion "${a.item.card.title}".` : `Removed "${a.item.card.title}".`);
  };
  const keep = async (it: Item) => { if (await change({ op: 'idea.keep', at: atOf(it) })) say('success', `"${it.card.title}" is now last in your ideas.`); };

  const openLink = (l: PlanLink) => {
    if (l.kind === 'session') openTerminal(l.target);
    else if (l.kind === 'diagram') openDiagram(project, l.target);
    else openLinkedFile(project, l.target);
  };

  const menuFor = (it: Item) => (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={`Menu for "${it.card.title}"`} relationship="label">
          <Button size="small" appearance="subtle" icon={<MoreHorizontal16Regular />} disabled={busy} data-testid="plan-card-menu" />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem onClick={() => setOpen(it.rowKey)}>Open details</MenuItem>
          {it.suggested ? (
            <>
              <MenuItem icon={<Checkmark16Regular />} onClick={() => void keep(it)}>Keep</MenuItem>
              <MenuItem icon={<Dismiss16Regular />} onClick={() => setAsking({ kind: 'drop', item: it })}>Drop</MenuItem>
              <MenuItem icon={<Send16Regular />} onClick={() => void give(it)}>Send to Claude</MenuItem>
            </>
          ) : (
            <>
              <MenuItem icon={<Edit16Regular />} onClick={() => edit(it)}>Edit</MenuItem>
              <MenuItem icon={<Send16Regular />} onClick={() => void give(it)}>{sendLabel(it)}</MenuItem>
              <MenuDivider />
              {COLUMNS.filter((c) => c !== it.column).map((c) => <MenuItem key={c} onClick={() => toColumn(it, c)}>{`Move to ${COLUMN_LABEL[c]}`}</MenuItem>)}
              <MenuItem icon={<ArrowUp16Regular />} disabled={!canStep(it, 'up')} onClick={() => step(it, 'up')}>Move up</MenuItem>
              <MenuItem icon={<ArrowDown16Regular />} disabled={!canStep(it, 'down')} onClick={() => step(it, 'down')}>Move down</MenuItem>
              <MenuDivider />
              <MenuItem icon={<Delete16Regular />} onClick={() => setAsking({ kind: 'remove', item: it })}>Remove</MenuItem>
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  );

  const cardView = (it: Item, slot: boolean) => {
    const c = it.card;
    return (
      <div key={it.rowKey} className={mergeClasses(s.card, it.suggested && s.suggested, dragging === it.rowKey && s.dragging)} data-testid="plan-card" data-column={it.column} data-title={c.title}
        data-card-key={c.key} data-slot-card={slot ? '1' : undefined} data-suggested={it.suggested ? '1' : undefined} draggable={!it.suggested && !busy}
        onDragStart={(e) => {
          if (it.suggested || busy) { e.preventDefault(); return; }
          drag.current = it; setDragging(it.rowKey);
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', c.title); } catch { /* some browsers refuse */ } }
        }}
        onDragEnd={() => { drag.current = null; setDragging(null); setOver(null); }}>
        <div className={s.cardRow}>
        <div role="button" tabIndex={0} data-main="1" className={s.main} aria-haspopup="dialog" aria-label={`${c.title}${it.suggested ? ' (suggested by Claude)' : ''}. Open details`}
          onClick={() => setOpen(it.rowKey)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(it.rowKey); return; }
            if (!e.altKey || !e.key.startsWith('Arrow')) return;
            e.preventDefault(); // Alt+Left is the browser's Back, and Alt+Up and Alt+Down scroll: not when the card can't move either
            if (it.suggested || busy) return;
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') step(it, e.key === 'ArrowUp' ? 'up' : 'down');
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') sideways(it, e.key === 'ArrowLeft' ? -1 : 1);
          }}>
          <span className={s.title}>{c.title || '(no title)'}</span>
          {it.suggested && !/suggested/i.test(c.note) && <span className={s.note} data-testid="plan-suggested">Suggested by Claude</span>}
          {c.note && <span className={s.note} data-testid="plan-note">{c.note}</span>}
          {(c.milestone || c.links.length > 0 || c.requirements.length > 0) && (
            <span className={s.chips}>
              {c.milestone && <span className={mergeClasses(s.chip, s.chipMs)} data-testid="plan-ms-chip" title={`Milestone: ${c.milestone}`}>{c.milestone}</span>}
              {c.links.map((l, i) => {
                const st = linkState(plan, l, sessions);
                return (
                  <span key={i} className={mergeClasses(s.chip, st.bad && s.chipStruck)} data-testid="plan-link-chip" data-missing={st.bad ? '1' : undefined} title={`${l.kind}: ${l.target}${st.note ? ` (${st.note})` : ''}`}>
                    {`${l.kind === 'diagram' ? 'Diagram' : l.kind === 'file' ? 'File' : 'Session'}: ${st.text}`}{st.bad ? ` (${st.note})` : ''}
                  </span>
                );
              })}
              {c.requirements.map((id) => <ReqChip key={id} plan={plan} id={id} />)}
            </span>
          )}
        </div>
        <div className={s.cardTools}>{menuFor(it)}</div>
        </div>
        {it.suggested && (
          // Beside the card's button, not inside it: a button in a button can't be told apart by a screen reader.
          <div className={s.suggestTools}>
            <Button size="small" icon={<Checkmark16Regular />} disabled={busy} title="Move it to the end of your ideas" onClick={() => void keep(it)}>Keep</Button>
            <Button size="small" icon={<Dismiss16Regular />} disabled={busy} title="Take it off the board" onClick={() => setAsking({ kind: 'drop', item: it })}>Drop</Button>
          </div>
        )}
      </div>
    );
  };

  const detail = (it: Item) => {
    const c = it.card;
    return (
      <Dialog open onOpenChange={(_, d) => { if (!d.open) setOpen(null); }}>
        <DialogSurface aria-label={`Card: ${c.title}`} style={{ maxWidth: 640 }}>
          <DialogBody>
            <DialogTitle>{c.title}</DialogTitle>
            <DialogContent className={s.detail} data-testid="plan-details">
              <Text className={s.muted} size={200}>{`${COLUMN_LABEL[it.column]}${it.suggested ? " · Claude's suggestion" : ''}${c.note ? ` · ${c.note}` : ''}`}</Text>
              {c.details ? <RichText text={c.details} /> : <Text className={s.muted}>No details.</Text>}
              {c.links.length > 0 && (
                <div style={{ display: 'grid', gap: 4 }}>
                  <Text weight="semibold">Links</Text>
                  {c.links.map((l, i) => {
                    const st = linkState(plan, l, sessions);
                    const gone = l.kind === 'session' ? !sessions.some((x) => x.tmux === l.target) : st.bad;
                    return (
                      <div key={i} className={s.linkRow} data-testid="plan-link">
                        <Button size="small" icon={<Open16Regular />} disabled={gone} onClick={() => openLink(l)} title={l.kind === 'session' ? "Open that session's worksheet" : `Open ${l.target} in the Files window`}>
                          <span className={st.bad ? s.chipStruck : undefined}>{`${l.kind === 'diagram' ? 'Diagram' : l.kind === 'file' ? 'File' : 'Session'}: ${l.kind === 'session' ? st.text : l.target}`}</span>
                        </Button>
                        {st.note && <Text size={200} className={s.muted}>{st.note}</Text>}
                      </div>
                    );
                  })}
                </div>
              )}
              {c.requirements.length > 0 && (
                <div style={{ display: 'grid', gap: 4 }}>
                  <Text weight="semibold">Requirements</Text>
                  {c.requirements.map((id) => {
                    const r = requirementOf(plan, id);
                    return (
                      <div key={id} className={s.linkRow}>
                        <ReqChip plan={plan} id={id} />
                        <Text size={200}>{r ? `${r.title}${r.status ? ` — ${r.status}${r.reason ? `: ${r.reason}` : ''}` : ' — not checked yet'}` : 'Not in the requirements any more'}</Text>
                      </div>
                    );
                  })}
                </div>
              )}
              {it.column === 'idea' && !it.suggested && <Text size={200} className={s.muted}>Plan it to give it a milestone and links: drag it to Planned, or use its menu.</Text>}
            </DialogContent>
            <DialogActions>
              {it.suggested ? (
                <>
                  <Button icon={<Checkmark16Regular />} disabled={busy} onClick={() => { setOpen(null); void keep(it); }}>Keep</Button>
                  <Button icon={<Dismiss16Regular />} disabled={busy} onClick={() => { setOpen(null); setAsking({ kind: 'drop', item: it }); }}>Drop</Button>
                </>
              ) : (
                <>
                  <Button icon={<Edit16Regular />} disabled={busy} onClick={() => edit(it)}>Edit</Button>
                  <Button icon={<Delete16Regular />} disabled={busy} onClick={() => { setOpen(null); setAsking({ kind: 'remove', item: it }); }}>Remove</Button>
                </>
              )}
              <Button appearance="primary" icon={<Send16Regular />} disabled={busy} title={sendTip(it)} onClick={() => { setOpen(null); void give(it); }}>{sendLabel(it)}</Button>
              <Button onClick={() => setOpen(null)}>Close</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    );
  };

  return (
    <div className={s.root} ref={root} data-testid="plan-board">
      <div className={s.strip} role="group" aria-label="Milestones" data-testid="plan-milestones">
        {stats.map(({ milestone: m, total, done }) => {
          const on = filter.milestone.startsWith('m:') && sameName(filter.milestone.slice(2), m.title);
          return (
            <button key={m.key + m.title} type="button" className={mergeClasses(s.ms, on && s.msOn)} aria-pressed={on} data-testid="plan-milestone" data-title={m.title}
              title={on ? 'Showing only this milestone: click to show everything' : `Show only the cards in ${m.title}`}
              onClick={() => setFilter({ ...filter, milestone: on ? 'all' : milestoneValue(m.title) })}>
              <span className={s.msTitle}>{m.title}</span>
              <ProgressBar value={total ? done / total : 0} max={1} thickness="medium" aria-label={`${m.title}: ${done} of ${total} done`} />
              <span data-testid="plan-ms-progress">{total ? `${done} of ${total} done` : 'No cards yet'}{m.due ? <>{' · '}<span style={{ whiteSpace: 'nowrap' }}>{`due ${m.due}`}</span></> : null}</span>
            </button>
          );
        })}
        {!stats.length && <Text size={200} className={s.muted} style={{ alignSelf: 'center' }}>No milestones yet: they are goals that group your features, like "First version".</Text>}
        <Button size="small" style={{ flex: '0 0 auto', alignSelf: 'center' }} onClick={() => milestoneForm.setOpen(true)}>Milestones…</Button>
      </div>
      <div className={s.body}>
        <div className={s.cols} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {COLUMNS.map((c) => {
            const vis = shown(c);
            const mineVis = slotted(c);
            const total = items[c].length;
            const lineAt = over?.column === c ? over.slot : -1;
            const line = <div className={s.dropLine} aria-hidden="true" data-testid="plan-drop-line" />;
            const suggestions = vis.filter((x) => x.suggested);
            return (
              <section key={c} className={mergeClasses(s.col, over?.column === c && s.colOver)} aria-label={`${COLUMN_LABEL[c]} column`} data-testid="plan-column" data-column={c} tabIndex={-1}
                onDragOver={(e) => { if (!drag.current || busy || noDrop(c, drag.current)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; const slot = slotIn(c, e.currentTarget, e.clientY); if (over?.column !== c || over.slot !== slot) setOver({ column: c, slot }); }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o?.column === c ? null : o)); }}
                onDrop={dropOn(c)}>
                <div className={s.colHead}>
                  <Text weight="semibold" size={400}>{COLUMN_LABEL[c]}</Text>
                  <span className={s.count} data-testid="plan-count">{vis.length === total ? total : `${vis.length} of ${total}`}</span>
                  <span style={{ flex: 1 }} />
                  <Tooltip content={`Add a feature to ${COLUMN_LABEL[c]}`} relationship="label">
                    <Button size="small" appearance="subtle" icon={<Add16Regular />} disabled={busy} onClick={() => onAdd(c)} />
                  </Tooltip>
                </div>
                {c === 'idea' && total > 0 && <IdeaViewPicks ideas={ideaPicks} view={ideaView} onView={(v) => setFilter({ ...filter, ...v })} />}
                {c === 'idea' && total > 0 && !ideaOrder && (
                  <Text size={200} className={s.muted} data-testid="plan-moves-off">{`Move up, Move down and dragging within this column are off in this view: they change your own order, which shows only in My order with All categories${filter.q.trim() ? ' and nothing in the search box' : ''}.${filter.sort === 'work' ? ' Ideas whose size says no hours come last.' : ''}`}</Text>
                )}
                {mineVis.map((it, k) => (<div key={it.rowKey} style={{ display: 'contents' }}>{lineAt === k && line}{cardView(it, true)}</div>))}
                {lineAt === mineVis.length && line}
                {!vis.length && lineAt < 0 && (
                  <div className={s.placeholder} data-testid="plan-placeholder">
                    {total ? 'Nothing here matches the filters.' : c === 'idea' ? (plan.ideas.error ? `The Future ideas list couldn't be read (${plan.ideas.error}), so there is nothing to show here.` : 'Ideas for later. Add one, or Claude may suggest some.') : c === 'planned' ? 'Features you mean to build. Drag an idea here.' : c === 'building' ? 'What is being built now.' : 'Finished features.'}
                  </div>
                )}
                {c === 'idea' && suggestions.length > 0 && (
                  <div className={s.group} data-testid="plan-suggestions">
                    <Text size={200} weight="semibold" className={s.muted}>Claude's suggestions</Text>
                    {suggestions.map((it) => cardView(it, false))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
      {openItem && detail(openItem)}
      {asking && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setAsking(null); }}>
          <DialogSurface aria-label={asking.kind === 'remove' ? 'Remove card' : 'Drop suggestion'}>
            <DialogBody>
              <DialogTitle>{asking.kind === 'remove' ? `Remove "${asking.item.card.title}"?` : `Drop Claude's suggestion "${asking.item.card.title}"?`}</DialogTitle>
              <DialogContent>{asking.item.column === 'idea'
                ? `It is taken off your Future ideas list (${plan.ideas.path}). Undo, right after, puts it back, and earlier versions of the list are kept in .codeworks/ideas-history.`
                : `It is taken off the board (${plan.board.path}). Undo, right after, puts it back, and earlier versions are kept in .codeworks/plan/history.`}</DialogContent>
              <DialogActions>
                <Button onClick={() => setAsking(null)}>Cancel</Button>
                <Button appearance="primary" onClick={confirmTakeOut}>{asking.kind === 'remove' ? 'Remove' : 'Drop'}</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
      {milestoneForm.open && <MilestonesDialog plan={plan} tryChange={tryChange} undoBar={undoBar} filter={filter} setFilter={setFilter} form={milestoneForm} />}
    </div>
  );
}

const EMPTY_MS: MilestoneFields = { title: '', due: '', details: '' };
const fieldsOfMs = (m: Milestone): MilestoneFields => ({ title: m.title, due: m.due ?? '', details: m.details });

/**
 * Add, rename, re-date, reorder and remove milestones. A rename renames the cards' milestone too (the server does), and the
 * milestone filter follows it. A Remove asks first and its Undo shows here (`undoBar`: the one at the top is behind this dialog).
 * An open form is kept by the window across a reload (`form`); a Save that clashes with a change on disk aims the form at the
 * milestone where it is now (its key, else its name), keeping what was typed, or offers it as a new milestone.
 */
function MilestonesDialog({ plan, tryChange, undoBar, filter, setFilter, form }: {
  plan: PlanState; tryChange: TryFn; undoBar: ReactNode; filter: PlanFilter; setFilter(f: PlanFilter): void; form: MilestoneForm;
}) {
  const s = useStyles();
  const { draft, setDraft, typed } = form;
  const [f, setF] = useState<MilestoneFields>((draft ? form.typedNow() : null) ?? draft?.fields ?? EMPTY_MS);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ m: Milestone; i: number } | null>(null);
  const list = plan.board.milestones;
  const report = useRef(typed);
  report.current = typed;
  const formOpen = draft !== null;
  useEffect(() => { if (formOpen) report.current(f); }, [formOpen, f]);
  const dirty = !!draft && JSON.stringify(f) !== JSON.stringify(draft.base);
  const guard = useDiscardGuard(dirty, () => form.setOpen(false));
  const run = async (c: PlanChange, label?: string) => {
    setBusy(true); setErr('');
    try { return await tryChange(c, label); } finally { setBusy(false); }
  };
  const openForm = (d: MsDraft) => { setErr(''); setF(d.fields); setDraft(d); };
  const save = async () => {
    if (!draft || !f.title.trim()) return;
    const fields = { title: f.title.trim(), due: f.due.trim(), details: f.details };
    const at = draft.at;
    const r = await run(at && draft.clash !== null ? { op: 'milestone.edit', at, fields } : { op: 'milestone.add', fields });
    if (r.ok) {
      // The filter on the old name follows the rename.
      const was = draft.orig?.title;
      const showing = filter.milestone.startsWith('m:') ? filter.milestone.slice(2) : null;
      if (at && was && showing && sameName(showing, was) && fields.title !== was) setFilter({ ...filter, milestone: milestoneValue(fields.title) });
      setDraft(null);
      return;
    }
    if (!at || draft.clash === null || !r.stale) { setErr(r.error); return; }
    // It changed on disk under the edit: aim the form at the same milestone where it is now, or offer it as a new one.
    const now = r.fresh?.board.milestones;
    if (!now) { setErr(r.error); return; }
    const j = findMilestoneAgain(now, draft.orig ?? { key: at.key, title: '' }, at.index);
    if (j === null) { setDraft({ ...draft, fields, clash: null }); return; }
    setDraft({ at: { index: j, key: now[j].key }, orig: { key: now[j].key, title: now[j].title }, fields, base: fieldsOfMs(now[j]), clash: fieldsOfMs(now[j]) });
  };
  const at = (m: Milestone, i: number): ItemAt => ({ index: i, key: m.key });
  const takeOut = async (m: Milestone, i: number) => {
    setConfirm(null);
    const r = await run({ op: 'milestone.remove', at: at(m, i) }, `Removed the milestone "${m.title}" (its cards stay).`);
    if (!r.ok) { setErr(r.error); return; }
    if (filter.milestone.startsWith('m:') && sameName(filter.milestone.slice(2), m.title)) setFilter({ ...filter, milestone: 'all' });
  };
  const step = async (m: Milestone, i: number, dir: 'up' | 'down') => {
    const r = await run({ op: 'milestone.move', at: at(m, i), dir });
    if (!r.ok) setErr(r.error);
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) guard.closeFromOutside(); }}>
      <DialogSurface aria-label="Milestones" style={{ maxWidth: 600 }}>
        <DialogBody>
          <DialogTitle>Milestones</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }}>
            {guard.bar}
            {undoBar}
            <Text size={200} className={s.muted}>A milestone is a goal that groups features, like "First version", with an optional due date. Give a feature a milestone when you edit it.</Text>
            {err && <MessageBar intent="error" layout="multiline" data-testid="plan-ms-error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
            {confirm && (
              <MessageBar intent="warning" layout="multiline" data-testid="plan-ms-confirm">
                <MessageBarBody>{`Remove the milestone "${confirm.m.title}"? Its cards stay on the board and only lose this milestone. Undo, right after, puts it back.`}</MessageBarBody>
                <MessageBarActions>
                  <Button size="small" appearance="primary" onClick={() => void takeOut(confirm.m, confirm.i)}>Remove milestone</Button>
                  <Button size="small" onClick={() => setConfirm(null)}>Keep it</Button>
                </MessageBarActions>
              </MessageBar>
            )}
            {list.map((m, i) => (
              <div key={m.key + i} className={s.msRow} data-testid="plan-ms-row" data-title={m.title}>
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}><b>{m.title}</b>{m.due ? ` · due ${m.due}` : ''}</span>
                <Tooltip content="Move up" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowUp16Regular />} disabled={busy || i === 0} onClick={() => void step(m, i, 'up')} /></Tooltip>
                <Tooltip content="Move down" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowDown16Regular />} disabled={busy || i === list.length - 1} onClick={() => void step(m, i, 'down')} /></Tooltip>
                <Tooltip content={`Edit ${m.title}`} relationship="label"><Button size="small" appearance="subtle" icon={<Edit16Regular />} disabled={busy} onClick={() => openForm({ at: at(m, i), orig: { key: m.key, title: m.title }, fields: fieldsOfMs(m), base: fieldsOfMs(m) })} /></Tooltip>
                <Tooltip content={`Remove ${m.title}`} relationship="label"><Button size="small" appearance="subtle" icon={<Delete16Regular />} disabled={busy} onClick={() => setConfirm({ m, i })} /></Tooltip>
              </div>
            ))}
            {!list.length && <Text className={s.muted}>No milestones yet.</Text>}
            {draft ? (
              <div style={{ display: 'grid', gap: 8 }} data-testid="plan-ms-form">
                {draft.clash !== undefined && (
                  <MessageBar intent="warning" layout="multiline" data-testid="plan-ms-clash">
                    <MessageBarBody>{draft.clash
                      ? 'This milestone changed or moved on disk while you were editing it (Claude may have edited the board). Save puts your version over it; Load theirs shows what is there now.'
                      : "This milestone was removed, renamed or copied on disk while you were editing it, so the window can't tell which one to change. Your text is still here: Add as new milestone puts it at the end of the list."}</MessageBarBody>
                    {draft.clash && <MessageBarActions><Button size="small" onClick={() => setF(draft.clash as MilestoneFields)}>Load theirs</Button></MessageBarActions>}
                  </MessageBar>
                )}
                <Field label="Title" required><Input autoFocus value={f.title} maxLength={200} aria-label="Milestone title" onChange={(_, d) => setF({ ...f, title: d.value })} disabled={busy} /></Field>
                <Field label="Due date" hint="Optional."><Input type="date" value={f.due} aria-label="Milestone due date" onChange={(_, d) => setF({ ...f, due: d.value })} disabled={busy} /></Field>
                <Field label="Details" hint="What this milestone has to do. Optional."><Textarea value={f.details} aria-label="Milestone details" onChange={(_, d) => setF({ ...f, details: d.value })} disabled={busy} /></Field>
                <div className={s.actions}>
                  <Button appearance="primary" disabled={busy || !f.title.trim()} onClick={() => void save()}>{draft.clash === null ? 'Add as new milestone' : draft.at ? 'Save milestone' : 'Add milestone'}</Button>
                  <Button disabled={busy} onClick={() => { setDraft(null); setErr(''); }}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div><Button icon={<Add16Regular />} disabled={busy} onClick={() => openForm({ fields: EMPTY_MS, base: EMPTY_MS })}>Add milestone</Button></div>
            )}
          </DialogContent>
          <DialogActions><Button appearance="primary" onClick={() => form.setOpen(false)} disabled={busy}>Done</Button></DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
