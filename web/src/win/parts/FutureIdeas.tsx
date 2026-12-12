import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarActions,
  MessageBarBody, Spinner, Text, Textarea, Tooltip, makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  Add16Regular, ArrowDown16Regular, ArrowUp16Regular, Checkmark16Regular, ChevronDown16Regular, ChevronRight16Regular, Delete16Regular,
  Dismiss16Regular, Edit16Regular, Open16Regular, Send16Regular,
} from '@fluentui/react-icons';
import { ApiError } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { RichText } from '../views';
import { VIEWS } from '../workbook';
import { putInMessageBox } from './messageBox';
import {
  findAgain, ideaAdd, ideaDrop, ideaEdit, ideaKeep, ideaMove, ideaRemove, ideaUndo, sendText, useIdeas,
  type Idea, type IdeaAt, type IdeaFields, type IdeaGroup, type IdeasState,
} from './ideas';
import { CategoryField, IdeaViewPicks, caretToEnd, startTitle } from './IdeaViewPicks';
import { DEFAULT_VIEW, arrange, hasTitle, inCategory, isPlainView, viewFrom, type IdeaViewChoice } from './ideaView';

/**
 * The Future ideas window: the project's list of ideas for later, the one wanted most
 * first, kept in <project>/.codeworks/ideas.md. The owner adds, edits, removes and reorders his ideas, and gives one to
 * Claude through the message box (never sent by itself). Claude's suggestions, which Claude writes into the file, wait
 * under his list until he keeps one (it moves to the end of his list) or drops it. The window follows the file: a change
 * made on disk shows within a few seconds, and a change aimed at an idea that changed on disk meanwhile is refused. A
 * Remove or Drop can be undone right after (the server keeps the version it replaced), in a note of its own, while the
 * list is still as that change left it. A change the server refuses because it wouldn't read back as intended (it
 * would hide other ideas behind a block opened by hand in the file and never closed) changes nothing, so there is
 * nothing to undo: the window reloads the list and says so in the server's words, which name the line to close. The
 * list shows in this window only (a section of the To-do & plan window was taken out before the deploy).
 * A category filter and a sort change only what shows, and are kept in this browser per window and
 * project; every row keeps its real place in the list, which is what a change is aimed at, and Move up and Move down
 * are there only in My order with every category showing.
 */

const STALE = "The list changed on disk meanwhile (Claude may have edited it), so that wasn't done. This is the list as it is now: try again if you still want to.";
/** How many of the sections it doesn't show the window names; the rest are counted. */
const NAMED = 10;

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: 'auto auto minmax(0, 1fr) auto', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  top: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, flexWrap: 'wrap', minWidth: 0 },
  list: { overflowY: 'auto', padding: '8px 10px 12px', display: 'flex', flexDirection: 'column', gap: '4px', minHeight: 0, '& > *': { flexShrink: 0 } },
  retry: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  groupHead: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', padding: '2px 2px 4px' },
  suggestions: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '10px', paddingTop: '8px', borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  item: { borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  suggested: { border: `1px dashed ${tokens.colorNeutralStroke1}` },
  line: { display: 'flex', alignItems: 'flex-start', gap: '4px', minWidth: 0 },
  toggle: {
    flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '6px 8px', margin: 0, border: 'none', borderRadius: '6px',
    background: 'transparent', color: 'inherit', textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300, cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  chev: { flexShrink: 0, display: 'inline-flex', paddingTop: '2px', color: tokens.colorNeutralForeground3 },
  num: { flexShrink: 0, color: tokens.colorNeutralForeground3, fontVariantNumeric: 'tabular-nums' },
  head: { display: 'grid', gap: '1px', minWidth: 0 },
  title: { fontWeight: tokens.fontWeightSemibold, overflowWrap: 'anywhere' },
  note: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  rowActions: { display: 'flex', gap: '2px', alignItems: 'center', padding: '4px 4px 0 0', flexShrink: 0 },
  // One column that may shrink below its content's width, so a long line of code scrolls inside its block.
  detail: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px', margin: '0 8px 8px 30px', padding: '8px 10px', borderRadius: '6px',
    background: tokens.colorNeutralBackground2, borderLeft: `3px solid ${VIEWS.ideas.color}`, minWidth: 0,
  },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  empty: { display: 'grid', gap: '8px', padding: '10px 4px', maxWidth: '640px' },
  // `contain`: its one long line is cut to the window; it never sets the window's smallest width.
  foot: { padding: '2px 10px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, color: tokens.colorNeutralForeground3, fontSize: '12px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', contain: 'inline-size' },
  muted: { color: tokens.colorNeutralForeground3 },
  planLine: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 10px', flexWrap: 'wrap', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  error: { color: tokens.colorPaletteRedForeground1 },
});

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** "3 ideas", or "1 of 3 ideas" when a filter leaves some out. */
const counted = (shown: number, total: number, one: string) => (shown === total ? plural(total, one) : `${shown} of ${plural(total, one)}`);

