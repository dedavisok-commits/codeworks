import { useCallback, useEffect, useId, useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api, ApiError } from '../../lib/api';
import type { SlotProps } from '../types';
import type { Cleared, HelperFolder, HelperMemoryReport, Note } from './types';

/**
 * The Helper memory block of Rules & memory: the private note folders helpers keep between sessions, with reach, files, size,
 * last change and whether MEMORY.md is longer than Claude loads. It shows; it does not decide. Clear moves one folder to a holding
 * area kept for the days the server says, after one confirmation that lists what goes, and nothing else ever removes anything. It
 * reads only while open, and nothing here is sent to a session.
 */

const useStyles = makeStyles({
  root: { display: 'grid', gap: '6px', paddingBottom: '8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  toggle: {
    display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent',
    color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  folder: { display: 'grid', gap: '3px', padding: '6px 8px', background: tokens.colorNeutralBackground1, borderRadius: '6px', fontSize: tokens.fontSizeBase200 },
  note: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '4px 0 0' },
  confirm: { display: 'grid', gap: '4px', padding: '6px', border: `1px solid ${tokens.colorPaletteDarkOrangeBorder1}`, borderRadius: '6px' },
});

const kb = (b: number) => (b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`);
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : 'no files');
const key = (f: HelperFolder) => `${f.scope}:${f.name}`;

function Folder({ f, project, holdDays, onChanged, onReload }: { f: HelperFolder; project: string; holdDays: number; onChanged: (c: Cleared) => void; onReload: () => void }) {
  const s = useStyles();
  const [notes, setNotes] = useState<Note[] | 'loading' | string | null>(null);
  const [notesMore, setNotesMore] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState('');
  const showNotes = async () => {
    if (notes !== null) { setNotes(null); return; }
    setNotes('loading');
    try {
      const r = await api<{ notes: Note[]; more: number }>(`/api/helper-memory/notes?project=${encodeURIComponent(project)}&scope=${f.scope}&name=${encodeURIComponent(f.name)}`);
      setNotes(r.notes); setNotesMore(typeof r.more === 'number' && r.more > 0 ? r.more : 0);
    } catch (e) { setNotes(e instanceof Error ? e.message : String(e)); }
  };
  const clear = async () => {
    setErr('');
    try {
      const r = await api<Cleared>('/api/helper-memory/clear', { body: { project, scope: f.scope, name: f.name, token: f.token } });
      onChanged(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e)); setConfirming(false);
      // The folder changed (409) or is gone (404): the token on screen is stale, so look again at once.
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) onReload();
    }
  };
  return (
    <div className={s.folder} role="group" aria-label={`Helper memory of ${f.name}, ${f.scopeText}`}>
      <Text size={200}><b>{f.name}</b> <span className={s.muted}>({f.scopeText})</span></Text>
      {f.problem ? <Text size={100} className={s.muted}>{f.name} {f.problem}.</Text> : (
        <Text size={100} className={s.muted}>
          {f.count} {f.count === 1 ? 'file' : 'files'}, {kb(f.bytes)}, last changed {when(f.newest)}{f.links ? `; ${f.links} ${f.links === 1 ? 'link' : 'links'} inside, not followed` : ''}{f.truncated ? '; a very big folder, counts are partial' : ''}.
        </Text>
      )}
      {f.index?.longer && <Text size={100}>MEMORY.md is longer than the part Claude loads ({f.index.lines === null ? 'a very big file' : `${f.index.lines} lines`}, {kb(f.index.bytes)}).</Text>}
      {!f.defined && !f.problem && <Text size={100} className={s.muted}>No helper with this name was found in this project's or your helpers folders (helpers from add-ons are not looked at).</Text>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {!f.problem && <Button size="small" appearance="subtle" aria-expanded={notes !== null} onClick={() => void showNotes()}>{notes === null ? 'Show notes' : 'Hide notes'}</Button>}
        <Button size="small" appearance="subtle" onClick={() => setConfirming(true)} disabled={confirming || !f.token}>Clear</Button>
      </div>
      {notes === 'loading' && <Text size={100}>Reading...</Text>}
      {typeof notes === 'string' && notes !== 'loading' && <Text size={100} role="alert">{notes}</Text>}
      {Array.isArray(notes) && (notes.length === 0 ? <Text size={100} className={s.muted}>No .md notes at the top of this folder.</Text> : notes.map((n, i) => (
        <details key={`${i}:${n.file}`}>
          <summary style={{ cursor: 'pointer' }}>{n.file} <span className={s.muted}>({kb(n.bytes)})</span></summary>
          {n.hidden ? <Text size={100}>{n.hidden}</Text> : <pre className={s.note}>{n.text}</pre>}
        </details>
      )))}
      {Array.isArray(notes) && notesMore > 0 && <Text size={100} className={s.muted}>and {notesMore} more {notesMore === 1 ? 'note' : 'notes'} not shown (only the first 100 are read).</Text>}
      {confirming && (
        <div className={s.confirm} role="group" aria-label={`Confirm clearing ${f.name}`}>
          <Text size={200} weight="semibold">Move {f.name} aside?</Text>
          {f.scope === 'user' && <Text size={100}>These notes are used by this helper in every project, not only this one.</Text>}
          {f.tracked ? <Text size={100}>Git tracks {f.tracked} of these files, so they will show up as deleted files in Changes.</Text> : null}
          <Text size={100}>This moves {f.problem ? 'the link' : `${f.count} ${f.count === 1 ? 'file' : 'files'}${f.links ? ` and ${f.links} ${f.links === 1 ? 'link' : 'links'}` : ''} (${kb(f.bytes)})`} into CodeWorks' holding area, where it is kept {holdDays} days and then removed. Nothing else changes.</Text>
          {f.files.length > 0 && <ul style={{ margin: 0, paddingLeft: 18, maxHeight: 120, overflowY: 'auto' }} aria-label="Files that will move">{f.files.map((p) => <li key={p}><Text size={100}>{p}</Text></li>)}{f.count + f.links > f.files.length ? <li><Text size={100}>and {f.count + f.links - f.files.length} more</Text></li> : null}</ul>}
          <div style={{ display: 'flex', gap: 6 }}>
            <Button size="small" appearance="primary" onClick={() => void clear()}>Move it to the holding area</Button>
            <Button size="small" onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {err && <Text size={100} role="alert">{err}</Text>}
    </div>
  );
}

export function HelperMemory({ project }: SlotProps['rules.block']) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const [report, setReport] = useState<HelperMemoryReport | null>(null);
  const [error, setError] = useState('');
  const [held, setHeld] = useState<Cleared | null>(null);
  const read = useCallback(async () => {
    try { setReport(await api<HelperMemoryReport>(`/api/helper-memory?project=${encodeURIComponent(project)}`)); setError(''); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [project]);
  useEffect(() => { setReport(null); setError(''); setHeld(null); }, [project]);
  useEffect(() => { if (open) void read(); }, [open, read]);
  const folders = Array.isArray(report?.folders) ? report!.folders : [];
  return (
    <div className={s.root} data-testid="helper-memory">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Helper memory</Text>
        <Text size={200} className={s.muted}>notes helpers keep between sessions</Text>
      </button>
      {open && (
        <div id={bodyId} style={{ display: 'grid', gap: 6 }}>
          {error && <Text size={200} role="alert">{error}</Text>}
          {!report && !error && <Text size={200}>Reading...</Text>}
          {report && folders.length === 0 && <Text size={200} className={s.muted}>{report.note || 'No helper memory found.'}</Text>}
          {folders.map((f) => <Folder key={key(f)} f={f} project={project} holdDays={report?.holdDays ?? 30} onChanged={(c) => { setHeld(c); void read(); }} onReload={() => void read()} />)}
          {held && <Text size={100} role="status">Moved from {held.from} to {held.held}. It is kept for {report?.holdDays ?? 30} days; to undo, copy it back and name it {held.restoreAs} in {held.root}.{held.warning ? ` ${held.warning}` : ''}</Text>}
          <Text size={100} className={s.muted}>Helper notes are shown only to you here and are never sent to a session. A note that looks like it holds a key or password is hidden.</Text>
          <Button size="small" appearance="subtle" style={{ justifySelf: 'start' }} onClick={() => void read()}>Read again</Button>
        </div>
      )}
    </div>
  );
}
