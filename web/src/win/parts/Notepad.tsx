import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Menu, MenuItem, MenuList,
  MenuPopover, MenuTrigger, MessageBar, MessageBarActions, MessageBarBody, Select, SplitButton, Text, Tooltip, tokens, type MenuButtonProps,
} from '@fluentui/react-components';
import { Add16Regular, Copy16Regular, Delete16Regular, DocumentArrowRight16Regular, Edit16Regular, Save16Regular, Send16Regular, TextFont16Regular } from '@fluentui/react-icons';
import { api, ApiError } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { putInMessageBox } from './messageBox';
import { recordCopy } from '../../lib/clipboard';
import { PROFILE } from '../../profile';

/**
 * The Notepad window: the owner's notes for the session's project, plain text files in <project>/.codeworks/notes/<name>.md.
 * It saves as he types (and on Ctrl+S), never overwrites a change made on disk meanwhile (Claude may edit a note), and
 * gives a note to Claude by putting its path (or its text) in the message box. "Save as file" writes a copy anywhere
 * in the project, e.g. docs/spec.md. A note that looks like it holds a key or password (the server's check, the one
 * Clipboard history uses, on the text as last saved or opened) shows one warning line: Give to Claude would send it.
 */

/** The one line shown while the open note looks like it holds a key or password. */
export const SECRET_WARNING = 'This note looks like it holds a key or password: Give to Claude would send it to Claude.';

export const NOTE_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
const NAME_HINT = 'Letters, digits, spaces, "-" and "_" (up to 61 characters).';
const AUTOSAVE_MS = 1000;
const POLL_MS = 5000;
const enc = encodeURIComponent;

interface NoteInfo { name: string; mtime: number; size: number; preview: string }
type Status = 'saved' | 'unsaved' | 'saving' | 'error' | 'conflict' | 'new';
const STATUS_TEXT: Record<Status, string> = { saved: 'Saved', unsaved: 'Unsaved…', saving: 'Saving…', error: 'Not saved', conflict: 'Changed on disk', new: 'New note' };
/** The status keeps one width (its longest label), so the toolbar never re-wraps and moves the text while typing. */
const STATUS_WIDEST = Object.values(STATUS_TEXT).reduce((a, b) => (b.length > a.length ? b : a));

/** A name for a new note that isn't taken: "note 2026-10-10", then "note 2026-10-10 2", ... */
export function newNoteName(taken: string[], now = new Date()): string {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const used = new Set(taken.map((t) => t.toLowerCase()));
  const base = `note ${day}`;
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** Lines, words and characters, for the status line. */
export function textCounts(text: string): { lines: number; words: number; chars: number } {
  return { lines: text ? text.split('\n').length : 0, words: (text.match(/\S+/g) ?? []).length, chars: text.length };
}

const quoted = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
const remembered = (key: string) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } };
const remember = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* storage blocked */ } };

