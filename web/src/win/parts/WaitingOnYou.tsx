import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, MessageBar, MessageBarBody, Spinner, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import {
  ArrowUndo16Regular, Bot16Regular, Checkmark16Regular, ChevronDown16Regular, ChevronRight16Regular, ChatHelp16Regular, QuestionCircle16Regular, Send16Filled,
  TaskListSquareLtr16Regular, ThumbDislike16Regular,
} from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { CopyButton } from '../views';
import { VIEWS } from '../workbook';
import { ago } from './actions';
import { fmtTime } from './askClaude';
import { useClock } from './statusLine';
import {
  ASK_MAX, badgeIsNews, badgeOf, checkDone, checkLines, closedByClaude, entryShowsText, lastClaudeAnswer, heldBy, labelOf, lastAnswerAt, readDrafts, readOpen, readSeen, safeUrl, saveDraft, saveOpen, saveSeen, sentLine,
  sessionRunning, sortTasks, splitBlocks, splitLinks, wantEnded, useWaitingOnYou, useWonFocus, wonAct, wonCheck, type WonAction, type WonCheck, type WonGoneRow,
  type WonPlanRow, type WonTask, type WonThreadEntry, type WonWant,
} from './waitingOnYou';

/**
 * The Waiting On You window: everything in this project that waits on the owner himself. Claude adds
 * each task with its links, exact steps and a plain-words why (bridge tool waiting_on_you_add); PLAN.md items and
 * running sessions' checklist steps whose Who line names him show too, under their own heading. Each is one line that
 * folds open, as in the Future ideas window. Done tells Claude it's done (the task moves to the Done group, where Reopen
 * brings it back), Explain more asks Claude for a fuller explanation, Ask… opens a box for a question or details, and
 * Handle it for me has the session do it instead of the owner when it can (or say plainly why it can't), and Refuse…
 * opens a box for why the owner turns it down or what to change: the item stays, marked refused, until its
 * session rewrites it as asked or closes it with a one-line reason. Check the list, at
 * the top, sends every open item to its session to close what's stale, do what it can and make the rest complete, and
 * shows when each session has reported back. None of them types into the terminal: the server hands them to the item's
 * session after its next step (parts/waitingOnYou.ts), and Claude's answers show in the task's thread.
 */

