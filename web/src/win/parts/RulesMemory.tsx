import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Text, Textarea, Badge, Spinner, Menu, MenuTrigger, MenuPopover, MenuList, MenuItem, MessageBar, MessageBarBody, tokens } from '@fluentui/react-components';
import { Save16Regular, Add16Regular, ChevronDown12Regular, Warning16Filled } from '@fluentui/react-icons';
import { api, ApiError } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { MemoryDrafts, MEMORY_TYPE_LABEL, draftProblem, toEntries, type MemoryDraft, type Section } from './NewProjectDialog';
import { Slot } from '../../features/Slot';
import { RULES_INSERT_EVENT, RULES_MEMORY_EVENT, RULES_OPEN_EVENT, type RulesInsertDetail, type RulesMemoryDetail, type RulesOpenDetail } from './rulesOpen';

interface MemoryFile { file: string; title?: string; name: string; description: string; type: MemoryDraft['type']; body: string }
/** CLAUDE.md as read on disk (services/newProject.ts › readClaudeMd): state missing, ok, or why it can't be shown (error). */
export interface DiskMd { text: string | null; hash: string | null; state?: string; error?: string }
interface Rules { project: string; claudeMd: DiskMd; memoryDir: string; memory: { index: string | null; entries: MemoryFile[] } }
interface Draft { text: string; base: string | null }

export { RULES_INSERT_EVENT, RULES_MEMORY_EVENT, RULES_OPEN_EVENT, type RulesInsertDetail, type RulesMemoryDetail, type RulesOpenDetail } from './rulesOpen';

/** Unsaved CLAUDE.md text, kept per project so a remount (tab switch, docking, a view change) never loses it. */
export const draftKey = (project: string) => `cw-rules-draft:${project}`;
export function readDraft(project: string): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(project)) ?? 'null') as Partial<Draft> | null;
    return d && typeof d.text === 'string' ? { text: d.text, base: typeof d.base === 'string' ? d.base : null } : null;
  } catch { return null; }
}
export function writeDraft(project: string, d: Draft | null) {
  try { if (d) localStorage.setItem(draftKey(project), JSON.stringify(d)); else localStorage.removeItem(draftKey(project)); } catch { /* storage blocked */ }
}

/**
 * What the editor starts with: the file on disk, or the unsaved draft. A draft written against an older version of the
 * file opens as a conflict (his text and the disk version side by side), never silently over either one.
 */
export function startState(disk: DiskMd, draft: Draft | null): { text: string; base: string | null; conflict: DiskMd | null } {
  if (lockedReason(disk)) return { text: draft?.text ?? '', base: null, conflict: null };
  const now = disk.text ?? '';
  if (!draft || draft.text === now) return { text: now, base: disk.hash, conflict: null };
  if (draft.base === disk.hash) return { text: draft.text, base: disk.hash, conflict: null };
  return { text: draft.text, base: draft.base, conflict: disk };
}

/** Why this CLAUDE.md is there but can't be opened or saved here (a link, too large, unreadable), or '' when it can. */
export function lockedReason(c: DiskMd): string {
  if (c.text !== null) return '';
  if (c.error) return c.error;
  return c.state && c.state !== 'missing' && c.state !== 'ok' ? `CLAUDE.md can't be opened here (${c.state}), so it is left alone.` : '';
}

/**
 * `block` added at the end of `t` after a blank line (or at the start of an empty text), one newline at its end. Trailing newlines are
 * trimmed with a plain loop: the regex /\n*$/ takes time that grows with the square of a run of newlines (200,000 of them took 39 s).
 */
export function appendBlock(t: string, block: string): string {
  let end = t.length;
  while (end > 0 && t.charCodeAt(end - 1) === 10) end--;
  return `${t.slice(0, end)}${t.trim() ? '\n\n' : ''}${block}\n`;
}

/** A section of the main CLAUDE.md is in this text when its heading line is. */
export const hasSection = (text: string, s: Section) => text.split('\n').some((l) => l.trim() === s.text.split('\n')[0].trim());

/**
 * Rules & memory: this project's CLAUDE.md (edit and save; a change made on disk meanwhile is never
 * overwritten), sections of the main CLAUDE.md to add (the ones every folder must carry are flagged when missing), and
 * the project's memory entries with a form to add more.
 */
