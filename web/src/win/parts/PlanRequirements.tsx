import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Label, MessageBar,
  MessageBarActions, MessageBarBody, Text, Textarea, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  Add16Regular, ArrowDown16Regular, ArrowUp16Regular, ChevronDown16Regular, ChevronRight16Regular, Delete16Regular, Edit16Regular, Send16Regular,
} from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { RichText } from '../views';
import { VIEWS } from '../workbook';
import { putInMessageBox } from './messageBox';
import type { ChangeFn, TryFn } from './PlanBoard';
import { useDiscardGuard } from './PlanCardDialog';
import { LIMITS, findRequirementAgain, oneLine, sameName, type ItemAt, type PlanState, type ReqDraft, type Requirement, type RequirementFields } from './plan';
import { checkAllText, checkOneText, reqLabel, statusSummary, today } from './planText';

/**
 * The Requirements tab of the Plan window: the project's
 * numbered requirements, kept in <project>/.codeworks/plan/requirements.md, each with the status Claude gave it when asked
 * to check the work. The window NEVER writes a status: Check the work and Check this one only put a request in the
 * message box (unsent, as Future ideas' Send to Claude does); Claude writes the status lines in the file and they show
 * here within a few seconds. Editing a requirement's title or details takes its status off (it was checked against the
 * old words), and the dialog says so before it is saved; changing only its feature links keeps it. The window around the
 * tab owns what is shared with the Board tab: the notes and Undo at the top, what the files can't show and where they are
 * at the bottom, and the open form (kept across a reload).
 */

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  top: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, flexWrap: 'wrap' },
  list: { overflowY: 'auto', padding: '8px 10px 12px', display: 'flex', flexDirection: 'column', gap: '4px', minHeight: 0, '& > *': { flexShrink: 0 } },
  item: { borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  line: { display: 'flex', alignItems: 'flex-start', gap: '4px', minWidth: 0 },
  toggle: {
    flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '6px 8px', margin: 0, border: 'none', borderRadius: '6px',
    background: 'transparent', color: 'inherit', textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300, cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  chev: { flexShrink: 0, display: 'inline-flex', paddingTop: '2px', color: tokens.colorNeutralForeground3 },
  num: { flexShrink: 0, color: tokens.colorNeutralForeground3, fontVariantNumeric: 'tabular-nums', minWidth: '2.2em' },
  head: { display: 'grid', gap: '3px', minWidth: 0 },
  titleLine: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  title: { fontWeight: tokens.fontWeightSemibold, overflowWrap: 'anywhere' },
  note: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  chips: { display: 'flex', gap: '4px', flexWrap: 'wrap' },
  missing: { textDecorationLine: 'line-through' },
  rowActions: { display: 'flex', gap: '2px', alignItems: 'center', padding: '4px 4px 0 0', flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' },
  detail: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px', margin: '0 8px 8px 30px', padding: '8px 10px', borderRadius: '6px',
    background: tokens.colorNeutralBackground2, borderLeft: `3px solid ${VIEWS.plan.color}`, minWidth: 0,
  },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  empty: { display: 'grid', gap: '8px', padding: '10px 4px', maxWidth: '640px' },
  picks: { display: 'grid', gap: '0', maxHeight: '190px', overflowY: 'auto', padding: '4px 6px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px' },
  pickGroup: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, padding: '4px 0 0' },
  muted: { color: tokens.colorNeutralForeground3 },
});

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The status badge: always a word as well as a colour. */
const STATUS_BADGE: Record<string, { color: 'success' | 'danger' | 'warning' | 'informative'; text: string }> = {
  met: { color: 'success', text: 'Met' },
  'not met': { color: 'danger', text: 'Not met' },
  unclear: { color: 'warning', text: 'Unclear' },
  none: { color: 'informative', text: 'Not checked yet' },
};

