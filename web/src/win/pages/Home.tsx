import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button, Text, Input, Dropdown, Option, Badge, ProgressBar, Spinner, Tooltip, makeStyles, mergeClasses, tokens, Dialog, DialogSurface, DialogBody,
  DialogTitle, DialogContent, DialogActions, MessageBar, MessageBarBody, Switch, Menu, MenuTrigger, MenuPopover, MenuList, MenuItem, Popover, PopoverTrigger, PopoverSurface,
} from '@fluentui/react-components';
import {
  AddCircle24Color, Play20Filled, Open20Regular, Power20Regular, ArrowEnter20Regular, Edit16Regular, Search20Regular,
  Code24Color, ChatMultiple24Color, AlertUrgent24Color, BranchFork16Regular, Dismiss16Regular, Dismiss20Regular, PersonChat20Regular, FolderAdd20Regular, DocumentArrowRight20Regular, EyeOff16Regular, Eye16Regular,
} from '@fluentui/react-icons';
import InterviewDialog from '../parts/InterviewDialog';
import NewProjectDialog from '../parts/NewProjectDialog';
import HandoffPicker from '../parts/HandoffPicker';
import { fromHandoff, type FromHandoff } from '../parts/handoff';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { STATUS } from '../theme';
import Approval from '../parts/Approval';
import { ago, CONTINUE_LAST_TITLE, confirmOutsideRunning, lastUsedAll, openOrContinue, openSheet, type PastSession } from '../parts/actions';
import { liveSessions, sessionLabel } from '../Shell';
import { closedHelpers, helperTitle, HelperTag } from '../parts/HelperTag';
import { BoxTag } from '../parts/BoxTag';
import { AccountTag } from '../parts/AccountTag';
import { ResumeSplit } from '../parts/ResumeSplit';
import { launchFolderOf } from '../parts/folderBrowser';
import { BOX_UNREACHABLE } from '../parts/boxes';
import { forYou, isTestBrowser } from '../../lib/testRuns';
import { unseenText, useUnseen } from '../parts/unseen';
import { countsLine, isEmpty, useCatchState, useHomeCatchUp, type CatchCounts } from '../parts/catchUp';
import { fmtTime } from '../parts/askClaude';
import { stateText, statusLine, stepText, useClock, useStepBriefs } from '../parts/statusLine';
import WaitingList from '../parts/WaitingList';
import { consoleItem, useConsoleWaiting } from '../parts/consoleJobs';
import { clearEntries, clearWaiting, restoreWaiting, sessionCleared, useWaitingState } from '../parts/waiting';
import type { ProjectInfo, SessionView } from '../../lib/types';
import { PROFILE } from '../../profile';
import { Slot } from '../../features/Slot';
import { useFeatureOn } from '../../features/state';

/** Running now: "Finished at 2:05 PM, not looked at yet" while its tab hasn't been in front since (parts/unseen.ts). */
function UnseenLine({ v }: { v: SessionView }) {
  const u = useUnseen(v);
  if (!u) return null;
  return <Text size={200} weight="semibold" data-testid="running-unseen">✓ {unseenText(u)}</Text>;
}

/**
 * Running now: what a session did since this device last looked at its tab, when that was 15 minutes or more ago
 * (parts/catchUp.ts): "Since you looked at 2:10 PM: 3 steps ticked · 5 files changed · 1 commit". Nothing when nothing
 * happened.
 */
function CatchUpLine({ id, counts }: { id: string; counts: CatchCounts | undefined }) {
  const looked = useCatchState((s) => s.looked[id]);
  if (!counts || looked === undefined || isEmpty(counts)) return null;
  return <Text size={200} data-testid="running-catchup">Since you looked at {fmtTime(looked)}: {countsLine(counts)}</Text>;
}

/** The Sessions table's pinned actions column (s.pin): wide enough for Open, End and Unhide, or Bring into CodeWorks and Hide. */
const PIN_WIDTH = 300;
/** The row's colour, as a CSS variable, so the pinned cell follows the row on hover. */
const PIN_BG = '--cw-row-bg';
/**
 * Below this page width three columns leave the Sessions table too little room beside its pinned column (it needs 560: the
 * Session column and the pin), so the other two columns share the top and the table takes the whole bottom. A container
 * query on the page, not a media query: it follows the Text size setting, which zooms the page.
 */
const NARROW = '@container (max-width: 1455px)';
/** The widest the left column gets (CSS pixels, before the Text size zoom). */
export const LEFT_MAX = 720;
/**
 * The tallest the cards above Projects (Needs you, Handed off) get before they scroll inside: two fifths of the left
 * column's own height (the column is a size container, so this holds on the short two-column layout and at any Text size;
 * vh would grow with the page zoom), and never so tall that the Projects card's header (about 11rem with its buttons
 * wrapped and the gaps) is pushed out of the column, down to the height of one row (3rem).
 */
export const TOP_MAX = 'max(3rem, min(40cqh, calc(100cqh - 11rem)))';

