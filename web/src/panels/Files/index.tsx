import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { monaco } from './monaco';
import './files.css';
import { api, ApiError } from '../../lib/api';
import { useApp, sessionForTmux } from '../../store/app';
import { claudeEditing, localSession, projectFor, resolveOpen } from './logic';
import { setPasteTarget, onScreen } from '../../lib/clipboard';
import RestorePoints from './RestorePoints';
import { Slot, SlotBoundary, useSlotEntries } from '../../features/Slot';
import { usePresenting } from '../../features/projector/store';

interface Entry { name: string; type: 'dir' | 'file'; size: number; mtime: number; link?: boolean }
interface FileData { path: string; content: string; mtime: number; size: number; binary: boolean; tooLarge: boolean; language: string }
interface GitFile { path: string; index: string; worktree: string; from?: string }
interface Status { repo: boolean; branch: string | null; ahead: number; behind: number; files: GitFile[] }
interface Commit { hash: string; short: string; author: string; date: string; subject: string }
interface CommitDetail { hash: string; subject: string; author: string; date: string; body: string; files: Array<{ status: string; path: string; from?: string }> }
interface DiffData { original: string; modified: string; binary: boolean; tooLarge: boolean; language: string }
type View = { kind: 'none' } | { kind: 'file' } | { kind: 'diff'; path: string; from?: string; staged: boolean; hash?: string; status: string };

const enc = encodeURIComponent;
/** The tab key of a feature's entry in slot changes.tab. */
const featureTabKey = (e: { feature: string; label: string }): `feature:${string}` => `feature:${e.feature}:${e.label}`;
const letter = (f: GitFile) => (f.index === '?' ? '?' : f.worktree && f.worktree !== ' ' ? f.worktree : f.index);