async function copyToClipboard(text: string): Promise<boolean> {
  recordCopy(text, 'notepad');
  try { await navigator.clipboard.writeText(text); return true; } catch { /* the old way */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { return document.execCommand('copy'); } finally { ta.remove(); }
}

/** `project`: the session's project folder (the worksheet opens this window only for a session in a project). */
export default function NotepadView({ session, project }: { session: SessionView; project: string }) {
  const memKey = `cw-notepad:${project}`;
  const [notes, setNotes] = useState<NoteInfo[] | null>(null);
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [path, setPath] = useState('');
  const [status, setStatus] = useState<Status>('saved');
  const [msg, setMsg] = useState<{ intent: 'success' | 'error' | 'info' | 'warning'; text: string; give?: string } | null>(null);
  const [theirs, setTheirs] = useState<{ text: string | null; hash: string | null; secretish?: boolean } | null>(null);
  const [secretish, setSecretish] = useState(false);
  const [dialog, setDialog] = useState<'new' | 'rename' | 'delete' | 'export' | null>(null);
  const [mono, setMono] = useState(() => remembered('cw-notepad-mono') !== '0');
  const area = useRef<HTMLTextAreaElement>(null);
  // Info and success notes clear themselves; warnings and errors stay until dismissed.
  useEffect(() => {
    if (!msg || msg.intent === 'error' || msg.intent === 'warning') return;
    const t = setTimeout(() => setMsg(null), msg.give ? 15_000 : 8000);
    return () => clearTimeout(t);
  }, [msg]);

  // What saving works from (timers, Ctrl+S, closing the window): always the latest, whatever React has rendered.
  const st = useRef({ project, name: '', text: '', base: null as string | null, isNew: false, dirty: false, saving: false, again: false, conflict: false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const say = useCallback((intent: 'success' | 'error' | 'info' | 'warning', t: string, give?: string) => { if (mounted.current) setMsg({ intent, text: t, give }); }, []);

  const refreshList = useCallback(async (): Promise<NoteInfo[]> => {
    const r = await api<{ notes: NoteInfo[] }>(`/api/notes?project=${enc(st.current.project)}`);
    if (mounted.current) setNotes(r.notes);
    return r.notes;
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    const s = st.current;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!s.dirty || !s.name) return true;
    if (s.conflict) return false;
    if (s.saving) { s.again = true; return false; }
    s.saving = true;
    if (mounted.current) setStatus('saving');
    const sent = s.text, proj = s.project, nm = s.name;
    try {
      const r = await api<{ hash: string; path: string; secretish?: boolean }>('/api/notes/write', { method: 'PUT', body: { project: proj, name: nm, text: sent, baseHash: s.base } });
      if (st.current !== s || s.project !== proj || s.name !== nm) return true;
      s.base = r.hash;
      if (mounted.current) setSecretish(!!r.secretish);
      if (s.isNew) { s.isNew = false; if (mounted.current) { setPath(r.path); void refreshList().catch(() => undefined); } }
      if (s.text === sent) { s.dirty = false; if (mounted.current) setStatus('saved'); }
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Changed (or deleted) on disk since it was opened: keep both until the owner picks.
        const cur = await api<{ text: string; hash: string; secretish?: boolean }>(`/api/notes/read?project=${enc(proj)}&name=${enc(nm)}`).catch(() => null);
        s.conflict = true;
        if (mounted.current) { setTheirs(cur ? { text: cur.text, hash: cur.hash, secretish: cur.secretish } : { text: null, hash: null }); setStatus('conflict'); }
        return false;
      }
      if (mounted.current) {
        setStatus('error');
        say('error', `Could not save the note: ${(e as Error).message}. Trying again in a few seconds.`);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void save(), 5000);
      }
      return false;
    } finally {
      s.saving = false;
      if (s.dirty && !s.conflict && (s.again || s.text !== sent) && !timer.current) {
        s.again = false;
        if (mounted.current) timer.current = setTimeout(() => void save(), AUTOSAVE_MS); else void save();
      }
    }
  }, [refreshList, say]);

  /** Save now (waiting for a save already on its way). False when it can't be saved (a conflict, or an error). */
  const flush = useCallback(async (): Promise<boolean> => {
    for (let i = 0; i < 40 && st.current.saving; i++) await new Promise((r) => setTimeout(r, 50));
    return !st.current.dirty || (await save());
  }, [save]);

  const open = useCallback(async (nm: string) => {
    if (!(await flush())) { say('warning', 'Resolve the "changed on disk" question first (Keep mine or Load theirs).'); return; }
    try {
      const r = await api<{ text: string; hash: string; path: string; secretish?: boolean }>(`/api/notes/read?project=${enc(st.current.project)}&name=${enc(nm)}`);
      st.current = { ...st.current, name: nm, text: r.text, base: r.hash, isNew: false, dirty: false, saving: false, conflict: false, again: false };
      if (!mounted.current) return;
      setName(nm); setText(r.text); setPath(r.path); setStatus('saved'); setTheirs(null); setMsg(null); setSecretish(!!r.secretish);
      remember(memKey, nm);
    } catch (e) { say('error', `Could not open "${nm}": ${(e as Error).message}`); }
  }, [flush, memKey, say]);

  /** Type into a note that doesn't exist yet: the first save creates it. */
  const startNew = useCallback((nm: string) => {
    st.current = { ...st.current, name: nm, text: '', base: null, isNew: true, dirty: false, saving: false, conflict: false, again: false };
    setName(nm); setText(''); setStatus('new'); setTheirs(null); setSecretish(false);
    setPath(`${st.current.project}/.codeworks/notes/${nm}.md`);
  }, []);

  // The project's notes; open the one used last here, else the newest, else a new "notes".
  useEffect(() => {
    let alive = true;
    st.current = { project, name: '', text: '', base: null, isNew: false, dirty: false, saving: false, again: false, conflict: false };
    setNotes(null); setName(''); setText(''); setMsg(null); setTheirs(null); setSecretish(false);
    void (async () => {
      let list: NoteInfo[] = [];
      try { list = await refreshList(); } catch (e) { if (alive) say('error', `Could not list the notes: ${(e as Error).message}`); }
      if (!alive) return;
      const pick = list.find((n) => n.name === remembered(memKey))?.name ?? list[0]?.name;
      if (pick) await open(pick); else startNew('notes');
    })();
    return () => { alive = false; };
  }, [project, memKey, refreshList, open, startNew, say]);

  // Closing the window (or the worksheet) saves what was typed; so does leaving the page.
  useLayoutEffect(() => {
    mounted.current = true;
    const leave = (e: BeforeUnloadEvent) => { if (st.current.dirty) { void save(); e.preventDefault(); } };
    window.addEventListener('beforeunload', leave);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', leave);
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      if (st.current.dirty) void save();
    };
  }, [save]);

  // A note changed on disk (Claude edited it, or another Notepad window): reload it when nothing is unsaved here.
  useEffect(() => {
    const h = setInterval(() => {
      const s = st.current;
      if (document.visibilityState !== 'visible' || !s.name || s.isNew || s.dirty || s.saving || s.conflict) return;
      const nm = s.name;
      const url = `/api/notes/read?project=${enc(s.project)}&name=${enc(nm)}`;
      void api<{ hash: string }>(`${url}&hashOnly=1`).then(async (h) => {
        if (st.current !== s || s.name !== nm || s.dirty || s.saving || h.hash === s.base) return;
        const r = await api<{ text: string; hash: string; secretish?: boolean }>(url);
        if (st.current !== s || s.name !== nm || s.dirty || s.saving || r.hash === s.base) return;
        s.base = r.hash; s.text = r.text;
        if (mounted.current) { setText(r.text); setSecretish(!!r.secretish); say('info', `"${nm}" changed on disk (Claude may have edited it), so it was reloaded.`); }
      }).catch((e) => {
        if (e instanceof ApiError && e.status === 404 && st.current === s && s.name === nm && !s.dirty) {
          s.isNew = true; s.base = null;
          if (mounted.current) { setStatus('new'); say('warning', `"${nm}" was deleted on disk. Typing here creates it again.`); }
        }
      });
    }, POLL_MS);
    return () => clearInterval(h);
  }, [say]);

  const onType = (v: string) => {
    const s = st.current;
    s.text = v; s.dirty = true;
    setText(v);
    if (!s.conflict) setStatus('unsaved');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return; }
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '\t'); // keeps the browser's own undo
    }
  };

  const keepMine = () => { const s = st.current; s.base = theirs?.hash ?? null; s.isNew = theirs?.hash == null; s.conflict = false; s.dirty = true; setTheirs(null); void save(); };
  const loadTheirs = () => {
    if (!theirs || theirs.text === null) return;
    const s = st.current;
    s.text = theirs.text; s.base = theirs.hash; s.dirty = false; s.conflict = false;
    setText(theirs.text); setSecretish(!!theirs.secretish); setTheirs(null); setStatus('saved');
  };

  const give = async (what: 'path' | 'text') => {
    if (!(await flush())) { say('warning', 'The note isn\'t saved yet (see above), so it wasn\'t given to Claude.'); return; }
    const s = st.current;
    if (!s.text.trim()) { say('info', 'The note is empty.'); return; }
    try {
      const where = await putInMessageBox(session, what === 'path' ? `${quoted(path)} ` : s.text);
      say('success', where === 'conversation'
        ? `${what === 'path' ? 'The note\'s path is' : 'The note is'} in your message box (Conversation window). Add anything and press Send.`
        : `${what === 'path' ? 'The note\'s path was' : 'The note was'} typed into Claude's input line in the terminal (not sent).`);
    } catch (e) { say('error', (e as Error).message); }
  };

  const giveFile = async (p: string) => {
    try {
      const where = await putInMessageBox(session, `${quoted(p)} `);
      say('success', where === 'conversation' ? 'Its path is in your message box (Conversation window).' : "Its path was typed into Claude's input line in the terminal (not sent).");
    } catch (e) { say('error', (e as Error).message); }
  };

  const c = textCounts(text);
  const names = (notes ?? []).map((n) => n.name);
  const listed = name && !names.includes(name) ? [name, ...names] : names;

  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto auto 1fr auto', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 }} data-testid="notepad">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', padding: '4px 6px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }}>
        <Select size="small" aria-label="Note" value={name} disabled={notes === null} onChange={(_, d) => void open(d.value)} style={{ minWidth: 160 }}>
          {listed.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
        <Tooltip content="A new note in this project" relationship="description"><Button size="small" icon={<Add16Regular />} onClick={() => setDialog('new')} disabled={notes === null}>New</Button></Tooltip>
        <Tooltip content="Rename this note" relationship="description"><Button size="small" appearance="subtle" icon={<Edit16Regular />} onClick={() => setDialog('rename')} disabled={!name || status === 'new'} aria-label="Rename" /></Tooltip>
        <Tooltip content="Delete this note" relationship="description"><Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={() => setDialog('delete')} disabled={!name || status === 'new'} aria-label="Delete" /></Tooltip>
        <span style={{ flex: 1 }} />
        <Text size={200} role="status" data-testid="notepad-status" className="cw-steady" data-widest={STATUS_WIDEST} style={{ color: status === 'error' || status === 'conflict' ? tokens.colorPaletteRedForeground1 : tokens.colorNeutralForeground3 }}>{STATUS_TEXT[status]}</Text>
        <Tooltip content="Save now (Ctrl+S). Notes also save as you type." relationship="description"><Button size="small" appearance="subtle" icon={<Save16Regular />} onClick={() => void save()} disabled={!name} aria-label="Save" /></Tooltip>
        <Tooltip content={mono ? 'Use the normal font' : 'Use a fixed-width font'} relationship="description">
          <Button size="small" appearance="subtle" icon={<TextFont16Regular />} aria-pressed={mono} aria-label="Fixed-width font" onClick={() => { setMono(!mono); remember('cw-notepad-mono', mono ? '0' : '1'); }} />
        </Tooltip>
        <Tooltip content="Copy the whole note" relationship="description">
          <Button size="small" appearance="subtle" icon={<Copy16Regular />} aria-label="Copy" disabled={!text} onClick={() => void copyToClipboard(text).then((ok) => say(ok ? 'success' : 'error', ok ? 'Copied the note.' : 'The browser refused to copy.'))} />
        </Tooltip>
        <Tooltip content="Save a copy as a file in the project, e.g. docs/spec.md" relationship="description">
          <Button size="small" icon={<DocumentArrowRight16Regular />} onClick={() => setDialog('export')} disabled={!name || !text.trim()}>Save as file…</Button>
        </Tooltip>
        <Menu positioning="below-end">
          <MenuTrigger disableButtonEnhancement>
            {(triggerProps: MenuButtonProps) => (
              <SplitButton size="small" appearance="primary" icon={<Send16Regular />} menuButton={triggerProps}
                primaryActionButton={{ onClick: () => void give('path'), disabled: !text.trim() }} disabled={!text.trim()}
                title="Put this note's path in your message box: Claude reads the file">Give to Claude</SplitButton>
            )}
          </MenuTrigger>
          <MenuPopover><MenuList>
            <MenuItem onClick={() => void give('path')}>Put its path in my message (Claude reads the file)</MenuItem>
            <MenuItem onClick={() => void give('text')}>Put its text in my message</MenuItem>
          </MenuList></MenuPopover>
        </Menu>
      </div>
      <div>
        {secretish && (
          <MessageBar intent="warning" data-testid="notepad-secret">
            <MessageBarBody>{SECRET_WARNING}</MessageBarBody>
          </MessageBar>
        )}
        {theirs && (
          <MessageBar intent="warning" data-testid="notepad-conflict">
            <MessageBarBody>{theirs.text === null ? 'This note was deleted on disk while you were editing it.' : 'This note changed on disk while you were editing it (Claude may have edited it).'}</MessageBarBody>
            <MessageBarActions>
              <Button size="small" onClick={keepMine}>Keep mine</Button>
              <Button size="small" onClick={loadTheirs} disabled={theirs.text === null}>Load theirs</Button>
            </MessageBarActions>
          </MessageBar>
        )}
        {msg && (
          <MessageBar intent={msg.intent} data-testid="notepad-message">
            <MessageBarBody>{msg.text}</MessageBarBody>
            <MessageBarActions>
              {msg.give && <Button size="small" onClick={() => void giveFile(msg.give!)}>Give that file to Claude</Button>}
              <Button size="small" appearance="transparent" onClick={() => setMsg(null)}>Dismiss</Button>
            </MessageBarActions>
          </MessageBar>
        )}
      </div>
      <textarea ref={area} aria-label="Note text" value={text} onChange={(e) => onType(e.target.value)} onKeyDown={onKey} spellCheck={!mono}
        placeholder={status === 'new' ? `Type a note. It saves as "${name}" in ${project}/.codeworks/notes/, and "Give to Claude" hands it over.` : ''}
        style={{
          width: '100%', height: '100%', minHeight: 0, boxSizing: 'border-box', resize: 'none', border: 'none', outline: 'none', padding: '10px 12px',
          background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, tabSize: 4, lineHeight: 1.5,
          font: mono ? '14px "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace' : `15px ${tokens.fontFamilyBase}`,
        }} />
      <div style={{ display: 'flex', gap: 12, padding: '2px 8px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, color: tokens.colorNeutralForeground3, fontSize: 12, minWidth: 0 }}>
        <span>{c.lines} lines · {c.words} words · {c.chars} characters</span>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }} title={path}>{path}</span>
      </div>
      {dialog === 'new' && (
        <NameDialog title="New note" action="Create" initial={newNoteName(names)} taken={names} onClose={() => setDialog(null)}
          onOk={async (nm) => {
            if (!(await flush())) throw new Error('Resolve the "changed on disk" question on the current note first.');
            await api('/api/notes/write', { method: 'PUT', body: { project, name: nm, text: '', baseHash: null } });
            await refreshList();
            await open(nm);
            setTimeout(() => area.current?.focus(), 50);
          }} />
      )}
      {dialog === 'rename' && (
        <NameDialog title="Rename note" action="Rename" initial={name} taken={names.filter((n) => n !== name)} onClose={() => setDialog(null)}
          onOk={async (nm) => {
            if (nm === name) return;
            if (!(await flush())) throw new Error('Resolve the "changed on disk" question first.');
            const r = await api<{ path: string }>('/api/notes/rename', { body: { project, from: name, to: nm } });
            st.current.name = nm;
            setName(nm); setPath(r.path); remember(memKey, nm);
            await refreshList();
          }} />
      )}
      {dialog === 'delete' && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setDialog(null); }}>
          <DialogSurface aria-label="Delete note">
            <DialogBody>
              <DialogTitle>Delete "{name}"?</DialogTitle>
              <DialogContent>The note's file ({path}) is deleted. This can't be undone{PROFILE.noSnapshotsNote}</DialogContent>
              <DialogActions>
                <Button onClick={() => setDialog(null)}>Cancel</Button>
                <Button appearance="primary" onClick={async () => {
                  try {
                    await api('/api/notes/delete', { body: { project, name } });
                    st.current.dirty = false;
                    setDialog(null);
                    const list = await refreshList();
                    if (list[0]) await open(list[0].name); else startNew('notes');
                  } catch (e) { setDialog(null); say('error', `Could not delete it: ${(e as Error).message}`); }
                }}>Delete</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
      {dialog === 'export' && (
        <ExportDialog project={project} name={name} onClose={() => setDialog(null)} flush={flush}
          onSaved={(p) => say('success', `Saved a copy as ${p}.`, p)} />
      )}
    </div>
  );
}