export const usePage = makeStyles({
  pageBox: { containerType: 'inline-size', height: '100%' },
  // The left column: 26% of the page, at least 420 and at most LEFT_MAX (on a very wide screen 26% made it about 1100 wide, far
  // more than its cards need); what is left goes to the Sessions table.
  // On a narrow page the top row (left and right columns) has two fifths of the height, but at least 20rem while that is
  // under 55% of it: on a short window (the tablet at a larger Text size) two fifths left the left column too short for
  // Needs you's header and the Projects card's buttons together.
  page: { [NARROW]: { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gridTemplateRows: 'minmax(min(20rem, 55%), 2fr) minmax(0, 3fr)' }, display: 'grid', gridTemplateColumns: `minmax(420px, min(26%, ${LEFT_MAX}px)) minmax(0, 1fr) minmax(380px, 22%)`, gap: '16px', padding: '16px', height: '100%', boxSizing: 'border-box', minHeight: 0, background: tokens.colorNeutralBackground2 },
  mid: { [NARROW]: { gridColumn: '1 / -1', gridRow: '2' } },
  // One column exactly as wide as the side column (minmax(0, 1fr)), never wider. With the default auto column, one card with
  // a wide minimum (a feature's card on the home.card slot: its Slot wrapper is display: contents, so the card itself is
  // the grid item) stretched the column for every card in it: the Projects card grew past the side column's edge and its
  // New project and New session buttons needed a sideways scroll (2026-11-23).
  // A feature card that is still wider than that scrolls sideways inside itself, never the whole column.
  // Rows as tall as their cards (max-content): with auto rows a card that scrolls inside (Needs you) shrank to nothing
  // whenever the column itself overflowed.
  col: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridAutoRows: 'max-content', gap: '16px', alignContent: 'start', minHeight: 0, overflowY: 'auto', '& > [data-slot] > *': { minWidth: 0, overflowX: 'auto' } },
  // The left column only: the size container TOP_MAX measures. Home always sits in a box of definite height (the Shell's
  // page is absolutely placed), which size containment needs: in a box without one the column would be 0 high.
  left: { containerType: 'size' },
  // Needs you and Handed off: a long list scrolls inside here, so the Projects card's New project and New session stay on
  // screen under it. Needs you's header (its count and Clear all) stays at the top while the rows scroll.
  top: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridAutoRows: 'max-content', gap: '16px', maxHeight: TOP_MAX, overflowY: 'auto', borderRadius: '10px', scrollPaddingTop: '3.5rem' },
  stickyHead: { position: 'sticky', top: 0, zIndex: 1, background: tokens.colorNeutralBackground1, margin: '-14px -16px 0', padding: '14px 16px 0', borderRadius: '10px 10px 0 0' },
  card: { background: tokens.colorNeutralBackground1, borderRadius: '10px', padding: '14px 16px', boxShadow: '0 1px 3px rgba(0,0,0,.08)', display: 'grid', gap: '10px', minWidth: 0 },
  cardHead: { display: 'flex', alignItems: 'center', gap: '10px' },
  muted: { color: tokens.colorNeutralForeground3 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(420px, 100%), 1fr))', gap: '16px' },
  section: { display: 'grid', gap: '12px' },
  // Wider than a tablet's card: the Session column keeps its room, with the name and helper label, and the actions stay pinned
  // to the right edge (s.pin); everything else scrolls sideways under them.
  table: { minWidth: '1040px', width: '100%', borderCollapse: 'separate', borderSpacing: 0, tableLayout: 'fixed' },
  th: { textAlign: 'left', fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, padding: '8px 10px', borderBottom: `2px solid ${tokens.colorNeutralStroke2}`, position: 'sticky', top: 0, zIndex: 2, background: tokens.colorNeutralBackground1 },
  td: { padding: '8px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, verticalAlign: 'middle' },
  tr: { ':hover': { background: tokens.colorSubtleBackgroundHover, [PIN_BG]: tokens.colorSubtleBackgroundHover } },
  // Open, End and Resume stay in view on any width: opaque, in the row's colour, so what scrolls under them never shows through.
  pin: { position: 'sticky', right: 0, zIndex: 1, background: `var(${PIN_BG}, ${tokens.colorNeutralBackground1})`, boxShadow: `inset 1px 0 0 ${tokens.colorNeutralStroke2}` },
  pinHead: { zIndex: 3 },
  // The pinned cell's buttons: right-aligned, wrapping onto more lines rather than running past the cell's right edge.
  // An item wider than the cell (a long branch name, an error line) wraps its own text instead of spilling out to the left.
  actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', columnGap: '6px', rowGap: '4px', whiteSpace: 'normal', '& > *, & > [data-slot] > *': { maxWidth: '100%', minWidth: 0 } },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' },
  sub: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' },
  proj: { display: 'grid', gap: '6px', padding: '10px 0', borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  stat: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px' },
  statBox: { borderRadius: '8px', padding: '12px', color: '#fff' },
});

function Confirm({ title, body, ok, onClose }: { title: string; body: string; ok: string; onClose: (yes: boolean) => void }) {
  return (
    <Dialog open onOpenChange={() => onClose(false)}>
      <DialogSurface><DialogBody>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>{body}</DialogContent>
        <DialogActions>
          <Button onClick={() => onClose(false)}>Cancel</Button>
          <Button appearance="primary" style={{ background: '#dc2626' }} onClick={() => onClose(true)}>{ok}</Button>
        </DialogActions>
      </DialogBody></DialogSurface>
    </Dialog>
  );
}

/* ---- hiding sessions: GET /api/hidden and the Hide menu ---- */
export interface HiddenFolder { path: string; below: boolean }
export interface HiddenInfo { sessions: string[]; folders: HiddenFolder[] }
const NO_HIDDEN: HiddenInfo = { sessions: [], folders: [] };
/** The hidden-folder rules that cover `folder`: the folder itself, or (below) a folder above it. */
export function foldersCovering(folders: readonly HiddenFolder[], folder: string | undefined): HiddenFolder[] {
  if (!folder) return [];
  return folders.filter((f) => folder === f.path || (f.below && folder.startsWith(f.path + '/')));
}
/**
 * Whether a row is hidden. A row with a live view trusts the server's stamp on it (it knows a box session isn't covered by
 * a hidden folder of the same name); a row with none (a past session) is hidden by its id or by a hidden folder over its folder.
 */
export function rowHidden(r: { id: string; cwd: string; hidden?: boolean }, v: SessionView | undefined, info: HiddenInfo): boolean {
  if (v) return !!v.hidden;
  // The server already dropped (or, with Show them, stamped) the rows its folder rules hide, boxes' rows judged rightly.
  return !!r.hidden || info.sessions.includes(r.id);
}
/** The folder a live session's Hide menu offers: where CodeWorks started it (the server hides by the same folder), else the old rule. */
const hideFolderOf = (v: SessionView): string | undefined => (v.host ? undefined : v.launch?.cwd ?? launchFolderOf(v));
const folderName = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

/** The Hide menu on a session row: this session, every session in its folder, or in its folder and the folders under it. */
function HideMenu({ id, folder, onDone, onError }: { id: string; folder?: string; onDone: () => void; onError: (m: string) => void }) {
  const go = (fn: () => Promise<unknown>) => void fn().then(onDone).catch((e: Error) => onError(e.message));
  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button size="small" appearance="subtle" icon={<EyeOff16Regular />} data-testid="row-hide" aria-label="Hide" title="Hide this session from the lists, tabs and alerts. It keeps running.">Hide</Button>
      </MenuTrigger>
      <MenuPopover><MenuList>
        <MenuItem data-testid="hide-session" onClick={() => go(() => api(`/api/sessions/${encodeURIComponent(id)}/hidden`, { method: 'PUT', body: { hidden: true } }))}>Hide this session</MenuItem>
        {folder && <MenuItem data-testid="hide-folder" title={folder} onClick={() => go(() => api('/api/hidden/folders', { method: 'PUT', body: { path: folder, below: false, hidden: true } }))}>Hide every session in {folderName(folder)}</MenuItem>}
        {folder && <MenuItem data-testid="hide-folder-below" title={`${folder} and every folder under it`} onClick={() => go(() => api('/api/hidden/folders', { method: 'PUT', body: { path: folder, below: true, hidden: true } }))}>…and in folders under it</MenuItem>}
      </MenuList></MenuPopover>
    </Menu>
  );
}

