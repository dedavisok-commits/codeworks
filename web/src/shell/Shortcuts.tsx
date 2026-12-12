import { useEffect, useRef, useState } from 'react';
import { openPanel, openTerminal } from '../layout/dock';
import { useApp } from '../store/app';
import { useFeatureOn } from '../features/state';
import { singleKeysOff } from '../lib/a11yPrefs';

const GOTO: Record<string, { panel: string; label: string }> = {
  d: { panel: 'dashboard', label: 'Dashboard' },
  a: { panel: 'activity', label: 'Activity' },
  t: { panel: 'terminal', label: 'Terminal' },
  f: { panel: 'files', label: 'Files' },
  b: { panel: 'board', label: 'Design Board' },
  p: { panel: 'preview', label: 'Preview' },
  s: { panel: 'system', label: 'System' },
  h: { panel: 'history', label: 'Sessions (History)' },
  y: { panel: 'needsyou', label: 'Needs You' },
  ',': { panel: 'settings', label: 'Settings' },
};

const GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  { title: 'Anywhere (not while typing in a box or the terminal)', rows: [
    ['?', 'Show this cheat sheet'],
    ['N', 'New session'],
    ...Object.entries(GOTO).map(([k, v]): [string, string] => [`G then ${k.toUpperCase()}`, `Open ${v.label}`]),
    ['Esc', 'Close the open dialog'],
  ] },
  { title: 'Terminal', rows: [
    ['Ctrl+Shift+C', 'Copy selection'],
    ['Ctrl+V', 'Paste (Settings can send it to the program instead)'],
    ['Ctrl+Shift+V', 'Paste'],
    ['Ctrl+Shift+F', 'Search the scrollback'],
    ['Ctrl+=', 'Larger font'],
    ['Ctrl+-', 'Smaller font'],
    ['Ctrl+0', 'Reset font size'],
  ] },
  { title: 'Prompt panel', rows: [
    ['Ctrl+Enter', 'Send the prompt'],
    ['/', 'At the start of the box: open the command palette'],
    ['Ctrl+Up / Ctrl+Down', 'Browse prompt history (caret on the first line)'],
  ] },
];

/** The Do Anything box's key (feature do-anything, web/src/features/do-anything/): listed here only while that feature is on. */
/** Triage Run's key (feature triage-run, web/src/features/triage-run/): listed under Anywhere only while that feature is on. */
const TRIAGE_ROW: [string, string] = ['T', 'Triage Run: walk through everything waiting on you, longest wait first'];

const SEARCH_GROUP: { title: string; rows: Array<[string, string]> } = { title: 'Search (works in the message box, never inside a terminal or an open dialog)', rows: [
  ['Ctrl+K', 'Open the Do Anything box: find a project, session, window, command, Help topic or setting, and do it'],
] };

/** A modal dialog (Fluent's dialogs: New session, Choose a folder, ...). The cheat sheet isn't one, so ? still toggles it. */
const MODAL = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

export function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return true;
  // No control has the focus (the one that had it went away, e.g. a row replaced by the folder it opened) while a modal
  // dialog is open: the keys are still that dialog's, never the page's behind it.
  if (el === el.ownerDocument?.body && el.ownerDocument.querySelector(MODAL)) return true;
  // [data-keys-captured]: a surface that sends every key somewhere else (the Browser window's page, a phone's live screen).
  // [role="dialog"]: keys pressed in an open dialog are its own (a folder list's letters, a radio group's arrows); they
  // never switch the page behind it or open the cheat sheet.
  return !!el.closest?.('.xterm, .monaco-editor, [contenteditable="true"], [data-keys-captured], [role="dialog"], [role="alertdialog"]');
}

function gotoPanel(panel: string) {
  if (panel === 'terminal') {
    const st = useApp.getState();
    const live = st.sessions.find((s) => s.tmux && s.status !== 'done');
    const t = st.activeTmux ?? live?.tmux;
    if (t) { openTerminal(t); return; }
  }
  openPanel(panel);
}

/** Global single-key shortcuts and the ? cheat sheet. */
export default function Shortcuts() {
  const [open, setOpen] = useState(false);
  const pendingG = useRef(0);
  const searchOn = useFeatureOn('do-anything');
  const triageOn = useFeatureOn('triage-run');

  useEffect(() => {
    const onSheet = () => setOpen(true);
    window.addEventListener('cw-shortcuts', onSheet);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typing(e.target) && (e.target as HTMLElement).closest?.('.xterm')) return; // Esc belongs to the terminal
        if (open) { setOpen(false); return; }
        const backdrop = document.querySelector<HTMLElement>('.modal-backdrop');
        if (backdrop) backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); // dialogs close on a backdrop press
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (singleKeysOff()) return; // Settings › Accessibility (WCAG 2.1.4): the one-key shortcuts are off on this device
      // The cheat sheet is a dialog too, but ? still closes it while one of its buttons has the focus.
      if (open && k === '?' && (e.target as HTMLElement | null)?.closest?.('[data-cw-shortcuts]')) { e.preventDefault(); setOpen(false); return; }
      if (typing(e.target)) return;
      if (pendingG.current && Date.now() - pendingG.current < 1500) {
        pendingG.current = 0;
        const g = GOTO[k.toLowerCase()];
        if (g) { e.preventDefault(); setOpen(false); gotoPanel(g.panel); return; }
      }
      if (k === '?') { e.preventDefault(); setOpen((o) => !o); }
      else if (k === 'n' || k === 'N') { e.preventDefault(); window.dispatchEvent(new Event('cw-new-session')); }
      else if (k === 'g' || k === 'G') pendingG.current = Date.now();
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('cw-shortcuts', onSheet); window.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal" role="dialog" aria-label="Keyboard shortcuts" data-cw-shortcuts style={{ width: 'min(640px, 100%)' }}>
        <header>Keyboard shortcuts<button className="btn ghost" onClick={() => setOpen(false)} aria-label="Close">✕</button></header>
        <div className="body">
          {[triageOn ? { ...GROUPS[0], rows: [...GROUPS[0].rows.slice(0, 2), TRIAGE_ROW, ...GROUPS[0].rows.slice(2)] } : GROUPS[0], ...(searchOn ? [SEARCH_GROUP] : []), ...GROUPS.slice(1)].map((g) => (
            <section key={g.title}>
              <h4 style={{ margin: '0 0 6px', color: 'var(--fg-2)' }}>{g.title}</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, auto) 1fr', gap: '4px 14px', fontSize: 13 }}>
                {g.rows.map(([k, d]) => (
                  <div key={k + d} style={{ display: 'contents' }}>
                    <kbd className="mono" style={{ background: 'var(--bg-3)', border: '1px solid var(--border)', borderRadius: 4, padding: '0 6px', justifySelf: 'start' }}>{k}</kbd>
                    <span>{d}</span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <footer><span className="muted" style={{ marginRight: 'auto', fontSize: 12 }}>Press ? or Esc to close.</span><button className="btn" onClick={() => setOpen(false)}>Close</button></footer>
      </div>
    </div>
  );
}
