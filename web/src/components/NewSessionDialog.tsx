import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { openTerminal } from '../layout/dock';
import { PROFILE } from '../profile';

const MODELS = [
  { id: 'opus', label: 'Opus', hint: 'Most capable' },
  { id: 'sonnet', label: 'Sonnet', hint: 'Fast and strong' },
  { id: 'haiku', label: 'Haiku', hint: 'Quickest, cheapest' },
];
const MODES = [
  { id: 'manual', label: 'Ask first', hint: 'Claude asks before edits and commands (default).' },
  { id: 'acceptEdits', label: 'Accept edits', hint: 'File edits go through; commands still ask.' },
  { id: 'auto', label: 'Auto', hint: 'A safety classifier approves routine actions.' },
  { id: 'plan', label: 'Plan only', hint: 'Claude researches and plans, no changes.' },
  { id: 'bypassPermissions', label: 'Bypass', hint: 'No prompts at all. Use with care.' },
];

export default function NewSessionDialog({ onClose, initialProject, resume }: { onClose: () => void; initialProject?: string; resume?: string }) {
  const projects = useApp((s) => s.projects);
  const loadProjects = useApp((s) => s.loadProjects);
  const [project, setProject] = useState(initialProject ?? '');
  const [model, setModel] = useState('opus');
  const [mode, setMode] = useState('manual');
  const [prompt, setPrompt] = useState('');
  const [snapshot, setSnapshot] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  useEffect(() => { if (!project && projects.length) setProject(projects[0].path); }, [projects, project]);

  const start = async () => {
    setBusy(true); setError('');
    try {
      const r = await api<{ tmux: string }>('/api/sessions', { body: { project, model, permissionMode: mode, prompt: prompt.trim() || undefined, resume, snapshot } });
      openTerminal(r.tmux);
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="New Claude session">
        <header>{resume ? 'Resume session' : 'New Claude session'}<button className="btn ghost" onClick={onClose} aria-label="Close">✕</button></header>
        <div className="body">
          <div className="field">
            <label htmlFor="ns-project">Project folder</label>
            <select id="ns-project" value={project} onChange={(e) => setProject(e.target.value)}>
              {projects.map((p) => <option key={p.path} value={p.path}>{p.name} — {p.path}</option>)}
              {project && !projects.some((p) => p.path === project) && <option value={project}>{project}</option>}
            </select>
            <span className="hint">Folders under your project roots (Settings → Project roots).</span>
          </div>
          <div className="field">
            <label>Model</label>
            <div className="segmented">{MODELS.map((m) => <button key={m.id} className={model === m.id ? 'on' : ''} onClick={() => setModel(m.id)} title={m.hint}>{m.label}</button>)}</div>
          </div>
          <div className="field">
            <label>Permission mode</label>
            <div className="segmented">{MODES.map((m) => <button key={m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)} title={m.hint}>{m.label}</button>)}</div>
            <span className="hint">{MODES.find((m) => m.id === mode)?.hint}</span>
          </div>
          {!resume && (
            <div className="field">
              <label htmlFor="ns-prompt">Starting prompt <span className="muted">(optional)</span></label>
              <textarea id="ns-prompt" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What should Claude work on?" />
            </div>
          )}
          <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={snapshot} onChange={(e) => setSnapshot(e.target.checked)} style={{ marginTop: 3 }} />
            <span>
              <strong>Take a snapshot at start</strong>
              <span className="hint" style={{ display: 'block', fontSize: 12, color: 'var(--fg-3)' }}>
                {snapshot
                  ? `Claude takes a snapshot first (covers system files, not ${PROFILE.snapshotLeavesOut}).`
                  : `Skipped for this session. Claude will ask before touching anything outside ${PROFILE.snapshotLeavesOut}.`}
              </span>
            </span>
          </label>
          {error && <div style={{ color: 'var(--error)' }}>{error}</div>}
        </div>
        <footer>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!project || busy} onClick={start}>{busy ? 'Starting…' : resume ? 'Resume' : 'Start session'}</button>
        </footer>
      </div>
    </div>
  );
}