/** Ask for a note name (new / rename). onOk throws to show an error and keep the dialog open. */
function NameDialog({ title, action, initial, taken, onOk, onClose }: { title: string; action: string; initial: string; taken: string[]; onOk(name: string): Promise<void>; onClose(): void }) {
  const [v, setV] = useState(initial);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const nm = v.trim();
  const problem = nm && !NOTE_NAME_RE.test(nm) ? NAME_HINT : taken.some((t) => t.toLowerCase() === nm.toLowerCase()) ? 'There is already a note with that name.' : '';
  const go = async () => {
    if (!nm || problem || busy) return;
    setBusy(true); setErr('');
    try { await onOk(nm); onClose(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface aria-label={title} style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }}>
            <Field label="Name" validationState={problem || err ? 'error' : 'none'} validationMessage={problem || err || undefined}>
              <Input autoFocus value={v} onChange={(_, d) => setV(d.value)} disabled={busy} aria-label="Note name"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={!nm || !!problem || busy}>{action}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** "Save as file": a copy of the note at a path inside the project; asks before replacing a file. */
function ExportDialog({ project, name, flush, onSaved, onClose }: { project: string; name: string; flush(): Promise<boolean>; onSaved(path: string): void; onClose(): void }) {
  const [to, setTo] = useState(`docs/${name.replace(/\s+/g, '-')}.md`);
  const [replace, setReplace] = useState(false);
  const [exists, setExists] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!to.trim() || busy) return;
    setBusy(true); setErr('');
    try {
      if (!(await flush())) throw new Error('The note isn\'t saved yet (it changed on disk): resolve that first.');
      const r = await api<{ path: string }>('/api/notes/export', { body: { project, name, to: to.trim(), overwrite: replace } });
      onSaved(r.path);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setExists(to.trim());
      else setErr((e as Error).message);
    } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface aria-label="Save as file" style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>Save "{name}" as a file</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }}>
            <Field label={`Where, inside ${project}`} validationState={err ? 'error' : 'none'} validationMessage={err || undefined}>
              <Input autoFocus value={to} onChange={(_, d) => { setTo(d.value); setExists(''); setReplace(false); }} disabled={busy} aria-label="File path"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } }} />
            </Field>
            {exists && <Checkbox checked={replace} onChange={(_, d) => setReplace(!!d.checked)} label={`${exists} already exists: replace it`} />}
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>The note keeps saving to its own file; this is a copy of it as it is now.</Text>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={!to.trim() || busy || (!!exists && !replace)}>Save copy</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
