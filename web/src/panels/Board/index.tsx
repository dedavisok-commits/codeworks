import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp, sessionForTmux } from '../../store/app';
import type { ProjectInfo, SessionView } from '../../lib/types';
import type { EditorHandle, SaveStatus } from './BoardEditor';
import './board.css';
import { lazyPage } from '../../lib/lazyPage';

// Self-hosted fonts/assets (copied to web/public/excalidraw-assets). Must be set before Excalidraw loads.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';
const BoardEditor = lazyPage(() => import('./BoardEditor'));
const BoardHistory = lazyPage(() => import('./BoardHistory'));
const BoardBrowser = lazyPage(() => import('./BoardBrowser'));
const FramesPanel = lazyPage(() => import('./FramesPanel'));
const Presenter = lazyPage(() => import('./Presenter'));
const StylePanel = lazyPage(() => import('./StylePanel'));
const InsertImage = lazyPage(() => import('./InsertImage'));
const ClaudeTools = lazyPage(() => import('./ClaudeTools'));
const ImportPage = lazyPage(() => import('./ImportPage'));
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import TemplatePreview from './TemplatePreview';
import type { PageCapture } from './pageImport';

if (localStorage.getItem('cw-e2e') === '1') (window as unknown as Record<string, unknown>).__cwStore = useApp; // e2e hook only

const NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
const NAME_HINT = 'Letters, digits, spaces, "-" and "_"; up to 61 characters.';

interface BoardInfo { name: string; mtime: number; size: number; hasPng: boolean }
interface Template { id: string; name: string; description: string; category?: string; scene?: { elements?: unknown[]; files?: Record<string, unknown> } }
const CATEGORY_ORDER = ['Basics', 'Wireframes', 'Diagrams', 'Planning', 'UI kit'];

const STATUS_LABEL: Record<SaveStatus, string> = {
  loading: 'Loading…', saved: 'Saved', saving: 'Saving…', dirty: 'Unsaved changes', reloaded: 'Changed on disk, reloaded', conflict: 'Changed on disk', error: 'Save failed',
};
/** The status pill always takes the width of its longest label: a change of status must never re-wrap the toolbar
 * (in a narrow window that moved the canvas a row down in the middle of drawing). */
const STATUS_WIDEST = Object.values(STATUS_LABEL).reduce((a, b) => (b.length > a.length ? b : a));

function projectOfCwd(projects: ProjectInfo[], cwd?: string): string | undefined {
  if (!cwd) return undefined;
  return projects.find((p) => cwd === p.path || cwd.startsWith(p.path + '/'))?.path;
}

/**
 * The live sessions working in a this server project, the boards' "send to" targets. A session on another box is left out:
 * its folder is a path on the box, even when it reads the same as this project's.
 */
export function liveSessionsFor(sessions: SessionView[], project: string): SessionView[] {
  return sessions.filter((s) => s.tmux && !s.host && s.status !== 'done' && (s.cwd === project || s.cwd.startsWith(project + '/')));
}

/** The project the Design page opens on: the active session's (never a box session's: its folder is on the box), else the first. */
export function defaultBoardProject(projects: ProjectInfo[], active: SessionView | undefined): string | undefined {
  return (active?.host ? undefined : projectOfCwd(projects, active?.cwd)) ?? projects[0]?.path;
}