/** Kept per window AND project, as the Plan window's filters are. */
const storeKey = (winId: string, project: string) => `cw-ideas:${winId}:${project}`;
function readView(winId: string | undefined, project: string): IdeaViewChoice {
  if (!winId) return DEFAULT_VIEW;
  try { return viewFrom(JSON.parse(localStorage.getItem(storeKey(winId, project)) ?? 'null')); } catch { return DEFAULT_VIEW; } // nothing kept, or storage blocked
}
function saveView(winId: string | undefined, project: string, v: IdeaViewChoice) {
  if (!winId) return;
  try {
    if (isPlainView(v)) localStorage.removeItem(storeKey(winId, project));
    else localStorage.setItem(storeKey(winId, project), JSON.stringify(v));
  } catch { /* storage blocked or full: the view just isn't remembered */ }
}

/**
 * Each row's key: the idea's group and content, and which of several identical ideas it is. So a moved idea keeps its
 * row and the window can put the focus back on its arrow (keyed by place, every row a move touched was a new one).
 */
function rowKeys(group: IdeaGroup, list: Idea[]): string[] {
  const seen = new Map<string, number>();
  return list.map((i) => { const n = seen.get(i.key) ?? 0; seen.set(i.key, n + 1); return `${group}:${i.key}#${n}`; });
}

/** What the window says of text in the file that belongs to no idea (a bullet list typed by hand, say). */
function looseText(l: NonNullable<IdeasState['loose']>): string {
  const one = l.lines === 1;
  return `${one ? 'A line' : `${l.lines} lines`} in the list ${one ? "isn't an idea, so it doesn't" : "aren't ideas, so they don't"} show here: each idea starts with a "## " heading.`
    + ` The first, ${l.group === 'suggested' ? "under Claude's suggestions" : 'in your list'}: "${l.first}". Ask Claude to make ${one ? 'it an idea' : 'them ideas'}.`;
}

/** One idea: its title and note line (a click folds its details open), with its buttons beside it. */
function IdeaRow({ idea, rowKey, n, group, open, onToggle, buttons, children }: {
  idea: Idea; rowKey: string; n: number; group: IdeaGroup; open: boolean; onToggle(): void; buttons: ReactNode; children: ReactNode;
}) {
  const s = useStyles();
  const id = useId();
  return (
    <div className={mergeClasses(s.item, group === 'suggested' && s.suggested)} data-testid="idea" data-group={group} data-title={idea.title} data-row={rowKey}>
      <div className={s.line}>
        <button type="button" className={s.toggle} aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle} data-testid="idea-toggle">
          <span className={s.chev}>{open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}</span>
          {group === 'mine' && <span className={s.num}>{n}.</span>}
          <span className={s.head}>
            <span className={s.title}>{idea.title || '(no title)'}</span>
            {idea.note && <span className={s.note} data-testid="idea-note">{idea.note}</span>}
          </span>
        </button>
        <div className={s.rowActions}>{buttons}</div>
      </div>
      {open && (
        <div id={id} className={s.detail} data-testid="idea-details">
          {idea.details ? <RichText text={idea.details} /> : <Text className={s.muted}>No details.</Text>}
          <div className={s.actions}>{children}</div>
        </div>
      )}
    </div>
  );
}

/**
 * Add idea, and Edit. `theirs` is set after a clash: the idea as it is on disk now (Load theirs puts it in the form),
 * or null when it is gone (Save then adds the owner's text as a new idea). onSave answers an error to show, or null: it
 * shows above the fields, his text kept (a refusal can be about the file, not a field: "That change would hide…").
 */