export default function RulesMemory({ session, project }: { session: SessionView; /** the session's project folder (the worksheet opens this window only for a session in a project) */ project: string }) {
  const [r, setR] = useState<Rules | null>(null);
  const [tpl, setTpl] = useState<Section[]>([]);
  const [text, setText] = useState('');
  const [base, setBase] = useState<string | null>(null);
  /** The file changed on disk under his edits: what is there now. */
  const [conflict, setConflict] = useState<DiskMd | null>(null);
  const [drafts, setDrafts] = useState<MemoryDraft[]>([]);
  const [msg, setMsg] = useState<{ intent: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The latest text and whether it is saved, read by the listener below without re-registering it on every key.
  const live = useRef({ text: '', disk: null as string | null, diskState: '' as string | undefined, unsaved: false });
  live.current = { text, disk: r ? r.claudeMd.text : null, diskState: r?.claudeMd.state, unsaved: r !== null && text !== (r.claudeMd.text ?? '') };
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<RulesOpenDetail>).detail;
      if (!d || d.project !== project) return;
      if (d.memoryFile) {
        // Looked up inside this window only, so another Rules window or a page element can't be hit.
        const el = Array.from(rootRef.current?.querySelectorAll<HTMLDetailsElement>('[data-memory-file]') ?? []).find((x) => x.dataset.memoryFile === d.memoryFile);
        if (el) { el.open = true; el.scrollIntoView({ block: 'nearest' }); } else setMsg({ intent: 'warning', text: `${d.memoryFile} is not in the memory list (it may be a file that is missing).` });
        return;
      }
      const { text: t, disk, unsaved } = live.current;
      const ta = area.current;
      if (d.line === undefined || !ta || disk === null) return;
      // The line numbers are from the saved file, so with unsaved edits they may point elsewhere.
      if (unsaved) { setMsg({ intent: 'warning', text: 'Save or discard your edits first: the line numbers are from the saved CLAUDE.md.' }); return; }
      const lines = t.split('\n');
      const start = lines.slice(0, d.line - 1).reduce((n, l) => n + l.length + 1, 0);
      ta.focus();
      ta.setSelectionRange(start, start + (lines[d.line - 1]?.length ?? 0));
      const lh = parseFloat(getComputedStyle(ta).lineHeight) || 18;
      ta.scrollTop = Math.max(0, (d.line - 3) * lh);
    };
    window.addEventListener(RULES_OPEN_EVENT, on);
    return () => window.removeEventListener(RULES_OPEN_EVENT, on);
  }, [project]);
  // A line another block asks to add (the @AGENTS.md import): into the editor text only, shown, unsaved. Never saved from here.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<RulesInsertDetail>).detail;
      if (!d || d.project !== project || typeof d.line !== 'string' || d.line.length > 200 || d.line.includes('\n')) return;
      const locked = live.current.disk === null && live.current.diskState !== 'missing';
      if (locked) { setMsg({ intent: 'warning', text: "CLAUDE.md can't be edited here, so the line was not added." }); return; }
      if (live.current.text.split('\n').some((l) => l.trim() === d.line)) { setMsg({ intent: 'success', text: `${d.line} is already in CLAUDE.md.` }); return; }
      setText((t) => appendBlock(t, d.line));
      setMsg({ intent: 'success', text: `Added ${d.line} to the end of the editor. It is not saved yet: press Save to keep it.` });
    };
    window.addEventListener(RULES_INSERT_EVENT, on);
    return () => window.removeEventListener(RULES_INSERT_EVENT, on);
  }, [project]);

  // A memory note another block proposes: a new row in the Add to memory form, kind How to work, not saved until Save to memory.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<RulesMemoryDetail>).detail;
      if (!d || d.project !== project || typeof d.name !== 'string' || typeof d.body !== 'string' || d.body.length > 2000) return;
      setDrafts((prev) => (prev.length >= 20 ? prev : [...prev, { name: d.name.slice(0, 120), description: '', type: 'feedback', body: d.body, id: `h${Date.now()}${prev.length}` }]));
      setMsg({ intent: 'success', text: 'Added a row to Add to memory below. It is not saved until you press Save to memory.' });
    };
    window.addEventListener(RULES_MEMORY_EVENT, on);
    return () => window.removeEventListener(RULES_MEMORY_EVENT, on);
  }, [project]);

  const fetchRules = useCallback(() => api<Rules>(`/api/projects/rules?project=${encodeURIComponent(project)}`), [project]);
  const load = useCallback(async () => {
    try {
      const x = await fetchRules();
      const st = startState(x.claudeMd, readDraft(x.project));
      setR(x); setText(st.text); setBase(st.base); setConflict(st.conflict);
    } catch (e) { setMsg({ intent: 'error', text: (e as Error).message }); }
  }, [fetchRules]);
  useEffect(() => { void load(); void api<{ sections: Section[] }>('/api/projects/template').then((t) => setTpl(t.sections)).catch(() => undefined); }, [load]);
  // Unsaved text is kept per project until it is saved or he takes the disk version.
  useEffect(() => {
    if (r) writeDraft(r.project, text !== (r.claudeMd.text ?? '') || conflict ? { text, base } : null);
  }, [r, text, base, conflict]);

  if (!r) return <div style={{ padding: 16 }}>{msg ? <Text>{msg.text}</Text> : <Spinner size="tiny" label="Reading CLAUDE.md and memory…" />}</div>;
  const dirty = text !== (r.claudeMd.text ?? '');
  const locked = lockedReason(r.claudeMd);
  const missing = tpl.filter((s) => s.required && !hasSection(text, s));
  const addable = tpl.filter((s) => !hasSection(text, s));
  const append = (s: Section) => setText((t) => appendBlock(t, s.text.trimEnd()));

  /** Save his text. `over` is the hash of the disk version he chose to save over (Keep mine). */
  const save = async (over?: string | null) => {
    setBusy(true); setMsg(null);
    try {
      const x = await api<{ hash: string }>('/api/projects/rules/claude-md', { method: 'PUT', body: { project: r.project, text, baseHash: over === undefined ? base : over } });
      const saved = text.endsWith('\n') ? text : `${text}\n`;
      setBase(x.hash); setR((p) => (p ? { ...p, claudeMd: { state: 'ok', text: saved, hash: x.hash } } : p)); setConflict(null);
      if (saved !== text) setText(saved);
      setMsg({ intent: 'success', text: 'CLAUDE.md saved. Sessions in this project read it when they start (or after /clear).' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Changed on disk meanwhile: show what is there now next to his text and let him pick.
        let now: DiskMd | undefined = (e as ApiError & { body?: { current?: DiskMd } }).body?.current;
        try { now ??= (await fetchRules()).claudeMd; } catch (e2) { setMsg({ intent: 'error', text: (e2 as Error).message }); return; }
        // A file that is there but can't be shown is never saved over: say why (his text stays in the editor).
        if (lockedReason(now)) { setR((p) => (p ? { ...p, claudeMd: now } : p)); setConflict(null); setMsg({ intent: 'error', text: (e as Error).message }); }
        else setConflict(now);
      } else if (e instanceof ApiError && e.status === 413) {
        // His text is too long, or the file on disk grew past what this window opens: in that case it is left alone now.
        setMsg({ intent: 'error', text: e.message });
        try { const now = (await fetchRules()).claudeMd; if (lockedReason(now)) { setR((p) => (p ? { ...p, claudeMd: now } : p)); setConflict(null); } } catch { /* the message already says nothing was saved */ }
      } else setMsg({ intent: 'error', text: (e as Error).message });
    } finally { setBusy(false); }
  };
  /** Use theirs: the editor takes the disk version; his text is dropped. */
  const takeTheirs = () => {
    if (!conflict) return;
    setR((p) => (p ? { ...p, claudeMd: conflict } : p)); setText(conflict.text ?? ''); setBase(conflict.hash); setConflict(null);
    setMsg({ intent: 'success', text: 'The editor now shows the CLAUDE.md on disk.' });
  };
  const saveMemory = async () => {
    setBusy(true); setMsg(null);
    try {
      const x = await api<{ files: string[] }>('/api/projects/rules/memory', { body: { project: r.project, entries: toEntries(drafts) } });
      setDrafts([]);
      setMsg({ intent: 'success', text: `Added ${x.files.length} memory ${x.files.length === 1 ? 'entry' : 'entries'}.` });
      // Refresh the memory list only: unsaved CLAUDE.md edits stay as they are.
      try { const y = await fetchRules(); setR((p) => (p ? { ...p, memoryDir: y.memoryDir, memory: y.memory } : p)); } catch { /* the list refreshes next time */ }
    } catch (e) { setMsg({ intent: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  };

  return (
    <div ref={rootRef} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', height: '100%', minHeight: 0 }} data-testid="rules-memory">
      <div style={{ display: 'grid', gridTemplateRows: 'auto auto 1fr auto', gap: 8, padding: 12, minHeight: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Text weight="semibold" size={400}>CLAUDE.md</Text>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{r.project}/CLAUDE.md{r.claudeMd.text === null && !locked ? ' (not there yet: Save makes it)' : ''}</Text>
          <span style={{ flex: 1 }} />
          <Menu>
            <MenuTrigger disableButtonEnhancement><Button size="small" icon={<Add16Regular />} disabled={!addable.length || !!locked}>Add from main CLAUDE.md <ChevronDown12Regular /></Button></MenuTrigger>
            <MenuPopover><MenuList>{addable.map((s) => <MenuItem key={s.id} onClick={() => append(s)}>{s.title}{s.required ? ' (required)' : ''}</MenuItem>)}</MenuList></MenuPopover>
          </Menu>
          <Button size="small" appearance="primary" icon={<Save16Regular />} disabled={!dirty || busy || !!conflict || !!locked} onClick={() => void save()} data-testid="claude-md-save">Save</Button>
        </div>
        <div>
          {missing.length > 0 && !locked && (
            <MessageBar intent="warning"><MessageBarBody>
              <Warning16Filled /> Missing what every folder must carry: {missing.map((s) => s.title).join('; ')}.{' '}
              <Button size="small" appearance="transparent" onClick={() => missing.forEach(append)}>Add {missing.length === 1 ? 'it' : 'them'}</Button>
            </MessageBarBody></MessageBar>
          )}
          {locked && <MessageBar intent="warning" data-testid="claude-md-locked"><MessageBarBody>{locked}</MessageBarBody></MessageBar>}
          {conflict && (
            <MessageBar intent="warning" data-testid="claude-md-conflict"><MessageBarBody>
              CLAUDE.md changed on disk since you opened it{conflict.text === null ? ' (it is gone now)' : ''}. Yours is on the left, the one on disk on the right.{' '}
              <Button size="small" onClick={takeTheirs} disabled={busy} data-testid="claude-md-theirs">Use theirs</Button>{' '}
              <Button size="small" appearance="primary" onClick={() => void save(conflict.hash)} disabled={busy} data-testid="claude-md-mine">Keep mine and save over it</Button>
            </MessageBarBody></MessageBar>
          )}
          {msg && <MessageBar intent={msg.intent}><MessageBarBody>{msg.text}</MessageBarBody></MessageBar>}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: conflict ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)', gridTemplateRows: 'minmax(0, 1fr)', gap: 8, minHeight: 0 }}>
          <Textarea value={text} onChange={(_, d) => setText(d.value)} aria-label="CLAUDE.md" resize="none" data-testid="claude-md-text" readOnly={!!locked}
            textarea={{ ref: area, style: { height: '100%', fontFamily: tokens.fontFamilyMonospace, fontSize: 13 } }} style={{ minHeight: 0, height: '100%' }} />
          {conflict && (
            <pre data-testid="claude-md-disk" aria-label="CLAUDE.md on disk" style={{ margin: 0, padding: 8, overflow: 'auto', minHeight: 0, whiteSpace: 'pre-wrap', fontFamily: tokens.fontFamilyMonospace, fontSize: 13, borderRadius: 4, background: tokens.colorNeutralBackground3 }}>
              {conflict.text ?? '(no CLAUDE.md on disk now)'}
            </pre>
          )}
        </div>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{locked ? (dirty ? 'Not saved: this file is left alone.' : 'Left alone.') : conflict ? 'Not saved: pick Use theirs or Keep mine.' : dirty ? 'Not saved yet.' : 'Saved.'}</Text>
      </div>
      <div style={{ overflowY: 'auto', padding: 12, borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2, display: 'grid', gap: 10, alignContent: 'start' }}>
        <Slot name="rules.block" props={{ session, project }} />
        <Text weight="semibold" size={400}>Memory</Text>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{r.memoryDir}</Text>
        {r.memory.entries.length === 0 && <Text style={{ color: tokens.colorNeutralForeground3 }}>No memory entries yet.</Text>}
        {r.memory.entries.map((m) => (
          <details key={m.file} data-testid="memory-entry" data-memory-file={m.file} style={{ background: tokens.colorNeutralBackground1, borderRadius: 8, padding: '8px 10px' }}>
            <summary style={{ cursor: 'pointer' }} title={m.file}><b>{m.title ?? m.name}</b> <Badge size="small" appearance="tint">{MEMORY_TYPE_LABEL[m.type]}</Badge>{m.description && <Text size={200} style={{ display: 'block', color: tokens.colorNeutralForeground3 }}>{m.description}</Text>}</summary>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: tokens.fontFamilyMonospace, fontSize: 12, margin: '8px 0 0' }}>{m.body}</pre>
          </details>
        ))}
        <Text weight="semibold">Add to memory</Text>
        <MemoryDrafts items={drafts} onChange={setDrafts} sessionId={session.id} onError={(t) => setMsg(t ? { intent: 'error', text: t } : null)} />
        {drafts.length > 0 && <Button appearance="primary" icon={<Save16Regular />} style={{ justifySelf: 'start' }} disabled={busy || drafts.some((m) => draftProblem(m))} onClick={() => void saveMemory()} data-testid="memory-save">Save to memory</Button>}
      </div>
    </div>
  );
}