function NameDialog({ title, initial, confirm, onClose, onSubmit, templates }: {
  title: string; initial: string; confirm: string; onClose: () => void; templates?: Template[];
  onSubmit: (name: string, template: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [tpl, setTpl] = useState('blank'); // a new board starts empty unless a template is picked
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = NAME_RE.test(name);
  const go = async (pick = tpl) => {
    if (!ok) return;
    setBusy(true); setErr('');
    try { await onSubmit(name, pick); onClose(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const dark = useApp((st) => st.settings?.theme ?? 'dark') === 'dark';
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${templates ? ' modal-wide' : ''}`} role="dialog" aria-label={title}>
        <header>{title}<button className="btn ghost" onClick={onClose} aria-label="Close">✕</button></header>
        <div className="body">
          <div className="field">
            <label htmlFor="bd-name">Board name</label>
            <input id="bd-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void go()} />
            <span className="hint">{name && !ok ? <span style={{ color: 'var(--error)' }}>{NAME_HINT}</span> : NAME_HINT} Saved as docs/design/{name || '…'}.excalidraw</span>
          </div>
          {templates && (
            <div className="field">
              <label>Start from</label>
              {[...new Set([...CATEGORY_ORDER, ...templates.map((t) => t.category ?? 'Basics')])].filter((c) => templates.some((t) => (t.category ?? 'Basics') === c)).map((cat) => (
                <div key={cat} className="tpl-cat">
                  <div className="tpl-cat-name">{cat}</div>
                  <div className="tpl-grid">
                    {templates.filter((t) => (t.category ?? 'Basics') === cat).map((t) => (
                      <button key={t.id} type="button" className={t.id === tpl ? 'on' : ''} onClick={() => setTpl(t.id)} onDoubleClick={() => { setTpl(t.id); void go(t.id); }} aria-pressed={t.id === tpl} data-template={t.id} title={t.description}>
                        <TemplatePreview id={t.id} scene={t.scene} dark={dark} />
                        <strong>{t.id === tpl ? '✓ ' : ''}{t.name}</strong><small>{t.description}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          {err && <div style={{ color: 'var(--error)' }}>{err}</div>}
        </div>
        <footer><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok || busy} onClick={() => void go()} data-testid="board-dialog-ok" title={templates ? 'Tip: double-click a template to create it straight away' : undefined}>{confirm}{templates ? ` · ${templates.find((t) => t.id === tpl)?.name ?? tpl}` : ''}</button></footer>
      </div>
    </div>
  );
}

function SendDialog({ project, name, targets, defaultTmux, onClose, onDone }: {
  project: string; name: string; targets: SessionView[]; defaultTmux: string; onClose: () => void; onDone: (m: string) => void;
}) {
  const prefix = `Look at docs/design/${name}.png and the matching docs/design/${name}.excalidraw file and `;
  const [rest, setRest] = useState('');
  const [tmux, setTmux] = useState(defaultTmux);
  const [submit, setSubmit] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  void project;
  const send = async () => {
    setBusy(true); setErr('');
    try {
      await api(`/api/sessions/${encodeURIComponent(tmux)}/input`, { body: { text: prefix + rest.trim(), submit } });
      onDone(submit ? `Sent to ${tmux}` : `Inserted into ${tmux}; press Enter in the terminal to send`);
      onClose();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Send to Claude">
        <header>Send to Claude<button className="btn ghost" onClick={onClose} aria-label="Close">✕</button></header>
        <div className="body">
          <div className="field">
            <label htmlFor="sd-target">Session</label>
            <select id="sd-target" value={tmux} onChange={(e) => setTmux(e.target.value)}>
              {targets.map((s) => <option key={s.tmux} value={s.tmux}>{s.tmux}{s.name ? ` (${s.name})` : ''} - {s.status.replace('_', ' ')}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sd-rest">Message</label>
            <div className="board-prefix">{prefix}</div>
            <textarea id="sd-rest" autoFocus rows={4} value={rest} placeholder="...turn it into a working page. Ask me if anything is unclear." onChange={(e) => setRest(e.target.value)} />
            <span className="hint">The board PNG is saved next to the .excalidraw file so Claude can look at it.</span>
          </div>
          <label className="row"><input type="checkbox" checked={submit} onChange={(e) => setSubmit(e.target.checked)} /> Send now (press Enter)</label>
          {err && <div style={{ color: 'var(--error)' }}>{err}</div>}
        </div>
        <footer><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !tmux} onClick={() => void send()}>{submit ? 'Send' : 'Insert'}</button></footer>
      </div>
    </div>
  );
}

export default function BoardPanel({ params }: { params?: Record<string, unknown> }) {
  const projects = useApp((s) => s.projects);
  const loadProjects = useApp((s) => s.loadProjects);
  const sessions = useApp((s) => s.sessions);
  const activeTmux = useApp((s) => s.activeTmux);
  const theme = useApp((s) => s.settings?.theme ?? 'dark');
  const fileVersions = useApp((s) => s.fileVersions);

  const [project, setProject] = useState<string>(typeof params?.project === 'string' ? params.project : '');
  const [boards, setBoards] = useState<BoardInfo[]>([]);
  const [name, setName] = useState<string>(typeof params?.name === 'string' ? params.name : '');
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [detail, setDetail] = useState('');
  const [templates, setTemplates] = useState<Template[]>([]);
  const [dialog, setDialog] = useState<'new' | 'rename' | 'send' | 'delete' | null>(null);
  // Board messages show inside the board (not at the bottom of the 5120 px screen); errors stay until dismissed.
  const [note, setNote] = useState<{ text: string; kind: 'info' | 'error' | 'success' } | null>(null);
  const setToast = useCallback((text: string, kind: 'info' | 'error' | 'success' = 'info') => setNote(text ? { text, kind } : null), []);
  const [listError, setListError] = useState('');
  const [full, setFull] = useState(false);
  // Right-hand side panel (one at a time); null = closed.
  const [side, setSide] = useState<'history' | 'frames' | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [presenting, setPresenting] = useState(false);
  // The live editor, for the side panels and tools (filled by BoardEditor's onApi).
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const [apiReady, setApiReady] = useState(0);
  const getApi = useCallback(() => apiRef.current, []);
  const notify = useCallback((m: string, kind?: 'info' | 'error' | 'success') => setToast(m, kind ?? (/could not|couldn't|failed|error|refused/i.test(m) ? 'error' : 'info')), [setToast]);
  const [editorRev, setEditorRev] = useState(0); // bump to reload the editor from disk (after a restore)
  const [saves, setSaves] = useState(0); // counts finished saves, so the history list refreshes
  const editor = useRef<EditorHandle>(null);
  // Full screen: the board fills the whole app window; Esc (outside text fields) or the button returns.
  useEffect(() => {
    if (!full) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]') && !document.querySelector('.excalidraw .is-editing, .excalidraw-textEditorContainer')) setFull(false); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [full]);

  useEffect(() => { if (!projects.length) void loadProjects(); }, [projects.length, loadProjects]);
  // Follow later param changes too (e.g. /cw-board from the mod opens a board in an already-open panel).
  useEffect(() => {
    if (typeof params?.project === 'string') setProject(params.project);
    if (typeof params?.name === 'string') setName(params.name);
  }, [params?.project, params?.name]);

  // A page captured in a Browser window ("To Design board"): drawn once, when this board's editor has loaded.
  const pendingCapture = useRef<{ project: string; name: string; capture: PageCapture; screenshot: boolean } | null>(null);
  const takenCapture = useRef(0);
  const [captureTick, setCaptureTick] = useState(0);
  useEffect(() => {
    const c = params?.capture as { capture?: PageCapture; includeScreenshot?: boolean } | undefined;
    const seq = typeof params?.seq === 'number' ? params.seq : 0;
    if (!c?.capture || !seq || seq <= takenCapture.current || typeof params?.project !== 'string' || typeof params?.name !== 'string') return;
    takenCapture.current = seq;
    pendingCapture.current = { project: params.project, name: params.name, capture: c.capture, screenshot: c.includeScreenshot !== false };
    setCaptureTick((n) => n + 1);
  }, [params?.seq, params?.capture, params?.project, params?.name]);
  useEffect(() => {
    const p = pendingCapture.current;
    const a = apiRef.current;
    if (!p || !a || p.project !== project || p.name !== name) return;
    pendingCapture.current = null;
    void (async () => {
      try {
        const [{ editorReady }, { placeCapture }] = await Promise.all([import('./inbox'), import('./ImportPage')]);
        await editorReady(a); // drawing before the board's own content has loaded would be overwritten by it
        const r = apiRef.current === a ? await placeCapture(a, p.capture, { screenshot: p.screenshot, isCurrent: () => apiRef.current === a }) : null;
        if (r) notify(r.message, 'success');
        else notify('The board changed before the page could be drawn on it. Send it again from the Browser window.', 'error');
      } catch (e) { notify(`Could not draw the page on the board: ${(e as Error).message}`, 'error'); }
    })();
  }, [apiReady, project, name, captureTick, notify]);

  // Default project: the active session's project (not a box session's), else the first one.
  useEffect(() => {
    if (project || !projects.length) return;
    setProject(defaultBoardProject(projects, sessionForTmux(sessions, activeTmux)) ?? '');
  }, [project, projects, sessions, activeTmux]);

  const refreshBoards = useCallback(async (select?: string) => {
    if (!project) return;
    try {
      const r = await api<{ boards: BoardInfo[] }>(`/api/boards?project=${encodeURIComponent(project)}`);
      setBoards(r.boards); setListError('');
      setName((cur) => select ?? (r.boards.some((b) => b.name === cur) ? cur : (r.boards[0]?.name ?? '')));
    } catch (e) { setListError((e as Error).message); setBoards([]); setName(''); }
  }, [project]);
  useEffect(() => { void refreshBoards(); }, [refreshBoards]);

  // Boards added or removed on disk (by Claude, git...) show up in the picker.
  const boardKeys = useMemo(() => Object.keys(fileVersions).filter((k) => k.startsWith(`${project}:docs/design/`)).map((k) => `${k}=${fileVersions[k]}`).join('|'), [fileVersions, project]);
  useEffect(() => { if (boardKeys) void refreshBoards(); }, [boardKeys, refreshBoards]);

  useEffect(() => { if (dialog === 'new' && !templates.length) api<{ templates: Template[] }>('/api/boards/templates').then((r) => setTemplates(r.templates)).catch(() => undefined); }, [dialog, templates.length]);
  useEffect(() => { if (!note || note.kind === 'error') return; const t = setTimeout(() => setNote(null), 6000); return () => clearTimeout(t); }, [note]);

  const onStatus = useCallback((s: SaveStatus, d?: string) => { setStatus(s); setDetail(d ?? ''); if (s === 'saved') setSaves((n) => n + 1); }, []);

  const targets = useMemo(() => liveSessionsFor(sessions, project), [sessions, project]);
  const defaultTarget = targets.find((s) => s.tmux === activeTmux)?.tmux ?? targets[0]?.tmux ?? '';
  const targetSessionId = targets.find((s) => s.tmux === defaultTarget)?.id;

  // Drawing inbox: Claude drops <name>.add.json next to the board; apply it when it appears and when a board opens.
  const inboxKey = `${project}:docs/design/${name}.add.json`;
  const inboxVersion = fileVersions[inboxKey] ?? 0;
  useEffect(() => {
    if (!name || !project || !apiRef.current) return;
    void import('./inbox').then((m) => m.pullInbox({ getApi, project, name, notify })).catch(() => undefined);
  }, [inboxVersion, apiReady, name, project, getApi, notify]);

  const prepareSend = async () => {
    if (!name) return;
    try {
      const ok = await editor.current?.flush();
      if (ok === false) { setToast('Resolve the "Changed on disk" conflict first.'); return; }
      const png = await editor.current!.exportPng(theme);
      await api('/api/boards/png', { body: { project, name, png } });
      setDialog('send');
    } catch (e) { setToast(`Could not export the board: ${(e as Error).message}`, 'error'); }
  };

  const q = encodeURIComponent;
  const create = async (n: string, template: string) => {
    await api('/api/boards/create', { body: { project, name: n, template } });
    await refreshBoards(n);
  };
  const rename = async (to: string) => {
    if ((await editor.current?.flush()) === false) {
      setToast('Resolve the "changed on disk" conflict (or wait for the save) before renaming.');
      return;
    }
    await api('/api/boards/rename', { body: { project, name, to } });
    await refreshBoards(to);
  };
  const remove = async () => {
    await api(`/api/boards?project=${q(project)}&name=${q(name)}`, { method: 'DELETE' });
    setDialog(null);
    await refreshBoards();
  };

  return (
    <div className={`panel${full ? ' board-full' : ''}`} data-testid="board-panel">
      <div className="panel-toolbar">
        <select aria-label="Project" value={project} onChange={(e) => { setProject(e.target.value); setName(''); }} style={{ maxWidth: 180 }}>
          {projects.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
          {project && !projects.some((p) => p.path === project) && <option value={project}>{project}</option>}
        </select>
        <select aria-label="Board" value={name} onChange={(e) => setName(e.target.value)} disabled={!boards.length} style={{ maxWidth: 220 }}>
          {!boards.length && <option value="">No boards yet</option>}
          {boards.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
        </select>
        <button className="btn sm" onClick={() => setDialog('new')} disabled={!project}>+ New board</button>
        <button className="btn sm" onClick={() => setDialog('rename')} disabled={!name}>Rename</button>
        <button className="btn sm danger" onClick={() => setDialog('delete')} disabled={!name}>Delete</button>
        <span className="grow" />
        {name && <span className={`board-status cw-steady ${status}`} data-widest={STATUS_WIDEST} role="status" title={detail}>{STATUS_LABEL[status]}</span>}
        <button className="btn sm" onClick={() => setBrowsing((b) => !b)} disabled={!project} aria-pressed={browsing} title="Every board in this project, with previews, search, duplicate and export">🗂 All boards</button>
        {name && <Suspense fallback={null}><InsertImage getApi={getApi} project={project} name={name} theme={theme} tmux={defaultTarget || undefined} notify={notify} variant="button" /></Suspense>}
        {name && <Suspense fallback={null}><ImportPage getApi={getApi} project={project} name={name} theme={theme} tmux={defaultTarget || undefined} sessionId={targetSessionId}
          notify={notify} flush={() => editor.current?.flush() ?? Promise.resolve(true)} /></Suspense>}
        <button className="btn sm" onClick={() => setSide((v) => (v === 'frames' ? null : 'frames'))} disabled={!name} aria-pressed={side === 'frames'} title="Frames: screens/pages on this board; zoom, export, present, send to Claude">▭ Frames</button>
        <button className="btn sm" onClick={() => setSide((v) => (v === 'history' ? null : 'history'))} disabled={!name} aria-pressed={side === 'history'} title="Every saved version of this board: scrub back in time and restore">🕘 History</button>
        <button className="btn sm" onClick={() => setPresenting(true)} disabled={!name} title="Present the board's frames as slides (laser pointer: L)">▶ Present</button>
        <button className="btn sm" onClick={() => setFull((f) => !f)} disabled={!name} aria-pressed={full} title={full ? 'Back to the window (Esc)' : 'Fill the whole screen with this board'}>{full ? '⤡ Exit full screen' : '⤢ Full screen'}</button>
        <button
          className="btn primary sm" onClick={() => void prepareSend()}
          disabled={!name || !targets.length}
          title={!targets.length ? 'Start or open a Claude session in this project first' : 'Save a PNG of this board and send Claude a prompt that points at it'}
        >Send to Claude</button>
      </div>

      {name && (
        <div className="panel-toolbar board-claude-row">
          <Suspense fallback={null}>
            <ClaudeTools getApi={getApi} project={project} name={name} theme={theme} tmux={defaultTarget || undefined} sessionId={targetSessionId}
              notify={notify} flush={() => editor.current?.flush() ?? Promise.resolve(true)} />
          </Suspense>
        </div>
      )}
      {name ? (
        <div className="board-body">
          <Suspense fallback={<div className="empty">Loading editor…</div>}>
            <BoardEditor key={`${project}:${name}:${editorRev}`} ref={editor} project={project} name={name} theme={theme} onStatus={onStatus}
              onApi={(a, gone) => {
                if (a) { apiRef.current = a; setApiReady((n) => n + 1); }
                else if (apiRef.current === gone) apiRef.current = null; // only the editor that is going away, never a newer one
              }}
              overlay={<Suspense fallback={null}><StylePanel getApi={getApi} project={project} name={name} theme={theme} notify={notify}
                style={{ position: 'absolute', top: 64, right: side ? 352 : 12, zIndex: 5, maxHeight: 'calc(100% - 80px)' }} /></Suspense>} />
          </Suspense>
          {side === 'frames' && (
            <Suspense fallback={<div className="board-side">Loading…</div>}>
              <div className="board-side"><FramesPanel getApi={getApi} project={project} name={name} theme={theme} tmux={defaultTarget || undefined} notify={notify} /></div>
            </Suspense>
          )}
          {browsing && (
            <Suspense fallback={null}>
              <BoardBrowser project={project} current={name || undefined} theme={theme} onOpen={(n) => { setName(n); setBrowsing(false); }} onClose={() => setBrowsing(false)}
                notify={notify} getApi={getApi} onBoardsChanged={() => void refreshBoards()} />
            </Suspense>
          )}
          {side === 'history' && (
            <Suspense fallback={<div className="board-side">Loading…</div>}>
              <div className="board-side">
                <BoardHistory project={project} name={name} refreshKey={saves} onClose={() => setSide(null)}
                  beforeRestore={async () => (await editor.current?.flush()) !== false}
                  onRestore={() => { setEditorRev((n) => n + 1); setToast('Restored. The version that was there before is kept in history too.'); }} />
              </div>
            </Suspense>
          )}
        </div>
      ) : (
        <div className="panel-body">
          <div className="empty board-empty">
            <h3>{listError ? 'Could not list boards' : 'Design boards'}</h3>
            {listError ? <p>{listError}</p> : (
              <>
                <p>A board is an Excalidraw sketch saved in your project at <code>docs/design/&lt;name&gt;.excalidraw</code>. Draw a wireframe, a data flow, or a database diagram, and Claude can read the same file.</p>
                <ul>
                  <li>Edits autosave a moment after you stop drawing.</li>
                  <li>If Claude edits the file, the board updates here live.</li>
                  <li><strong>Send to Claude</strong> saves a PNG next to the file and pastes a prompt that points at both.</li>
                </ul>
                <p><button className="btn primary" onClick={() => setDialog('new')} disabled={!project}>+ New board</button></p>
              </>
            )}
          </div>
        </div>
      )}

      {dialog === 'new' && <NameDialog title="New board" initial="" confirm="Create" templates={templates} onClose={() => setDialog(null)} onSubmit={create} />}
      {dialog === 'rename' && <NameDialog title="Rename board" initial={name} confirm="Rename" onClose={() => setDialog(null)} onSubmit={(n) => rename(n)} />}
      {dialog === 'delete' && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDialog(null)}>
          <div className="modal" role="dialog" aria-label="Delete board">
            <header>Delete board</header>
            <div className="body">Delete <strong>{name}</strong>? This removes docs/design/{name}.excalidraw and its PNG. Its version history is kept, so a board created again with the same name can restore any earlier version.</div>
            <footer><button className="btn" onClick={() => setDialog(null)}>Cancel</button><button className="btn danger" onClick={() => void remove()}>Delete</button></footer>
          </div>
        </div>
      )}
      {dialog === 'send' && <SendDialog project={project} name={name} targets={targets} defaultTmux={defaultTarget} onClose={() => setDialog(null)} onDone={setToast} />}
      {presenting && name && <Suspense fallback={null}><Presenter getApi={getApi} project={project} name={name} theme={theme} notify={notify} onClose={() => setPresenting(false)} /></Suspense>}
      {note && <div className={`board-toast ${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'} onClick={() => setNote(null)} title="Click to dismiss">{note.text}</div>}
    </div>
  );
}
