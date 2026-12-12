import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Button, type ButtonProps, type MenuButtonProps, Textarea, Tooltip, Menu, MenuTrigger, MenuPopover, MenuList, MenuItem, MenuDivider, Popover, PopoverTrigger, PopoverSurface,
  Input, SplitButton, Text, Tag, makeStyles, tokens, Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
} from '@fluentui/react-components';
import {
  Send24Filled, Stop20Regular, ChevronDown12Regular, SlashForward20Regular, TextBulletListSquare20Regular, History20Regular,
  ShieldKeyhole20Regular, Search16Regular, Add16Regular, Gauge20Regular, Bot20Regular, ClipboardTextLtr20Regular, ArrowUpload20Regular, DocumentArrowRight20Regular, Bug20Regular, Broom20Regular,
} from '@fluentui/react-icons';
import { modeSwitchBlock } from './modeRules';
import MicButton from './MicButton';
import RewriteButton from './RewriteButton';
import { DEFAULT_HANDOFF_MODE, handoffFile, handoffPrompt, forgetHandoff, noteHandoff, type HandoffMode } from './handoff';
import { ERROR_CLEANUP_HINT, errorCleanupBlocked, errorCleanupPrompt } from './errorCleanup';
import { TEMP_CLEANUP_HINT, tempCleanupBlocked, tempCleanupPrompt } from './tempSpace';
import { TempMeter } from './TempSpace';
import type { TempDetail } from '../../lib/types';
import { openClipboard, targetText } from '../../lib/clipboard';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openSheet } from './actions';
import { accountName, useAccounts } from './AccountTag';
import { usePresenting } from '../../features/projector/store';
import type { SessionView } from '../../lib/types';
import { spliceWords } from '../../lib/speech';
import { launchFolderOf, projectOfCwd } from './folderBrowser';
import { BOX_FILES_LATER } from './boxes';
import { noteTyping } from './upNext';
import { clearInserted, markInserted, typeable, wasInserted } from './messageBox';
import { clearRewriteOriginal, readRewriteOriginal, rewriteOriginalKey, saveRewriteOriginal, type RewriteOriginal } from './rewrite';
import { listenForInserts } from './boxOpen';
import { cardsSeen } from './consoleJobs';
import PictureStrip from './markup/PictureStrip';
import { replacePath } from './markup/logic';

/** Claude's permission modes, as the owner thinks of them. */
const MODES = [
  { id: 'manual', label: 'Ask me first', hint: 'Claude asks before edits and commands', color: '#2563eb' },
  { id: 'acceptEdits', label: 'Accept edits', hint: 'File edits go through; commands still ask', color: '#16a34a' },
  { id: 'plan', label: 'Plan only', hint: 'Research and plan; no changes', color: '#7c3aed' },
  { id: 'auto', label: 'Auto', hint: 'Routine actions approved automatically', color: '#d97706' },
  { id: 'bypassPermissions', label: 'Bypass', hint: 'No questions at all (only if the session allows it)', color: '#dc2626' },
];
const modeOf = (m?: string) => MODES.find((x) => x.id === (m === 'default' ? 'manual' : m)) ?? MODES[0];

/** Claude's effort levels (`/effort`; `claude --help` lists low, medium, high, xhigh, max). */
const EFFORTS = [
  { id: 'low', label: 'Low', hint: 'Fastest; light thinking', color: '#64748b' },
  { id: 'medium', label: 'Medium', hint: 'Balanced', color: '#0d9488' },
  { id: 'high', label: 'High', hint: 'Thinks harder', color: '#2563eb' },
  { id: 'xhigh', label: 'Extra high', hint: 'Deeper reasoning than high', color: '#7c3aed' },
  { id: 'max', label: 'Max', hint: 'Most thinking; slow and token-hungry. For the hardest tasks', color: '#dc2626' },
];
/** The session's effort as last known: what CodeWorks set, what Claude's hook events report, or what the terminal shows. */
interface EffortSeen { level: string; at: number; from: 'set' | 'claude' | 'terminal' | 'start' }
const EFFORT_FROM = { set: 'Set from here', claude: "Reported by Claude's last tool call", terminal: 'Read from the terminal', start: 'Set when this session started' };
const readJson = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') as T | null; } catch { return null; } };
const writeJson = (k: string, v: unknown) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };

interface Cmd { name: string; description: string; source: string }
interface AgentInfo { name: string; description: string }
const HISTORY_KEY = 'cw-prompt-history';
const readHistory = (): string[] => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]'); } catch { return []; } };