/** Shows a hidden session again: the session itself, and any hidden folder that covers it. */
async function unhideRow(id: string, rules: HiddenFolder[]) {
  await api(`/api/sessions/${encodeURIComponent(id)}/hidden`, { method: 'PUT', body: { hidden: false } });
  for (const f of rules) await api('/api/hidden/folders', { method: 'PUT', body: { path: f.path, below: f.below, hidden: false } });
}

/** `last`: the project's Continue last row; null when it has none; undefined while Home is still asking (one request for all rows). */
function ProjectRow({ p, last, onNew, onInterview }: { p: ProjectInfo; last: PastSession | null | undefined; onNew: (project?: string) => void; onInterview: (project: string) => void }) {
  const s = usePage();
  return (
    <div className={s.proj}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text weight="semibold" size={400} style={{ flex: 1 }}>{p.name}</Text>
        {p.branch && <Text size={200} className={s.muted}><BranchFork16Regular style={{ verticalAlign: 'middle' }} /> {p.branch}{p.dirty ? ` · ${p.dirty} changed` : ''}</Text>}
      </div>
      {p.plan && <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><ProgressBar value={p.plan.percent / 100} thickness="large" color="success" style={{ flex: 1 }} /><Text size={200} weight="semibold">{p.plan.percent}%</Text></div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {last
          ? <ResumeSplit row={last} label="Continue last" title={CONTINUE_LAST_TITLE} opts={{ confirmOutside: confirmOutsideRunning }} size="small" appearance="primary" icon={<Play20Filled />} onError={(m) => alert(`Couldn't continue: ${m}`)} />
          : <Button size="small" appearance="primary" icon={<Play20Filled />} disabled>{last === undefined ? '…' : 'No history'}</Button>}
        <Button size="small" icon={<AddCircle24Color />} onClick={() => onNew(p.path)}>New session</Button>
        <Button size="small" icon={<PersonChat20Regular />} onClick={() => onInterview(p.path)} title="Claude asks you about an idea, one question at a time, and writes the spec">Interview me</Button>
      </div>
      <Slot name="home.projectRow" props={{ project: p }} />
    </div>
  );
}

/* ---- the session list's Show and Sort ---- */
export type RowState = 'open' | 'needs' | 'ended';
export const SHOW_FILTERS = ['all', 'open', 'needs', 'ended'] as const;
export type ShowFilter = (typeof SHOW_FILTERS)[number];
export const SHOW_LABEL: Record<ShowFilter, string> = { all: 'All', open: 'Open', needs: 'Needs you', ended: 'Ended' };
export const SORT_ORDERS = ['open', 'recent', 'project', 'name'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];
export const SORT_LABEL: Record<SortOrder, string> = { open: 'Open first', recent: 'Newest activity', project: 'Project', name: 'Name' };
/** "Open" includes sessions that need you; "Needs you" is only those. */
export const keepRow = (show: ShowFilter, st: RowState) => show === 'all' || (show === 'open' ? st !== 'ended' : show === 'needs' ? st === 'needs' : st === 'ended');
const RANK: Record<RowState, number> = { needs: 0, open: 1, ended: 2 };
/**
 * Whether a session still runs, by the same rule as the Shell's live list: not done, and either in a CodeWorks pane
 * (however long it has been idle) or heard from within the last 3 hours.
 */
export const isRunning = (v: SessionView | undefined, now = Date.now()): v is SessionView => !!v && v.status !== 'done' && (!!v.tmux || now - v.lastEventAt < 3 * 3600_000);
/** A row's state for Show and Sort. */
export const rowState = (v: SessionView | undefined, now = Date.now()): RowState => (!isRunning(v, now) ? 'ended' : v.status === 'needs_input' ? 'needs' : 'open');
export function sortRows<T extends { project?: string }>(rows: T[], sort: SortOrder, stateOf: (r: T) => RowState, nameOf: (r: T) => string, activityOf: (r: T) => number): T[] {
  const recent = (a: T, b: T) => activityOf(b) - activityOf(a);
  const by: Record<SortOrder, (a: T, b: T) => number> = {
    open: (a, b) => RANK[stateOf(a)] - RANK[stateOf(b)] || recent(a, b), // needs you, then open, then ended; newest first in each
    recent,
    project: (a, b) => (a.project ?? '').localeCompare(b.project ?? '') || recent(a, b),
    name: (a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }) || recent(a, b),
  };
  return [...rows].sort(by[sort]);
}
function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try { const v = localStorage.getItem(key); return v && (allowed as readonly string[]).includes(v) ? v as T : fallback; } catch { return fallback; }
}
function writePref(key: string, v: string) { try { localStorage.setItem(key, v); } catch { /* storage blocked */ } }
/** Home › Sessions › "Show test sessions", remembered in this browser; off until the owner ticks it. */
export const SHOW_TESTS_KEY = 'cw-home-tests';
function readShowTests(): boolean { try { return localStorage.getItem(SHOW_TESTS_KEY) === '1'; } catch { return false; } }