function IdeaDialog({ heading, action, initial, theirs, ideas, onSave, onClose }: {
  heading: string; action: string; initial: IdeaFields; theirs?: Idea | null; ideas: readonly Idea[]; onSave(f: IdeaFields): Promise<string | null>; onClose(): void;
}) {
  const [f, setF] = useState(initial);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const title = f.title.trim();
  // A title that is only a category and a number has no words yet; one that came from the file like that can still be saved as it is.
  const ready = hasTitle(title) || (action === 'Save' && theirs !== null && !!title && title === initial.title.trim());
  const go = async () => {
    if (!ready || busy) return;
    setBusy(true); setErr('');
    try { setErr((await onSave({ title, details: f.details, size: f.size.trim() })) ?? ''); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface aria-label={heading} style={{ maxWidth: 640 }}>
        <DialogBody>
          <DialogTitle>{heading}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10 }}>
            {err && (
              <MessageBar intent="error" layout="multiline" data-testid="idea-error">
                <MessageBarBody>{err}</MessageBarBody>
              </MessageBar>
            )}
            {theirs !== undefined && (
              <MessageBar intent="warning" layout="multiline" data-testid="idea-clash">
                <MessageBarBody>{theirs
                  ? 'This idea changed or moved on disk while you were editing it (Claude may have edited the list). Save puts your version over it; Load theirs shows what is there now.'
                  : "This idea was removed, renamed or copied on disk while you were editing it, so the window can't tell which idea to change. Your text is still here: Add as new idea puts it at the end of your list."}</MessageBarBody>
                {theirs && <MessageBarActions><Button size="small" onClick={() => setF({ title: theirs.title, details: theirs.details, size: theirs.size ?? '' })}>Load theirs</Button></MessageBarActions>}
              </MessageBar>
            )}
            <Field label="Title" required>
              <Input autoFocus value={f.title} onChange={(_, d) => setF({ ...f, title: d.value })} disabled={busy} aria-label="Idea title" placeholder="What the idea is, in a few words"
                onFocus={caretToEnd} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} />
            </Field>
            <CategoryField title={f.title} onTitle={(t) => setF((cur) => ({ ...cur, title: t }))} ideas={ideas} disabled={busy} />
            <Field label="Details" hint="What it would do, why, anything Claude should know. Optional.">
              <Textarea value={f.details} onChange={(_, d) => setF({ ...f, details: d.value })} disabled={busy} aria-label="Idea details" resize="vertical" textarea={{ style: { minHeight: 140 } }} />
            </Field>
            <Field label="Size" hint='Optional: about how big it is, e.g. "about 2 hours" or "a day".'>
              <Input value={f.size} onChange={(_, d) => setF({ ...f, size: d.value })} disabled={busy} aria-label="Idea size"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={!ready || busy}>{theirs === null ? 'Add as new idea' : action}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** A note at the top. */
type Msg = { intent: 'success' | 'error' | 'info' | 'warning'; text: string };
/** A Remove or Drop that can be undone: what it did, the version it replaced, and the list it left (`hash`). */
type Undoable = { text: string; version: string; hash: string };
/** The edit dialog: the idea it is for, and after a clash the idea as it is on disk now (null: gone). */
type Editing = { at: IdeaAt; idea: Idea; theirs?: Idea | null };