const useStyles = makeStyles({
  // A column that may get shorter than its content (minHeight 0): when the window is short (a tablet's on-screen keyboard
  // takes the bottom of the page), the picture strip gives up its height first, so the message box stays on screen. The
  // toolbar and the box itself never shrink (their automatic minimum height is their content).
  wrap: { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, padding: '6px 12px 10px', display: 'flex', flexDirection: 'column', gap: '6px', minHeight: 0, position: 'relative' },
  tools: { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' },
  // minmax(0, 1fr): in a narrow short window the box gives up width before the send row (Rewrite, Dictate, Send) runs out of the window.
  row: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px', alignItems: 'end' },
  // A short window (a tablet's keyboard up): one line of message box with Send beside it; the tools fold behind one button.
  shortBar: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: 0 },
  shortNote: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  sendRow: { display: 'flex', flexDirection: 'column', gap: '6px' },
  sendRowShort: { flexDirection: 'row', alignItems: 'center' },
  palette: {
    position: 'absolute', left: '12px', right: '12px', bottom: '100%', maxHeight: '320px', overflowY: 'auto', background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: '8px', boxShadow: tokens.shadow16, zIndex: 20, padding: '4px',
  },
  item: { display: 'flex', gap: '10px', alignItems: 'baseline', padding: '5px 8px', borderRadius: '5px', cursor: 'pointer', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  itemOn: { background: tokens.colorSubtleBackgroundSelected },
  cmd: { fontFamily: tokens.fontFamilyMonospace, fontWeight: 600, whiteSpace: 'nowrap' },
  desc: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  list: { display: 'grid', gap: '2px', maxHeight: '360px', overflowY: 'auto', minWidth: '420px', maxWidth: '640px' },
  agentChip: { marginLeft: 'auto' },
});

/** `onSent`: told what went to Claude each time Send gets a message through (the Conversation window's waiting bubbles). */
export default function Composer({ session, onSent, short = false }: {
  session: SessionView; onSent?: (text: string) => void;
  /** The window is short: the tools fold away and the message box takes one line, so the list above keeps the room. */ short?: boolean;
}) {
  const s = useStyles();
  const settings = useApp((a) => a.settings);
  const saveSettings = useApp((a) => a.saveSettings);
  const tmux = session.tmux!;
  // Unsent text is kept per session, so switching tabs or refreshing never loses it.
  const draftKey = `cw-draft:${session.id}`;
  const [text, setTextRaw] = useState<string>(() => { try { return localStorage.getItem(draftKey) ?? ''; } catch { return ''; } });
  const setText = (v: string | ((t: string) => string)) => setTextRaw((prev) => {
    const next = typeof v === 'function' ? v(prev) : v;
    try { if (next) localStorage.setItem(draftKey, next); else localStorage.removeItem(draftKey); } catch { /* storage blocked */ }
    if (!next) clearInserted(session.id); // an empty box holds nothing CodeWorks put there (messageBox.ts markInserted)
    return next;
  });
  const [busy, setBusy] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [restartAsk, setRestartAsk] = useState(false);
  // Move to the other Claude account (Main ↔ claude2): only for sessions on this server, once claude2 exists.
  const accounts = useAccounts();
  const presenting = usePresenting(); // Projector layout: no Account button, no Clipboard button
  const [moveAsk, setMoveAsk] = useState(false);
  const here = accountName(session.account, accounts);
  const other = accounts.find((a) => a.id === (session.account === '2' ? '1' : '2'));
  const [note, setNote] = useState('');
  // What Send did with a question picker that covered Claude's input line (server/src/services/pickerReply.ts): answered
  // it with his words, or closed it and sent the message. Said plainly under the box until the next send.
  const [pickerNote, setPickerNote] = useState('');
  // It is about the question that was open then: gone with another session, or once Claude asks something new.
  useEffect(() => { setPickerNote(''); }, [session.id]);
  useEffect(() => { if (session.status === 'needs_input') setPickerNote(''); }, [session.status]);
  const [commands, setCommands] = useState<Cmd[] | null>(null);
  const [cmdError, setCmdError] = useState('');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdFilter, setCmdFilter] = useState('');
  const [pick, setPick] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);

  // Effort: newest of what this window set, what Claude's hook events report (payload.effort.level), and the terminal.
  const effortKey = `cw-effort:${session.id}`;
  const [effortSet, setEffortSet] = useState<EffortSeen | null>(() => readJson<EffortSeen>(effortKey));
  const [effortScreen, setEffortScreen] = useState<EffortSeen | null>(null);
  const [effortBusy, setEffortBusy] = useState(false);
  const effortEvent = useApp((a) => {
    for (let i = a.events.length - 1; i >= 0; i--) {
      const e = a.events[i];
      const lv = e.session_id === session.id ? (e.payload as { effort?: { level?: unknown } } | null)?.effort?.level : undefined;
      if (typeof lv === 'string') return `${e.ts}|${lv}`; // a string, so the selector stays stable between renders
    }
    return null;
  });
  useEffect(() => {
    let live = true;
    api<{ level: string | null }>(`/api/sessions/${encodeURIComponent(tmux)}/effort`)
      .then((r) => { if (live && r.level) setEffortScreen({ level: r.level, at: Date.now(), from: 'terminal' }); }).catch(() => undefined);
    return () => { live = false; };
  }, [tmux]);
  const effort = useMemo(() => {
    const ev: EffortSeen | null = effortEvent ? { level: effortEvent.split('|')[1], at: Number(effortEvent.split('|')[0]), from: 'claude' } : null;
    const seen = [effortSet, ev, effortScreen].filter((x): x is EffortSeen => !!x).sort((a, b) => b.at - a.at)[0];
    // Nothing seen yet: the level CodeWorks started it with, if it did.
    return seen ?? (session.effortAtStart ? { level: session.effortAtStart, at: 0, from: 'start' } : null);
  }, [effortSet, effortEvent, effortScreen, session.effortAtStart]);
  const effortInfo = EFFORTS.find((x) => x.id === effort?.level);

  // The '/' commands and the agents come from the session's project too; a folder session (its folder isn't in a
  // project) gets yours and the plugins' only. The lists are read again when that changes (the project list arriving).
  const projects = useApp((a) => a.projects);
  const inProject = !!projectOfCwd(projects, session.cwd);
  // Error cleanup: why it can't be used here (a box session, or a folder that isn't in a project), or null. Its project is
  // the one the session was started in, as the server's error_inbox_list takes it (never where Claude has cd'd to since).
  const cleanupBlocked = errorCleanupBlocked(session, !!projectOfCwd(projects, launchFolderOf(session)));
  // Temp cleanup (parts/tempSpace.ts): the session's own share of /tmp, read fresh from the server's last measurement.
  const tempBlocked = tempCleanupBlocked(session, !!projectOfCwd(projects, launchFolderOf(session)));
  const [tempBusy, setTempBusy] = useState(false); // reading the measurement: a second press can't send it twice
  const tempCleanup = async () => {
    if (tempBusy) return;
    setTempBusy(true);
    try {
      let d: TempDetail;
      try { d = await api<TempDetail>(`/api/temp-space/session/${encodeURIComponent(session.id)}`); }
      catch (e) { setNote(`Temp cleanup: couldn't read the temp space measurement (${(e as Error).message || 'failed'}). Nothing was sent.`); return; }
      await send(tempCleanupPrompt(d));
    } finally { setTempBusy(false); }
  };
  // The session goes along too: for a session on another box the server answers with empty lists (this server's ~/.claude
  // and its folder of the same path are not that box's), never this server's commands and agents.
  const listQuery = `?${inProject ? `project=${encodeURIComponent(session.cwd)}&` : ''}session=${encodeURIComponent(session.id)}`;

  // Agent: the next messages go to this subagent ("@agent-<name> …", which Claude Code hands to that agent). Per session.
  const agentKey = `cw-agent:${session.id}`;
  const [agent, setAgentRaw] = useState<string>(() => readJson<string>(agentKey) ?? '');
  const setAgent = (a: string) => { setAgentRaw(a); writeJson(agentKey, a || null); };
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [agentError, setAgentError] = useState('');
  const loadAgents = async () => {
    if (agents?.length) return;
    setAgentError('');
    try { setAgents((await api<{ agents: AgentInfo[] }>(`/api/subagents${listQuery}`)).agents); }
    catch (e) { setAgents(null); setAgentError((e as Error).message || 'failed'); }
  };

  // Text CodeWorks put in the box (a Pick, Fix with Claude, a question card's answers, dropped files, the phone) since it was
  // last empty: a message holding it is sent with word: false, so it never counts as the owner's own go-ahead on a console job.
  // Kept beside the draft (messageBox.ts markInserted), so a reload, a tab switch or another window keeps knowing; the ref
  // covers a browser that blocks storage.
  const inserted = useRef(false);
  useEffect(() => { if (!text) inserted.current = false; }, [text]);
  const markIn = () => { inserted.current = true; markInserted(session.id); };
  // Rewrite (RewriteButton.tsx): his own words from before his first Rewrite press, which Revert puts back. Kept beside the
  // draft (rewrite.ts), so it survives a reload or a restart; gone once the box is empty (sent or cleared) or reverted.
  const [original, setOriginal] = useState<RewriteOriginal | null>(() => readRewriteOriginal(session.id));
  useEffect(() => { setOriginal(readRewriteOriginal(session.id)); }, [session.id]);
  useEffect(() => { if (!text && original) { clearRewriteOriginal(session.id); setOriginal(null); } }, [text, original, session.id]);
  const textNow = useRef(text);
  textNow.current = text;
  const onRewritten = (from: string, rewrite: string) => {
    // The first rewrite keeps his words (and whether CodeWorks had put any of them there); later ones keep that first original.
    if (!(readRewriteOriginal(session.id) ?? original)) { // the state too: a browser that blocks storage keeps it there only
      const o = { text: from, inserted: inserted.current || wasInserted(session.id) };
      saveRewriteOriginal(session.id, o); setOriginal(o);
    }
    lastSel.current = null; // dictation after a rewrite goes at the end, not where the cursor was in the old text
    markIn(); // Claude's words, not his: never his own go-ahead on a console job (as Fix with Claude and Pick)
    setText(rewrite);
  };
  const revert = () => {
    const o = readRewriteOriginal(session.id) ?? original;
    if (!o) return;
    clearRewriteOriginal(session.id); setOriginal(null); setNote('');
    lastSel.current = null;
    setText(o.text);
    // The mark goes back to what it was before the first Rewrite: his own words count as his again.
    if (o.inserted) markIn(); else { inserted.current = false; clearInserted(session.id); }
  };
  // Paths of files dropped on the worksheet land in this message box. A layout effect, so the box says it is open
  // (boxOpen.ts) before the browser paints; text that went to the saved draft while it was mounting is read again.
  useLayoutEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent<{ sessionId: string; text: string }>).detail; if (d.sessionId === session.id) { markIn(); setText((t) => (t && !t.endsWith(' ') ? t + ' ' : t) + d.text); } };
    window.addEventListener('cw-insert', h);
    const stop = listenForInserts(session.id);
    try { const saved = localStorage.getItem(draftKey) ?? ''; setTextRaw((t) => (saved && saved !== t ? saved : t)); } catch { /* storage blocked */ }
    return () => { stop(); window.removeEventListener('cw-insert', h); };
  }, [session.id, draftKey]);
  // A picture marked up (here, in the Phone window or the Browser window): its marked copy takes its place in the box.
  useEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent<{ sessionId: string; from: string; to: string }>).detail; if (d.sessionId === session.id) setText((t) => replacePath(t, d.from, d.to)); };
    window.addEventListener('cw-picture-replaced', h);
    return () => window.removeEventListener('cw-picture-replaced', h);
  }, [session.id]);
  // The same draft in another CodeWorks window (a Conversation window on another screen): shown here too, unless
  // the owner is typing here. A window keeps its focused element when he goes to another window, so this box counts as
  // typed in only while this window has the focus too.
  useEffect(() => {
    const h = (e: StorageEvent) => {
      if (e.key === draftKey && !(document.hasFocus() && document.activeElement === area.current)) setTextRaw(e.newValue ?? '');
      if (e.key === rewriteOriginalKey(session.id)) setOriginal(readRewriteOriginal(session.id)); // Revert, there too
    };
    window.addEventListener('storage', h);
    return () => window.removeEventListener('storage', h);
  }, [draftKey, session.id]);
  // Phone screenshots / Android Share ("Just add it"): the server offers them to this box; the first window to claim
  // one puts it here (so Send works), otherwise it goes to the terminal's input line as before.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; sessionId: string; text: string }>).detail;
      if (d.sessionId !== session.id) return;
      void api<{ ok: boolean }>(`/api/deliver/${encodeURIComponent(d.id)}/claim`, { method: 'POST' })
        .then((r) => { if (r.ok) { markIn(); setText((t) => (t && !/\s$/.test(t) ? t + ' ' : t) + d.text); } }).catch(() => undefined);
    };
    window.addEventListener('cw-deliver', h);
    return () => window.removeEventListener('cw-deliver', h);
  }, [session.id]);

  // Files are saved with the session (the project's uploads, or a folder session's own) and their paths go in at the
  // cursor: a screenshot or file pasted into the message box (Ctrl+V), or files picked with Upload.
  const saveFiles = async (files: File[], how: 'pasted' | 'picked') => {
    // A session on another box: saving the file there comes later, and a this server path would mean nothing to it.
    if (session.host) { setNote(BOX_FILES_LATER); return; }
    const fd = new FormData();
    for (const f of files) fd.append('file', f, f.name || `pasted-${Date.now()}.png`);
    setNote(how === 'pasted' ? 'Saving the pasted file…' : `Uploading ${files.length === 1 ? files[0].name : `${files.length} files`}…`);
    try {
      const r = await api<{ files: Array<{ path: string }> }>(`/api/sessions/${encodeURIComponent(tmux)}/drop`, { body: fd });
      rememberSel();
      insertDictation(r.files.map((f) => (/\s/.test(f.path) ? `"${f.path}"` : f.path)).join(' '));
      setNote('');
    } catch (err) { setNote(`Couldn't ${how === 'pasted' ? 'save the pasted file' : 'upload'}: ${(err as Error).message}`); }
  };
  const onPasteFiles = async (e: React.ClipboardEvent) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return; // plain text pastes as usual
    e.preventDefault();
    await saveFiles(files, 'pasted');
  };
  const picker = useRef<HTMLInputElement>(null);

  const loadCommands = async () => {
    if (commands?.length) return;
    setCmdError('');
    try { setCommands((await api<{ commands: Cmd[] }>(`/api/commands${listQuery}`)).commands); }
    catch (e) { setCommands(null); setCmdError((e as Error).message || 'failed'); } // retried on the next open or "/"
  };
  // Lists read before the project list arrived (or for another folder or session) are read again on the next open.
  useEffect(() => { setCommands(null); setAgents(null); }, [listQuery]);
  // Typing "/" at the start of the message opens the matching commands right above the box.
  const slash = /^\/[\w:.-]*$/.test(text) ? text.slice(1).toLowerCase() : null;
  useEffect(() => { if (slash !== null) void loadCommands(); }, [slash !== null]);
  const matches = useMemo(() => {
    const q = (slash ?? cmdFilter).toLowerCase();
    return (commands ?? []).filter((c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)).slice(0, 80);
  }, [commands, slash, cmdFilter]);
  useEffect(() => setPick(0), [slash]);

  const insert = (t: string) => { setText((cur) => (cur ? cur + (cur.endsWith(' ') || cur.endsWith('\n') ? '' : ' ') : '') + t); area.current?.focus(); };
  const useCommand = (c: Cmd) => { setText(c.name + ' '); area.current?.focus(); };

  // Dictated words go where the owner last put the cursor (at the end if he hasn't clicked in the box since it changed).
  const lastSel = useRef<{ start: number; end: number; len: number } | null>(null);
  const rememberSel = () => { const el = area.current; if (el) lastSel.current = { start: el.selectionStart, end: el.selectionEnd, len: el.value.length }; };
  const insertDictation = (words: string) => {
    let caret = 0;
    setText((cur) => {
      const sel = lastSel.current && lastSel.current.len === cur.length ? lastSel.current : { start: cur.length, end: cur.length };
      const r = spliceWords(cur, sel.start, sel.end, words);
      caret = r.caret;
      return r.text;
    });
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      lastSel.current = { start: caret, end: caret, len: el.value.length };
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  /**
   * Send what is in the box, or a ready-made message (Handoff), which goes to the main thread as is and leaves the box
   * alone. True once it is typed into Claude's input line.
   */
  const send = async (ready?: string): Promise<boolean> => {
    // What goes is what the server types: without control characters (server/src/services/submit.ts typeable), so the
    // waiting bubble holds the same words as the transcript will. A box holding nothing else sends nothing, Enter included.
    // Whether it held only control characters is told from what typeable() took out, not with trim(), which drops \v and \f
    // too (a box of only those would otherwise do nothing and say nothing).
    const raw = ready ?? text, msg = typeable(raw).trim();
    if (!msg) {
      if (typeable(raw) !== raw.replace(/\r\n?/g, '\n')) setNote('Nothing to send: the message box holds only control characters, which are never typed. Clear it and type your message.');
      return false;
    }
    setBusy(true);
    try {
      // Commands (/…), shell lines (!…) and messages already naming an agent go as typed.
      const out = !ready && agent && !/^[/!]|^@agent-/.test(msg) ? `@agent-${agent} ${msg}` : msg;
      setNote(''); setPickerNote('');
      // His own words name the console job card on screen (a go-ahead in them approves it: help console-word); words CodeWorks
      // put in the box don't count (word: false).
      const cards = ready ? [] : cardsSeen(session.id);
      const word = ready ? {} : { ...(cards.length ? { consoleJobs: cards } : {}), ...(inserted.current || wasInserted(session.id) ? { word: false } : {}) };
      const r = await api<{ sent?: boolean; warning?: string; how?: 'answered' | 'chat' | 'esc'; note?: string }>(`/api/sessions/${encodeURIComponent(tmux)}/input`, { body: { text: out, submit: true, ...(ready ? { auto: true } : {}), ...word } }); // a ready-made message (Handoff, Error cleanup) isn't the owner's own typing: Continue last ignores it
      if (r?.sent === false) setNote(r.warning ?? "Your message didn't send: press Enter in the Terminal window.");
      else {
        if (r?.note) setPickerNote(r.note);
        // Typed in as the answer to Claude's question, it never turns up as a message of his: no waiting bubble.
        if (r?.how !== 'answered') onSent?.(out);
      }
      if (ready) return true;
      const h = [msg, ...readHistory().filter((x) => x !== msg)].slice(0, 200);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch { /* full */ }
      setText('');
      return true;
    } catch (e) {
      setNote(`Not sent: ${(e as Error).message}`); // the message stays in the box
      return false;
    } finally { setBusy(false); }
  };
  /**
   * Handoff: the request, and the file it names, which CodeWorks then watches for (Handoff in one flow). One click on the
   * button is "continue here, fresh" (CodeWorks clears this session once the file is written and sends it the file); the
   * menu beside it has the older way, a new session.
   */
  const handoff = async (mode: HandoffMode = DEFAULT_HANDOFF_MODE) => {
    const now = new Date();
    // CodeWorks is told the file and way first: if it refuses, the request is not typed and the reason is shown.
    setBusy(true); setNote('');
    let askedAt: number | undefined;
    try { askedAt = await noteHandoff(session.id, handoffFile(now), mode); }
    catch (e) { setNote(`Handoff not sent: ${(e as Error).message}`); return; }
    finally { setBusy(false); }
    // The request didn't go (busy, say: send shows why): forget the handoff just noted, or the window would wait a day for
    // a file Claude was never asked for, and Up next would hold the session's jobs as long.
    if (!(await send(handoffPrompt(now, mode)))) await forgetHandoff(session.id, askedAt);
  };

  const setMode = async (id: string) => {
    setModeBusy(true); setNote('');
    try { await api(`/api/sessions/${encodeURIComponent(tmux)}/mode`, { body: { mode: id } }); }
    catch (e) { setNote((e as Error).message); } finally { setModeBusy(false); }
  };

  /** Bypass for a session launched without it: restart the same conversation with it allowed and on (Claude Code can't add it live). */
  const restartWithBypass = async () => {
    setRestartAsk(false); setModeBusy(true); setNote('');
    try {
      // The effort it shows now goes along, so a level set from the Effort menu survives the restart.
      const r = await api<{ tmux: string; sessionId: string; cwd?: string }>(`/api/sessions/${encodeURIComponent(tmux)}/restart-bypass`, { body: { effort: effort?.level } });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: r.cwd ?? session.cwd });
    } catch (e) { setNote((e as Error).message); } finally { setModeBusy(false); }
  };

  /** The same conversation restarted on the other account (services/sessions.ts moveAccount): same tab, same mode. */
  const moveAccount = async () => {
    setMoveAsk(false); setModeBusy(true); setNote('');
    try {
      const r = await api<{ tmux: string; sessionId: string; cwd?: string }>(`/api/sessions/${encodeURIComponent(tmux)}/move-account`, { body: { effort: effort?.level } });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: r.cwd ?? session.cwd });
    } catch (e) { setNote((e as Error).message); } finally { setModeBusy(false); }
  };

  const setEffort = async (level: string) => {
    setEffortBusy(true); setNote('');
    try {
      const r = await api<{ level: string }>(`/api/sessions/${encodeURIComponent(tmux)}/effort`, { body: { level } });
      const seen: EffortSeen = { level: r.level, at: Date.now(), from: 'set' };
      setEffortSet(seen); writeJson(effortKey, seen);
    } catch (e) { setNote((e as Error).message); } finally { setEffortBusy(false); }
  };

  const [toolsOpen, setToolsOpen] = useState(false);
  useEffect(() => { if (!short) setToolsOpen(false); }, [short]);
  const toolsShown = !short || toolsOpen;
  const mode = modeOf(session.permissionMode);
  const snippets = settings?.snippets ?? [];
  const history = readHistory().slice(0, 30);

  return (
    <div className={s.wrap}>
      {slash !== null && matches.length > 0 && (
        <div className={s.palette} role="listbox" aria-label="Commands">
          {matches.map((c, i) => (
            <div key={c.name} className={`${s.item} ${i === pick ? s.itemOn : ''}`} role="option" aria-selected={i === pick} onMouseDown={(e) => { e.preventDefault(); useCommand(c); }}>
              <span className={s.cmd}>{c.name}</span><span className={s.desc}>{c.description}</span>
            </div>
          ))}
        </div>
      )}
      {short && (
        <div className={s.shortBar}>
          <Button size="small" appearance="subtle" data-testid="composer-tools-toggle" aria-expanded={toolsOpen} onClick={() => setToolsOpen((o) => !o)}>Tools <ChevronDown12Regular /></Button>
          {note && <Text size={200} className={s.shortNote} style={{ color: tokens.colorPaletteRedForeground1 }}>{note}</Text>}
          {!note && pickerNote && <Text size={200} className={s.shortNote} style={{ color: tokens.colorPaletteGreenForeground1 }} data-testid="composer-picker-note">{pickerNote}</Text>}
        </div>
      )}
      <div className={s.tools} data-testid="composer-tools" style={toolsShown ? undefined : { display: 'none' }}>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button size="small" icon={<ShieldKeyhole20Regular style={{ color: mode.color }} />} disabled={modeBusy}>
              Mode: <b style={{ marginLeft: 4, color: tokens.colorNeutralForeground1 }}>{modeBusy ? 'switching…' : mode.label}</b> <ChevronDown12Regular />
            </Button>
          </MenuTrigger>
          <MenuPopover><MenuList>
            {MODES.map((m) => {
              // Each item says why it can't be picked right now (instead of greying out the whole menu).
              const block = modeSwitchBlock({ target: m.id, current: mode.id, working: session.status === 'working', bypassAvailable: session.bypassAvailable === true });
              // Launched without Bypass: it can't be switched on live, but the session can be restarted with it.
              const restart = m.id === 'bypassPermissions' && session.bypassAvailable !== true;
              const hint = restart ? (session.status === 'working' ? 'Not allowed in this session yet. When Claude is idle, click to restart it with Bypass (same conversation).' : 'Not allowed in this session yet: click to restart it with Bypass allowed (same conversation).') : block ?? m.hint;
              return (
                <MenuItem key={m.id} disabled={restart ? session.status === 'working' : !!block} data-testid={`mode-${m.id}`} onClick={() => (restart ? setRestartAsk(true) : void setMode(m.id))}
                  icon={<span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: m.color }} />}>
                  <b>{m.label}</b>{m.id === mode.id ? ' ✓' : ''}<Text block size={200} style={{ color: block || restart ? tokens.colorPaletteMarigoldForeground1 : tokens.colorNeutralForeground3 }}>{hint}</Text>
                </MenuItem>
              );
            })}
          </MenuList></MenuPopover>
        </Menu>
        {restartAsk && (
          <Dialog open onOpenChange={(_, d) => { if (!d.open) setRestartAsk(false); }}>
            <DialogSurface style={{ maxWidth: 560 }}>
              <DialogBody>
                <DialogTitle>Restart this session with Bypass?</DialogTitle>
                <DialogContent style={{ display: 'grid', gap: 10 }}>
                  <Text>This session was started without Bypass, and Claude Code can only offer Bypass to a session that was launched with it.</Text>
                  <Text>CodeWorks will close it and open the same conversation again, in the folder it was started in, with Bypass allowed and switched on: no questions before edits or commands. Its model, effort, name and Remote Control stay as they are.</Text>
                  <Text>Anything Claude is still running in the background (a subagent, a dev server or other background command, a /loop) would stop, so CodeWorks won't restart while it runs: wait for it to finish, or stop it first.</Text>
                  {session.subagents.length > 0 && <Text weight="semibold" style={{ color: tokens.colorPaletteMarigoldForeground1 }}>A subagent is running right now: restart once it has finished.</Text>}
                </DialogContent>
                <DialogActions>
                  <Button appearance="secondary" onClick={() => setRestartAsk(false)}>Cancel</Button>
                  <Button appearance="primary" data-testid="restart-bypass" disabled={session.subagents.length > 0} onClick={() => void restartWithBypass()} style={session.subagents.length > 0 ? undefined : { background: '#dc2626', border: 'none' }}>Restart with Bypass</Button>
                </DialogActions>
              </DialogBody>
            </DialogSurface>
          </Dialog>
        )}
        {!session.host && other && !presenting && (() => {
          // A menu like Mode and Effort, never greyed out (on the tablet a greyed button with a hover
          // tip read as "not there"): the menu item says in plain view why it can't move right now.
          const block = !other.loggedIn ? `${other.name} isn't signed in: sign it in from Settings › Claude accounts first.`
            : session.status === 'working' ? 'Claude is working: you can move it once Claude is idle.'
            : session.subagents.length > 0 ? 'A helper is running: you can move it once it has finished.'
            : modeBusy ? 'Another change to this session is under way: try again in a moment.' : null;
          return (
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Button size="small" data-testid="account-button" title={`Runs on the ${here} Claude account. Click for the menu: ${block ?? `Move to ${other.name}.`}`}>
                  Account: <b style={{ marginLeft: 4, color: tokens.colorNeutralForeground1 }}>{here}</b> <ChevronDown12Regular />
                </Button>
              </MenuTrigger>
              <MenuPopover><MenuList>
                <MenuItem disabled><Text size={200}>Runs on the {here} Claude account.</Text></MenuItem>
                <MenuItem data-testid="move-account-item" disabled={!!block} onClick={() => setMoveAsk(true)}>
                  <b>Move to {other.name}</b>
                  <Text block size={200} style={{ color: block ? tokens.colorPaletteMarigoldForeground1 : tokens.colorNeutralForeground3 }}>
                    {block ?? `Same conversation, same tab: from then on it uses ${other.name}'s usage.`}
                  </Text>
                </MenuItem>
              </MenuList></MenuPopover>
            </Menu>
          );
        })()}
        {moveAsk && other && (
          <Dialog open onOpenChange={(_, d) => { if (!d.open) setMoveAsk(false); }}>
            <DialogSurface style={{ maxWidth: 560 }}>
              <DialogBody>
                <DialogTitle>Move this session to {other.name}?</DialogTitle>
                <DialogContent style={{ display: 'grid', gap: 10 }}>
                  <Text>CodeWorks will close it and open the same conversation again on your {other.name} Claude account, in the same tab. From then on it uses {other.name}'s usage instead of {here}'s. Its model, mode, effort, name and Remote Control stay as they are.</Text>
                  {session.launch?.coordinator && <Text>It is a Coordinator session: it comes back as one, with the same Opus coordinator you talk to.</Text>}
                  {session.launch?.remoteControl && <Text>It has Remote Control on: after the move it shows in the Claude app of the {other.name} account, not {here}'s.</Text>}
                  <Text>Anything Claude is still running in the background (a subagent, a dev server or other background command, a /loop) would stop, so CodeWorks won't move it while that runs.</Text>
                  {session.subagents.length > 0 && <Text weight="semibold" style={{ color: tokens.colorPaletteMarigoldForeground1 }}>A subagent is running right now: move it once it has finished.</Text>}
                </DialogContent>
                <DialogActions>
                  <Button appearance="secondary" onClick={() => setMoveAsk(false)}>Cancel</Button>
                  <Button appearance="primary" data-testid="move-account" disabled={session.subagents.length > 0} onClick={() => void moveAccount()}>Move to {other.name}</Button>
                </DialogActions>
              </DialogBody>
            </DialogSurface>
          </Dialog>
        )}
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button size="small" icon={<Gauge20Regular style={{ color: effortInfo?.color ?? '#64748b' }} />} disabled={effortBusy || session.status === 'working'}
              title={session.status === 'working' ? 'Change the effort when Claude is idle' : effort ? `${EFFORT_FROM[effort.from]}. Changes apply to this session only.` : "Claude Code's default for this model (it shows the exact level after Claude's next tool call). Changes apply to this session only."}>
              Effort: <b style={{ marginLeft: 4, color: tokens.colorNeutralForeground1 }}>{effortBusy ? 'switching…' : effortInfo?.label ?? effort?.level ?? 'Default'}</b> <ChevronDown12Regular />
            </Button>
          </MenuTrigger>
          <MenuPopover><MenuList>
            {EFFORTS.map((x) => (
              <MenuItem key={x.id} onClick={() => void setEffort(x.id)} icon={<span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: x.color }} />}>
                <b>{x.label}</b>{x.id === effort?.level ? ' ✓' : ''}<Text block size={200} style={{ color: tokens.colorNeutralForeground3 }}>{x.hint}</Text>
              </MenuItem>
            ))}
            <MenuDivider />
            <MenuItem disabled><Text size={200}>For this session only; new sessions keep your default.</Text></MenuItem>
          </MenuList></MenuPopover>
        </Menu>
        <Menu onOpenChange={(_, d) => { if (d.open) void loadAgents(); }}>
          <MenuTrigger disableButtonEnhancement>
            <Button size="small" icon={<Bot20Regular style={{ color: agent ? '#7c3aed' : '#64748b' }} />} title="Send your next messages to one of Claude's subagents">
              Agent: <b style={{ marginLeft: 4, color: tokens.colorNeutralForeground1 }}>{agent || 'Main'}</b> <ChevronDown12Regular />
            </Button>
          </MenuTrigger>
          <MenuPopover><MenuList style={{ maxWidth: 560, maxHeight: 420, overflowY: 'auto' }}>
            <MenuItem onClick={() => setAgent('')}><b>Main (no agent)</b>{!agent ? ' ✓' : ''}<Text block size={200} style={{ color: tokens.colorNeutralForeground3 }}>Messages go to Claude as usual</Text></MenuItem>
            <MenuDivider />
            {agents === null && <MenuItem disabled>{agentError ? `Couldn't load agents (${agentError}). Reopen to retry.` : 'Loading…'}</MenuItem>}
            {agents?.length === 0 && <MenuItem disabled>No subagents in this project</MenuItem>}
            {agents?.map((x) => (
              <MenuItem key={x.name} onClick={() => setAgent(x.name)}>
                <b>{x.name}</b>{x.name === agent ? ' ✓' : ''}
                {x.description && <Text block size={200} style={{ color: tokens.colorNeutralForeground3, maxWidth: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.description}</Text>}
              </MenuItem>
            ))}
          </MenuList></MenuPopover>
        </Menu>
        <Popover positioning="above-start" open={cmdOpen} onOpenChange={(_, d) => { setCmdOpen(d.open); if (d.open) { void loadCommands(); setCmdFilter(''); } }}>
          <PopoverTrigger disableButtonEnhancement><Button size="small" icon={<SlashForward20Regular style={{ color: '#0d9488' }} />}>Commands <ChevronDown12Regular /></Button></PopoverTrigger>
          <PopoverSurface>
            <Input autoFocus size="small" contentBefore={<Search16Regular />} placeholder="Filter commands and skills…" value={cmdFilter} onChange={(_, d) => setCmdFilter(d.value)} style={{ width: '100%', marginBottom: 6 }} />
            <div className={s.list}>
              {commands === null && <Text>{cmdError ? `Couldn't load commands (${cmdError}). Close and reopen to retry.` : 'Loading…'}</Text>}
              {matches.map((c) => (
                <div key={c.name} role="button" tabIndex={0} className={s.item} onClick={() => { setCmdOpen(false); useCommand(c); }} onKeyDown={(e) => { if (e.key === 'Enter') { setCmdOpen(false); useCommand(c); } }}><span className={s.cmd}>{c.name}</span><span className={s.desc}>{c.description}</span></div>
              ))}
            </div>
          </PopoverSurface>
        </Popover>
        <Menu>
          <MenuTrigger disableButtonEnhancement><Button size="small" icon={<TextBulletListSquare20Regular style={{ color: '#db2777' }} />}>Snippets <ChevronDown12Regular /></Button></MenuTrigger>
          <MenuPopover><MenuList>
            {snippets.length === 0 && <MenuItem disabled>No snippets yet</MenuItem>}
            {snippets.map((sn) => <MenuItem key={sn.name} onClick={() => insert(sn.text)}><b>{sn.name}</b><Text block size={200} style={{ color: tokens.colorNeutralForeground3, maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sn.text}</Text></MenuItem>)}
            <MenuDivider />
            <MenuItem icon={<Add16Regular />} disabled={!text.trim()} onClick={() => {
              const name = prompt('Name for this snippet:');
              if (name?.trim()) void saveSettings({ snippets: [...snippets.filter((x) => x.name !== name.trim()), { name: name.trim(), text }] });
            }}>Save what I typed as a snippet</MenuItem>
          </MenuList></MenuPopover>
        </Menu>
        <Menu>
          <MenuTrigger disableButtonEnhancement><Button size="small" icon={<History20Regular style={{ color: '#64748b' }} />}>History <ChevronDown12Regular /></Button></MenuTrigger>
          <MenuPopover><MenuList style={{ maxWidth: 640 }}>
            {history.length === 0 && <MenuItem disabled>Nothing sent yet</MenuItem>}
            {history.map((h, i) => <MenuItem key={i} onClick={() => { setText(h); area.current?.focus(); }}><span style={{ display: 'block', maxWidth: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h}</span></MenuItem>)}
          </MenuList></MenuPopover>
        </Menu>
        {!presenting && <Button size="small" icon={<ClipboardTextLtr20Regular style={{ color: '#0891b2' }} />} title="What you copied in CodeWorks: pick one to paste it here"
          onMouseDown={(e) => e.preventDefault() /* keep the cursor in the message box */}
          onClick={(e) => { targetText(area.current); const r = e.currentTarget.getBoundingClientRect(); openClipboard({ x: r.left, y: r.top - 6, above: true }); }}>Clipboard</Button>}
        <Button size="small" icon={<ArrowUpload20Regular style={{ color: '#16a34a' }} />} data-testid="composer-upload" disabled={!!session.host}
          title={session.host ? BOX_FILES_LATER : 'Pick files to send to Claude: they are saved with this session and their paths go into the message box'}
          onMouseDown={(e) => e.preventDefault() /* keep the cursor in the message box */} onClick={() => picker.current?.click()}>Upload</Button>
        <input ref={picker} type="file" multiple hidden data-testid="composer-upload-input"
          onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) void saveFiles(files, 'picked'); }} />
        <Menu positioning="above-end">
          <MenuTrigger disableButtonEnhancement>
            {(triggerProps: MenuButtonProps) => (
              <SplitButton size="small" icon={<DocumentArrowRight20Regular style={{ color: '#7c3aed' }} />} menuButton={triggerProps} disabled={busy}
                primaryActionButton={{ onClick: () => void handoff('fresh'), disabled: busy, 'data-testid': 'composer-handoff' } as ButtonProps}
                title="Continue here, fresh: Claude writes a handoff file, then CodeWorks clears this session (/clear) and sends it the file, so it carries on in the same tab with an almost empty context">Handoff</SplitButton>
            )}
          </MenuTrigger>
          <MenuPopover><MenuList>
            <MenuItem data-testid="composer-handoff-fresh" onClick={() => void handoff('fresh')}>Continue here, fresh</MenuItem>
            <MenuItem data-testid="composer-handoff-new" onClick={() => void handoff('new')}>Start a new session</MenuItem>
          </MenuList></MenuPopover>
        </Menu>
        <Button size="small" icon={<Bug20Regular style={{ color: '#dc2626' }} />} data-testid="composer-error-cleanup" disabled={busy || !!cleanupBlocked}
          title={cleanupBlocked ?? ERROR_CLEANUP_HINT}
          onClick={() => void send(errorCleanupPrompt())}>Error cleanup</Button>
        <Button size="small" icon={<Broom20Regular style={{ color: '#0d9488' }} />} data-testid="composer-temp-cleanup" disabled={busy || tempBusy || !!tempBlocked}
          title={tempBlocked ?? TEMP_CLEANUP_HINT}
          onClick={() => void tempCleanup()}>Temp cleanup</Button>
        <TempMeter session={session} />
        {!short && note && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{note}</Text>}
        {!short && !note && pickerNote && <Text size={200} style={{ color: tokens.colorPaletteGreenForeground1 }} data-testid="composer-picker-note">{pickerNote}</Text>}
        {!short && !note && !pickerNote && session.status === 'needs_input' && (
          <Text size={200} style={{ color: tokens.colorPaletteMarigoldForeground2 }} data-testid="composer-dismiss-note">
            Claude is asking you something. Sending a message answers it with your words when it has a box for them; otherwise it closes the question and sends your message. You're told which.
          </Text>
        )}
        {agent && (
          <Tag className={s.agentChip} size="small" shape="circular" appearance="brand" icon={<Bot20Regular />} dismissible
            dismissIcon={{ 'aria-label': 'Back to Main', title: 'Stop sending to this agent' }} onClick={() => setAgent('')}
            title={`Your messages go to the ${agent} agent (sent as @agent-${agent} …). Click to go back to Main.`}>
            to {agent}
          </Tag>
        )}
      </div>
      {!session.host && <PictureStrip sessionId={session.id} text={text} />}
      <div className={s.row}>
        <Textarea ref={area} value={text} onChange={(_, d) => { setText(d.value); noteTyping(session.id); }} onSelect={rememberSel} onPaste={(e) => void onPasteFiles(e)} resize={short ? 'none' : 'vertical'} textarea={{ rows: short ? 1 : undefined, style: { minHeight: short ? 36 : 140, maxHeight: short ? 72 : undefined } }}
          placeholder={short ? (agent ? `Message the ${agent} agent…` : 'Message Claude…') : `${agent ? `Message the ${agent} agent…` : 'Message Claude…'} (Enter sends · Shift+Enter new line · type / for commands · drop files anywhere on this worksheet)`}
          onKeyDown={(e) => {
            if (slash !== null && matches.length) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => Math.min(matches.length - 1, p + 1)); return; }
              if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => Math.max(0, p - 1)); return; }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && matches[pick] && text.trim() !== matches[pick].name)) { e.preventDefault(); useCommand(matches[pick]); return; }
            }
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
          }} />
        <div className={short ? `${s.sendRow} ${s.sendRowShort}` : s.sendRow} data-testid="composer-send-row">
        <RewriteButton key={session.id /* a new session id (a /clear handoff) drops a rewrite under way for the old one */} sessionId={session.id} text={text} getText={() => textNow.current} short={short} canRevert={!!original}
          onRewritten={onRewritten} onRevert={revert} onNote={setNote} />
        <MicButton sessionId={session.id} onText={insertDictation} onError={setNote} />
        <div style={{ display: 'flex', gap: 6 }}>
          {session.status === 'working' && (
            <Tooltip content="Interrupt Claude (Esc). The session keeps running." relationship="label">
              <Button icon={<Stop20Regular />} onClick={() => void api(`/api/sessions/${encodeURIComponent(tmux)}/keys`, { body: { keys: ['Escape'] } })}>Stop</Button>
            </Tooltip>
          )}
          <Button appearance="primary" icon={<Send24Filled />} disabled={!text.trim() || busy} onClick={() => void send()}>Send</Button>
        </div>
        </div>
      </div>
    </div>
  );
}