/** Home › Handed off › Keep it running, remembered in this browser: the old sessions it stops offering to End. */
export const KEPT_KEY = 'cw-home-handoff-kept';
function readKept(): string[] {
  try { const v = JSON.parse(localStorage.getItem(KEPT_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}

/**
 * Handed off (Handoff in one flow): sessions still running in CodeWorks whose handoff a new session, running now, carries
 * on from, each with that new session; not those the owner chose to keep running.
 */
export function handedOff(mine: SessionView[], byId: Map<string, SessionView>, kept: readonly string[], now = Date.now()): Array<{ old: SessionView; next: SessionView }> {
  const out: Array<{ old: SessionView; next: SessionView }> = [];
  for (const old of mine) {
    const next = old.handoff?.next ? byId.get(old.handoff.next) : undefined;
    if (old.tmux && next && isRunning(next, now) && !kept.includes(old.id)) out.push({ old, next });
  }
  return out;
}

/**
 * onNew(project) opens New session; `from` (Home › From handoff) fills in the folder and the first message, and names the
 * handoff file and the session that wrote it.
 */
export default function Home({ onNew }: { onNew: (project?: string, from?: FromHandoff) => void }) {
  const s = usePage();
  const sessions = useApp((a) => a.sessions);
  const projects = useApp((a) => a.projects);
  const loadProjects = useApp((a) => a.loadProjects);
  const live = useMemo(() => liveSessions(sessions), [sessions]);
  // Each project row's Continue last, from one request (GET /api/sessions/last-used?all=1), asked again when Home refreshes
  // (the Refresh button's 'cw-refresh' event, and every 30 s like the list below it).
  const [lastByProject, setLastByProject] = useState<Record<string, PastSession | null> | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const ask = () => void lastUsedAll().then((r) => { if (alive) setLastByProject((cur) => r ?? cur ?? {}); });
    ask();
    window.addEventListener('cw-refresh', ask);
    const iv = setInterval(ask, 30_000);
    return () => { alive = false; window.removeEventListener('cw-refresh', ask); clearInterval(iv); };
  }, []);
  // Sessions the owner hid are left out of everything here (lib/testRuns.ts forYou) until "Show them" is on (store/app.ts showHidden).
  const showHidden = useApp((a) => a.showHidden);
  const setShowHidden = useApp((a) => a.setShowHidden);
  // Needs you, At a glance and Running now never count CodeWorks' own test sessions (lib/testRuns.ts).
  const mine = useMemo(() => forYou(live), [live, showHidden]);
  const byId = useMemo(() => new Map(sessions.map((x) => [x.id, x])), [sessions]);
  // The rest of Needs you (parts/waiting.ts): unseen Ask AI answers, steps and plan items that wait on the owner, errors
  // that came back, from every project. Shown only; never ticked. Clear takes a row
  // (or all) off the card until it happens again; Bring back shows what was cleared.
  const { items: serverItems, hidden: waitingHidden, sessionsCleared } = useWaitingState();
  // Console jobs waiting for his approval (parts/consoleJobs.ts) join the rows; Approve / Decline settle them, so they have no Clear.
  const consoleWaiting = useConsoleWaiting();
  const waitingItems = useMemo(() => [...serverItems, ...consoleWaiting.map(consoleItem)], [serverItems, consoleWaiting]);
  const stopped = mine.filter((x) => x.status === 'needs_input');
  const needs = stopped.filter((x) => !sessionCleared(x, sessionsCleared));
  const clearedCount = waitingHidden.length + stopped.length - needs.length;
  // Each session's status line (parts/statusLine.ts) in Needs you and Running now: real times and its checklist step.
  const steps = useStepBriefs();
  const now = useClock();
  // Helpers CodeWorks closed as finished: said here, on the page, with no pop-up (parts/HelperTag.tsx).
  const closed = useMemo(() => closedHelpers(sessions.filter((x) => !x.test && (showHidden || !x.hidden)), now), [sessions, showHidden, now]);
  // What each running session did since this device last looked at its tab (15 min or more ago), one line each.
  const caught = useHomeCatchUp(useMemo(() => mine.filter((x) => x.tmux).map((x) => x.id), [mine]));
  const [rows, setRows] = useState<Array<PastSession & { snippet?: string }>>([]);
  const [q, setQ] = useState('');
  const [project, setProject] = useState('');
  const [limit, setLimit] = useState(150);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [interview, setInterview] = useState<{ project?: string } | null>(null);
  const [newProject, setNewProject] = useState(false);
  const [handoffs, setHandoffs] = useState(false);
  const [kept, setKept] = useState(readKept);
  const passed = useMemo(() => handedOff(mine, byId, kept), [mine, byId, kept]);
  const keep = (id: string) => setKept((cur) => { const n = [id, ...cur.filter((x) => x !== id)].slice(0, 50); writePref(KEPT_KEY, JSON.stringify(n)); return n; });
  const [confirm, setConfirm] = useState<{ title: string; body: string; ok: string; run: () => Promise<void> } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; val: string } | null>(null);
  // open sessions must be easy to find. Show and Sort are remembered in this browser.
  const [show, setShow] = useState<ShowFilter>(() => readPref('cw-home-show', SHOW_FILTERS, 'all'));
  const [sort, setSort] = useState<SortOrder>(() => readPref('cw-home-sort', SORT_ORDERS, 'open'));
  // The Sessions list leaves out CodeWorks' own test sessions unless "Show test sessions" is ticked. The test browser
  // (cw-e2e) always lists them: its checks look for the sessions they started.
  const [showTests, setShowTests] = useState(readShowTests);
  const testBrowser = useMemo(isTestBrowser, []);
  const hideTests = !showTests && !testBrowser;
  const [testsHidden, setTestsHidden] = useState(0);
  // The history rows the server left out as hidden (their count and ids), so the "N hidden" count covers past sessions too.
  const [histHidden, setHistHidden] = useState<{ count: number; ids: string[] }>({ count: 0, ids: [] });
  // What the server says is hidden (GET /api/hidden): session ids and folder rules. Read again with the list.
  const [hiddenInfo, setHiddenInfo] = useState<HiddenInfo>(NO_HIDDEN);
  const loadHidden = useCallback(async () => {
    const r = await api<Partial<HiddenInfo>>('/api/hidden').catch(() => null);
    if (r) setHiddenInfo({ sessions: Array.isArray(r.sessions) ? r.sessions : [], folders: Array.isArray(r.folders) ? r.folders : [] });
  }, []);

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  const load = useCallback(async () => {
    setLoading(true);
    const qs = new URLSearchParams({ limit: String(limit) });
    if (q.trim()) qs.set('q', q.trim());
    if (project) qs.set('project', project);
    if (hideTests) qs.set('tests', 'hide');
    if (showHidden) qs.set('showHidden', '1');
    void loadHidden();
    const r = await api<{ sessions: Array<PastSession & { snippet?: string }>; testsHidden?: number; hiddenCount?: number; hiddenIds?: string[] }>(`/api/history?${qs}`).catch(() => null);
    if (r) { setRows(r.sessions); setTestsHidden(r.testsHidden ?? 0); setHistHidden({ count: r.hiddenCount ?? 0, ids: r.hiddenIds ?? [] }); }
    setLoading(false);
  }, [q, project, limit, hideTests, showHidden, loadHidden]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  // Keep the list current: when any session starts, ends or changes state, on Refresh, and every 30 s. Only the sessions
  // the list can show count: while test sessions are left out, CodeWorks' own test runs starting and ending don't make
  // Home fetch its history again.
  const stateKey = useMemo(() => live.filter((x) => !(hideTests && x.test)).map((x) => `${x.id}:${x.status}:${x.tmux ?? ''}${x.hidden ? ':hidden' : ''}`).join('|'), [live, hideTests]);
  useEffect(() => { const t = setTimeout(() => void load(), 1500); return () => clearTimeout(t); }, [stateKey, load]);
  useEffect(() => {
    const h = () => void load();
    window.addEventListener('cw-refresh', h);
    const iv = setInterval(h, 30_000);
    return () => { window.removeEventListener('cw-refresh', h); clearInterval(iv); };
  }, [load]);

  // Sessions CodeWorks started that have no transcript yet still belong at the top of the list.
  const allRows = useMemo(() => {
    const ids = new Set(rows.map((r) => r.id));
    const extra = live.filter((x) => !ids.has(x.id) && !(hideTests && x.test) && (showHidden || !x.hidden)).map((x): PastSession => ({ id: x.id, cwd: x.cwd, project: x.project, title: x.name ?? '(new session)', lastActivity: x.lastEventAt, messageCount: 0 }));
    return [...extra, ...rows];
  }, [rows, live, hideTests, showHidden]);
  /** How many test sessions the list leaves out: those with a saved conversation, as the server counted them. */
  // A sleeping session shows Asleep and Wake (the Sleep feature's row part), not Ended and Resume; with the feature off it is an ended session again.
  const sleepOn = useFeatureOn('sleep');
  const hiddenCount = hideTests ? testsHidden : 0;

  // The same label as its tab (it says what the session is, e.g. "shop › admin"), not the raw cw- name.
  const names = useMemo(() => new Map(sessions.filter((x) => x.name || x.tmux).map((x) => [x.id, sessionLabel(x)])), [sessions]);
  const stateOf = useCallback((r: PastSession): RowState => rowState(byId.get(r.id)), [byId]);
  // Hidden sessions: left out of the list (and its counts) unless "Show them" is on, which marks them instead.
  const isHiddenRow = useCallback((r: PastSession) => rowHidden(r, byId.get(r.id), hiddenInfo), [byId, hiddenInfo]);
  const listRows = useMemo(() => (showHidden ? allRows : allRows.filter((r) => !isHiddenRow(r))), [allRows, showHidden, isHiddenRow]);
  /**
   * How many sessions are hidden: each id once (a live session that is also a history row counts once), from the live
   * sessions marked hidden, the ids hidden one by one, and the history rows the server left out (or shows marked, with Show
   * them on). Rows beyond the ids the server listed (it caps them) are added by count.
   */
  const hiddenN = useMemo(() => {
    const ids = new Set([...sessions.filter((x) => x.hidden).map((x) => x.id), ...hiddenInfo.sessions, ...histHidden.ids, ...rows.filter((r) => r.hidden).map((r) => r.id)]);
    return ids.size + Math.max(0, histHidden.count - histHidden.ids.length);
  }, [sessions, hiddenInfo, histHidden, rows]);
  const counts = useMemo(() => {
    const c = { all: listRows.length, open: 0, needs: 0, ended: 0 };
    for (const r of listRows) { const st = stateOf(r); if (st === 'ended') c.ended++; else { c.open++; if (st === 'needs') c.needs++; } }
    return c;
  }, [listRows, stateOf]);
  const shownRows = useMemo(() => sortRows(listRows.filter((r) => keepRow(show, stateOf(r))), sort, stateOf, (r) => names.get(r.id) ?? r.title ?? '', (r) => Math.max(r.lastActivity, byId.get(r.id)?.lastEventAt ?? 0)),
    [listRows, show, sort, stateOf, byId, names]);

  const run = async (id: string, fn: () => Promise<void>) => { setBusy(id); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  const end = (v: SessionView) => setConfirm({
    title: `End ${sessionLabel(v)}?`, ok: 'End session',
    body: 'Claude Code in this session will stop. The conversation is kept and you can Resume it later from this list.',
    run: async () => { await api(`/api/sessions/${v.tmux}`, { method: 'DELETE' }); useAppRefresh(); },
  });
  const useAppRefresh = () => void load();
  /** After hiding or showing something: the list and the hidden lists are read again (the server also pushes the sessions). */
  const hiddenChanged = () => { void loadHidden(); void load(); };
  const clearHidden = () => void run('hidden', async () => { await api('/api/hidden/clear', { method: 'POST', body: {} }); hiddenChanged(); });
  const bringIn = (r: PastSession, v?: SessionView) => setConfirm({
    title: 'Bring this session into CodeWorks?', ok: 'Bring it in',
    body: v && v.status !== 'done'
      ? 'It is still running in another window (for example an SSH terminal). Bringing it in starts a CodeWorks copy that continues the same conversation; close the other window so the two do not drift apart.'
      : 'It will continue the same conversation inside CodeWorks (in tmux), so it keeps running even if your SSH connection drops.',
    run: async () => { await openOrContinue(r); },
  });
  const saveName = async (id: string, name: string) => { setRenaming(null); await api(`/api/sessions/${id}/name`, { method: 'PUT', body: { name } }).catch(() => undefined); void load(); };
  const working = mine.filter((x) => x.status === 'working').length;
  const clearRows = (rows: typeof waitingItems, sess: SessionView[]) => void run('clear', () => clearWaiting(clearEntries(rows.filter((r) => r.kind !== 'console'), sess)));

  return (
    <div className={s.pageBox}>
    <div className={s.page}>
      {/* Left: what needs you, and the projects */}
      <div className={mergeClasses(s.col, s.left)} data-testid="home-left">
        <div className={s.top} data-testid="home-top">
        <div className={s.card} data-testid="home-needs">
          <div className={mergeClasses(s.cardHead, s.stickyHead)}><AlertUrgent24Color /><Text weight="semibold" size={500}>Needs you</Text>{needs.length + waitingItems.length > 0 && <Badge color="warning" appearance="filled" data-testid="needs-count">{needs.length + waitingItems.length}</Badge>}
            {needs.length + serverItems.length > 0 && (
              <Tooltip relationship="description" content="Take everything off this list. A row comes back only if it happens again (a new answer, an error that returns, a session that stops again).">
                <Button size="small" appearance="subtle" style={{ marginLeft: 'auto' }} icon={<Dismiss20Regular />} disabled={busy === 'clear'} data-testid="needs-clear-all" onClick={() => clearRows(waitingItems, needs)}>Clear all</Button>
              </Tooltip>
            )}</div>
          {needs.length + waitingItems.length === 0 && <Text className={s.muted}>Nothing is waiting on you.</Text>}
          {needs.map((x) => (
            <div key={x.id}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <Button appearance="transparent" style={{ padding: 0, fontWeight: 600 }} onClick={() => void openSheet({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd })}>{sessionLabel(x)} ›</Button>
                <HelperTag helper={x.helper} />
                <Tooltip relationship="label" content="Clear: take this off the list. It comes back only if the session stops again.">
                  <Button size="small" appearance="subtle" style={{ marginLeft: 'auto' }} icon={<Dismiss16Regular />} aria-label={`Clear: ${sessionLabel(x)}`} data-testid="needs-clear-session" onClick={() => clearRows([], [x])} />
                </Tooltip>
              </div>
              <Text block size={200} data-testid="needs-line" className={s.muted} style={{ marginBottom: 6 }}>{statusLine(x, steps[x.id], now)}</Text>
              <Approval session={x} compact />
            </div>
          ))}
          <WaitingList items={waitingItems} sessions={sessions} now={now} onClear={(i) => clearRows([i], [])} />
          {clearedCount > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} data-testid="needs-cleared">
              <Text size={200} className={s.muted}>{clearedCount} cleared</Text>
              <Button size="small" appearance="transparent" style={{ padding: 0, minWidth: 0 }} data-testid="needs-bring-back" onClick={() => void run('clear', restoreWaiting)}>Bring back</Button>
            </div>
          )}
        </div>
        {passed.length > 0 && (
          <div className={s.card} data-testid="handed-off">
            <div className={s.cardHead}><DocumentArrowRight20Regular style={{ color: '#7c3aed' }} /><Text weight="semibold" size={500}>Handed off</Text></div>
            {passed.map(({ old, next }) => (
              <div key={old.id} data-testid="handed-off-row" style={{ display: 'grid', gap: 6 }}>
                <Text>{sessionLabel(old)} handed off to{' '}
                  <Button appearance="transparent" style={{ padding: 0, minWidth: 0, fontWeight: 600 }} onClick={() => void openSheet({ sessionId: next.id, tmux: next.tmux, cwd: next.cwd })}>{sessionLabel(next)} ›</Button></Text>
                <Text size={200} className={s.muted}>The new session is running. End the old one once you're done with it; its conversation is kept.</Text>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Button size="small" icon={<Power20Regular />} style={{ color: tokens.colorPaletteRedForeground1 }} onClick={() => end(old)}>End {sessionLabel(old)}</Button>
                  <Button size="small" appearance="subtle" onClick={() => keep(old.id)} title="Stop offering to end it here (in this browser)">Keep it running</Button>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
        <div className={s.card}>
          <div className={s.cardHead} style={{ flexWrap: 'wrap' }}><Code24Color /><Text weight="semibold" size={500} style={{ flex: 1 }}>Projects</Text><Button size="small" icon={<FolderAdd20Regular />} onClick={() => setNewProject(true)} data-testid="new-project">New project</Button><Button size="small" icon={<PersonChat20Regular />} onClick={() => setInterview({})}>Interview me</Button><Button size="small" icon={<DocumentArrowRight20Regular style={{ color: '#7c3aed' }} />} onClick={() => setHandoffs(true)} data-testid="from-handoff" title="Start a new session that carries on from a handoff a session wrote">From handoff</Button><Button size="small" appearance="primary" icon={<AddCircle24Color />} onClick={() => onNew()}>New session</Button></div>
          {[...projects].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0)).map((p) => <ProjectRow key={p.path} p={p} last={lastByProject === undefined ? undefined : (lastByProject[p.name] ?? null)} onNew={onNew} onInterview={(project) => setInterview({ project })} />)}
        </div>
        <Slot name="home.card" props={{}} />
      </div>

      {/* Middle: every session, newest first */}
      <div className={mergeClasses(s.card, s.mid)} data-testid="home-sessions" style={{ minHeight: 0, gridTemplateRows: 'auto auto auto 1fr', alignContent: 'stretch' }}>
        {/* Wraps in a narrower window, so the table under it never grows past the card and under the next column. */}
        <div className={s.cardHead} style={{ flexWrap: 'wrap' }}><ChatMultiple24Color /><Text weight="semibold" size={500} style={{ flex: 1 }}>Sessions</Text>
          <Input contentBefore={<Search20Regular />} placeholder="Search everything that was said…" value={q} onChange={(_, d) => setQ(d.value)} style={{ width: 360 }} />
          <Dropdown aria-label="Show" data-testid="home-show" value={`Show: ${SHOW_LABEL[show]} (${counts[show]})`} selectedOptions={[show]} style={{ minWidth: 190 }}
            onOptionSelect={(_, d) => { const v = (d.optionValue ?? 'all') as ShowFilter; setShow(v); writePref('cw-home-show', v); }}>
            {SHOW_FILTERS.map((f) => <Option key={f} value={f} text={SHOW_LABEL[f]}>{SHOW_LABEL[f]} ({counts[f]})</Option>)}
          </Dropdown>
          <Dropdown aria-label="Sort" data-testid="home-sort" value={`Sort: ${SORT_LABEL[sort]}`} selectedOptions={[sort]} style={{ minWidth: 200 }}
            onOptionSelect={(_, d) => { const v = (d.optionValue ?? 'open') as SortOrder; setSort(v); writePref('cw-home-sort', v); }}>
            {SORT_ORDERS.map((o) => <Option key={o} value={o}>{SORT_LABEL[o]}</Option>)}
          </Dropdown>
          <Dropdown value={project || 'All projects'} selectedOptions={[project]} onOptionSelect={(_, d) => setProject(d.optionValue ?? '')} style={{ minWidth: 180 }}>
            <Option value="">All projects</Option>
            {projects.map((p) => <Option key={p.name} value={p.name}>{p.name}</Option>)}
          </Dropdown>
          <Tooltip relationship="description" content={`Sessions CodeWorks' own automatic tests started${PROFILE.testProjectPath ? ` (in ${PROFILE.testProjectPath})` : ''}. They are left out of everything else meant for you.`}>
            <Switch data-testid="home-show-tests" checked={showTests} label={`Show test sessions${hiddenCount ? ` (${hiddenCount})` : ''}`}
              onChange={(_, d) => { setShowTests(d.checked); writePref(SHOW_TESTS_KEY, d.checked ? '1' : '0'); }} />
          </Tooltip>
          {(hiddenN > 0 || hiddenInfo.folders.length > 0 || showHidden) && (
            <Tooltip relationship="description" content="Sessions you hid stay out of the lists, tabs and alerts. They keep running.">
              <Switch data-testid="home-show-hidden" checked={showHidden} label={`${hiddenN} hidden${hiddenInfo.folders.length ? ` (${hiddenInfo.folders.length} ${hiddenInfo.folders.length === 1 ? 'folder' : 'folders'})` : ''} · Show them`} onChange={(_, d) => setShowHidden(d.checked)} />
            </Tooltip>
          )}
          {showHidden && <Text size={200} className={s.muted} data-testid="show-hidden-note">Hidden sessions show and alert again while this is on.</Text>}
          {(hiddenN > 0 || hiddenInfo.folders.length > 0) && (
            <Popover positioning="below-end" withArrow>
              <PopoverTrigger disableButtonEnhancement>
                <Button size="small" appearance="subtle" data-testid="hidden-folders">Hidden folders{hiddenInfo.folders.length ? ` (${hiddenInfo.folders.length})` : ''}</Button>
              </PopoverTrigger>
              <PopoverSurface style={{ maxWidth: 480 }} data-testid="hidden-folders-list">
                <div style={{ display: 'grid', gap: 8 }}>
                  <Text weight="semibold">Hidden folders</Text>
                  {hiddenInfo.folders.length === 0 && <Text className={s.muted}>No folders are hidden.</Text>}
                  {hiddenInfo.folders.map((f) => (
                    <div key={f.path} data-testid="hidden-folder" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Text style={{ flex: 1, wordBreak: 'break-all' }}>{f.path}{f.below ? ' and the folders under it' : ''}</Text>
                      <Button size="small" data-testid="folder-unhide" onClick={() => void run('hidden', async () => { await api('/api/hidden/folders', { method: 'PUT', body: { path: f.path, below: f.below, hidden: false } }); hiddenChanged(); })}>Unhide</Button>
                    </div>
                  ))}
                  <div><Button size="small" data-testid="unhide-all" disabled={busy === 'hidden'} onClick={clearHidden}>Unhide everything</Button></div>
                </div>
              </PopoverSurface>
            </Popover>
          )}
        </div>
        {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
        <div />
        <div style={{ overflowY: 'auto', minHeight: 0, scrollPaddingTop: 40 }}>
          {loading && allRows.length === 0 ? <Spinner label="Loading sessions…" /> : (
            <table className={s.table}>
              <thead><tr>
                <th className={s.th}>Session</th><th className={s.th} style={{ width: 150 }}>Project</th><th className={s.th} style={{ width: 120 }}>Last activity</th>
                <th className={s.th} style={{ width: 210 }}>Status</th><th className={mergeClasses(s.th, s.pin, s.pinHead)} aria-label="Actions" data-testid="actions-head" style={{ width: PIN_WIDTH }} />
              </tr></thead>
              <tbody>
                {shownRows.length === 0 && !loading && <tr><td className={s.td} colSpan={5}><Text className={s.muted}>{show === 'all' ? 'No sessions.' : `No ${SHOW_LABEL[show].toLowerCase()} sessions${project ? ` in ${project}` : ''}.`}{hiddenCount ? ' Test sessions are left out: tick Show test sessions to see them.' : ''}</Text></td></tr>}
                {shownRows.map((r) => {
                  const v = byId.get(r.id);
                  const helper = v?.helper ?? r.helper;
                  const running = isRunning(v);
                  const hosted = running && !!v?.tmux;
                  const name = names.get(r.id);
                  const hiddenRow = isHiddenRow(r);
                  const folder = v ? hideFolderOf(v) : r.cwd;
                  return (
                    <tr key={r.id} className={s.tr} data-hidden={hiddenRow || undefined} style={hiddenRow ? { opacity: 0.65 } : undefined}>
                      <td className={s.td}>
                        {renaming?.id === r.id ? (
                          <Input size="small" autoFocus value={renaming.val} onChange={(_, d) => setRenaming({ id: r.id, val: d.value })}
                            onKeyDown={(e) => { if (e.key === 'Enter') void saveName(r.id, renaming.val); if (e.key === 'Escape') setRenaming(null); }} onBlur={() => void saveName(r.id, renaming.val)} style={{ width: '100%', scrollMarginRight: PIN_WIDTH }} />
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <span className={s.title} title={r.title}>{name ?? r.title ?? '(untitled)'}</span>
                              <HelperTag helper={helper} />
                              <span className={s.sub}>{name ? r.title : r.snippet ?? `${r.messageCount} messages`}</span>
                            </div>
                            <Tooltip content="Rename" relationship="label"><Button size="small" appearance="subtle" icon={<Edit16Regular />} style={{ scrollMarginRight: PIN_WIDTH }} onClick={() => setRenaming({ id: r.id, val: name ?? '' })} /></Tooltip>
                          </div>
                        )}
                      </td>
                      <td className={s.td}><Badge appearance="tint" color="brand">{r.project || '—'}</Badge><BoxTag host={v?.host} /><AccountTag account={v?.account} />
                        {(r.test || v?.test) && !testBrowser && <Badge appearance="outline" color="informative" size="small" data-testid="test-tag" style={{ marginLeft: 4 }}>test</Badge>}
                        {hiddenRow && <Badge appearance="outline" color="subtle" size="small" data-testid="hidden-tag" style={{ marginLeft: 4 }}>hidden</Badge>}</td>
                      <td className={`${s.td} ${s.muted}`}>{ago(Math.max(r.lastActivity, v?.lastEventAt ?? 0))}</td>
                      <td className={s.td}>
                        {/* A session on a box that can't be reached: left as it was, so its last status would mislead. */}
                        {running && v!.host && v!.hostDown ? <Badge appearance="tint" color="danger" data-testid="box-unreachable" style={{ whiteSpace: 'nowrap' }}>{BOX_UNREACHABLE}</Badge>
                          : running ? <Badge appearance="filled" color={STATUS[v!.status].color} className={v!.status === 'needs_input' ? 'cw-flash-soft' : undefined} style={{ whiteSpace: 'nowrap' }}>{STATUS[v!.status].label}{hosted ? '' : ' · elsewhere'}</Badge> : byId.get(r.id)?.asleep && sleepOn ? <Text className={s.muted} data-testid="row-asleep">Asleep</Text> : <Text className={s.muted} data-testid="row-ended" title={helper?.closedAt ? helperTitle(helper) : undefined}>{helper?.closedAt ? 'Ended · closed when done' : 'Ended'}</Text>}
                      </td>
                      <td className={mergeClasses(s.td, s.pin)} data-testid="row-actions">
                        {/* Wraps onto a second line when a feature adds buttons (Sleep's pin and Sleep, a pull request chip...), so
                            none of them is ever past the pinned column's right edge (2026-11-23). */}
                        <div className={s.actions}>
                        {hosted && <Button size="small" appearance="primary" icon={<Open20Regular />} onClick={() => void openSheet({ sessionId: v!.id, tmux: v!.tmux, cwd: v!.cwd })}>Open</Button>}
                        {hosted && <Button size="small" style={{ color: tokens.colorPaletteRedForeground1 }} icon={<Power20Regular />} onClick={() => end(v!)}>End</Button>}
                        {running && !hosted && <Button size="small" appearance="primary" icon={<ArrowEnter20Regular />} disabled={busy === r.id} onClick={() => bringIn(r, v)}>Bring into CodeWorks</Button>}
                        {!running && !(byId.get(r.id)?.asleep && sleepOn) && <ResumeSplit row={r} label="Resume" size="small" appearance="primary" icon={<Play20Filled />} onError={setError} />}
                        {hiddenRow
                          ? <Button size="small" appearance="subtle" icon={<Eye16Regular />} data-testid="row-unhide" disabled={busy === 'hidden'} title="Show this session in the lists again (and its folder, if that folder is hidden)"
                              onClick={() => void run('hidden', async () => { await unhideRow(r.id, foldersCovering(hiddenInfo.folders, folder)); hiddenChanged(); })}>Unhide</Button>
                          : <span><HideMenu id={r.id} folder={folder} onDone={hiddenChanged} onError={setError} /></span>}
                        {v && <Slot name="home.sessionRow" props={{ session: v }} />}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {rows.length >= limit && limit < 500 && <Button style={{ margin: 10 }} onClick={() => setLimit((l) => Math.min(500, l + 150))}>Show more</Button>}
        </div>
      </div>

      {/* Right: at a glance */}
      <div className={s.col}>
        <div className={s.card}>
          <Text weight="semibold" size={500}>At a glance</Text>
          <div className={s.stat}>
            <div className={s.statBox} style={{ background: 'linear-gradient(135deg,#16a34a,#15803d)' }}><Text size={700} weight="bold" block style={{ color: '#fff' }}>{working}</Text><Text style={{ color: '#fff' }}>working</Text></div>
            <div className={s.statBox} style={{ background: 'linear-gradient(135deg,#f59e0b,#d97706)' }}><Text size={700} weight="bold" block style={{ color: '#fff' }}>{needs.length}</Text><Text style={{ color: '#fff' }}>need you</Text></div>
            <div className={s.statBox} style={{ background: 'linear-gradient(135deg,#2563eb,#1d4ed8)' }}><Text size={700} weight="bold" block style={{ color: '#fff' }}>{mine.length}</Text><Text style={{ color: '#fff' }}>running</Text></div>
            <div className={s.statBox} style={{ background: 'linear-gradient(135deg,#7c3aed,#6d28d9)' }}><Text size={700} weight="bold" block style={{ color: '#fff' }}>{projects.length}</Text><Text style={{ color: '#fff' }}>projects</Text></div>
          </div>
        </div>
        <div className={s.card}>
          <Text weight="semibold" size={500}>Running now</Text>
          {mine.length === 0 && <Text className={s.muted}>No sessions running.</Text>}
          {mine.map((x) => (
            <div key={x.id} style={{ position: 'relative' }}>
            <button onClick={() => (x.tmux ? void openSheet({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd }) : undefined)}
              style={{ all: 'unset', cursor: x.tmux ? 'pointer' : 'default', display: 'grid', gap: 2, padding: '8px 10px', borderRadius: 8, borderLeft: `5px solid ${STATUS[x.status].dot}`, background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1 }}>
              <Text weight="semibold">{sessionLabel(x)} <Text size={200} className={s.muted}>· {x.project}</Text><BoxTag host={x.host} /><AccountTag account={x.account} /><HelperTag helper={x.helper} />{x.hidden && <Badge appearance="outline" color="subtle" size="small" data-testid="running-hidden-tag" style={{ marginLeft: 4 }}>hidden</Badge>}</Text>
              {/* The status line, its step part on a line of its own so a long command never hides it (the tooltip has it whole). */}
              <Text size={200} data-testid="running-line" title={x.host && x.hostDown ? undefined : statusLine(x, steps[x.id], now)} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.host && x.hostDown ? BOX_UNREACHABLE : stateText(x, now)}</Text>
              {!(x.host && x.hostDown) && stepText(steps[x.id]) && <Text size={200} className={s.muted} data-testid="running-step">{stepText(steps[x.id])}</Text>}
              <UnseenLine v={x} />
              {x.tmux && <CatchUpLine id={x.id} counts={caught[x.id]} />}
            </button>
            {/* Beside the row, not inside it: a button can't hold a button. */}
            <span style={{ position: 'absolute', top: 4, right: 4 }}>
              {x.hidden
                ? <Button size="small" appearance="subtle" icon={<Eye16Regular />} data-testid="running-unhide" title="Show this session in the lists again" onClick={() => void run('hidden', async () => { await unhideRow(x.id, foldersCovering(hiddenInfo.folders, hideFolderOf(x))); hiddenChanged(); })}>Unhide</Button>
                : <HideMenu id={x.id} folder={hideFolderOf(x)} onDone={hiddenChanged} onError={setError} />}
            </span>
            </div>
          ))}
          {closed.length > 0 && <Text size={200} className={s.muted} data-testid="helpers-closed" title="They had finished and sat idle. Their work is in History, and Resume reopens them.">Closed in the last day, finished ({closed.length}): {[...new Set(closed.map((x) => x.name ?? x.helper!.was ?? x.id.slice(0, 8)))].join(', ')}</Text>}
        </div>
      </div>
      {confirm && <Confirm title={confirm.title} body={confirm.body} ok={confirm.ok} onClose={(yes) => { const c = confirm; setConfirm(null); if (yes) void run('confirm', c.run); }} />}
      {interview && <InterviewDialog initialProject={interview.project} onClose={() => setInterview(null)} />}
      {newProject && <NewProjectDialog onClose={() => setNewProject(false)} />}
      {handoffs && <HandoffPicker onClose={() => setHandoffs(false)} onPick={(h) => { setHandoffs(false); onNew(undefined, fromHandoff(h.path, h.folder, h.from)); }} />}
    </div>
    </div>
  );
}