/** Where the window's Check request went, in words (as Future ideas says where an idea went). */
function wentText(what: string, where: 'conversation' | 'other-tab' | 'terminal'): string {
  return where === 'conversation' ? `${what} is in your message box (Conversation window). Read it, then press Send.`
    : where === 'other-tab' ? `${what} is in this session's message box, in its Conversation window. Read it, then press Send.`
    : `${what} was typed into Claude's input line in the terminal (not sent).`;
}

/** One requirement: its number, title, status badge and feature chips (a click folds its details open), with its buttons beside it. */
function RequirementRow({ req, label, rowKey, open, onToggle, buttons, children }: {
  req: Requirement; label: string; rowKey: string; open: boolean; onToggle(): void; buttons: ReactNode; children: ReactNode;
}) {
  const s = useStyles();
  const id = useId();
  const st = STATUS_BADGE[req.status ?? 'none'];
  // Why a status can't be told apart from the file's own words: a status word the window doesn't know is shown as unclear with its text.
  const checked = req.status ? `Checked ${req.checked ?? '(no date)'}${req.reason ? ` · ${req.reason}` : ''}` : '';
  return (
    <div className={s.item} data-testid="req" data-id={req.id ?? ''} data-title={req.title} data-status={req.status ?? ''} data-row={rowKey}>
      <div className={s.line}>
        <button type="button" className={s.toggle} aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle} data-testid="req-toggle">
          <span className={s.chev}>{open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}</span>
          <span className={s.num} data-testid="req-label">{label}.</span>
          <span className={s.head}>
            <span className={s.titleLine}>
              <span className={s.title}>{req.title || '(no title)'}</span>
              <Badge appearance="tint" color={st.color} size="small" data-testid="req-status">{st.text}</Badge>
            </span>
            {checked && <span className={s.note} data-testid="req-checked">{checked}</span>}
            {(req.features.length > 0) && (
              <span className={s.chips} data-testid="req-features">
                {req.features.map((f) => {
                  const gone = req.missing.includes(f);
                  return (
                    <Badge key={f} appearance="outline" color={gone ? 'danger' : 'informative'} size="small" data-missing={gone ? 'true' : undefined}
                      title={gone ? 'No card on the board or in the ideas has this title' : 'A feature on the board'}>
                      <span className={gone ? s.missing : undefined}>{f}</span>{gone ? ' (not on the board)' : ''}
                    </Badge>
                  );
                })}
              </span>
            )}
          </span>
        </button>
        <div className={s.rowActions}>{buttons}</div>
      </div>
      {open && (
        <div id={id} className={s.detail} data-testid="req-details">
          {req.details ? <RichText text={req.details} /> : <Text className={s.muted}>No details.</Text>}
          <div className={s.actions}>{children}</div>
        </div>
      )}
    </div>
  );
}

/** Where a feature link can point: the board's cards and the ideas, by title, each once (names that differ only in case or spacing are one). */
function featureChoices(plan: PlanState): Array<{ group: string; titles: string[] }> {
  const seen = new Set<string>();
  const take = (list: Array<{ title: string }>) => list.flatMap((c) => {
    const t = c.title.trim();
    const k = oneLine(t).toLowerCase();
    if (!t || seen.has(k)) return [];
    seen.add(k);
    return [t];
  });
  return [
    { group: 'Planned', titles: take(plan.board.planned) },
    { group: 'Building', titles: take(plan.board.building) },
    { group: 'Done', titles: take(plan.board.done) },
    { group: 'Ideas', titles: take([...plan.ideas.mine, ...plan.ideas.suggested]) },
  ].filter((g) => g.titles.length > 0);
}

const fieldsOfReq = (r: Requirement): RequirementFields => ({ title: r.title, details: r.details, features: r.features });
const EMPTY: RequirementFields = { title: '', details: '', features: [] };

/**
 * Add requirement, and Edit. `onSave` answers an error to show above the fields (his text kept) or null when it went through.
 * `hadStatus`: the requirement has a Claude check, which a changed title or details takes off; `base`: the words it is compared
 * with (what the file has, to tell whether they changed, and the form as it was opened, to tell something was typed). `theirs`
 * is set after a clash: the requirement as it is on disk now (Load theirs puts it in the form), or null when it is gone (Save
 * then adds his text as a new requirement). Every change of the text is reported (`onDraft`) so the window can keep it.
 */
