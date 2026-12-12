import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  Button, Input, Tooltip, Popover, PopoverTrigger, PopoverSurface, Textarea, Menu, MenuTrigger, MenuPopover, MenuList, MenuItem,
  Spinner, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  PenSparkle20Regular, Organization20Regular, Rocket20Regular, NoteAdd20Regular, Send20Regular, MoreHorizontal20Regular,
  Dismiss12Regular, Checkmark12Regular, ArrowSync20Regular, Copy20Regular,
} from '@fluentui/react-icons';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement, NonDeletedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { insertIntoMessageBox } from '../../win/parts/messageBox';
import { recordCopy } from '../../lib/clipboard';
import {
  buildDrawPrompt, buildDrawWhatExistsPrompt, buildBuildThisPrompt, buildNotesPrompt, collectOpenNotes, countOpenNotes, exportDimensions,
  exportSetFor, inboxFormatHelp, isNote, noteSkeleton, notePosition, pullInbox, selectedIdsOf, summarizeSelection, unionBox, boxOf,
  withIndices, type InboxEventDetail,
} from './inbox';

export { buildDrawPrompt, buildDrawWhatExistsPrompt, buildBuildThisPrompt, buildNotesPrompt } from './inbox';

/**
 * "Claude draws with you": a toolbar group for the Design board.
 * - Ask Claude to draw: the request (plus the current selection) goes to the session with the drawing-inbox format;
 *   Claude writes docs/design/<name>.add.json and the board adds it (see inbox.ts).
 * - Draw what exists: Claude studies the code and draws pages/routes, data model and services as frames.
 * - Build this: a PNG of the selection (or the board) is uploaded to the project and lands in the message box with a
 *   "build this" prompt, for the owner to add to and send.
 * - Note / Send notes: yellow sticky notes for Claude; "Send notes" sends the open ones with their surroundings, and
 *   Claude marks each one done (green, ✅) through the inbox.
 * After a request it shows a waiting chip and checks the inbox itself, so drawings arrive even without a file watcher.
 */
export interface ClaudeToolsProps {
  /** The live editor (null while it loads). Read on every action, so it always targets the board on screen. */
  getApi: () => ExcalidrawImperativeAPI | null;
  /** Absolute project folder and board name (docs/design/<name>.excalidraw). */
  project: string;
  name: string;
  theme: 'dark' | 'light';
  /** tmux name of the Claude session to talk to; the tools that send are disabled without it. */
  tmux?: string;
  /** Session id: "Build this" puts its prompt in that session's Conversation message box (else Claude's input line). */
  sessionId?: string;
  notify(msg: string, kind?: 'info' | 'error' | 'success'): void;
  /** Save pending board edits first (BoardEditor's EditorHandle.flush); false = a "changed on disk" conflict blocks it. */
  flush?: () => Promise<boolean>;
}

type Busy = 'draw' | 'exists' | 'build' | 'note' | 'notes' | 'check';
export interface Waiting { kind: 'draw' | 'exists' | 'notes'; label: string; since: number; until: number; parts: number; noteIds?: string[] }

const NO_SESSION = 'Start or open a Claude session in this project to use this.';
const WAIT_DRAW_MS = 30 * 60_000;
const WAIT_NOTES_MS = 90 * 60_000;

const useStyles = makeStyles({
  root: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', minWidth: 0 },
  ask: { width: '300px', minWidth: '180px', maxWidth: '100%' },
  chip: {
    display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '1px 2px 1px 8px', borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorPaletteBerryBackground1, color: tokens.colorNeutralForeground1, fontSize: tokens.fontSizeBase200, whiteSpace: 'nowrap',
  },
  ok: {
    display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px', borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorPaletteGreenBackground1, color: tokens.colorNeutralForeground1, fontSize: tokens.fontSizeBase200, whiteSpace: 'nowrap',
  },
  noteBox: { display: 'grid', gap: '8px', width: '340px' },
  noteActions: { display: 'flex', justifyContent: 'flex-end', gap: '6px' },
  hint: { color: tokens.colorNeutralForeground3 },
});