const EMPTY = 'Nothing is waiting on you in this project. When Claude needs you to do something, it adds it here with the links and steps.';

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto auto minmax(0, 1fr)', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  top: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, flexWrap: 'wrap', minHeight: '24px' },
  list: { overflowY: 'auto', padding: '8px 10px 12px', display: 'flex', flexDirection: 'column', gap: '4px', minHeight: 0, '& > *': { flexShrink: 0 } },
  groupHead: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', padding: '2px 2px 4px' },
  group: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '10px', paddingTop: '8px', borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  item: { borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  doneItem: { opacity: 0.85 },
  line: { display: 'flex', alignItems: 'flex-start', gap: '4px', minWidth: 0 },
  toggle: {
    flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '6px 8px', margin: 0, border: 'none', borderRadius: '6px',
    background: 'transparent', color: 'inherit', textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300, cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  chev: { flexShrink: 0, display: 'inline-flex', paddingTop: '2px', color: tokens.colorNeutralForeground3 },
  head: { display: 'grid', gap: '1px', minWidth: 0, flex: '1 1 auto' },
  titleLine: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  note: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  rowActions: { display: 'flex', gap: '2px', alignItems: 'center', padding: '4px 4px 0 0', flexShrink: 0 },
  // One column that may shrink below its content's width, so a long line of code scrolls inside its block.
  detail: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px', margin: '0 8px 8px 30px', padding: '8px 10px', borderRadius: '6px',
    background: tokens.colorNeutralBackground2, borderLeft: `3px solid ${VIEWS.waitingonyou.color}`, minWidth: 0,
  },
  text: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.5 },
  code: {
    margin: 0, padding: '8px 90px 8px 10px', borderRadius: '6px', background: tokens.colorNeutralBackground3, fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200, whiteSpace: 'pre', overflowX: 'auto',
  },
  label: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 },
  links: { margin: 0, paddingLeft: '18px', display: 'grid', gap: '2px', overflowWrap: 'anywhere' },
  steps: { margin: 0, paddingLeft: '22px', display: 'grid', gap: '4px' },
  thread: { display: 'grid', gap: '6px' },
  entry: { display: 'grid', gap: '2px', padding: '6px 8px', borderRadius: '6px', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  claude: { borderLeft: `3px solid ${tokens.colorPaletteGreenBorder2}` },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  askBox: { display: 'grid', gap: '6px' },
  path: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: 'anywhere' },
  empty: { display: 'grid', gap: '8px', padding: '10px 4px', maxWidth: '640px' },
  muted: { color: tokens.colorNeutralForeground3 },
  ok: { color: tokens.colorPaletteGreenForeground1 },
  error: { color: tokens.colorPaletteRedForeground1 },
  checkBox: { display: 'grid', gap: '2px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  checkLine: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, overflowWrap: 'anywhere' },
  warn: { color: tokens.colorPaletteDarkOrangeForeground1 },
});

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A link that opens in a new browser tab, never with a way back to CodeWorks. `href` is already checked (http/https). */
function Link({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" data-testid="won-link">{children}</a>;
}

/** Plain text with its http/https addresses as links. */
function Linked({ text }: { text: string }) {
  return <>{splitLinks(text).map((p, i) => ('url' in p ? <Link key={i} href={p.url}>{p.text}</Link> : <span key={i}>{p.text}</span>))}</>;
}

/** Claude's text: paragraphs with clickable addresses, and fenced code blocks each with its own Copy button. */
function Rich({ text }: { text: string }) {
  const s = useStyles();
  return <>{splitBlocks(text).map((b, i) => ('code' in b ? (
    <div key={i} style={{ position: 'relative', minWidth: 0 }} data-testid="won-code">
      <div style={{ position: 'absolute', top: 4, right: 4 }}><CopyButton text={b.code} title="Copy this block" /></div>
      <pre className={s.code}>{b.code}</pre>
    </div>
  ) : <div key={i} className={s.text}><Linked text={b.text} /></div>))}</>;
}

/** One entry of a task's thread, in plain words: who (for Claude, in which session), what and when, and its text. */
function Entry({ e, now, sessions }: { e: WonThreadEntry; now: number; sessions: SessionView[] }) {
  const s = useStyles();
  const what = e.from === 'claude'
    ? (e.kind === 'update' ? 'Claude updated the task' : e.kind === 'done' ? 'Claude marked it done' : e.kind === 'reopen' ? 'Claude reopened it'
      : e.kind === 'gone' ? 'No longer open in its file' : 'Claude answered')
    : ({
      explain: 'You asked for more', ask: 'You asked', done: 'You marked it done', reopen: 'You reopened it', answer: 'You', update: 'You',
      check: 'You pressed Check the list', handle: 'You handed it to Claude', refuse: 'You refused it', gone: 'You',
    } as const)[e.kind];
  const where = e.from === 'claude' && e.sessionId ? ` in ${labelOf(e.sessionId, undefined, sessions)}` : '';
  return (
    <div className={`${s.entry} ${e.from === 'claude' ? s.claude : ''}`} data-testid="won-entry" data-from={e.from} data-kind={e.kind}>
      <Text size={200} className={s.muted}>{`${what}${where} · ${fmtTime(e.at, now)}`}</Text>
      {entryShowsText(e) && e.text.trim() && (e.from === 'claude' ? <Rich text={e.text} /> : <div className={s.text}>{`«${e.text}»`}</div>)}
    </div>
  );
}

/** One row: the one-line title with its note and badge (a click folds its details open), and its buttons beside it. */
function Row({ id, title, note, badge, open, onToggle, side, done, children }: {
  id: string; title: string; note: string; badge: string; open: boolean; onToggle(): void; side?: ReactNode; done?: boolean; children: ReactNode;
}) {
  const s = useStyles();
  const domId = useId();
  return (
    <div className={`${s.item} ${done ? s.doneItem : ''}`} data-testid="won-row" data-id={id}>
      <div className={s.line}>
        <button type="button" className={s.toggle} aria-expanded={open} aria-controls={open ? domId : undefined} onClick={onToggle} data-testid="won-toggle">
          <span className={s.chev}>{open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}</span>
          <span className={s.head}>
            <span className={s.titleLine}>
              <span className={s.title} title={title} data-testid="won-title">{title || '(no title)'}</span>
              {badge && <Badge appearance="tint" color={badgeIsNews(badge) ? 'success' : 'warning'} size="small" style={{ flexShrink: 0 }} data-testid="won-badge">{badge}</Badge>}
            </span>
            {note && <span className={s.note} data-testid="won-note">{note}</span>}
          </span>
        </button>
        {side && <div className={s.rowActions}>{side}</div>}
      </div>
      {open && <div id={domId} className={s.detail} data-testid="won-details">{children}</div>}
    </div>
  );
}

/** What a button did, under the buttons (ok), or why it didn't work. */
type Said = { ok: boolean; text: string };

/** Which box a row has open under its buttons: Ask…'s or Refuse…'s. */
type BoxKind = 'ask' | 'refuse';
/** What each box says and sends. */
const BOX: Record<BoxKind, { label: string; placeholder: string; send: string }> = {
  ask: { label: 'Your question or details', placeholder: 'Ask a question about this task, or give Claude details…', send: 'Send' },
  refuse: {
    label: 'Why you refuse it, or what to change',
    placeholder: "Say why you're refusing this, or what you want changed. Claude rewrites it the way you ask, or closes it with why…",
    send: 'Send refusal',
  },
};

/**
 * Done, Explain more, Ask…, Handle it for me and Refuse…, with Ask's or Refuse's box and the line that says what
 * happened. The boxes' text (`drafts`) belongs to the window, so folding the row shut and open again keeps it, as Cancel
 * does (and the window keeps it in this browser, for a reload or a restart of CodeWorks).
 */
function Buttons({ want, ended, busy, said, box, doneTitle, drafts, onDraft, onAct, onBox }: {
  want: WonWant | undefined; ended: boolean; busy: boolean; said?: Said; box: BoxKind | null; doneTitle: string; drafts: Record<BoxKind, string>;
  onDraft(kind: BoxKind, text: string): void; onAct(a: WonAction, text?: string): Promise<boolean>; onBox(kind: BoxKind | null): void;
}) {
  const s = useStyles();
  const held = heldBy(want, ended);
  // Ask… waits while a request Claude hasn't picked up would be replaced; Refuse… never does (the server joins them).
  const shown = box === 'ask' && held.ask ? null : box;
  const draft = shown ? drafts[shown] : '';
  const t = draft.trim();
  const send = async () => {
    if (!shown || !t || busy || (shown === 'ask' && held.ask)) return;
    if (await onAct(shown, t)) { onDraft(shown, ''); onBox(null); }
  };
  const flip = (kind: BoxKind) => onBox(shown === kind ? null : kind);
  return (
    <>
      <div className={s.actions}>
        <Button appearance="primary" size="small" icon={<Checkmark16Regular />} disabled={busy} title={doneTitle} onClick={() => void onAct('done')}>Done</Button>
        <Button size="small" icon={<QuestionCircle16Regular />} disabled={busy || !!held.explain} onClick={() => void onAct('explain')}
          title={held.explain || 'Ask Claude for a fuller explanation: more detail, exact steps, the why'}>Explain more</Button>
        <Button size="small" icon={<ChatHelp16Regular />} disabled={busy || !!held.ask} aria-expanded={shown === 'ask'} onClick={() => flip('ask')}
          title={held.ask || 'Ask Claude a question about this, or give it details'}>Ask…</Button>
        <Button size="small" icon={<Bot16Regular />} disabled={busy || !!held.handle} onClick={() => void onAct('handle')}
          title={held.handle || "Have Claude do this for you instead, if it can: it does it and marks it done with what it did, or says plainly why it needs you"}>Handle it for me</Button>
        <Button size="small" icon={<ThumbDislike16Regular />} disabled={busy} aria-expanded={shown === 'refuse'} onClick={() => flip('refuse')} data-testid="won-refuse-button"
          title="Turn this down and say why, or what you want changed: it stays in your list, marked refused, until Claude rewrites it the way you asked or closes it with why">Refuse…</Button>
        {held.line && <Text size={200} className={s.muted} data-testid="won-held">{held.line}</Text>}
        {!shown && (drafts.refuse || drafts.ask) && (
          <Text size={200} className={s.muted} data-testid="won-draft">{`Not sent yet: your words are still in the ${drafts.refuse ? 'Refuse…' : 'Ask…'} box.`}</Text>
        )}
      </div>
      {shown && (
        <div className={s.askBox} data-testid={shown === 'ask' ? 'won-ask' : 'won-refuse'}>
          <Textarea value={draft} onChange={(_, d) => onDraft(shown, d.value.slice(0, ASK_MAX))} aria-label={BOX[shown].label} resize="vertical" autoFocus readOnly={busy}
            placeholder={BOX[shown].placeholder} textarea={{ style: { minHeight: 60 }, maxLength: ASK_MAX }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onBox(null); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }} />
          <div className={s.actions}>
            <Button appearance="primary" size="small" icon={shown === 'refuse' ? <ThumbDislike16Regular /> : <Send16Filled />} disabled={busy || !t} onClick={() => void send()}
              title={shown === 'refuse' && !t ? 'Type why you refuse it, or what you want changed, first' : undefined}>{BOX[shown].send}</Button>
            <Button size="small" onClick={() => onBox(null)}>Cancel</Button>
            <Text size={200} className={s.muted}>Ctrl+Enter sends · Esc cancels</Text>
          </div>
        </div>
      )}
      {said && <Text size={200} role="status" className={said.ok ? s.ok : s.error} data-testid="won-sent">{said.text}</Text>}
    </>
  );
}