function RequirementDialog({ heading, action, initial, base, plan, hadStatus, theirs, onSave, onClose, onDraft }: {
  heading: string; action: string; initial: RequirementFields; base: RequirementFields; plan: PlanState; hadStatus: boolean;
  theirs?: RequirementFields | null;
  onSave(f: RequirementFields): Promise<string | null>; onClose(): void; onDraft(f: RequirementFields): void;
}) {
  const s = useStyles();
  const pickId = useId();
  const [f, setF] = useState(initial);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const draft = useRef(onDraft);
  draft.current = onDraft;
  useEffect(() => { draft.current(f); }, [f]);
  const guard = useDiscardGuard(JSON.stringify(f) !== JSON.stringify(base), onClose);
  const title = f.title.trim();
  const changedWords = f.title.trim() !== base.title.trim() || f.details !== base.details;
  const choices = featureChoices(plan);
  // Links to titles that match no card stay in the list (struck through) so they can be unchecked. (Names match as the server matches them.)
  const offered = choices.flatMap((g) => g.titles);
  const strays = f.features.filter((t) => !offered.some((o) => sameName(o, t)));
  const toggle = (t: string, on: boolean) => setF({ ...f, features: on ? [...f.features.filter((x) => !sameName(x, t)), t] : f.features.filter((x) => !sameName(x, t)) });
  const go = async () => {
    if (!title || busy) return;
    setBusy(true); setErr('');
    try { setErr((await onSave({ title, details: f.details, features: f.features })) ?? ''); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) guard.closeFromOutside(); }}>
      <DialogSurface aria-label={heading} style={{ maxWidth: 640 }}>
        <DialogBody>
          <DialogTitle>{heading}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10 }}>
            {guard.bar}
            {err && (
              <MessageBar intent="error" layout="multiline" data-testid="req-error">
                <MessageBarBody>{err}</MessageBarBody>
              </MessageBar>
            )}
            {theirs !== undefined && (
              <MessageBar intent="warning" layout="multiline" data-testid="req-clash">
                <MessageBarBody>{theirs
                  ? 'This requirement changed or moved on disk while you were editing it (Claude may have edited the file, or checked it). Save puts your version over it; Load theirs shows what is there now.'
                  : "This requirement was removed, renamed or copied on disk while you were editing it, so the window can't tell which one to change. Your text is still here: Add as new requirement puts it at the end of the list."}</MessageBarBody>
                {theirs && <MessageBarActions><Button size="small" onClick={() => setF(theirs)}>Load theirs</Button></MessageBarActions>}
              </MessageBar>
            )}
            {hadStatus && changedWords && (
              <MessageBar intent="warning" layout="multiline" data-testid="req-clears">
                <MessageBarBody>Claude's check of it will be cleared, since it was checked against the old words. Ask Claude to check it again after you save.</MessageBarBody>
              </MessageBar>
            )}
            <Field label="Requirement" required hint="Something the finished project must do, written so you can tell if it is done.">
              <Input autoFocus value={f.title} maxLength={LIMITS.title} onChange={(_, d) => setF({ ...f, title: d.value })} disabled={busy} aria-label="Requirement title"
                placeholder="e.g. A new user can make an account with an email and a password"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} />
            </Field>
            <Field label="Details" hint="How you would tell it is met: limits, examples, what counts. Optional.">
              <Textarea value={f.details} maxLength={LIMITS.details} onChange={(_, d) => setF({ ...f, details: d.value })} disabled={busy} aria-label="Requirement details" resize="vertical" textarea={{ style: { minHeight: 110 } }} />
            </Field>
            {/* Not a Field: it would give every checkbox in it the same id, and its label would belong to none of them. */}
            <div style={{ display: 'grid', gap: 2 }}>
              <Label id={`${pickId}-label`} weight="semibold">Features it is about</Label>
              <Text size={200} className={s.muted}>Optional: tick the cards on the board (or ideas) this requirement belongs to. Each card then shows how it stands.</Text>
              {choices.length === 0 && strays.length === 0 ? (
                <Text className={s.muted}>The board has no cards yet, so there is nothing to link. You can link it later.</Text>
              ) : (
                <div className={s.picks} role="group" aria-labelledby={`${pickId}-label`} data-testid="req-picks">
                  {choices.map((g) => (
                    <div key={g.group}>
                      <div className={s.pickGroup}>{g.group}</div>
                      {g.titles.map((t) => <Checkbox key={`${g.group}:${t}`} label={t} checked={f.features.some((x) => sameName(x, t))} disabled={busy} onChange={(_, d) => toggle(t, !!d.checked)} />)}
                    </div>
                  ))}
                  {strays.length > 0 && (
                    <div>
                      <div className={s.pickGroup}>Not on the board any more (untick to take the link off)</div>
                      {strays.map((t) => <Checkbox key={`gone:${t}`} label={<span className={s.missing}>{t}</span>} aria-label={`${t} (not on the board)`} checked disabled={busy} onChange={(_, d) => toggle(t, !!d.checked)} />)}
                    </div>
                  )}
                </div>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={!title || busy}>{theirs === null ? 'Add as new requirement' : action}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function RequirementsTab({ session, plan, change, tryChange, say, filter, draft, setDraft, typed }: {
  session: SessionView;
  plan: PlanState;
  /** Runs one change from a button; resolves to the state it answers, or null when it did not go through (the window says why). A label is what its Undo note says. */
  change: ChangeFn;
  /** Runs one change from a dialog: says nothing itself, the dialog shows what went wrong. */
  tryChange: TryFn;
  /** The window's note at the top. */
  say(intent: 'success' | 'error' | 'info' | 'warning', text: string): void;
  /** The window's search box text: only requirements whose title or details contain it (any case) show. */
  filter: string;
  /** The form that is open (the window keeps it across a reload), how to open or close it, and how its text is reported as it is typed. */
  draft: ReqDraft | null;
  setDraft(d: ReqDraft | null): void;
  typed(fields: RequirementFields): void;
}) {
  const s = useStyles();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<{ at: ItemAt; req: Requirement; label: string } | null>(null);
  const [refocus, setRefocus] = useState<{ row: string; dir: 'up' | 'down' } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const items = plan.requirements.items;

  const rowKeys = (() => {
    const seen = new Map<string, number>();
    return items.map((r) => { const n = seen.get(r.key) ?? 0; seen.set(r.key, n + 1); return `${r.key}#${n}`; });
  })();
  useEffect(() => {
    if (!refocus || busy) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find((r) => r.dataset.row === refocus.row);
    const arrow = (dir: string) => row?.querySelector<HTMLButtonElement>(`button[data-move="${dir}"]:not(:disabled)`);
    (arrow(refocus.dir) ?? arrow(refocus.dir === 'up' ? 'down' : 'up'))?.focus();
    setRefocus(null);
  }, [refocus, busy, plan]);

  const toggle = (k: string) => setOpen((o) => { const next = new Set(o); if (!next.delete(k)) next.add(k); return next; });
  /** One change from a button; resolves to the state it left (null: it didn't go through, and the window said why). */
  const act = async (c: Parameters<ChangeFn>[0], label?: string): Promise<PlanState | null> => {
    setBusy(true);
    try { return await change(c, label); } finally { setBusy(false); }
  };
  const atOf = (i: number): ItemAt => ({ index: i, key: items[i].key });

  // A Remove has its Undo in the window's note at the top (it stays while the tab is switched).
  const remove = (a: { at: ItemAt; req: Requirement; label: string }) => void act({ op: 'req.remove', at: a.at }, `Removed ${a.label}. "${a.req.title}".`);
  const move = (i: number, dir: 'up' | 'down') => void act({ op: 'req.move', at: atOf(i), dir }).then((after) => { if (after) setRefocus({ row: rowKeys[i], dir }); });

  /** Put a Check request in the message box and say where it went. */
  const give = async (what: string, text: string) => {
    try { say('success', `${wentText(what, await putInMessageBox(session, text))} Claude writes each result under its requirement in ${plan.requirements.path}, and it shows here.`); }
    catch (e) { say('error', (e as Error).message); }
  };
  const checkAll = () => void give('The check request', checkAllText(today(), plan.requirements.path));
  const checkOne = (r: Requirement, i: number) => void give(`The request to check ${reqLabel(r, i)}`, checkOneText(r, today(), plan.requirements.path));

  const openAdd = () => setDraft({ mode: 'add', fields: EMPTY });
  const openEdit = (r: Requirement, i: number) => setDraft({
    mode: 'edit', at: atOf(i), orig: { key: r.key, id: r.id, title: r.title, details: r.details, features: r.features, checked: r.status !== null }, fields: fieldsOfReq(r),
  });

  /** The dialogs' Save: closes when the change went through; else the text stays, with the reason above it. */
  const saveNew = async (f: RequirementFields): Promise<string | null> => {
    const r = await tryChange({ op: 'req.add', fields: f });
    if (!r.ok) return r.error;
    setDraft(null);
    if (r.state.note) say('info', r.state.note);
    return null;
  };
  const saveEdit = async (d: Extract<ReqDraft, { mode: 'edit' }>, f: RequirementFields): Promise<string | null> => {
    if (d.clash === null) return saveNew(f); // it is gone: his text goes in as a new requirement
    // Aimed at the requirement as it is now (it may have moved meanwhile), found by its content.
    const i = items.findIndex((r) => r.key === d.at.key);
    let fresh: PlanState | null = plan;
    if (i >= 0) {
      const r = await tryChange({ op: 'req.edit', at: { index: i, key: d.at.key }, fields: f });
      if (r.ok) {
        setDraft(null);
        // When the edit took Claude's check off, the server's note says so (it is the one that knows); it is not worded again here.
        say(d.orig.checked && r.state.note ? 'warning' : 'success', `Saved.${r.state.note ? ` ${r.state.note}` : ''}`);
        return null;
      }
      if (!r.stale) return r.error;
      fresh = r.fresh;
    }
    // It changed on disk under the edit (Claude's status line changes a requirement's key): aim it at the same requirement where it is now
    // (the same key, else its number, else its title), keeping his text, or offer the text as a new one.
    if (!fresh) return "The requirements couldn't be read again, so nothing was changed. Your text is still here: try again, or Cancel.";
    const j = findRequirementAgain(fresh.requirements.items, d.orig, d.at.index);
    if (j === null) { setDraft({ ...d, fields: f, clash: null }); return null; }
    const now = fresh.requirements.items[j];
    setDraft({
      mode: 'edit', at: { index: j, key: now.key }, orig: { key: now.key, id: now.id, title: now.title, details: now.details, features: now.features, checked: now.status !== null },
      fields: f, clash: fieldsOfReq(now),
    });
    return null;
  };

  const q = filter.trim().toLowerCase();
  const filtered = !!q;
  const shownIdx = items.flatMap((r, i) => (!q || r.title.toLowerCase().includes(q) || r.details.toLowerCase().includes(q) ? [i] : []));
  const { loose } = plan.requirements.notice;
  const frozen = 'Clear the search first: with some requirements hidden, a move could swap with one you cannot see.';

  return (
    <div className={s.root} data-testid="plan-requirements">
      <div className={s.top}>
        <Button appearance="primary" size="small" icon={<Add16Regular />} onClick={openAdd}>Add requirement</Button>
        <Button size="small" icon={<Send16Regular />} disabled={!items.length} onClick={checkAll}
          title="Put a request in your message box asking Claude to check the work against every requirement (not sent)">Check the work</Button>
        <span style={{ flex: 1 }} />
        <Text size={200} className={s.muted} data-testid="req-summary">{statusSummary(items)}</Text>
      </div>
      <div ref={listRef} className={s.list}>
        {!items.length && (loose ? (
          <div className={s.empty} data-testid="req-loose-only">
            <Text weight="semibold" size={400}>No requirements the window can show</Text>
            <Text data-testid="req-loose">The file has text that isn't in a requirement; the note at the bottom of the window says where.</Text>
          </div>
        ) : (
          <div className={s.empty} data-testid="req-empty">
            <Text weight="semibold" size={400}>No requirements yet</Text>
            <Text>A requirement is something the finished project must do, written so you can tell if it is done.</Text>
            <Text>For example: "A new user can make an account with an email and a password."</Text>
            <Text>Write your requirements here. When you press Check the work, Claude looks at the code and marks each one met, not met or unclear, with the file that shows it. Tick a requirement's features and each card on the Board shows how it stands.</Text>
            <div><Button appearance="primary" size="small" icon={<Add16Regular />} onClick={openAdd}>Add requirement</Button></div>
          </div>
        ))}
        {items.length > 0 && q && shownIdx.length === 0 && <Text className={s.muted} data-testid="req-nomatch">{`No requirement has "${filter.trim()}" in its title or details.`}</Text>}
        {items.length > 0 && q && shownIdx.length > 0 && shownIdx.length < items.length && (
          <Text size={200} className={s.muted} data-testid="req-filtered">{`Showing ${shownIdx.length} of ${plural(items.length, 'requirement')}.`}</Text>
        )}
        {shownIdx.map((i) => {
          const r = items[i];
          const k = rowKeys[i];
          return (
            <RequirementRow key={k} req={r} label={reqLabel(r, i)} rowKey={k} open={open.has(k)} onToggle={() => toggle(k)}
              buttons={<>
                <Button size="small" appearance="subtle" icon={<Send16Regular />} disabled={busy} onClick={() => checkOne(r, i)}
                  title="Put a request in your message box asking Claude to check the work against this requirement (not sent)">Check this one</Button>
                <Tooltip content={filtered ? frozen : 'Move up'} relationship="label"><Button size="small" appearance="subtle" icon={<ArrowUp16Regular />} data-move="up" disabled={busy || filtered || i === 0} onClick={() => move(i, 'up')} /></Tooltip>
                <Tooltip content={filtered ? frozen : 'Move down'} relationship="label"><Button size="small" appearance="subtle" icon={<ArrowDown16Regular />} data-move="down" disabled={busy || filtered || i === items.length - 1} onClick={() => move(i, 'down')} /></Tooltip>
              </>}>
              <Button size="small" icon={<Edit16Regular />} disabled={busy} onClick={() => openEdit(r, i)}>Edit</Button>
              <Button size="small" icon={<Delete16Regular />} disabled={busy} onClick={() => setAsking({ at: atOf(i), req: r, label: reqLabel(r, i) })}>Remove</Button>
            </RequirementRow>
          );
        })}
      </div>
      {draft?.mode === 'add' && (
        <RequirementDialog heading="Add requirement" action="Add" plan={plan} hadStatus={false} initial={draft.fields} base={EMPTY}
          onDraft={typed} onClose={() => setDraft(null)} onSave={saveNew} />
      )}
      {draft?.mode === 'edit' && (
        <RequirementDialog heading="Edit requirement" action="Save" plan={plan} hadStatus={draft.orig.checked} initial={draft.fields}
          base={{ title: draft.orig.title, details: draft.orig.details, features: draft.orig.features }} theirs={draft.clash}
          onDraft={typed} onClose={() => setDraft(null)} onSave={(f) => saveEdit(draft, f)} />
      )}
      {asking && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setAsking(null); }}>
          <DialogSurface aria-label="Remove requirement">
            <DialogBody>
              <DialogTitle>{`Remove ${asking.label}. "${asking.req.title}"?`}</DialogTitle>
              <DialogContent>{`It is taken out of the list (${plan.requirements.path}). Undo, right after, puts it back, and earlier versions of the file are kept in .codeworks/plan/history.`}</DialogContent>
              <DialogActions>
                <Button onClick={() => setAsking(null)}>Cancel</Button>
                <Button appearance="primary" onClick={() => { const a = asking; setAsking(null); remove(a); }}>Remove</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}
