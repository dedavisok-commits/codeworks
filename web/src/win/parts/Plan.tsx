import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger,
  MessageBar, MessageBarActions, MessageBarBody, Radio, RadioGroup, Select, Spinner, Tab, TabList, Text, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import { Add16Regular, MoreHorizontal20Regular } from '@fluentui/react-icons';
import { ApiError, api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import PlanBoard, { type ChangeFn, type EditTarget, type TryFn } from './PlanBoard';
import PlanCardDialog, { EMPTY_FORM, type FormFields } from './PlanCardDialog';
import { startTitle } from './IdeaViewPicks';
import { hasTitle, viewFrom } from './ideaView';
import { RequirementsTab } from './PlanRequirements';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';
import {
  COLUMN_LABEL, DEFAULT_FILTER, atOfFound, downloadUrl, findCardAgain, guessPlanFile, matchesFilter, milestoneValue, noticeLines, planChange, planLoad, planUndo, sameName, usePlan,
  type CardAt, type CardBefore, type CardFields, type Column, type MsDraft, type PlanChange, type PlanFilter, type PlanState, type ReqDraft, type RequirementFields,
} from './plan';

/**
 * The Plan window: the project's roadmap board and its requirements. Board: ideas become planned
 * features, then get built, then are done, grouped into milestones. Requirements: what the finished project must do, which
 * Claude checks its work against. The board is kept in <project>/.codeworks/plan/board.md, the requirements in requirements.md,
 * and the Idea column is the Future ideas list (.codeworks/ideas.md). The window follows the files (a change made on disk shows
 * within a few seconds), a change aimed at a card that changed meanwhile is refused with the plan as it is now, and a Remove,
 * Drop or Load can be undone right after. The tab, the filters and an open Add or Edit form's text (a feature's, a requirement's
 * or a milestone's) are kept in this browser (per window and project) and come back after a reload or a restart.
 */

/** What to do after a change was refused because the plan changed on disk meanwhile. */
const STALE_TAIL = 'This is the plan as it is now: try again if you still want to.';
const MAX_FILE = 4 * 1024 * 1024;
/** The server's own words for a change refused because of a clash (not its bare status text). */
const serverWords = (m: string) => (m && !/^(Conflict|Bad Request)$/i.test(m) ? m : '');
/** The server's words for a move that stopped part way (server/src/services/plan.ts HalfMoved); it has no code to match on. */
const HALF_MOVED = /so it is both an idea and a card now/;
const STALE_REASON ="The plan changed on disk meanwhile (Claude may have edited it), so that wasn't done.";

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto auto minmax(0, 1fr) auto auto', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  top: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, flexWrap: 'wrap' },
  scroll: { overflowY: 'auto', minHeight: 0, padding: '8px 10px' },
  retry: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '8px 10px' },
  about: { display: 'grid', gap: '10px', padding: '12px 14px', maxWidth: '680px', borderRadius: '8px', background: tokens.colorNeutralBackground2, border: `1px solid ${tokens.colorNeutralStroke2}`, margin: '8px 10px' },
  actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  notices: { display: 'grid', gap: '2px', padding: '2px 10px', borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  foot: { padding: '2px 10px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, color: tokens.colorNeutralForeground3, fontSize: '12px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

type Tab = 'board' | 'requirements';
/** The Add or Edit feature form that is open: what it is for and the text typed in it so far (`base`: the text it was opened with, to tell something was typed). */
type Draft =
  | { mode: 'add'; column: Column; fields: FormFields; base: FormFields; clash?: null }
  | { mode: 'edit'; column: Column; from: Column; at: CardAt; orig: CardBefore; fields: FormFields; base: FormFields; clash?: FormFields | null; big?: true };
/** What this browser keeps for a window in one project (see storeKey). */
interface Saved { tab: Tab; filter: PlanFilter; draft: Draft | null; req: ReqDraft | null; ms: MsDraft | null }

/**
 * Kept per window AND project: when the session moves into a nested project the window is rebuilt under the same id, and each
 * project's tab, filters and forms are its own (going back finds them again).
 */
const storeKey = (winId: string, project: string) => `cw-plan:${winId}:${project}`;
const isStr = (x: unknown): x is string => typeof x === 'string';
const isLink = (l: unknown): boolean => !!l && typeof l === 'object' && ['diagram', 'file', 'session'].includes((l as { kind?: string }).kind ?? '') && isStr((l as { target?: unknown }).target);
const isFields = (f: unknown): f is FormFields => {
  const x = f as FormFields | null;
  return !!x && isStr(x.title) && isStr(x.details) && isStr(x.size) && isStr(x.milestone) && Array.isArray(x.links) && x.links.every(isLink);
};
const isReqFields = (f: unknown): f is RequirementFields => {
  const x = f as RequirementFields | null;
  return !!x && isStr(x.title) && isStr(x.details) && Array.isArray(x.features) && x.features.every(isStr);
};
const isMsFields = (f: unknown): f is MsDraft['fields'] => {
  const x = f as MsDraft['fields'] | null;
  return !!x && isStr(x.title) && isStr(x.due) && isStr(x.details);
};
const COLUMN_NAMES: string[] = ['idea', 'planned', 'building', 'done'];
const isAt = (a: unknown): a is CardAt => {
  const x = a as CardAt | null;
  return !!x && isStr(x.key) && typeof x.index === 'number' && COLUMN_NAMES.includes(x.column) && (x.column !== 'idea' || x.group === 'mine' || x.group === 'suggested');
};
const isItemAt = (a: unknown): a is { index: number; key: string } => !!a && isStr((a as { key?: unknown }).key) && typeof (a as { index?: unknown }).index === 'number';
/** An optional clash: absent, null (the thing is gone), or the thing as it is on disk. */
const clashOk = (c: unknown, ok: (x: unknown) => boolean) => c === undefined || c === null || ok(c);

/** What this browser kept for the window in this project; anything unexpected is ignored (storage can be blocked, cleared or hand-edited). */
function readSaved(winId: string, project: string): Saved {
  const out: Saved = { tab: 'board', filter: DEFAULT_FILTER, draft: null, req: null, ms: null };
  try {
    const j = JSON.parse(localStorage.getItem(storeKey(winId, project)) ?? 'null') as Partial<Saved> | null;
    if (!j || typeof j !== 'object') return out;
    if (j.tab === 'requirements') out.tab = 'requirements';
    const f = j.filter;
    if (f && isStr(f.milestone) && isStr(f.q) && typeof f.suggestions === 'boolean') out.filter = { milestone: f.milestone, q: f.q, suggestions: f.suggestions, ...viewFrom(f) };
    const d = j.draft as Draft | null | undefined;
    if (d && (d.mode === 'add' || d.mode === 'edit') && COLUMN_NAMES.includes(d.column) && isFields(d.fields)) {
      const base = isFields(d.base) ? d.base : d.fields;
      if (d.mode === 'add' && d.clash === undefined) out.draft = { mode: 'add', column: d.column, fields: d.fields, base };
      else if (d.mode === 'add' && d.clash === null) out.draft = { mode: 'add', column: d.column, fields: d.fields, base, clash: null };
      else if (d.mode === 'edit' && isAt(d.at) && d.orig && isStr(d.orig.title) && isStr(d.orig.key) && clashOk(d.clash, isFields)) {
        out.draft = { mode: 'edit', column: d.column, from: COLUMN_NAMES.includes(d.from) ? d.from : d.column, at: d.at, orig: d.orig, fields: d.fields, base, ...(d.clash !== undefined ? { clash: d.clash } : {}), ...(d.big === true ? { big: true as const } : {}) };
      }
    }
    const r = j.req as ReqDraft | null | undefined;
    if (r && isReqFields(r.fields)) {
      if (r.mode === 'add') out.req = { mode: 'add', fields: r.fields };
      else if (r.mode === 'edit' && isItemAt(r.at) && r.orig && isStr(r.orig.key) && isStr(r.orig.title) && isStr(r.orig.details) && Array.isArray(r.orig.features) && clashOk(r.clash, isReqFields)) {
        out.req = { mode: 'edit', at: r.at, orig: { key: r.orig.key, id: isStr(r.orig.id) ? r.orig.id : null, title: r.orig.title, details: r.orig.details, features: r.orig.features.filter(isStr), checked: !!r.orig.checked }, fields: r.fields, ...(r.clash !== undefined ? { clash: r.clash } : {}), ...(r.big === true ? { big: true as const } : {}) };
      }
    }
    const m = j.ms as MsDraft | null | undefined;
    if (m && isMsFields(m.fields) && (m.at === undefined || isItemAt(m.at)) && clashOk(m.clash, isMsFields)) {
      out.ms = { ...(m.at ? { at: m.at } : {}), ...(m.orig && isStr(m.orig.key) && isStr(m.orig.title) ? { orig: m.orig } : {}), fields: m.fields, base: isMsFields(m.base) ? m.base : m.fields, ...(m.clash !== undefined ? { clash: m.clash } : {}), ...(m.big === true ? { big: true as const } : {}) };
    }
  } catch { /* nothing kept, or storage blocked */ }
  return out;
}

/**
 * Above this size the copy of a form "as it was opened" (`base`, and a requirement's `orig.details`) is not stored: a hand-written
 * card of a few MB would otherwise be written two or three times over, on every save, into storage the layouts and drafts share (a full
 * quota stops all saving). What is lost then is only the comparison with the opened text: the form reads as unchanged-from-what-was-typed
 * (no "throw away what you typed?" question on Escape, no "check will be cleared" warning), and a clash is found by re-reading the plan.
 */
const BASE_CAP = 100_000;
const slim = (s: Saved): Saved => {
  const big = (x: unknown) => JSON.stringify(x).length > BASE_CAP;
  const out = { ...s };
  // `big` marks a form whose opened text was left out: it can't be told unchanged, so it counts as having text (see unfinished).
  if (out.draft && big(out.draft.base)) { const { base: _b, ...rest } = out.draft; out.draft = { ...rest, big: true } as unknown as Draft; }
  if (out.ms && big(out.ms.base)) { const { base: _b, ...rest } = out.ms; out.ms = { ...rest, big: true } as unknown as MsDraft; }
  if (out.req?.mode === 'edit' && big(out.req.orig)) out.req = { ...out.req, big: true, orig: { ...out.req.orig, details: out.req.fields.details, features: out.req.fields.features } };
  return out;
};
/** Nothing worth keeping (the defaults, no form): the key is removed, so a window that was never used leaves nothing behind. */
const isDefault = (s: Saved) => s.tab === 'board' && !s.draft && !s.req && !s.ms && JSON.stringify(s.filter) === JSON.stringify(DEFAULT_FILTER);
function writeSaved(winId: string, project: string, s: Saved) {
  try {
    if (isDefault(s)) localStorage.removeItem(storeKey(winId, project));
    else localStorage.setItem(storeKey(winId, project), JSON.stringify(slim(s)));
  } catch { /* storage blocked or full */ }
}

/**
 * Save a file the server sends as an attachment, without leaving the page. It is fetched first, so a refusal (the file isn't
 * there, the login ran out) reaches the window as an error instead of a download that silently never happens.
 */
async function download(url: string): Promise<void> {
  const res = await api<Response>(url, { raw: true });
  const blob = await res.blob();
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'plan.md';
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** The text of a file; refuses one that isn't valid UTF-8 (reading it as text would silently turn the bad bytes into U+FFFD and load that). */
const readText = (f: File): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => {
    try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(r.result as ArrayBuffer))); }
    catch { reject(new Error(`"${f.name}" isn't plain UTF-8 text, so it can't be loaded as a plan file.`)); }
  };
  r.onerror = () => reject(new Error(`"${f.name}" couldn't be read.`));
  r.readAsArrayBuffer(f);
});