export default function FilesPanel({ params }: { params?: Record<string, unknown> }) {
  const presenting = usePresenting(); // Projector layout: the project is the session's own, and the list of projects is not drawn
  const projects = useApp((s) => s.projects);
  const settings = useApp((s) => s.settings);
  const sessions = useApp((s) => s.sessions);
  const activeTmux = useApp((s) => s.activeTmux);
  const events = useApp((s) => s.events);
  const fileVersions = useApp((s) => s.fileVersions);
  const loadProjects = useApp((s) => s.loadProjects);
  const activeSess = localSession(sessionForTmux(sessions, activeTmux)); // a box session's folder is on the box
  // The session whose window this is (params.sessionId, given by the Files and Changes windows), else the active terminal's:
  // what features' parts of this window (slots changes.*) are handed.
  const hostSession = useApp((s) => (typeof params?.sessionId === 'string' ? s.sessions.find((x) => x.id === params.sessionId) : undefined)) ?? activeSess;
  const featureTabs = useSlotEntries('changes.tab');

  const [project, setProject] = useState('');
  // A tab a feature adds (slot changes.tab) is named `feature:<id>:<label>`.
  const [tab, setTab] = useState<'files' | 'changes' | 'commits' | 'restore' | `feature:${string}`>(() => (params?.tab === 'changes' || params?.tab === 'commits' || params?.tab === 'restore' ? params.tab : 'files'));
  useEffect(() => { if (tab.startsWith('feature:') && (!hostSession || !featureTabs.some((e) => featureTabKey(e) === tab))) setTab('files'); }, [tab, featureTabs, hostSession]);
  /** Bumped by ⟳ Refresh: the Restore points tab reloads its list. */
  const [restoreSeq, setRestoreSeq] = useState(0);
  const [dirs, setDirs] = useState<Record<string, Entry[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [file, setFile] = useState<FileData | null>(null);
  const [view, setView] = useState<View>({ kind: 'none' });
  const [edit, setEdit] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [warn, setWarn] = useState(false);
  const [diskChanged, setDiskChanged] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [branches, setBranches] = useState<{ current: string | null; branches: Array<{ name: string; remote: boolean }> }>({ current: null, branches: [] });
  const [commits, setCommits] = useState<Commit[]>([]);
  const [openCommit, setOpenCommit] = useState<CommitDetail | null>(null);
  const [diff, setDiff] = useState<DiffData | null>(null);
  /** The diff editor showing `diff` (handed to slot changes.diff); null while none is mounted. */
  const [diffEd, setDiffEd] = useState<MonacoEditor.IStandaloneDiffEditor | null>(null);
  useEffect(() => { if (!diff) setDiffEd(null); }, [diff]);
  const [line, setLine] = useState<{ n: number; seq: number } | null>(null);
  const [editorSeq, setEditorSeq] = useState(0);

  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const textRef = useRef('');
  const projectRef = useRef('');
  projectRef.current = project;
  const fileRef = useRef<FileData | null>(null);
  fileRef.current = file;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const theme = settings?.theme === 'light' ? 'vs' : 'vs-dark';
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  // ---- project selection ----
  useEffect(() => { if (!projects.length) void loadProjects(); }, [projects.length, loadProjects]);
  // The session this panel is for: its worksheet's (params.cwd), else the active terminal's.
  const sessionCwd = (typeof params?.cwd === 'string' && params.cwd) || activeSess?.cwd || '';
  // A session in its own copy of the project (own-copies feature): its files and changes are the copy's, not the project's.
  const copyPath = !params?.path && hostSession?.ownCopy?.path ? hostSession.ownCopy.path : null;
  const fromSession = copyPath ?? (sessionCwd ? projectFor(projects, sessionCwd) : null);
  // A folder missing from the project list at hand is checked against a fresh list once (not arrived yet after a
  // reload, or a project made a moment ago) before it counts as a folder that isn't a project.
  const [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    if (!sessionCwd || fromSession || checked === sessionCwd) return;
    let live = true;
    void loadProjects().finally(() => { if (live) setChecked(sessionCwd); });
    return () => { live = false; };
  }, [sessionCwd, fromSession, checked, loadProjects]);
  // A session whose folder isn't in a project (a folder session): its files stay closed here, and the
  // panel never shows another project in their place. A project picked by hand, or a terminal link into one, still opens.
  const notProject = !!sessionCwd && !fromSession && checked === sessionCwd;
  // Follow the session's project until the user picks one by hand.
  const userPicked = useRef(false);
  useEffect(() => {
    if (!projects.length || params?.path) return;
    if (dirtyRef.current) return; // never switch away from unsaved edits automatically
    if (fromSession && (!userPicked.current || presenting)) { if (fromSession !== project) setProject(fromSession); return; }
    if (!project && !sessionCwd) setProject(projects[0].path); // no session at all: the first project
  }, [project, projects, fromSession, sessionCwd, params?.path, presenting]);

  // ---- tree ----
  const loadDir = useCallback(async (proj: string, rel: string) => {
    try {
      const r = await api<{ entries: Entry[] }>(`/api/files/tree?project=${enc(proj)}&path=${enc(rel)}`);
      if (projectRef.current === proj) setDirs((d) => ({ ...d, [rel]: r.entries }));
    } catch (e) { fail(e); }
  }, []);
  useEffect(() => {
    setDirs({}); setExpanded({}); setFile(null); setView({ kind: 'none' }); setEdit(false); setDirty(false); setStatus(null); setCommits([]); setOpenCommit(null); setDiff(null);
    if (!project) return;
    void loadDir(project, '');
    api<typeof branches>(`/api/git/branches?project=${enc(project)}`).then(setBranches).catch(() => setBranches({ current: null, branches: [] }));
  }, [project, loadDir]);

  const toggleDir = (rel: string) => {
    const open = !expanded[rel];
    setExpanded((x) => ({ ...x, [rel]: open }));
    if (open && !dirs[rel]) void loadDir(project, rel);
  };

  // ---- opening files ----
  const openFile = useCallback(async (proj: string, rel: string, ln?: number, force = false) => {
    if (!force && dirtyRef.current && !window.confirm('Discard unsaved changes to the open file?')) return;
    try {
      const f = await api<FileData>(`/api/files/read?project=${enc(proj)}&path=${enc(rel)}`);
      setFile(f); textRef.current = f.content;
      setView({ kind: 'file' }); setEdit(false); setDirty(false); setWarn(false); setDiskChanged(false); setConflict(false); setMsg(null);
      if (ln) setLine({ n: ln, seq: Date.now() });
    } catch (e) { fail(e); }
  }, []);

  // Terminal links and other callers: params {cwd, path, line}
  const lastParams = useRef<unknown>(null);
  const openPathRef = useRef<string | undefined>(undefined);
  openPathRef.current = file?.path;
  useEffect(() => {
    if (!params?.path || lastParams.current === params || !projects.length) return;
    lastParams.current = params;
    const t = resolveOpen(params as { cwd?: string; path?: string; line?: number }, projects);
    if (!t) { setMsg({ text: `${String(params.path)} is not inside a known project`, kind: 'error' }); return; }
    if (dirtyRef.current) {
      // Never reload away unsaved edits: a link to the file being edited keeps the edits; anything else asks first.
      if (t.project === projectRef.current && t.rel === openPathRef.current) {
        setMsg({ text: `Kept your unsaved edits to ${t.rel}${t.line ? ` (link pointed at line ${t.line})` : ''}. Save or discard them to reload.`, kind: 'info' });
        return;
      }
      if (!window.confirm('Discard unsaved changes to the open file?')) return;
    }
    setProject(t.project); setTab('files');
    // Expand every ancestor so the file is visible in the tree.
    const parts = t.rel.split('/').slice(0, -1);
    const anc = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    setTimeout(() => {
      setExpanded(Object.fromEntries(anc.map((a) => [a, true])));
      void loadDir(t.project, '');
      anc.forEach((a) => void loadDir(t.project, a));
      void openFile(t.project, t.rel, t.line, true);
    }, 0);
  }, [params, projects, loadDir, openFile]);

  // Reveal the requested line once the editor has the file.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !line || view.kind !== 'file' || !file) return;
    const n = Math.min(line.n, ed.getModel()?.getLineCount() ?? line.n);
    const t = setTimeout(() => {
      ed.revealLineInCenter(n); ed.setPosition({ lineNumber: n, column: 1 });
      const dec = ed.createDecorationsCollection([{ range: new monaco.Range(n, 1, n, 1), options: { isWholeLine: true, className: 'cw-line-hit' } }]);
      setTimeout(() => dec.clear(), 3000);
    }, 60);
    return () => clearTimeout(t);
  }, [line, file, view.kind, editorSeq]);

  // ---- saving ----
  const save = useCallback(async (force = false) => {
    const f = fileRef.current;
    if (!f || !projectRef.current) return;
    try {
      const r = await api<{ mtime: number; size: number }>('/api/files/write', { method: 'PUT', body: { project: projectRef.current, path: f.path, content: textRef.current, baseMtime: f.mtime, force } });
      setFile({ ...f, content: textRef.current, mtime: r.mtime, size: r.size });
      setDirty(false); setConflict(false); setDiskChanged(false);
      setMsg({ text: `Saved ${f.path}`, kind: 'info' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true); else fail(e);
    }
  }, []);
  const saveRef = useRef(save);
  saveRef.current = save;

  // ---- git data ----
  const loadStatus = useCallback(async () => {
    if (!project) return;
    try { setStatus(await api<Status>(`/api/git/status?project=${enc(project)}`)); } catch (e) { fail(e); }
  }, [project]);
  const loadCommits = useCallback(async () => {
    if (!project) return;
    try { setCommits((await api<{ commits: Commit[] }>(`/api/git/log?project=${enc(project)}&limit=50`)).commits); } catch (e) { fail(e); }
  }, [project]);
  useEffect(() => { if (tab === 'changes') void loadStatus(); if (tab === 'commits') void loadCommits(); }, [tab, loadStatus, loadCommits]);

  const showDiff = useCallback(async (v: Extract<View, { kind: 'diff' }>) => {
    if (dirtyRef.current && !window.confirm('Discard unsaved changes to the open file?')) return;
    setEdit(false); setDirty(false);
    setView(v); setDiff(null);
    const qs = `project=${enc(project)}&path=${enc(v.path)}${v.from ? `&from=${enc(v.from)}` : ''}${v.hash ? `&hash=${v.hash}` : `&staged=${v.staged ? 1 : 0}`}`;
    try { setDiff(await api<DiffData>(`/api/git/diff?${qs}`)); } catch (e) { fail(e); }
  }, [project]);

  const showCommit = async (hash: string) => {
    if (openCommit?.hash === hash) { setOpenCommit(null); return; }
    try { setOpenCommit(await api<CommitDetail>(`/api/git/show?project=${enc(project)}&hash=${hash}`)); } catch (e) { fail(e); }
  };

  // ---- refresh + live updates ----
  const refresh = useCallback(async () => {
    if (!project) return;
    setMsg(null);
    setRestoreSeq((n) => n + 1);
    await Promise.all(['', ...Object.keys(expanded).filter((k) => expanded[k])].map((d) => loadDir(project, d)));
    void loadStatus();
    if (tab === 'commits') void loadCommits();
    const f = fileRef.current;
    if (f && !dirtyRef.current && view.kind === 'file') void openFile(project, f.path, undefined, true);
    else if (f && dirtyRef.current) setDiskChanged(true);
    if (view.kind === 'diff') void showDiff(view);
  }, [project, expanded, loadDir, loadStatus, loadCommits, tab, view, openFile, showDiff]);

  const verKey = file ? `${project}:${file.path}` : '';
  const fileVer = fileVersions[verKey] ?? 0;
  const lastVer = useRef(fileVer);
  useEffect(() => {
    if (fileVer === lastVer.current) return;
    lastVer.current = fileVer;
    const f = fileRef.current;
    if (!f) return;
    if (dirtyRef.current) setDiskChanged(true); else void openFile(projectRef.current, f.path, undefined, true);
  }, [fileVer, openFile]);

  // ---- derived ----
  const abs = file ? `${project}/${file.path}` : '';
  const busy = useMemo(() => claudeEditing(activeSess, events, abs), [activeSess, events, abs]);
  const showWarn = busy && (warn || edit);
  const toggleEdit = () => {
    if (edit) {
      if (dirty && !window.confirm('Discard unsaved changes?')) return;
      if (file) { textRef.current = file.content; editorRef.current?.setValue(file.content); }
      setEdit(false); setDirty(false); return;
    }
    if (busy && !warn) { setWarn(true); return; }
    setEdit(true); setWarn(false);
  };

  const renderTree = (rel: string, depth: number): React.ReactNode => (dirs[rel] ?? []).map((e) => {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.type === 'dir') {
      return (
        <div key={p}>
          <div className="files-row" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => toggleDir(p)} data-testid={`dir-${p}`}>
            <span className="caret">{expanded[p] ? '▼' : '▶'}</span><span className="ellipsis">{e.name}</span>
          </div>
          {expanded[p] && renderTree(p, depth + 1)}
        </div>
      );
    }
    return (
      <div key={p} className={`files-row${file?.path === p && view.kind === 'file' ? ' sel' : ''}`} style={{ paddingLeft: 8 + depth * 14 + 18 }} onClick={() => void openFile(project, p)} data-testid={`file-${p}`} title={`${p} (${e.size} bytes)`}>
        <span className="ellipsis">{e.name}</span>
      </div>
    );
  });

  const diffSel = view.kind === 'diff' ? view : null;
  const featureTab = featureTabs.find((e) => featureTabKey(e) === tab);

  const tabBar = (
    <div className="files-tabs" role="tablist">
      {(['files', 'changes', 'commits', 'restore'] as const).map((t) => (
        <button key={t} className={tab === t ? 'on' : ''} role="tab" aria-selected={tab === t} onClick={() => {
          // The Restore points tab takes the whole window, so an open editor closes: never lose unsaved edits silently.
          if (t === 'restore' && tab !== 'restore' && dirtyRef.current) {
            if (!window.confirm('Discard unsaved changes to the open file?')) return;
            setEdit(false); setDirty(false); setView({ kind: 'none' });
          }
          setTab(t);
        }}>
          {t === 'files' ? 'Files' : t === 'changes' ? `Changes${status?.files.length ? ` (${status.files.length})` : ''}` : t === 'commits' ? 'Commits' : 'Restore points'}
        </button>
      ))}
      {hostSession && featureTabs.map((e) => {
        const key = featureTabKey(e);
        return <button key={key} className={tab === key ? 'on' : ''} role="tab" aria-selected={tab === key} data-feature={e.feature} onClick={() => setTab(key)}>{e.label}</button>;
      })}
    </div>
  );

  return (
    // data-unsaved: the window's menu › Move to asks first, since unsaved edits don't survive the move.
    <div className="files" data-unsaved={dirty ? 'true' : undefined}>
      <div className="panel-toolbar">
        <select value={project} onChange={(e) => {
          if (dirtyRef.current && !window.confirm('Discard unsaved changes to the open file?')) return;
          userPicked.current = true; setProject(e.target.value);
        }} title="Project" aria-label="Project" data-testid="project-select" disabled={presenting}>
          {!project && <option value="">Choose a project…</option>}
          {projects.filter((p) => !presenting || p.path === project).map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
          {copyPath && hostSession?.ownCopy && <option value={copyPath}>{projects.find((p) => p.path === hostSession.ownCopy?.project)?.name ?? 'project'}: own copy {hostSession.ownCopy.branch}</option>}
        </select>
        <select value={branches.current ?? ''} onChange={() => undefined} title="Branches (read-only here; switch branches in the terminal)" aria-label="Branches" disabled={!branches.branches.length}>
          {!branches.branches.length && <option value="">no branches</option>}
          {branches.branches.map((b) => <option key={b.name} value={b.name}>{b.remote ? `remote: ${b.name}` : b.name}</option>)}
        </select>
        {status && (status.ahead > 0 || status.behind > 0) && <span className="muted" title="Compared with upstream">↑{status.ahead} ↓{status.behind}</span>}
        <span className="grow" />
        <button className="btn sm" onClick={() => void refresh()} title="Reload the tree, git state and the open file">⟳ Refresh</button>
      </div>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" onClick={() => setMsg(null)}>×</button></div>}
      {notProject && !project ? (
        <div className="empty" data-testid="not-a-project" style={{ margin: 'auto', maxWidth: 560 }}>
          <h3>This folder isn't a project</h3>
          <p>This session works in <span className="mono" style={{ overflowWrap: 'anywhere' }}>{sessionCwd}</span>, which isn't in a project folder, so its files and changes aren't shown here. Pick a project above to look at one of those instead.</p>
        </div>
      ) : featureTab && hostSession ? (
        // A tab a feature added: it takes the whole window, as Restore points does.
        <div className="files-main"><div className="files-side">{tabBar}</div>
          <div className="files-view"><SlotBoundary title={featureTab.title} resetKey={tab}><featureTab.render cwd={project} session={hostSession} /></SlotBoundary></div></div>
      ) : tab === 'restore' ? (
        project ? <RestorePoints folder={project} tabs={tabBar} theme={theme} fontSize={settings?.fontSize ?? 13} refreshSeq={restoreSeq} />
          : <div className="files-main"><div className="files-side">{tabBar}<div className="empty">Pick a project above.</div></div></div>
      ) : <div className="files-main">
        <div className="files-side">
          {tabBar}
          <div className="files-list">
            {tab === 'files' && (project ? (dirs[''] ? (dirs[''].length ? renderTree('', 0) : <div className="empty">This folder is empty.</div>) : <div className="empty">Loading…</div>) : <div className="empty">Pick a project above.</div>)}
            {tab === 'changes' && hostSession && project && <Slot name="changes.banner" props={{ cwd: project, session: hostSession }} />}
            {/* Beside Commit: this window has no Commit button yet, so features' actions sit above the changed files, where it will go. */}
            {tab === 'changes' && hostSession && project && status?.repo && status.files.length > 0 && <Slot name="changes.commitAction" props={{ cwd: project, session: hostSession, files: status.files.map((f) => f.path) }} />}
            {tab === 'changes' && (!status ? <div className="empty">Loading…</div> : !status.repo ? <div className="empty"><h3>Not a git repository</h3>Git changes appear here once the project is a repo.</div> : !status.files.length ? <div className="empty"><h3>No uncommitted changes</h3>Files Claude or you edit will show up here.</div> :
              status.files.map((f) => (
                <div key={f.path} className={`files-row${diffSel && !diffSel.hash && diffSel.path === f.path ? ' sel' : ''}`} data-testid={`change-${f.path}`}
                  onClick={() => void showDiff({ kind: 'diff', path: f.path, from: f.from, staged: !!f.index && f.index !== '?' && !f.worktree, status: letter(f) })}>
                  <span className={`st ${letter(f) === '?' ? 'q' : letter(f)}`} title={`index ${f.index || '-'}, worktree ${f.worktree || '-'}`}>{letter(f)}</span>
                  <span className="ellipsis">{f.from ? `${f.from} → ${f.path}` : f.path}</span>
                </div>
              )))}
            {tab === 'commits' && (!commits.length ? <div className="empty"><h3>No commits</h3>Recent commits appear here.</div> : commits.map((c) => (
              <div key={c.hash}>
                <div className={`files-row${openCommit?.hash === c.hash ? ' sel' : ''}`} onClick={() => void showCommit(c.hash)} data-testid={`commit-${c.short}`} style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 0 }}>
                  <span className="ellipsis" style={{ maxWidth: '100%' }}>{c.subject}</span>
                  <span className="sub"><span className="mono">{c.short}</span> · {c.author} · {c.date}</span>
                </div>
                {openCommit?.hash === c.hash && openCommit.files.map((f) => (
                  <div key={f.path} className={`files-row${diffSel?.hash === c.hash && diffSel.path === f.path ? ' sel' : ''}`} style={{ paddingLeft: 22 }}
                    onClick={() => void showDiff({ kind: 'diff', path: f.path, from: f.from, staged: false, hash: c.hash, status: f.status })}>
                    <span className={`st ${f.status}`}>{f.status}</span><span className="ellipsis">{f.path}</span>
                  </div>
                ))}
              </div>
            )))}
          </div>
        </div>

        <div className="files-view">
          {view.kind === 'none' && (
            <div className="empty" style={{ margin: 'auto', maxWidth: 420 }}>
              <h3>Files and changes</h3>
              <p>Pick a file on the left to read it. Use <b>Changes</b> to see what is uncommitted (click a file for a side-by-side diff) and <b>Commits</b> for history. Click a file path in the terminal to open it here at the right line.</p>
            </div>
          )}

          {view.kind === 'file' && file && (
            <>
              <div className="files-head">
                <b className="mono ellipsis grow" title={abs}>{file.path}{dirty ? ' ●' : ''}</b>
                <span className="muted">{file.language}</span>
                {!file.binary && !file.tooLarge && <>
                  <button className={`btn sm${edit ? ' primary' : ''}`} onClick={toggleEdit} data-testid="edit-toggle">{edit ? 'Stop editing' : 'Edit'}</button>
                  {edit && <button className="btn sm primary" disabled={!dirty} onClick={() => void save()} title="Ctrl+S" data-testid="save">Save</button>}
                </>}
              </div>
              {showWarn && (
                <div className="files-banner warn" role="alert" data-testid="claude-warning">
                  <span>Claude is working on this file right now. Your edit could overwrite its changes, or Save may hit a conflict.</span>
                  {!edit && <button className="btn sm" onClick={() => { setEdit(true); setWarn(false); }}>Edit anyway</button>}
                  {!edit && <button className="btn sm ghost" onClick={() => setWarn(false)}>Cancel</button>}
                </div>
              )}
              {diskChanged && <div className="files-banner info">This file changed on disk. <button className="btn sm" onClick={() => void openFile(project, file.path, undefined, true)}>Reload (discard my edits)</button></div>}
              {file.binary && <div className="empty">Binary file ({file.size} bytes). It can't be shown as text.</div>}
              {file.tooLarge && <div className="empty">File is too large to open here ({(file.size / 1048576).toFixed(1)} MB; the limit is 2 MB).</div>}
              {!file.binary && !file.tooLarge && (
                <div className="files-editor" data-testid="editor">
                  <Editor
                    path={`${project}/${file.path}`} language={file.language} value={file.content} theme={theme}
                    options={{ readOnly: !edit, minimap: { enabled: false }, automaticLayout: true, fontSize: settings?.fontSize ?? 13, scrollBeyondLastLine: false, renderWhitespace: 'selection' }}
                    onChange={(v) => { textRef.current = v ?? ''; if (edit) setDirty((v ?? '') !== fileRef.current?.content); }}
                    onMount={(ed) => {
                      editorRef.current = ed; setEditorSeq((n) => n + 1);
                      // Clipboard history pastes at the editor's cursor (only while editing; a read-only file can't take it).
                      ed.onDidFocusEditorText(() => setPasteTarget({
                        label: 'the file editor',
                        usable: () => !ed.getRawOptions().readOnly && onScreen(ed.getDomNode()),
                        focus: () => ed.focus(),
                        insert: (t) => { ed.focus(); const sel = ed.getSelection(); return !!sel && ed.executeEdits('clipboard-history', [{ range: sel, text: t, forceMoveMarkers: true }]); },
                      }));
                      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current());
                    }}
                  />
                </div>
              )}
            </>
          )}

          {view.kind === 'diff' && (
            <>
              <div className="files-head">
                <b className="mono ellipsis grow">{view.hash ? `${view.hash.slice(0, 7)} · ` : ''}{view.from ? `${view.from} → ` : ''}{view.path}</b>
                {!view.hash && status?.files.find((f) => f.path === view.path && f.index && f.index !== '?' && f.worktree) && (
                  <span className="seg">
                    <button className={view.staged ? '' : 'on'} onClick={() => void showDiff({ ...view, staged: false })}>Unstaged</button>
                    <button className={view.staged ? 'on' : ''} onClick={() => void showDiff({ ...view, staged: true })}>Staged</button>
                  </span>
                )}
                <span className="muted">{view.hash ? 'commit vs its parent' : view.staged ? 'staged vs HEAD' : 'working tree vs index'}</span>
              </div>
              {!diff && <div className="empty">Loading diff…</div>}
              {diff && (diff.binary || diff.tooLarge) && <div className="empty">{diff.binary ? 'Binary file: no text diff.' : 'File too large to diff here.'}</div>}
              {diff && !diff.binary && !diff.tooLarge && diffEd && hostSession && project && (
                <Slot name="changes.diff" props={{ cwd: project, session: hostSession, editor: diffEd,
                  diff: { path: view.path, ...(view.from ? { from: view.from } : {}), ...(view.hash ? { hash: view.hash } : {}), staged: view.staged, original: diff.original, modified: diff.modified } }} />
              )}
              {diff && !diff.binary && !diff.tooLarge && (
                <div className="files-editor" data-testid="diff-editor">
                  <DiffEditor
                    original={diff.original} modified={diff.modified} language={diff.language} theme={theme}
                    originalModelPath={`diff-orig:${view.hash ?? (view.staged ? 's' : 'u')}:${view.from ?? view.path}`}
                    modifiedModelPath={`diff-mod:${view.hash ?? (view.staged ? 's' : 'u')}:${view.path}`}
                    keepCurrentOriginalModel keepCurrentModifiedModel
                    options={{ readOnly: true, renderSideBySide: true, automaticLayout: true, minimap: { enabled: false }, fontSize: settings?.fontSize ?? 13, originalEditable: false }}
                    onMount={(ed) => setDiffEd(ed)}
                  />
                </div>
              )}
            </>
          )}
        </div>
      </div>}

      {conflict && (
        <div className="modal-backdrop" role="dialog" aria-label="Save conflict">
          <div className="modal">
            <header>Save conflict</header>
            <div className="body"><p style={{ margin: 0 }}>{file?.path} changed on disk after you opened it (Claude or another program probably edited it). Saving now would overwrite those changes.</p></div>
            <footer>
              <button className="btn" onClick={() => setConflict(false)}>Cancel</button>
              <button className="btn" onClick={() => file && void openFile(project, file.path, undefined, true)}>Reload from disk (discard mine)</button>
              <button className="btn danger" onClick={() => void save(true)} data-testid="overwrite">Overwrite</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
