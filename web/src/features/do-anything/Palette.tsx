import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { isTestBrowser } from '../../lib/testRuns';
import { useApp } from '../../store/app';
import { searchHelp, type HelpContent } from '../../help/format';
import { lastUsedAll, type PastSession } from '../../win/parts/actions';
import { sessionLabel } from '../../lib/sessionLabel';
import { activeSheet, VIEW_KINDS_AZ, VIEWS } from '../../win/workbook';
import { useOfferedKinds } from '../../win/kindFeature';
import { useFeatures } from '../state';
import { realActions } from './realActions';
import { buildRows, hiddenLeftOut, KIND_HEADINGS, shortTitle, type Actions, type Ctx, type HelpHit, type Row } from './sources';

/** How long to wait after the last key before asking for past conversations (the same search Home uses). */
export const PAST_PAUSE_MS = 700;

/**
 * The Do Anything box: one line to type in and one list that fills as you type. Up and Down move, Enter does the
 * highlighted row, Esc closes. Every row says what it will do first. Nothing runs on a held-down Enter. The rows are built
 * by sources.ts from lists the page already holds; this draws them and asks for the two things that are not loaded yet
 * (each project's Continue last, once, and the past-conversation search, after a pause).
 */
export default function Palette({ onClose, actions }: { onClose: (restoreFocus: boolean) => void; actions?: Actions }) {
  const [query, setQuery] = useState('');
  // The highlighted row is remembered by its id, not its place: rows that arrive later (Continue last, Help, past
  // conversations) or drop out never change which row Enter does.
  const [selId, setSelId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const sessions = useApp((a) => a.sessions);
  const projects = useApp((a) => a.projects);
  const showHidden = useApp((a) => a.showHidden);
  const info = useFeatures();
  const kinds = useOfferedKinds(VIEW_KINDS_AZ, { role: false });
  const act = useMemo(() => actions ?? realActions(), [actions]);

  // Each project's Continue last: one request, when the box opens.
  const [lastByProject, setLast] = useState<Record<string, PastSession | null> | null | undefined>(undefined);
  useEffect(() => { let live = true; void lastUsedAll().then((r) => { if (live) setLast(r); }); return () => { live = false; }; }, []);

  // Help's text loads on the first look, not with the page.
  const [help, setHelp] = useState<HelpContent | null>(null);
  useEffect(() => { let live = true; void import('../../help/content').then((m) => { if (live) setHelp(m.content); }).catch(() => undefined); return () => { live = false; }; }, []);
  const q = query.trim();
  const helpHits = useMemo<HelpHit[]>(() => (help && q ? searchHelp(q, help.topics, help.glossary?.terms ?? []).slice(0, 6).map((h) => ({ kind: h.kind, id: h.id, title: h.title, snippet: shortTitle(h.snippet, 110) })) : []), [help, q]);

  // Past conversations, after a pause in typing; an older answer never overwrites a newer question.
  const [past, setPast] = useState<{ q: string; rows: PastSession[] }>({ q: '', rows: [] });
  const testBrowser = isTestBrowser();
  useEffect(() => {
    if (q.length < 3) return;
    let live = true;
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ limit: '8', q });
      if (!testBrowser) qs.set('tests', 'hide');
      if (showHidden) qs.set('showHidden', '1');
      void api<{ sessions: PastSession[] }>(`/api/history?${qs}`).then((r) => { if (live) setPast({ q, rows: Array.isArray(r?.sessions) ? r.sessions : [] }); }).catch(() => undefined);
    }, PAST_PAUSE_MS);
    return () => { live = false; clearTimeout(t); };
  }, [q, showHidden, testBrowser]);

  const sheet = activeSheet();
  const sheetSession = sheet ? sessions.find((s) => s.id === sheet.sessionId) : undefined;
  const ctx: Ctx = {
    query: q, projects, sessions, showHidden, testBrowser, sessionLabel,
    sheetLabel: sheet ? (sheetSession ? sessionLabel(sheetSession) : sheet.tmux ?? 'the open session') : null,
    kinds: kinds.map((k) => ({ kind: k, label: VIEWS[k].label })),
    features: (info ?? []).map((f) => ({ id: f.id, title: f.title, switchable: f.switchable, on: f.on, group: f.group, problem: !!f.problem })),
    lastByProject, past: past.q === q ? past.rows : [], helpHits, act,
  };
  const rows = useMemo(() => buildRows(ctx), [q, projects, sessions, showHidden, kinds, info, lastByProject, past, helpHits, act, sheet?.sessionId]);
  const found = rows.findIndex((r) => r.id === selId);
  const at = found >= 0 ? found : 0; // the first row only when the picked one is gone (or none was picked yet)
  const current: Row | undefined = rows[at];
  // Lock the first row as soon as there is one, so a row inserted ahead of it later does not take its place.
  useEffect(() => { if (rows.length && found < 0) setSelId(rows[0].id); }, [rows, found]);
  const left = hiddenLeftOut(ctx);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const run = (row: Row | undefined) => {
    if (!row) return;
    if (row.disabledWhy) { setNote(row.disabledWhy); return; }
    onClose(false); // the row takes the person elsewhere: the focus is not sent back to where it was
    void Promise.resolve().then(() => row.run()).catch((e: Error) => alert(`${row.title}: ${e.message || 'that did not work'}`));
  };
  const move = (to: number) => { const r = rows[Math.max(0, Math.min(rows.length - 1, to))]; if (r) setSelId(r.id); setNote(''); };
  // On the dialog itself, so the keys keep working wherever inside the box the focus is (a click on a heading or a disabled row).
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // an input method is composing: Enter and the arrows are its own
    if (e.key === 'ArrowDown') { e.preventDefault(); move(at + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(at - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) run(current); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); }
    else if (e.key === 'Tab') { e.preventDefault(); inputRef.current?.focus(); } // the box is one control: the focus stays in it
  };

  useEffect(() => { document.getElementById(`cw-pal-${at}`)?.scrollIntoView?.({ block: 'nearest' }); }, [at]);

  let n = -1;
  return (
    <div className="modal-backdrop" style={{ placeItems: 'start center', paddingTop: 'calc(12dvh / var(--cw-scale, 1))' }} onMouseDown={(e) => e.target === e.currentTarget && onClose(true)}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Do anything" data-cw-palette data-testid="do-anything" style={{ width: 'min(680px, 100%)' }}
        onKeyDown={onKey} onMouseDown={(e) => { if (e.target !== inputRef.current) e.preventDefault(); }}>
        <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
          <input
            ref={inputRef} value={query} onChange={(e) => { setQuery(e.target.value); setSelId(null); setNote(''); }}
            role="combobox" aria-expanded={rows.length > 0} aria-controls={rows.length > 0 ? 'cw-pal-list' : undefined} aria-autocomplete="list" aria-activedescendant={current ? `cw-pal-${at}` : undefined}
            aria-label="Search projects, sessions, windows, commands, Help and settings" placeholder="Type what you want to do or find…" data-testid="do-anything-input"
            style={{ width: '100%', fontSize: 16, padding: '8px 10px', background: 'var(--bg-3)', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8 }}
          />
        </div>
        <div className="body" id="cw-pal-list" role="listbox" aria-label="Results" style={{ padding: '6px 8px', gap: 2, maxHeight: 'calc(55dvh / var(--cw-scale, 1))', overflow: 'auto' }}>
          {KIND_HEADINGS.map(([kind, heading]) => {
            const mine = rows.filter((r) => r.kind === kind);
            if (!mine.length) return null;
            return (
              <div key={kind} role="group" aria-label={heading}>
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--fg-2)', padding: '8px 8px 2px' }}>{heading}</div>
                {mine.map((r) => {
                  const i = ++n;
                  const on = i === at;
                  return (
                    <div
                      key={r.id} id={`cw-pal-${i}`} role="option" aria-selected={on} aria-disabled={r.disabledWhy ? true : undefined} data-testid="do-anything-row"
                      onMouseMove={() => on || setSelId(r.id)} onClick={() => run(r)}
                      style={{ padding: '6px 10px', borderRadius: 6, cursor: 'pointer', background: on ? 'var(--bg-3)' : 'transparent', outline: on ? '1px solid var(--accent, #3b82f6)' : 'none', opacity: r.disabledWhy ? 0.6 : 1 }}
                    >
                      <div style={{ fontSize: 14 }}>{r.title}{r.hint && r.kind !== 'help' && <span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>{r.hint}</span>}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{r.does}</div>
                      {r.hint && r.kind === 'help' && <div className="muted" style={{ fontSize: 11, opacity: 0.8 }}>{r.hint}</div>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {!rows.length && <div className="muted" style={{ padding: 14 }} role="status">{q ? 'Nothing matches. Try one word, such as "files", "theme" or a project name.' : 'Type to search.'}</div>}
        <footer style={{ justifyContent: 'space-between', fontSize: 12 }}>
          <span className="muted" role="status">{note || (left ? `${left} hidden ${left === 1 ? 'session is' : 'sessions are'} left out. Pick "Show hidden sessions" to include them.` : '')}</span>
          <span className="muted">Up and Down choose · Enter does it · Esc closes</span>
        </footer>
      </div>
    </div>
  );
}