const formOf = (c: { title: string; details: string; size: string | null; milestone?: string | null; links?: FormFields['links'] }): FormFields =>
  ({ title: c.title, details: c.details, size: c.size ?? '', milestone: c.milestone ?? '', links: c.links ?? [] });

/** A note at the top. */
type Msg = { intent: 'success' | 'error' | 'info' | 'warning'; text: string };
/** A Remove, Drop or Load that can be undone: what it did, the version it replaced, and the plan it left (`hash`). */
type Undoable = { text: string; undo: NonNullable<PlanState['undo']>; hash: string };
/** The ops whose change gets an Undo note. */
const UNDOABLE = new Set<PlanChange['op']>(['card.remove', 'idea.drop', 'milestone.remove', 'req.remove']);

const EMPTY_REQ: RequirementFields = { title: '', details: '', features: [] };

/** An open form, kept: its state, how to open/close/re-aim it, and how to report its text as it is typed (the text goes to storage, not to state). */
function useKept<T extends object>(key: 'draft' | 'req' | 'ms', initial: T | null, persist: (patch: Partial<Saved>, later?: boolean) => void) {
  const [value, setValue] = useState<T | null>(initial);
  const ref = useRef<T | null>(initial);
  const set = useCallback((d: T | null) => { ref.current = d; setValue(d); persist({ [key]: d } as Partial<Saved>); }, [key, persist]);
  const typed = useCallback((patch: Partial<T>) => {
    if (!ref.current) return;
    ref.current = { ...ref.current, ...patch };
    persist({ [key]: ref.current } as Partial<Saved>, true); // keystrokes are written a little later, together
  }, [key, persist]);
  return { value, set, typed, ref };
}