/** `project`: the session's project folder (the worksheet opens this window only for a session in a project). */
export default function FutureIdeasView({ session, project, winId }: { session: SessionView; project: string; winId?: string }) {
  const s = useStyles();
  const [view, setView] = useState<IdeaViewChoice>(() => readView(winId, project));
  useEffect(() => { saveView(winId, project, view); }, [winId, project, view]);
  const plain = isPlainView(view);
  const [msg, setMsg] = useState<Msg | null>(null);
  const say = useCallback((intent: Msg['intent'], text: string) => setMsg({ intent, text }), []);
  // Said unless a warning or an error is showing: those stay until dismissed (a refusal names a line to close, and the
  // list catching up with the file doesn't take that away).
  const onDisk = useCallback(() => setMsg((m) => (m && (m.intent === 'warning' || m.intent === 'error') ? m
    : { intent: 'info', text: 'The list changed on disk (Claude may have added or edited an idea), so it was reloaded.' })), []);
  const { data, error, reload, change } = useIdeas(project, { onDisk });
  /** The last Remove or Drop, while it can be undone (shown only while the list is the one it left). */
  const [undoable, setUndoable] = useState<Undoable | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<{ kind: 'remove' | 'drop'; at: IdeaAt; idea: Idea } | null>(null);
  /** After a move: the moved idea's row and the arrow pressed, to put the keyboard focus back on once the list shows. */
  const [refocus, setRefocus] = useState<{ row: string; dir: 'up' | 'down' } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Info and success notes clear themselves; warnings and errors stay until dismissed (as in the Notepad).
  useEffect(() => {
    if (!msg || msg.intent === 'error' || msg.intent === 'warning') return;
    const t = setTimeout(() => setMsg(null), 8000);
    return () => clearTimeout(t);
  }, [msg]);
  // Undo is offered for 20 s, and only while the list is the one the change left: a newer one (another change of his
  // that went through, or Claude's on disk) ends it, since the server would refuse it then and blame a change on disk.
  // A refused change leaves the list as it was, so Undo stays.
  const hash = data?.hash;
  useEffect(() => {
    if (!undoable) return;
    if (hash !== undoable.hash) { setUndoable(null); return; }
    const t = setTimeout(() => setUndoable(null), 20_000);
    return () => clearTimeout(t);
  }, [undoable, hash]);
  const undoShown = undoable && hash === undoable.hash ? undoable : null;
  // The moved idea's arrow keeps the focus, so it can be pressed again; at the top or the bottom (that arrow greyed
  // out) the other one takes it.
  useEffect(() => {
    if (!refocus || busy) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find((r) => r.dataset.row === refocus.row);
    const arrow = (dir: string) => row?.querySelector<HTMLButtonElement>(`button[data-move="${dir}"]:not(:disabled)`);
    (arrow(refocus.dir) ?? arrow(refocus.dir === 'up' ? 'down' : 'up'))?.focus();
    setRefocus(null);
  }, [refocus, busy, data]);

  // Open details by idea (its group and content), so they stay open while it moves.
  const toggle = (k: string) => setOpen((o) => { const next = new Set(o); if (!next.delete(k)) next.add(k); return next; });

  /**
   * One change from a button; resolves to the list it left (null when it didn't go through). One aimed at an idea that
   * changed on disk meanwhile reloads the list and says so (`stale`: what to say then; '' for the server's own words).
   * One the server refuses as it stands (400: say, it would hide other ideas) changed nothing: the list is read again
   * too (the line a refusal names may be one Claude just wrote), and its words are said as they are, with no Undo of
   * its own, since there is nothing to undo; an Undo already on offer stays.
   */
  const act = async (call: () => Promise<IdeasState>, stale = STALE): Promise<IdeasState | null> => {
    setBusy(true);
    try { return await change(call); } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 400)) {
        await reload();
        say('warning', e.status === 409 ? stale || e.message : e.message);
      } else say('error', `That didn't work: ${(e as Error).message}`);
      return null;
    } finally { setBusy(false); }
  };

  /** Remove or Drop, once confirmed; its note offers Undo while the list is as it left it. */
  const takeOut = async (a: { kind: 'remove' | 'drop'; at: IdeaAt; idea: Idea }) => {
    const after = await act(() => (a.kind === 'remove' ? ideaRemove(project, a.at) : ideaDrop(project, a.at)));
    if (!after) return;
    const text = `${a.kind === 'remove' ? 'Removed' : "Dropped Claude's suggestion"} "${a.idea.title}".`;
    if (after.undo && after.hash) { setMsg(null); setUndoable({ text, version: after.undo, hash: after.hash }); } else say('info', text);
  };
  /** Undo: the list as it was before that change, if nothing changed it since (the server checks). */
  const undo = async (u: Undoable) => {
    setUndoable(null);
    if (await act(() => ideaUndo(project, u.version, u.hash), '')) say('success', 'Undone: the list is as it was before.');
  };

  /** What a dialog says of a change that didn't go through; one the server refused (400) reads the list again first, as act does. */
  const refused = async (e: unknown): Promise<string> => {
    if (e instanceof ApiError && e.status === 400) await reload();
    return (e as Error).message;
  };

  /** After an add or an edit: says so when the filter hides that idea, so it doesn't look lost, with what the server had to say. */
  const noteAfter = (title: string, note?: string) => {
    const hidden = inCategory(title, view.category) ? '' : `"${title}" isn't in this category, so it isn't shown here. Pick All categories to see it.`;
    if (note || hidden) say('info', [note, hidden].filter(Boolean).join(' '));
  };

  /** The edit dialog's Save. On a clash it stays open with the owner's text, aimed at the idea as it is on disk now. */
  const saveEdit = async (ed: Editing, f: IdeaFields): Promise<string | null> => {
    try {
      const added = ed.theirs === null;
      const after = await change(() => (added ? ideaAdd(project, f) : ideaEdit(project, ed.at, f)));
      // Its details stay open if they were (its content, and so its key, changed).
      const now = added ? after.mine[after.mine.length - 1] : after[ed.at.group][ed.at.index];
      if (now) setOpen((o) => (o.has(`${ed.at.group}:${ed.idea.key}`) ? new Set([...o, `${added ? 'mine' : ed.at.group}:${now.key}`]) : o));
      setEditing(null);
      noteAfter(f.title, after.note);
      return null;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) return refused(e);
      const fresh = await reload();
      const list = fresh?.[ed.at.group] ?? [];
      // Found again only when it is surely the same idea (findAgain): never another one that happens to share its title.
      const j = findAgain(list, ed.theirs ?? ed.idea, ed.at.index);
      setEditing(j === null ? { ...ed, theirs: null } : { at: { group: ed.at.group, index: j, key: list[j].key }, idea: ed.idea, theirs: list[j] });
      return null;
    }
  };

  /** Show the Plan window (this worksheet's, or one is added): the Idea column of its board is this list. */
  const openPlan = () => { void import('../pages/Workbook').then((m) => m.ensureWindow('plan')).catch((e: Error) => say('error', `The Plan window couldn't be opened: ${e.message}`)); };

  const give = async (idea: Idea) => {
    try {
      const where = await putInMessageBox(session, sendText(idea));
      say('success', where === 'conversation' ? 'The idea is in your message box (Conversation window). Add anything and press Send.'
        : where === 'other-tab' ? "The idea is in this session's message box, in its Conversation window. Add anything and press Send."
        : "The idea was typed into Claude's input line in the terminal (not sent).");
    } catch (e) { say('error', (e as Error).message); }
  };

  const mine = useMemo(() => data?.mine ?? [], [data]);
  const suggested = useMemo(() => data?.suggested ?? [], [data]);
  const everyIdea = useMemo(() => [...mine, ...suggested], [mine, suggested]);
  // What shows: each row keeps its real place in the list (`index`) and its key, whatever the filter or sort.
  const rowsOf = (group: IdeaGroup, list: Idea[]) => { const keys = rowKeys(group, list); return list.map((idea, index) => ({ idea, index, row: keys[index] })); };
  const mineAll = useMemo(() => rowsOf('mine', mine), [mine]);
  const suggestedAll = useMemo(() => rowsOf('suggested', suggested), [suggested]);
  const mineShown = useMemo(() => arrange(mineAll, view, (r) => r.idea), [mineAll, view]);
  const suggestedShown = useMemo(() => arrange(suggestedAll, view, (r) => r.idea), [suggestedAll, view]);
  const nothingShown = !mineShown.length && !suggestedShown.length && everyIdea.length > 0;
  const other = data?.other ?? [];
  const atOf = (group: IdeaGroup, index: number, idea: Idea): IdeaAt => ({ group, index, key: idea.key });
  const sendButton = (idea: Idea) => <Button appearance="primary" size="small" icon={<Send16Regular />} onClick={() => void give(idea)} title="Put it in your message box for Claude (not sent)">Send to Claude</Button>;
  const move = (i: number, idea: Idea, dir: 'up' | 'down') =>
    void act(() => ideaMove(project, atOf('mine', i, idea), dir)).then((after) => { if (after) setRefocus({ row: mineAll[i].row, dir }); });

  return (
    <div className={s.root} data-testid="future-ideas">
      <div className={s.top}>
        <Button appearance="primary" size="small" icon={<Add16Regular />} disabled={!data} onClick={() => setAdding(true)}>Add idea</Button>
        {data && everyIdea.length > 0 && <IdeaViewPicks ideas={everyIdea} view={view} onView={setView} inBar />}
        <span style={{ flex: 1 }} />
        {data && <Text size={200} className={s.muted} data-testid="ideas-count">{counted(mineShown.length, mine.length, 'idea')}{suggested.length ? ` · ${counted(suggestedShown.length, suggested.length, 'suggestion')} from Claude` : ''}</Text>}
      </div>
      <div>
        <div className={s.planLine} data-testid="ideas-plan-line">
          <Text size={200} className={s.muted}>These ideas are also the Idea column of the Plan window.</Text>
          <Button size="small" icon={<Open16Regular />} onClick={openPlan} title="Show the Plan window in this worksheet (one is added if there is none)">Open Plan</Button>
        </div>
        {data && everyIdea.length > 0 && !plain && (
          <div className={s.planLine} data-testid="ideas-moves-off">
            <Text size={200} className={s.muted}>{`Move up and Move down are off in this view: they change your own order, which shows only in My order with All categories.${view.sort === 'work' ? ' Ideas whose size says no hours come last.' : ''}`}</Text>
            <Button size="small" onClick={() => setView(DEFAULT_VIEW)}>Show My order</Button>
          </div>
        )}
        {msg && (
          <MessageBar intent={msg.intent} layout="multiline" data-testid="ideas-message">
            <MessageBarBody>{msg.text}</MessageBarBody>
            <MessageBarActions>
              <Button size="small" appearance="transparent" onClick={() => setMsg(null)}>Dismiss</Button>
            </MessageBarActions>
          </MessageBar>
        )}
        {undoShown && (
          <MessageBar intent="info" layout="multiline" data-testid="ideas-undo">
            <MessageBarBody>{undoShown.text}</MessageBarBody>
            <MessageBarActions>
              <Button size="small" disabled={busy} onClick={() => void undo(undoShown)}>Undo</Button>
              <Button size="small" appearance="transparent" onClick={() => setUndoable(null)}>Dismiss</Button>
            </MessageBarActions>
          </MessageBar>
        )}
      </div>
      <div ref={listRef} className={s.list}>
        {!data && (error ? (
          // The first read failed (CodeWorks restarting, a network blip): it is read again every few seconds, or now.
          <div className={s.retry}>
            <Text className={s.error}>{`Couldn't read the list: ${error}. It is tried again every few seconds.`}</Text>
            <Button size="small" onClick={() => void reload()}>Try again</Button>
          </div>
        ) : <Spinner size="tiny" label="Loading the ideas…" />)}
        {data && error && <Text size={200} className={s.muted}>{`Couldn't refresh the list: ${error}`}</Text>}
        {data && !mine.length && !suggested.length && (data.loose ? (
          // Text that isn't in ideas (a bullet list typed by hand): never "no ideas yet" over a list that has some.
          <div className={s.empty} data-testid="ideas-loose-only">
            <Text weight="semibold" size={400}>No ideas the window can show</Text>
            <Text data-testid="ideas-loose">{looseText(data.loose)}</Text>
          </div>
        ) : (
          <div className={s.empty} data-testid="ideas-empty">
            <Text weight="semibold" size={400}>No future ideas yet</Text>
            <Text>This window keeps your list of ideas for this project: things you might want built later, the one you want most at the top. Add one with Add idea.</Text>
            <Text>Claude can add ideas too. Its suggestions show here, under Claude's suggestions, until you keep or drop them.</Text>
          </div>
        ))}
        {data && (mine.length > 0 || suggested.length > 0) && (
          <>
            <div className={s.groupHead}><Text weight="semibold">Your ideas</Text>{view.sort === 'mine' && <Text size={200} className={s.muted}>most wanted first</Text>}</div>
            {!mine.length && <Text className={s.muted}>Your list is empty. Add an idea, or keep one of Claude's suggestions below.</Text>}
            {nothingShown && (
              <div className={s.retry} data-testid="ideas-none-shown">
                <Text className={s.muted}>No ideas in this category.</Text>
                <Button size="small" onClick={() => setView({ ...view, category: 'all' })}>Show all categories</Button>
              </div>
            )}
            {mine.length > 0 && !mineShown.length && !nothingShown && <Text className={s.muted}>None of your ideas are in this category.</Text>}
            {mineShown.map(({ idea, index: i, row }) => {
              const k = `mine:${idea.key}`;
              return (
                <IdeaRow key={row} rowKey={row} idea={idea} n={i + 1} group="mine" open={open.has(k)} onToggle={() => toggle(k)}
                  buttons={plain && <>
                    <Tooltip content="Move up" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowUp16Regular />} data-move="up" disabled={busy || i === 0} onClick={() => move(i, idea, 'up')} /></Tooltip>
                    <Tooltip content="Move down" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowDown16Regular />} data-move="down" disabled={busy || i === mine.length - 1} onClick={() => move(i, idea, 'down')} /></Tooltip>
                  </>}>
                  {sendButton(idea)}
                  <Button size="small" icon={<Edit16Regular />} disabled={busy} onClick={() => setEditing({ at: atOf('mine', i, idea), idea })}>Edit</Button>
                  <Button size="small" icon={<Delete16Regular />} disabled={busy} onClick={() => setAsking({ kind: 'remove', at: atOf('mine', i, idea), idea })}>Remove</Button>
                </IdeaRow>
              );
            })}
            {suggestedShown.length > 0 && (
              <div className={s.suggestions} data-testid="ideas-suggestions">
                <div className={s.groupHead}><Text weight="semibold">Claude's suggestions</Text><Text size={200} className={s.muted}>Keep one to put it at the end of your list, or drop it.</Text></div>
                {suggestedShown.map(({ idea, index: i, row }) => {
                  const k = `suggested:${idea.key}`;
                  return (
                    <IdeaRow key={row} rowKey={row} idea={idea} n={i + 1} group="suggested" open={open.has(k)} onToggle={() => toggle(k)}
                      buttons={<>
                        <Button size="small" icon={<Checkmark16Regular />} disabled={busy} title="Move it to the end of your list"
                          onClick={() => void act(() => ideaKeep(project, atOf('suggested', i, idea))).then((ok) => { if (ok) say('success', `"${idea.title}" is now last in your list.`); })}>Keep</Button>
                        <Button size="small" icon={<Dismiss16Regular />} disabled={busy} title="Take it off the list" onClick={() => setAsking({ kind: 'drop', at: atOf('suggested', i, idea), idea })}>Drop</Button>
                      </>}>
                      {sendButton(idea)}
                    </IdeaRow>
                  );
                })}
              </div>
            )}
            {data.loose && <Text size={200} className={s.muted} data-testid="ideas-loose">{looseText(data.loose)}</Text>}
          </>
        )}
        {other.length > 0 && (
          <Text size={200} className={s.muted} data-testid="ideas-other">
            {`The file also has ${other.length === 1 ? 'a section' : 'sections'} this window doesn't show (${other.slice(0, NAMED).join(', ')}${other.length > NAMED ? ` and ${other.length - NAMED} more` : ''}); ${other.length === 1 ? 'it stays' : 'they stay'} as written.`}
          </Text>
        )}
      </div>
      <div className={s.foot} title={data?.path} data-testid="ideas-path">{data ? `Saved in ${data.path}${data.exists ? '' : ' (made when the first idea is added)'}` : ''}</div>
      {adding && (
        <IdeaDialog heading="Add idea" action="Add" initial={{ title: everyIdea.length ? startTitle(view.category, everyIdea) : '', details: '', size: '' }} ideas={everyIdea} onClose={() => setAdding(false)}
          onSave={async (f) => { try { await change(() => ideaAdd(project, f)); setAdding(false); noteAfter(f.title); return null; } catch (e) { return refused(e); } }} />
      )}
      {/* One dialog for the whole edit: after a clash it keeps what the owner typed (initial is read only when it opens). */}
      {editing && (
        <IdeaDialog heading="Edit idea" action="Save" theirs={editing.theirs} ideas={everyIdea}
          initial={{ title: editing.idea.title, details: editing.idea.details, size: editing.idea.size ?? '' }}
          onClose={() => setEditing(null)} onSave={(f) => saveEdit(editing, f)} />
      )}
      {asking && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setAsking(null); }}>
          <DialogSurface aria-label={asking.kind === 'remove' ? 'Remove idea' : 'Drop suggestion'}>
            <DialogBody>
              <DialogTitle>{asking.kind === 'remove' ? `Remove "${asking.idea.title}"?` : `Drop Claude's suggestion "${asking.idea.title}"?`}</DialogTitle>
              <DialogContent>{`It is taken out of the list (${data?.path ?? '.codeworks/ideas.md'}). Undo, right after, puts it back, and earlier versions of the list are kept in .codeworks/ideas-history.`}</DialogContent>
              <DialogActions>
                <Button onClick={() => setAsking(null)}>Cancel</Button>
                <Button appearance="primary" onClick={() => {
                  const a = asking;
                  setAsking(null);
                  void takeOut(a);
                }}>{asking.kind === 'remove' ? 'Remove' : 'Drop'}</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}