/** `project`: the session's project folder (the worksheet opens this window only for a session in a project). */
export default function WaitingOnYouView({ session, project }: { session: SessionView; project: string }) {
  const s = useStyles();
  const { data, error, reload } = useWaitingOnYou(project);
  const sessions = useApp((a) => a.sessions);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => readOpen(project));
  const [seen, setSeen] = useState<Record<string, number>>(() => readSeen(project));
  const [showDone, setShowDone] = useState(false);
  /** The rows whose button is still on its way to the server (each row its own, so one finishing never frees another). */
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  /** What is typed in each row's Ask and Refuse boxes (`ask:<id>`, `refuse:<id>`), kept while the row is folded shut and in this browser. */
  const [drafts, setDrafts] = useState<Record<string, string>>(() => readDrafts(project));
  const [said, setSaid] = useState<Record<string, Said>>({});
  /** A task just marked done has moved to the Done group: what happened is said at the top. */
  const [topSaid, setTopSaid] = useState<Said | null>(null);
  /** The one row with a box open under its buttons, and which box. */
  const [boxOpen, setBoxOpen] = useState<{ id: string; kind: BoxKind } | null>(null);
  /** Check the list is on its way to the server. */
  const [checking, setChecking] = useState(false);
  // "5 min ago" keeps counting while the window stays open.
  const now = useClock(30_000);
  const running = sessionRunning(session);
  const listRef = useRef<HTMLDivElement>(null);
  /** A task Home asked to show (useWonFocus), scrolled to once the list has it. */
  const [focus, setFocus] = useState<string | null>(null);
  const focusReq = useWonFocus((f) => f.req);

  useEffect(() => {
    if (!focusReq || focusReq.project !== project) return;
    const store = useWonFocus.getState();
    if (focusReq.seq <= store.handled) return;
    store.done(focusReq.seq);
    setOpen((o) => { if (o.has(focusReq.tid)) return o; const next = new Set(o).add(focusReq.tid); saveOpen(project, next); return next; });
    setFocus(focusReq.tid);
  }, [focusReq, project]);

  // The note at the top clears itself (a refusal stays a little longer, to be read).
  useEffect(() => {
    if (!topSaid) return;
    const t = setTimeout(() => setTopSaid(null), topSaid.ok ? 12_000 : 20_000);
    return () => clearTimeout(t);
  }, [topSaid]);

  const toggle = (id: string) => setOpen((o) => { const next = new Set(o); if (!next.delete(id)) next.add(id); saveOpen(project, next); return next; });

  const tasks = data?.tasks ?? [];
  const plan = data?.plan ?? [];
  const wants = data?.wants ?? {};
  const { open: openTasks, done: allDone } = sortTasks(tasks);
  // What Claude closed after Check the list, Handle it for me or Refuse… shows at the top for a day, with why; the rest is in Done.
  const { closed, rest: doneTasks } = closedByClaude(allDone, now);

  useEffect(() => {
    if (!focus || !data) return;
    const el = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-testid="won-row"]') ?? [])].find((r) => r.dataset.id === focus);
    el?.scrollIntoView?.({ block: 'nearest' });
    setFocus(null);
  }, [focus, data]);

  // An open row has its answers in front of the owner: its "Claude answered" badge goes.
  useEffect(() => {
    const fresh: Record<string, number> = {};
    for (const t of tasks) { const at = lastAnswerAt(t.thread); if (open.has(t.id) && at > (seen[t.id] ?? 0)) fresh[t.id] = at; }
    for (const p of plan) { const at = lastAnswerAt(p.thread); if (open.has(p.id) && at > (seen[p.id] ?? 0)) fresh[p.id] = at; }
    if (!Object.keys(fresh).length) return;
    const next = { ...seen, ...fresh };
    setSeen(next);
    saveSeen(project, next);
  }, [data, open, seen, project]);

  /** One button for task or plan row `id`; resolves true when it went through. */
  const act = async (id: string, action: WonAction, title: string, text?: string): Promise<boolean> => {
    setBusy((b) => new Set(b).add(id));
    setSaid((m) => { const { [id]: _gone, ...rest } = m; return rest; });
    try {
      const reply = await wonAct(project, session.id, id, action, text);
      const line = sentLine(action, session, reply);
      const isTask = tasks.some((t) => t.id === id);
      if (action === 'done' && isTask) setTopSaid({ ok: true, text: `"${title}" moved to Done. ${line}` });
      else setSaid((m) => ({ ...m, [id]: { ok: true, text: line } }));
      if (action === 'reopen') setTopSaid(null);
      return true;
    } catch (e) {
      const text = `That didn't work: ${(e as Error).message}`;
      if (action === 'reopen') setTopSaid({ ok: false, text }); else setSaid((m) => ({ ...m, [id]: { ok: false, text } }));
      return false;
    } finally {
      setBusy((b) => { const next = new Set(b); next.delete(id); return next; });
      void reload();
    }
  };

  /** Check the list: every open item to its session; what happened is said at the top. */
  const runCheck = async () => {
    setChecking(true);
    try {
      const r = await wonCheck(project, session.id);
      setTopSaid({ ok: true, text: r.note });
    } catch (e) {
      setTopSaid({ ok: false, text: `Check the list didn't go out: ${(e as Error).message}` });
    } finally {
      setChecking(false);
      void reload();
    }
  };

  const details = (t: WonTask) => (
    <>
      {t.details.trim() ? <Rich text={t.details} /> : <Text className={s.muted}>No details.</Text>}
      {t.urls.length > 0 && (
        <div data-testid="won-links">
          <div className={s.label}>Links</div>
          <ul className={s.links}>{t.urls.map((u, i) => {
            const href = safeUrl(u.url);
            return <li key={i}>{href ? <Link href={href}>{u.label?.trim() || u.url}</Link> : <span className={s.muted}>{`${u.label?.trim() || u.url} (not a web address, so not a link)`}</span>}</li>;
          })}</ul>
        </div>
      )}
      {t.steps.length > 0 && (
        <div data-testid="won-steps">
          <div className={s.label}>Steps</div>
          <ol className={s.steps}>{t.steps.map((st, i) => <li key={i}><Rich text={st} /></li>)}</ol>
        </div>
      )}
      {t.thread.length > 0 && <div className={s.thread} data-testid="won-thread">{t.thread.map((e, i) => <Entry key={i} e={e} now={now} sessions={sessions} />)}</div>}
    </>
  );

  const taskNote = (t: WonTask) => t.status === 'done'
    ? `Done ${ago(t.doneAt ?? t.updatedAt, now)}${t.doneBy === 'claude' ? ' · by Claude' : t.doneBy ? ' · by you' : ''}`
    : `added by ${labelOf(t.addedBy.sessionId, t.addedBy.tmux, sessions)} · ${ago(t.addedAt, now)}`;

  const setDraft = (key: string, text: string) => {
    saveDraft(project, key, text);
    setDrafts((m) => { const { [key]: _old, ...rest } = m; return text ? { ...rest, [key]: text } : rest; });
  };
  const buttons = (id: string, title: string, want: WonWant | undefined, doneTitle: string) => (
    <Buttons want={want} ended={wantEnded(want, sessions)} busy={busy.has(id)} said={said[id]} box={boxOpen?.id === id ? boxOpen.kind : null} doneTitle={doneTitle}
      drafts={{ ask: drafts[`ask:${id}`] ?? '', refuse: drafts[`refuse:${id}`] ?? '' }}
      onDraft={(kind, text) => setDraft(`${kind}:${id}`, text)} onAct={(a, text) => act(id, a, title, text)}
      onBox={(kind) => setBoxOpen((cur) => (kind ? { id, kind } : cur?.id === id ? null : cur))} />
  );

  const planNote = (p: WonPlanRow) => {
    const file = p.file.split('/').pop() || p.file;
    return p.source === 'step' ? `checklist step${p.sessionId ? ` · ${labelOf(p.sessionId, undefined, sessions)}` : ''}` : `from ${file}`;
  };

  const nothing = data && !openTasks.length && !plan.length;
  const check: WonCheck | undefined = data?.check;
  const gone: WonGoneRow[] = data?.gone ?? [];
  return (
    <div className={s.root} data-testid="waiting-on-you">
      <div className={s.top}>
        {data && <Text size={200} className={s.muted} data-testid="won-count">{`${plural(openTasks.length, 'task')} waiting on you${plan.length ? ` · ${plan.length} from the plan and checklists` : ''}`}</Text>}
        {data && (
          <Button size="small" icon={<TaskListSquareLtr16Regular />} style={{ marginLeft: 'auto' }} disabled={checking || !!nothing} data-testid="won-check-button"
            title={nothing ? 'Nothing to check: the list is empty'
              : "Ask each item's Claude session whether it still belongs here: it closes what's stale or not yours, does what it can itself, and makes the rest complete"}
            onClick={() => void runCheck()}>{checking ? 'Checking…' : 'Check the list'}</Button>
        )}
      </div>
      <div>
        {!running && (
          <MessageBar intent="info" layout="multiline" data-testid="won-stopped"><MessageBarBody>This session isn't running. What you send from here goes to a session of this project that runs; when none does, it waits for this one to run again.</MessageBarBody></MessageBar>
        )}
        {topSaid && (
          <MessageBar intent={topSaid.ok ? 'success' : 'error'} layout="multiline" data-testid="won-top-sent">
            <MessageBarBody>{topSaid.text}</MessageBarBody>
          </MessageBar>
        )}
        {check && (
          <div className={s.checkBox} data-testid="won-check" data-done={checkDone(check) ? 'true' : 'false'}>
            <Text size={200} weight="semibold">{`Check the list sent ${fmtTime(check.at, now)}${checkDone(check) ? ' · every session has reported back' : ''}`}</Text>
            {checkLines(check, (at) => fmtTime(at, now)).map((l) => (
              <Text key={l.key} className={`${s.checkLine} ${l.tone === 'ok' ? s.ok : l.tone === 'warn' ? s.warn : s.muted}`} data-testid="won-check-line" data-tone={l.tone}>{l.text}</Text>
            ))}
          </div>
        )}
      </div>
      <div className={s.list} ref={listRef}>
        {!data && (error ? (
          <div className={s.actions}>
            <Text className={s.error}>{`Couldn't read the list: ${error}. It is tried again every few seconds.`}</Text>
            <Button size="small" onClick={() => void reload()}>Try again</Button>
          </div>
        ) : <Spinner size="tiny" label="Loading what waits on you…" />)}
        {data && error && <Text size={200} className={s.muted}>{`Couldn't refresh the list: ${error}`}</Text>}
        {nothing && (
          <div className={s.empty} data-testid="won-empty">
            <Text weight="semibold" size={400}>Nothing waiting</Text>
            <Text>{EMPTY}</Text>
          </div>
        )}
        {openTasks.map((t) => (
          <Row key={t.id} id={t.id} title={t.title} note={taskNote(t)} badge={badgeOf(t.want, t.thread, seen[t.id] ?? 0)} open={open.has(t.id)} onToggle={() => toggle(t.id)}>
            {details(t)}
            {buttons(t.id, t.title, t.want, 'Mark it done: Claude is told')}
          </Row>
        ))}
        {plan.length > 0 && (
          <div className={s.group} data-testid="won-plan">
            <div className={s.groupHead}><Text weight="semibold">From the plan and checklists</Text><Text size={200} className={s.muted}>items whose Who line names you</Text></div>
            {plan.map((p) => (
              <Row key={p.id} id={p.id} title={p.text} note={planNote(p)} badge={badgeOf(wants[p.id], p.thread, seen[p.id] ?? 0, true)} open={open.has(p.id)} onToggle={() => toggle(p.id)}>
                <div><div className={s.label}>{p.source === 'step' ? 'Checklist' : 'Plan file'}</div><div className={s.path} data-testid="won-file">{p.file}</div></div>
                <Rich text={p.text} />
                {p.thread.length > 0 && <div className={s.thread} data-testid="won-thread">{p.thread.map((e, i) => <Entry key={i} e={e} now={now} sessions={sessions} />)}</div>}
                {buttons(p.id, p.text, wants[p.id], `Tell Claude it's done, so it ticks it in ${p.file.split('/').pop() || p.file}`)}
              </Row>
            ))}
          </div>
        )}
        {closed.length > 0 && (
          <div className={s.group} data-testid="won-closed">
            <div className={s.groupHead}><Text weight="semibold">Closed by Claude</Text><Text size={200} className={s.muted}>in the last day, after Check the list, Handle it for me or Refuse…</Text></div>
            {closed.map(({ task: t, after }) => (
              <Row key={t.id} id={t.id} title={t.title} done open={open.has(t.id)} onToggle={() => toggle(t.id)} badge=""
                note={`${after === 'handle' ? 'Done for you' : 'Closed'} ${ago(t.doneAt ?? t.updatedAt, now)}${after === 'refuse' ? ', after you refused it' : ''}${lastClaudeAnswer(t.thread) ? ` · ${lastClaudeAnswer(t.thread)}` : ''}`}
                side={<Button size="small" icon={<ArrowUndo16Regular />} disabled={busy.has(t.id)} title="Put it back in your list (Claude isn't told)" onClick={() => void act(t.id, 'reopen', t.title)}>Reopen</Button>}>
                {details(t)}
                {said[t.id] && <Text size={200} role="status" className={said[t.id].ok ? s.ok : s.error} data-testid="won-sent">{said[t.id].text}</Text>}
              </Row>
            ))}
          </div>
        )}
        {gone.length > 0 && (
          <div className={s.group} data-testid="won-gone">
            <div className={s.groupHead}><Text weight="semibold">Cleared from the plan and checklists</Text><Text size={200} className={s.muted}>in the last day: no longer open in their files</Text></div>
            {gone.map((g) => (
              <Row key={g.id} id={g.id} title={g.title} done open={open.has(g.id)} onToggle={() => toggle(g.id)} badge=""
                note={`${g.kind === 'handle' ? 'handed to Claude' : g.kind === 'refuse' ? 'after you refused it' : 'after Check the list'} · ${labelOf(g.sessionId, undefined, sessions)} · ${ago(g.at, now)}`}>
                <div><div className={s.label}>{g.source === 'step' ? 'Checklist' : 'Plan file'}</div><div className={s.path} data-testid="won-file">{g.file}</div></div>
                {g.thread.length > 0 && <div className={s.thread} data-testid="won-thread">{g.thread.map((e, i) => <Entry key={i} e={e} now={now} sessions={sessions} />)}</div>}
              </Row>
            ))}
          </div>
        )}
        {doneTasks.length > 0 && (
          <div className={s.group} data-testid="won-done">
            <Button appearance="subtle" style={{ justifySelf: 'start', alignSelf: 'flex-start' }} aria-expanded={showDone} data-testid="won-done-toggle"
              icon={showDone ? <ChevronDown16Regular /> : <ChevronRight16Regular />} onClick={() => setShowDone((x) => !x)}>{`Done (${doneTasks.length})`}</Button>
            {showDone && doneTasks.map((t) => (
              <Row key={t.id} id={t.id} title={t.title} note={taskNote(t)} badge="" done open={open.has(t.id)} onToggle={() => toggle(t.id)}
                side={<Button size="small" icon={<ArrowUndo16Regular />} disabled={busy.has(t.id)} title="Put it back in your list (Claude isn't told)" onClick={() => void act(t.id, 'reopen', t.title)}>Reopen</Button>}>
                {details(t)}
                {said[t.id] && <Text size={200} role="status" className={said[t.id].ok ? s.ok : s.error} data-testid="won-sent">{said[t.id].text}</Text>}
              </Row>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