/** `project`: the session's project folder (the worksheet opens this window only for a session in a project). */
export default function PlanView({ session, project, winId }: { session: SessionView; project: string; winId: string }) {
  const s = useStyles();
  const initial = useRef<Saved | null>(null);
  if (!initial.current) initial.current = readSaved(winId, project);
  const saved = useRef<Saved>(initial.current);
  const [tab, setTab] = useState<Tab>(initial.current.tab);
  // A tab a feature adds (slot plan.tab) is named `feature:<id>:<label>`; it takes the whole window under the tabs.
  const featureTabs = useSlotEntries('plan.tab');
  const [featureTab, setFeatureTab] = useState<string | null>(null);
  const featureEntry = featureTab ? featureTabs.find((e) => `feature:${e.feature}:${e.label}` === featureTab) : undefined;
  const [filter, setFilter] = useState<PlanFilter>(initial.current.filter);
  const [about, setAbout] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const say = useCallback((intent: Msg['intent'], text: string) => setMsg({ intent, text }), []);
  const onDisk = useCallback(() => setMsg((m) => (m && (m.intent === 'warning' || m.intent === 'error') ? m
    : { intent: 'info', text: 'The plan changed on disk (Claude may have moved a card), so it was reloaded.' })), []);
  const { data, error, reload, change: run } = usePlan(project, { onDisk });
  const [undoable, setUndoable] = useState<Undoable | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState<{ name: string; text: string; which: Tab | ''; err: string; busy: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // What is kept per window and project: the tab, the filters and the open forms (a form writes its own text as it is typed).
  // Opening, closing and re-aiming a form are written at once; the text typed in one is written at most every 300 ms (a long card
  // is a long write), and when the page goes away or the window closes.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const write = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    writeSaved(winId, project, saved.current);
  }, [winId, project]);
  const persist = useCallback((patch: Partial<Saved>, later = false) => {
    saved.current = { ...saved.current, ...patch };
    if (!later) write(); else if (!timer.current) timer.current = setTimeout(write, 300);
  }, [write]);
  useEffect(() => {
    window.addEventListener('pagehide', write);
    window.addEventListener('beforeunload', write);
    return () => { window.removeEventListener('pagehide', write); window.removeEventListener('beforeunload', write); write(); };
  }, [write]);
  useEffect(() => { persist({ tab, filter }); }, [tab, filter, persist]);
  // A form that was open when the page went away is not opened by itself (a dialog over a worksheet that isn't showing is the first
  // thing the owner would meet): a note offers it, and it stays kept until it is opened or thrown away.
  const card = useKept<Draft>('draft', null, persist);
  const req = useKept<ReqDraft>('req', null, persist);
  const ms = useKept<MsDraft>('ms', null, persist);
  const [parked, setParked] = useState({ card: initial.current.draft, req: initial.current.req, ms: initial.current.ms });
  const [msOpen, setMsOpen] = useState(false);
  const draft = card.value;
  // Opening a form of a kind makes the kept one of that kind stale.
  useEffect(() => { if (card.value) setParked((p) => (p.card ? { ...p, card: null } : p)); }, [card.value]);
  useEffect(() => { if (req.value) setParked((p) => (p.req ? { ...p, req: null } : p)); }, [req.value]);
  useEffect(() => { if (ms.value) setParked((p) => (p.ms ? { ...p, ms: null } : p)); }, [ms.value]);
  const reopen = (kind: 'card' | 'req' | 'ms') => {
    setAsk((a) => (a?.kind === kind ? null : a));
    if (kind === 'card' && parked.card) card.set(parked.card);
    else if (kind === 'req' && parked.req) { setTab('requirements'); req.set(parked.req); }
    else if (kind === 'ms' && parked.ms) { setTab('board'); setMsOpen(true); ms.set(parked.ms); }
  };
  const forget = (kind: 'card' | 'req' | 'ms') => {
    setAsk((a) => (a?.kind === kind ? null : a)); // its question is about the form that is gone
    persist({ [kind === 'card' ? 'draft' : kind]: null } as Partial<Saved>);
    setParked((p) => ({ ...p, [kind]: null }));
  };
  const quoted = (t: string) => (t.trim() ? ` ("${t.trim()}")` : '');
  const describe = (kind: 'card' | 'req' | 'ms'): string => {
    const { card: c, req: r, ms: m } = parked;
    return kind === 'card' && c ? `a ${c.mode === 'add' ? 'new' : 'changed'} feature${quoted(c.fields.title)}`
      : kind === 'req' && r ? `a ${r.mode === 'add' ? 'new' : 'changed'} requirement${quoted(r.fields.title)}`
      : kind === 'ms' && m ? `a ${m.at ? 'changed' : 'new'} milestone${quoted(m.fields.title)}` : '';
  };
  const parkedNotes = (['card', 'req', 'ms'] as const).filter((k) => parked[k] !== null);
  /** Does the kept form of this kind have text that opening another would throw away? */
  const unfinished = (kind: 'card' | 'req' | 'ms'): boolean => {
    const { card: c, req: r, ms: m } = parked;
    if (kind === 'card' && c) return c.mode === 'add' ? !!(hasTitle(c.fields.title) || c.fields.details.trim() || c.fields.size.trim() || c.fields.links.length) : !!c.big || JSON.stringify(c.fields) !== JSON.stringify(c.base);
    if (kind === 'req' && r) return r.mode === 'add' ? !!(r.fields.title.trim() || r.fields.details.trim() || r.fields.features.length)
      : !!r.big || JSON.stringify(r.fields) !== JSON.stringify({ title: r.orig.title, details: r.orig.details, features: r.orig.features });
    if (kind === 'ms' && m) return m.at ? !!m.big || JSON.stringify(m.fields) !== JSON.stringify(m.base) : !!(m.fields.title.trim() || m.fields.due.trim() || m.fields.details.trim());
    return false;
  };
  /** Opening a new form of a kind with a kept one waiting (with text in it) asks first: it would replace it. */
  const [ask, setAsk] = useState<{ kind: 'card' | 'req' | 'ms'; go(): void } | null>(null);
  const opening = (kind: 'card' | 'req' | 'ms', go: () => void) => { if (unfinished(kind)) setAsk({ kind, go }); else go(); };

  useEffect(() => {
    if (!msg || msg.intent === 'error' || msg.intent === 'warning') return;
    const t = setTimeout(() => setMsg(null), 8000);
    return () => clearTimeout(t);
  }, [msg]);
  // Undo is offered for 20 s, and only while the plan is the one the change left (the server would refuse it otherwise).
  const hash = data?.hash;
  useEffect(() => {
    if (!undoable) return;
    if (hash !== undoable.hash) { setUndoable(null); return; }
    const t = setTimeout(() => setUndoable(null), 20_000);
    return () => clearTimeout(t);
  }, [undoable, hash]);

  /** One call that answers the plan, run through the hook (so no check runs meanwhile); throws what the server refused. */
  const core = useCallback(async (call: () => Promise<PlanState>): Promise<PlanState> => {
    setBusy(true);
    try { return await run(call); } finally { setBusy(false); }
  }, [run]);

  /**
   * Reads the plan again after a refusal and words it (400: say, it would hide cards; 409: it changed on disk). `reason` is the
   * reason alone (for a note that has its own ending), `stale` that the change was aimed at something that changed, `fresh`
   * the plan read again.
   */
  const refusal = useCallback(async (e: unknown): Promise<{ error: string; reason: string; warn: boolean; stale: boolean; fresh: PlanState | null }> => {
    if (e instanceof ApiError && (e.status === 409 || e.status === 400)) {
      const fresh = await reload();
      // The one 409 where something DID change: a move between Future ideas and the board that stopped part way and could not be taken
      // back. Its words say so; "nothing was changed" and "try again" would be wrong, so they are shown as they are.
      if (e.status === 409 && HALF_MOVED.test(e.message)) return { error: e.message, reason: e.message, warn: true, stale: false, fresh };
      const stale = e.status === 409;
      const words = serverWords(e.message);
      return {
        error: stale ? `${words || STALE_REASON} ${STALE_TAIL}` : e.message,
        reason: stale ? (words || 'the plan changed on disk meanwhile') : e.message,
        warn: true, stale, fresh,
      };
    }
    const message = (e as Error).message;
    return { error: `That didn't work: ${message}`, reason: message, warn: false, stale: false, fresh: null };
  }, [reload]);

  /** One change: the state it left, or what went wrong (nothing is shown; `change` below says it). */
  const tryChange: TryFn = useCallback(async (c, label) => {
    try {
      const state = await core(() => planChange(project, c));
      if (UNDOABLE.has(c.op) && state.undo) {
        setMsg(null);
        setUndoable({ text: [label ?? 'Removed.', state.note].filter(Boolean).join(' '), undo: state.undo, hash: state.hash });
      } else if (state.note) say('info', state.note);
      return { ok: true, state };
    } catch (e) { return { ok: false, ...(await refusal(e)) }; }
  }, [core, project, refusal, say]);
  const change: ChangeFn = useCallback(async (c, label) => {
    const r = await tryChange(c, label);
    if (r.ok) return r.state;
    say(r.warn ? 'warning' : 'error', r.error);
    return null;
  }, [tryChange, say]);

  const undo = async (u: Undoable) => {
    setUndoable(null);
    try { await core(() => planUndo(project, u.undo)); say('success', 'Undone: the plan is as it was before.'); } catch (e) { const r = await refusal(e); say(r.warn ? 'warning' : 'error', r.error); }
  };

  // The Add and Edit feature form.
  const openAdd = (column: Column = 'planned') => {
    // The card starts in the milestone being shown, so it isn't hidden by the filter it is added under.
    // An idea added under a category filter starts in that category, for the same reason.
    const title = column === 'idea' && data ? startTitle(filter.category, [...data.ideas.mine, ...data.ideas.suggested]) : '';
    const fields: FormFields = { ...EMPTY_FORM, title, milestone: filter.milestone.startsWith('m:') ? filter.milestone.slice(2) : '' };
    opening('card', () => card.set({ mode: 'add', column, fields, base: fields }));
  };
  const openEdit = (t: EditTarget) => opening('card', () => card.set({
    mode: 'edit', column: t.column, from: t.column, at: t.at, orig: { title: t.card.title, key: t.card.key, by: t.card.by, added: t.card.added, kept: t.card.kept }, fields: t.fields, base: t.fields,
  }));
  const closeDraft = () => card.set(null);
  const typed = useCallback((column: Column, fields: FormFields) => card.typed({ column, fields }), [card.typed]);

  /** Why a card just added isn't on the board in front of him, when the filters hide it ('' when it shows). */
  const hiddenBy = (item: { title: string; details: string; milestone: string }, col: Column): string => {
    const why: string[] = [];
    if (!matchesFilter(item, { ...filter, milestone: 'all', category: 'all' }, col === 'idea')) why.push('the search');
    if (!matchesFilter(item, { ...filter, q: '', category: 'all' }, col === 'idea')) why.push('the milestone filter');
    if (!matchesFilter(item, { ...filter, q: '', milestone: 'all' }, col === 'idea')) why.push('the category filter');
    return why.length ? ` It isn't shown because of ${why.join(' and ')}: clear ${why.length > 1 ? 'them' : 'it'} to see it.` : '';
  };

  const saveCard = async (d: Draft, col: Column, f: FormFields): Promise<string | null> => {
    // An edit is aimed at the column the card is in now (after a clash it may be another one than the form was opened in).
    const target = d.mode === 'edit' ? d.at.column : col;
    const fields: CardFields = target === 'idea' ? { title: f.title, details: f.details, size: f.size } : { title: f.title, details: f.details, size: f.size, milestone: f.milestone, links: f.links };
    try {
      const state = await core(() => planChange(project, d.mode === 'add' ? { op: 'card.add', column: col, fields } : { op: 'card.edit', at: d.at, fields }));
      if (d.mode === 'add') say('success', `Added "${f.title}" to ${COLUMN_LABEL[col]}.${hiddenBy({ title: f.title, details: f.details, milestone: col === 'idea' ? '' : f.milestone }, col)}${state.note ? ` ${state.note}` : ''}`);
      else {
        // An idea whose new category the filter hides says so, as an added one does.
        const hidden = target === 'idea' ? hiddenBy({ title: f.title, details: f.details, milestone: '' }, 'idea').trim() : '';
        if (state.note || hidden) say('info', [state.note, hidden].filter(Boolean).join(' '));
      }
      closeDraft();
      return null;
    } catch (e) {
      if (d.mode === 'add' || !(e instanceof ApiError && e.status === 409)) return (await refusal(e)).error;
      // The card changed on disk under the edit: aim it at the same card where it is now (in any column: a card Claude moved is
      // moved, not gone), or offer its text as a new one. What was typed is kept, and so is the clash, across a reload.
      const fresh = await reload();
      if (!fresh) return "The plan couldn't be read again, so nothing was changed. Your text is still here: try again, or Cancel.";
      const now = card.ref.current;
      const typedNow = now ? { column: now.column, fields: now.fields } : { column: d.column, fields: f };
      const found = findCardAgain(fresh, d.orig, { column: d.at.column, index: d.at.index });
      if (found) card.set({ ...d, column: found.column, at: atOfFound(found), fields: typedNow.fields, clash: formOf(found.card) });
      else card.set({ mode: 'add', column: d.from, fields: typedNow.fields, base: d.base, clash: null });
      return null;
    }
  };

  // Loading a plan file someone gave you.
  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE) { say('error', `"${file.name}" is bigger than 4 MB, so it can't be a plan file.`); return; }
    try {
      const text = await readText(file);
      if (text.includes('\u0000')) { say('error', `"${file.name}" doesn't look like a text file.`); return; }
      setLoading({ name: file.name, text, which: guessPlanFile(text) ?? '', err: '', busy: false });
    } catch (er) { say('error', (er as Error).message); }
  };
  const load = async () => {
    if (!loading || !loading.which) return;
    const which = loading.which;
    const was = data?.[which];
    const what = which === 'board' ? 'board' : 'requirements';
    setLoading({ ...loading, busy: true, err: '' });
    try {
      const state = await core(() => planLoad(project, which, loading.text));
      const head = `Loaded "${loading.name}" as the ${what}.`;
      if (state.undo) {
        setMsg(null);
        setUndoable({ text: `${head} The one it replaced is kept: Undo puts it back.`, undo: state.undo, hash: state.hash });
      } else if (was?.exists && was.hash === state[which].hash) say('info', `${head} It is the same as the ${what} you already had, so nothing changed.`);
      else say('success', was?.exists ? head : `${head} You had no ${what} yet, so nothing was replaced.`);
      setTab(which);
      setLoading(null);
    } catch (e) { setLoading((l) => (l ? { ...l, busy: false, err: (e as Error).message } : l)); }
  };

  const everyIdea = useMemo(() => (data ? [...data.ideas.mine, ...data.ideas.suggested] : []), [data]);
  const ideas = everyIdea.length;
  const blank = !!data && !data.board.milestones.length && !data.board.planned.length && !data.board.building.length && !data.board.done.length && !data.requirements.items.length && !ideas;
  const milestoneOptions = useMemo(() => {
    const names = data?.board.milestones.map((m) => m.title) ?? [];
    if (filter.milestone.startsWith('m:') && !names.some((n) => sameName(n, filter.milestone.slice(2)))) names.push(filter.milestone.slice(2));
    return names;
  }, [data, filter.milestone]);
  const milestonePick = filter.milestone.startsWith('m:') ? milestoneValue(milestoneOptions.find((n) => sameName(n, filter.milestone.slice(2))) ?? filter.milestone.slice(2)) : filter.milestone;
  const notices = !data ? [] : tab === 'board'
    ? [
      ...(data.ideas.error ? [ideas
        ? `The Future ideas list has a problem (${data.ideas.error}): its ideas are shown, but this window can't change them. The rest of the board works.`
        : `The Future ideas list couldn't be read (${data.ideas.error}), so the Idea column is empty here. The rest of the board works.`] : []),
      ...(data.board.error ? [`The board file (${data.board.path}) can't be changed from this window: ${data.board.error}`] : []),
      ...noticeLines(data.ideas.notice, 'the Future ideas list'), ...noticeLines(data.board.notice, 'the board'),
    ]
    : [
      ...(data.requirements.error ? [`The requirements file (${data.requirements.path}) can't be changed from this window: ${data.requirements.error}`] : []),
      ...noticeLines(data.requirements.notice, 'the requirements'),
    ];

  const askBar = ask ? (
    <MessageBar intent="warning" layout="multiline" data-testid="plan-ask">
      <MessageBarBody>{`You have an unfinished form with text in it: ${describe(ask.kind)}. Opening a new one throws it away.`}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={() => { const a = ask; setAsk(null); forget(a.kind); a.go(); }}>Throw it away and open the new one</Button>
        <Button size="small" appearance="transparent" onClick={() => setAsk(null)}>Keep it</Button>
      </MessageBarActions>
    </MessageBar>
  ) : null;
  const undoBar = undoable && hash === undoable.hash ? (
    <MessageBar intent="info" layout="multiline" data-testid="plan-undo">
      <MessageBarBody>{undoable.text}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" disabled={busy} onClick={() => void undo(undoable)}>Undo</Button>
        <Button size="small" appearance="transparent" onClick={() => setUndoable(null)}>Dismiss</Button>
      </MessageBarActions>
    </MessageBar>
  ) : null;

  const aboutPanel = (
    <div className={s.about} data-testid="plan-about">
      <Text weight="semibold" size={500}>What is this?</Text>
      <Text>The Plan window is a roadmap for this project. Ideas become planned features, planned features get built, and built features end up Done. Group features into milestones (goals like "First version") to see how far along you are.</Text>
      <Text>Requirements are what the finished project has to do. Claude checks its work against them and marks each one met, not met or unclear.</Text>
      <Text className={s.muted}>It is all kept in plain files in .codeworks/plan, so you can read and edit them by hand, and share a plan as two files.</Text>
      <div className={s.actions}>
        <Button appearance="primary" icon={<Add16Regular />} disabled={!data} onClick={() => { setAbout(false); openAdd('planned'); }}>Add a feature</Button>
        <Button disabled={!data} onClick={() => { setAbout(false); setTab('requirements'); opening('req', () => req.set({ mode: 'add', fields: EMPTY_REQ })); }}>Add a requirement</Button>
        <Button onClick={() => fileRef.current?.click()}>Load a plan file you were given</Button>
      </div>
    </div>
  );

  const fetchFile = (file: 'board' | 'requirements') => void download(downloadUrl(project, file)).catch((e) => say('error', `The download didn't work: ${(e as Error).message}`));

  const tabList = (
    <TabList size="small" selectedValue={featureEntry ? featureTab! : tab} aria-label="Plan"
      onTabSelect={(_, d) => { const v = String(d.value); if (v.startsWith('feature:')) setFeatureTab(v); else { setFeatureTab(null); setTab(v as Tab); } }}>
      <Tab value="board" data-testid="plan-tab-board">Board</Tab>
      <Tab value="requirements" data-testid="plan-tab-requirements">Requirements</Tab>
      {featureTabs.map((e) => <Tab key={`feature:${e.feature}:${e.label}`} value={`feature:${e.feature}:${e.label}`} data-feature={e.feature}>{e.label}</Tab>)}
    </TabList>
  );
  if (featureEntry) {
    return (
      <div className={s.root} data-testid="plan-window">
        <div className={s.top}>{tabList}</div>
        <div className={s.scroll} style={{ padding: 0 }} role="tabpanel" aria-label={featureEntry.label}>
          <SlotBoundary title={featureEntry.title} resetKey={featureTab}><featureEntry.render session={session} project={project} /></SlotBoundary>
        </div>
      </div>
    );
  }

  return (
    <div className={s.root} data-testid="plan-window">
      <div className={s.top}>
        {tabList}
        {tab === 'board' && (
          <Select size="small" value={milestonePick} onChange={(_, d) => setFilter({ ...filter, milestone: d.value })} aria-label="Milestone filter" title="Show the cards of one milestone (ideas always show)" disabled={!data}>
            <option value="all">All milestones</option>
            {milestoneOptions.map((m) => <option key={m} value={milestoneValue(m)}>{m}</option>)}
            <option value="none">No milestone</option>
          </Select>
        )}
        <Input size="small" type="search" value={filter.q} onChange={(_, d) => setFilter({ ...filter, q: d.value })} placeholder="Search titles and details" aria-label="Search" style={{ minWidth: 160 }} />
        {tab === 'board' && <Checkbox checked={filter.suggestions} onChange={(_, d) => setFilter({ ...filter, suggestions: !!d.checked })} label="Claude's suggestions" />}
        <span style={{ flex: 1 }} />
        {tab === 'board' && <Button appearance="primary" size="small" icon={<Add16Regular />} disabled={!data} onClick={() => openAdd('planned')}>Add feature</Button>}
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Tooltip content="More: load a plan file, download the files" relationship="label"><Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} data-testid="plan-more" /></Tooltip>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => fileRef.current?.click()}>Load a plan file…</MenuItem>
              <MenuItem onClick={() => fetchFile('board')} disabled={!data?.board.exists}>Download board.md</MenuItem>
              <MenuItem onClick={() => fetchFile('requirements')} disabled={!data?.requirements.exists}>Download requirements.md</MenuItem>
              <MenuItem onClick={() => setAbout((v) => !v)}>What is this?</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <input ref={fileRef} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden data-testid="plan-file" aria-label="Plan file to load" onChange={(e) => void onFile(e)} />
      </div>
      <div>
        {msg && (
          <MessageBar intent={msg.intent} layout="multiline" data-testid="plan-message">
            <MessageBarBody>{msg.text}</MessageBarBody>
            <MessageBarActions><Button size="small" appearance="transparent" onClick={() => setMsg(null)}>Dismiss</Button></MessageBarActions>
          </MessageBar>
        )}
        {parkedNotes.map((kind) => (
          <MessageBar key={kind} intent="info" layout="multiline" data-testid="plan-parked">
            <MessageBarBody>{`You have an unfinished form: ${describe(kind)} you were typing before this page was reloaded.`}</MessageBarBody>
            <MessageBarActions>
              <Button size="small" disabled={!data} onClick={() => reopen(kind)}>Open it</Button>
              <Button size="small" appearance="transparent" onClick={() => forget(kind)}>Throw it away</Button>
            </MessageBarActions>
          </MessageBar>
        ))}
        {/* While the Milestones dialog is open its own copy of the Undo note shows in it (this one would be behind it). */}
        {!msOpen && askBar}
        {!msOpen && undoBar}
      </div>
      <div className={s.scroll} style={{ padding: 0 }}>
        {!data && (error ? (
          <div className={s.retry}>
            <Text className={s.error}>{`Couldn't read the plan: ${error}. It is tried again every few seconds.`}</Text>
            <Button size="small" onClick={() => void reload()}>Try again</Button>
          </div>
        ) : <Spinner size="tiny" label="Loading the plan…" style={{ padding: 10 }} />)}
        {data && error && <Text size={200} className={s.muted} style={{ padding: '2px 10px', display: 'block' }}>{`Couldn't refresh the plan: ${error}`}</Text>}
        {data && tab === 'board' && (
          <>
            {(blank || about) && aboutPanel}
            {!blank && (
              <div style={{ height: '100%' }}>
                <PlanBoard session={session} project={project} plan={data} filter={filter} setFilter={setFilter} change={change} tryChange={tryChange} fresh={reload} say={say} busy={busy}
                  onAdd={openAdd} onEdit={openEdit} undoBar={<>{askBar}{undoBar}</>}
                  milestoneForm={{
                    open: msOpen,
                    setOpen: (v) => { setMsOpen(v); if (!v && ms.value) ms.set(null); }, // a kept form waiting for "Open it" stays kept
                    typedNow: () => ms.ref.current?.fields ?? null,
                    draft: ms.value, setDraft: (d) => { if (d && !ms.value) opening('ms', () => ms.set(d)); else ms.set(d); }, typed: (fields) => ms.typed({ fields }),
                  }} />
              </div>
            )}
          </>
        )}
        {data && tab === 'requirements' && (
          <>
            {about && aboutPanel}
            <RequirementsTab session={session} plan={data} change={change} tryChange={tryChange} say={say} filter={filter.q}
              draft={req.value} setDraft={(d) => { if (d && !req.value) opening('req', () => req.set(d)); else req.set(d); }} typed={(fields) => req.typed({ fields })} />
          </>
        )}
      </div>
      <div className={s.notices} data-testid="plan-notices">
        {notices.map((n, i) => <Text key={i} size={200} className={s.muted} data-testid="plan-notice">{n}</Text>)}
      </div>
      <div className={s.foot} title={tab === 'board' ? data?.board.path : data?.requirements.path} data-testid="plan-path">
        {data ? `Saved in ${data.board.path} and ${data.requirements.path}; ideas in ${data.ideas.path}${data.backup ? `. A copy of your ideas list from before this window is in ${data.backup}` : ''}` : ''}
      </div>
      {data && draft && (
        <PlanCardDialog
          heading={draft.mode === 'add' ? 'Add feature' : 'Edit feature'} action={draft.mode === 'add' ? 'Add' : 'Save'} column={draft.column} pickColumn={draft.mode === 'add'}
          initial={draft.fields} base={draft.base} milestones={data.board.milestones} ideas={everyIdea} theirs={draft.clash}
          movedTo={draft.mode === 'edit' && draft.clash && draft.at.column !== draft.from ? COLUMN_LABEL[draft.at.column] : undefined}
          onSave={(col, f) => saveCard(draft, col, f)} onClose={closeDraft} onDraft={typed} />
      )}
      {loading && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open && !loading.busy) setLoading(null); }}>
          <DialogSurface aria-label="Load a plan file">
            <DialogBody>
              <DialogTitle>Load a plan file</DialogTitle>
              <DialogContent style={{ display: 'grid', gap: 10 }}>
                {loading.err && <MessageBar intent="error" layout="multiline" data-testid="plan-load-error"><MessageBarBody>{loading.err}</MessageBarBody></MessageBar>}
                <Text>{loading.which
                  ? `"${loading.name}" looks like ${loading.which === 'board' ? 'a board file (milestones and cards)' : 'a requirements file'}. Is that right?`
                  : `Can't tell which kind of plan file "${loading.name}" is. Pick one.`}</Text>
                <RadioGroup value={loading.which} onChange={(_, d) => setLoading({ ...loading, which: d.value as Tab, err: '' })} aria-label="Which file is it?">
                  <Radio value="board" label="The board (milestones and cards: board.md)" />
                  <Radio value="requirements" label="The requirements (requirements.md)" />
                </RadioGroup>
                <Text size={200} className={s.muted}>{loading.which && !data?.[loading.which].exists
                  ? `You have no ${loading.which === 'requirements' ? 'requirements' : 'board'} yet, so nothing is replaced.`
                  : `It replaces the ${loading.which === 'requirements' ? 'requirements' : 'board'} you have now. The one it replaces is kept, and Undo is offered right after.`}</Text>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setLoading(null)} disabled={loading.busy}>Cancel</Button>
                <Button appearance="primary" disabled={!loading.which || loading.busy} onClick={() => void load()}>Load</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}