const clipText = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Open-note and selection counts, kept current through the editor's onChange (throttled), following editor swaps. */
function useBoardStats(getApi: MutableRefObject<() => ExcalidrawImperativeAPI | null>) {
  const [stats, setStats] = useState({ openNotes: 0, selected: 0 });
  useEffect(() => {
    let current: ExcalidrawImperativeAPI | null = null;
    let unsub: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const compute = () => {
      timer = null;
      if (!current) return;
      const next = { openNotes: countOpenNotes(current.getSceneElementsIncludingDeleted()), selected: selectedIdsOf(current.getAppState()).size };
      setStats((s) => (s.openNotes === next.openNotes && s.selected === next.selected ? s : next));
    };
    const schedule = () => { timer ??= setTimeout(compute, 250); };
    const attach = () => {
      const a = getApi.current();
      if (a === current) return;
      unsub?.(); unsub = null; current = a;
      if (a) { unsub = a.onChange(schedule); schedule(); } else setStats({ openNotes: 0, selected: 0 });
    };
    attach();
    const poll = setInterval(attach, 1000);
    return () => { clearInterval(poll); unsub?.(); if (timer) clearTimeout(timer); };
  }, [getApi]);
  return stats;
}

/**
 * What the waiting chip does when Claude's drawing or note update arrives: a drawing request ends with the drawing,
 * "draw what exists" after three parts, notes when every note that was sent is done. Returns the next state.
 */
export function afterArrival(w: Waiting, arrivedKind: 'mermaid' | 'elements' | 'notes', scene: readonly ExcalidrawElement[]): { waiting: Waiting | null; done?: string } {
  if (w.kind === 'notes') {
    const ids = w.noteIds ?? [];
    const open = ids.filter((id) => scene.some((x) => x.id === id && isNote(x) && (x as ExcalidrawElement & { customData?: { status?: string } }).customData?.status !== 'done'));
    if (!open.length) return { waiting: null, done: 'All notes done' };
    return { waiting: { ...w, label: `Claude finished ${ids.length - open.length} of ${plural(ids.length, 'note')}` } };
  }
  if (arrivedKind === 'notes') return { waiting: w };
  if (w.kind === 'draw') return { waiting: null, done: 'Drawing added' };
  const parts = w.parts + 1;
  if (parts >= 3) return { waiting: null, done: 'All parts drawn' };
  return { waiting: { ...w, parts, label: `Claude is drawing: ${plural(parts, 'part')} so far`, until: Date.now() + 15 * 60_000 } };
}

