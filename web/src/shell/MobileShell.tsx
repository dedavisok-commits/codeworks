import { Suspense, useEffect, useState } from 'react';
import { PANEL_BY_ID } from '../panels/registry';
import { useApp } from '../store/app';
import { forYou } from '../lib/testRuns';

const TABS = [
  { id: 'terminal', label: 'Terminal', icon: '⌨' },
  { id: 'needsyou', label: 'Needs you', icon: '!' },
  { id: 'composer', label: 'Prompt', icon: '✎' },
  { id: 'activity', label: 'Activity', icon: '≡' },
  { id: 'more', label: 'More', icon: '☰' },
];
const MORE = ['dashboard', 'files', 'history', 'board', 'preview', 'system', 'settings'];

/** Phone layout (<700px): one panel at a time with a bottom tab bar. */
export default function MobileShell() {
  const [tab, setTab] = useState('terminal');
  const [params, setParams] = useState<Record<string, unknown> | undefined>();
  const sessions = useApp((s) => s.sessions);
  useApp((s) => s.showHidden); // forYou reads it: draw again when it changes
  const needs = forYou(sessions).filter((x) => x.status === 'needs_input').length;
  useEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent).detail as { id: string; params?: Record<string, unknown> }; setTab(d.id); setParams(d.params); };
    window.addEventListener('cw-open-panel', h);
    return () => window.removeEventListener('cw-open-panel', h);
  }, []);
  const def = tab === 'more' ? null : PANEL_BY_ID[tab];
  const C = def?.component;
  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        {C ? (
          <Suspense fallback={<div className="empty">Loading…</div>}><C params={params} /></Suspense>
        ) : (
          <div className="panel"><div className="panel-body" style={{ display: 'grid', gap: 8 }}>
            <button className="btn primary" style={{ padding: 14 }} onClick={() => window.dispatchEvent(new Event('cw-new-session'))}>+ New session</button>
            {MORE.map((id) => (
              <button key={id} className="btn" style={{ padding: 14, justifyContent: 'flex-start' }} onClick={() => setTab(id)}>
                {PANEL_BY_ID[id].icon} {PANEL_BY_ID[id].title}<span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>{PANEL_BY_ID[id].help}</span>
              </button>
            ))}
          </div></div>
        )}
      </div>
      <nav style={{ display: 'flex', borderTop: '1px solid var(--border)', background: 'var(--bg-2)' }}>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-current={tab === t.id}
            style={{ flex: 1, minHeight: 56, border: 0, background: tab === t.id ? 'var(--bg-3)' : 'transparent', color: tab === t.id ? 'var(--accent)' : 'var(--fg-2)', display: 'grid', placeItems: 'center', gap: 2, fontSize: 11, position: 'relative' }}>
            <span style={{ fontSize: 18 }}>{t.icon}</span>{t.label}
            {t.id === 'needsyou' && needs > 0 && <span className="badge" style={{ position: 'absolute', top: 6, right: '22%' }}>{needs}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}