export default function ClaudeTools({ getApi, project, name, tmux, sessionId, notify, flush }: ClaudeToolsProps) {
  const s = useStyles();
  const getApiRef = useRef(getApi);
  getApiRef.current = getApi;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const session = useApp((a) => (tmux ? a.sessions.find((x) => x.tmux === tmux) : undefined));
  const stats = useBoardStats(getApiRef);
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState<Busy | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [arrived, setArrived] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [now, setNow] = useState(() => Date.now());

  // A different board: forget what we were waiting for there.
  useEffect(() => { setWaiting(null); setArrived(''); }, [project, name]);
  useEffect(() => { if (!arrived) return; const t = setTimeout(() => setArrived(''), 5000); return () => clearTimeout(t); }, [arrived]);

  const say = (msg: string, kind?: 'info' | 'error' | 'success') => notifyRef.current(msg, kind);
  const blocked = (): string | null => {
    if (!tmux) return NO_SESSION;
    if (session?.status === 'needs_input') return 'Claude is waiting for your answer in the session. Answer it first, then try again.';
    return null;
  };
  const queued = () => (session?.status === 'working' ? ' Claude is busy; it reads this when the current step ends.' : '');
  // Prompts CodeWorks writes from the board (word: false): never his own word on a console job or an order (server services/ownerWord.ts).
  const toClaude = (text: string, submit: boolean) => api(`/api/sessions/${encodeURIComponent(tmux!)}/input`, { body: { text, submit, word: false } });
  const run = async (kind: Busy, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    try { await fn(); } catch (e) { say((e as Error)?.message || String(e), 'error'); } finally { setBusy(null); }
  };
  const startWaiting = (w: Omit<Waiting, 'since' | 'until' | 'parts'>, ms: number) => { setArrived(''); setWaiting({ ...w, since: Date.now(), until: Date.now() + ms, parts: 0 }); };

  // While waiting, look in the inbox ourselves (every 4 s for two minutes, then every 15 s) and tick the clock.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stop) return;
      if (Date.now() > waiting.until) { setWaiting(null); return; }
      await pullInbox({ getApi: () => getApiRef.current(), project, name, notify: (m, k) => notifyRef.current(m, k) }).catch(() => undefined);
      if (!stop) timer = setTimeout(() => void tick(), Date.now() - waiting.since < 120_000 ? 4000 : 15_000);
    };
    timer = setTimeout(() => void tick(), 4000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => { stop = true; clearTimeout(timer); clearInterval(clock); };
  }, [waiting, project, name]);

  // A drawing or note update for this board arrived (from our checks or the board's own): update the waiting chip.
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<InboxEventDetail>).detail;
      const w = waitingRef.current;
      if (!w || !d || d.project !== project || d.name !== name || !d.summary) return;
      const next = afterArrival(w, d.summary.kind, getApiRef.current()?.getSceneElementsIncludingDeleted() ?? []);
      if (next.done) setArrived(next.done);
      setWaiting(next.waiting);
    };
    window.addEventListener('cw-board-inbox', h);
    return () => window.removeEventListener('cw-board-inbox', h);
  }, [project, name]);

  const draw = () => run('draw', async () => {
    const text = request.trim();
    if (!text) return;
    const why = blocked();
    if (why) throw new Error(why);
    const a = getApiRef.current();
    const sel = a ? summarizeSelection(a.getSceneElementsIncludingDeleted(), selectedIdsOf(a.getAppState())) : '';
    await toClaude(buildDrawPrompt({ request: text, project, name, selectionSummary: sel }), true);
    setRequest('');
    startWaiting({ kind: 'draw', label: 'Claude is drawing' }, WAIT_DRAW_MS);
    say(`Asked Claude to draw: ${clipText(text)}.${queued()}`, 'success');
  });

  const drawExisting = () => run('exists', async () => {
    const why = blocked();
    if (why) throw new Error(why);
    await toClaude(buildDrawWhatExistsPrompt({ project, name }), true);
    startWaiting({ kind: 'exists', label: 'Claude is studying the project' }, WAIT_DRAW_MS);
    say(`Asked Claude to draw what exists in this project, one frame per part.${queued()}`, 'success');
  });

  const buildThis = () => run('build', async () => {
    const why = blocked();
    if (why) throw new Error(why);
    const a = getApiRef.current();
    if (!a) throw new Error('The board is still loading.');
    if (flush && (await flush()) === false) throw new Error('Resolve the "Changed on disk" conflict first, so Claude sees the same board as you.');
    const selected = selectedIdsOf(a.getAppState());
    const all = a.getSceneElementsIncludingDeleted();
    const els = exportSetFor(all, selected);
    if (!els.length) throw new Error('The board is empty: draw something first.');
    const X = await import('@excalidraw/excalidraw');
    const blob = await X.exportToBlob({
      elements: els as NonDeletedExcalidrawElement[], files: a.getFiles(), mimeType: 'image/png', exportPadding: 32,
      // Light, whatever the theme: the colours as drawn, and the easiest for Claude to read.
      appState: { exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: '#ffffff' },
      getDimensions: (w: number, h: number) => exportDimensions(w, h),
    });
    const fd = new FormData();
    fd.append('file', blob, `design-${name}-${stamp()}.png`);
    const r = await api<{ files: Array<{ path: string }> }>(`/api/sessions/${encodeURIComponent(tmux!)}/drop`, { body: fd });
    const imagePath = r.files[0]?.path;
    if (!imagePath) throw new Error('The upload did not return a file.');
    const scope = selected.size ? 'selection' : 'board';
    const text = buildBuildThisPrompt({ project, name, imagePath, scope, selectionSummary: selected.size ? summarizeSelection(all, selected, 12) : undefined });
    const what = scope === 'selection' ? 'the selection' : 'the whole board';
    if (sessionId && (await insertIntoMessageBox(sessionId, text))) {
      say(`A picture of ${what} and a "build this" prompt are in your message box. Add anything, then press Send.`, 'success');
    } else {
      await toClaude(text, false);
      say(`A picture of ${what} and a "build this" prompt are in Claude's input line (Terminal). Add anything, then press Enter.`, 'success');
    }
  });

  const addNote = () => run('note', async () => {
    const a = getApiRef.current();
    if (!a) throw new Error('The board is still loading.');
    const X = await import('@excalidraw/excalidraw');
    const st = a.getAppState();
    const scene = a.getSceneElementsIncludingDeleted();
    const sel = selectedIdsOf(st);
    const selBox = sel.size ? unionBox(scene.filter((e) => sel.has(e.id) && !e.isDeleted).map(boxOf)) : null;
    const text = noteText.trim();
    const els = X.convertToExcalidrawElements([noteSkeleton(text, notePosition(st, selBox))], { regenerateIds: false });
    a.updateScene({
      elements: [...scene, ...withIndices(scene, els)],
      appState: { selectedElementIds: { [els[0].id]: true as const }, selectedGroupIds: {} },
      captureUpdate: X.CaptureUpdateAction.IMMEDIATELY,
    });
    setNoteText('');
    setNoteOpen(false);
    say(text ? 'Note added. "Send notes" sends every open note to Claude.' : 'Empty note added: double-click it to write what Claude should do.', 'success');
  });

  const sendNotes = () => run('notes', async () => {
    const why = blocked();
    if (why) throw new Error(why);
    const a = getApiRef.current();
    if (!a) throw new Error('The board is still loading.');
    const notes = collectOpenNotes(a.getSceneElementsIncludingDeleted());
    if (!notes.length) throw new Error('No open notes with text on this board. Add one with "Note".');
    if (flush) await flush().catch(() => true); // Claude may read the board file for context; the notes travel in the prompt
    await toClaude(buildNotesPrompt({ project, name, notes }), true);
    startWaiting({ kind: 'notes', label: `Claude is working on ${plural(notes.length, 'note')}`, noteIds: notes.map((n) => n.id) }, WAIT_NOTES_MS);
    say(`Sent ${plural(notes.length, 'note')} to Claude. Each one turns green with ✅ when Claude marks it done.${queued()}`, 'success');
  });

  const checkNow = () => run('check', async () => {
    const r = await pullInbox({ getApi: () => getApiRef.current(), project, name, notify: (m, k) => notifyRef.current(m, k) });
    if (r.status === 'empty') say('Nothing from Claude is waiting for this board.', 'info');
    if (r.status === 'skipped') say('The board is still loading; try again in a moment.', 'info');
  });

  const copyHelp = async () => {
    const help = inboxFormatHelp(project, name);
    recordCopy(help, 'board');
    try { await navigator.clipboard.writeText(help); say('Copied: paste it into any Claude session to let it draw on this board.', 'success'); }
    catch { say("The browser didn't allow copying to the clipboard.", 'error'); }
  };

  const noSession = !tmux;
  const sel = stats.selected;
  const elapsed = waiting ? Math.max(0, Math.floor((now - waiting.since) / 1000)) : 0;
  const tip = (enabled: string) => (noSession ? NO_SESSION : enabled);

  return (
    <div className={s.root} role="group" aria-label="Claude tools" data-testid="claude-tools">
      <Input
        size="small" className={s.ask} value={request} disabled={noSession} aria-label="Ask Claude to draw"
        placeholder={noSession ? 'Open a Claude session to ask for drawings' : sel ? `Ask Claude to draw (about the ${plural(sel, 'selected element')})…` : 'Ask Claude to draw…'}
        onChange={(_, d) => setRequest(d.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void draw(); } }}
      />
      <Tooltip relationship="description" content={tip(sel ? 'Claude draws it on this board, next to and connected to your selection. Enter sends.' : 'Claude draws it on this board. Enter sends.')}>
        <Button size="small" appearance="primary" onClick={() => void draw()} disabledFocusable={noSession || !request.trim() || !!busy}
          icon={busy === 'draw' ? <Spinner size="extra-tiny" /> : <PenSparkle20Regular />}>Draw</Button>
      </Tooltip>
      <Tooltip relationship="description" content={tip('Claude studies the code and draws its pages and routes, data model and services, one frame each.')}>
        <Button size="small" onClick={() => void drawExisting()} disabledFocusable={noSession || !!busy}
          icon={busy === 'exists' ? <Spinner size="extra-tiny" /> : <Organization20Regular style={{ color: tokens.colorPaletteBlueForeground2 }} />}>Draw what exists</Button>
      </Tooltip>
      <Tooltip relationship="description" content={tip(`A picture of ${sel ? 'the selection' : 'the whole board'} plus a "build this" prompt, put in your message box to review and send.`)}>
        <Button size="small" onClick={() => void buildThis()} disabledFocusable={noSession || !!busy}
          icon={busy === 'build' ? <Spinner size="extra-tiny" /> : <Rocket20Regular style={{ color: tokens.colorPaletteDarkOrangeForeground1 }} />}>Build this</Button>
      </Tooltip>
      <Popover open={noteOpen} onOpenChange={(_, d) => setNoteOpen(d.open)} trapFocus positioning="below-start">
        <PopoverTrigger disableButtonEnhancement>
          <Tooltip relationship="description" content={`A sticky note for Claude, placed ${sel ? 'next to the selection' : 'in the middle of the view'}.`}>
            <Button size="small" disabledFocusable={!!busy} icon={<NoteAdd20Regular style={{ color: tokens.colorPaletteMarigoldForeground1 }} />}>Note</Button>
          </Tooltip>
        </PopoverTrigger>
        <PopoverSurface aria-label="New note for Claude">
          <div className={s.noteBox}>
            <Textarea
              autoFocus resize="vertical" rows={4} value={noteText} aria-label="Note text" placeholder="What should Claude do here? (Ctrl+Enter adds it)"
              onChange={(_, d) => setNoteText(d.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void addNote(); } }}
            />
            <Text size={200} className={s.hint}>{sel ? 'It goes next to the selection.' : 'It goes in the middle of the view.'} Empty is fine: double-click the note to write on the board.</Text>
            <div className={s.noteActions}>
              <Button size="small" onClick={() => setNoteOpen(false)}>Cancel</Button>
              <Button size="small" appearance="primary" onClick={() => void addNote()} disabled={!!busy}>Add note</Button>
            </div>
          </div>
        </PopoverSurface>
      </Popover>
      <Tooltip relationship="description" content={tip(stats.openNotes ? `Send the ${plural(stats.openNotes, 'open note')} with what is near them; Claude marks each one done (green ✅) when it is handled.` : 'No open notes: add one with "Note".')}>
        <Button size="small" onClick={() => void sendNotes()} disabledFocusable={noSession || !stats.openNotes || !!busy}
          icon={busy === 'notes' ? <Spinner size="extra-tiny" /> : <Send20Regular style={{ color: tokens.colorPaletteGreenForeground1 }} />}>Send notes ({stats.openNotes})</Button>
      </Tooltip>
      {waiting && (
        <span className={s.chip} role="status" data-testid="claude-waiting">
          <Spinner size="extra-tiny" />
          {waiting.label}… {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
          <Button size="small" appearance="transparent" icon={<Dismiss12Regular />} aria-label="Stop waiting" title="Stop waiting (anything Claude sends later is still added)" onClick={() => setWaiting(null)} />
        </span>
      )}
      {arrived && <span className={s.ok} role="status"><Checkmark12Regular />{arrived}</span>}
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Tooltip relationship="label" content="More Claude tools">
            <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} />
          </Tooltip>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem icon={<ArrowSync20Regular />} onClick={() => void checkNow()}>Check for Claude's drawing now</MenuItem>
            <MenuItem icon={<Copy20Regular />} onClick={() => void copyHelp()}>Copy the drawing instructions for Claude</MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>
  );
}
