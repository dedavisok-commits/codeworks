import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { publish } from '../../lib/channel';
import { useApp } from '../../store/app';
import Popover from './Popover';
import { loadHistory, pushHistory } from './history';
import './composer.css';

interface Cmd { name: string; description: string; source: string }

const MAX_TEXT_HEIGHT = 320;

export default function ComposerPanel() {
  const sessions = useApp((s) => s.sessions);
  const activeTmux = useApp((s) => s.activeTmux);
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);

  const [text, setText] = useState('');
  const [override, setOverride] = useState<string>('');
  const [noEnter, setNoEnter] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [histIdx, setHistIdx] = useState<number | null>(null);
  const draftRef = useRef('');
  const [menu, setMenu] = useState<null | 'snippets' | 'history' | 'slash'>(null);
  const [dismissed, setDismissed] = useState(false);
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState(0);
  const [cmds, setCmds] = useState<Cmd[]>([]);
  const [savingName, setSavingName] = useState<string | null>(null);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const slashBtn = useRef<HTMLButtonElement>(null);
  const snipBtn = useRef<HTMLButtonElement>(null);
  const histBtn = useRef<HTMLButtonElement>(null);

  // Live terminals: CodeWorks sessions plus any cw-* tmux session (e.g. started over SSH) that has not reported hooks yet.
  const [tmuxList, setTmuxList] = useState<Array<{ name: string; cwd: string }>>([]);
  useEffect(() => {
    let off = false;
    const poll = () => api<{ tmux: Array<{ name: string; cwd: string }> }>('/api/sessions').then((r) => { if (!off) setTmuxList(r.tmux); }).catch(() => undefined);
    void poll();
    const t = setInterval(poll, 8000);
    return () => { off = true; clearInterval(t); };
  }, [activeTmux]);
  const live = useMemo(() => {
    const out = new Map<string, { tmux: string; cwd: string }>();
    for (const t of tmuxList) out.set(t.name, { tmux: t.name, cwd: t.cwd });
    for (const v of sessions) if (v.tmux && v.status !== 'done') out.set(v.tmux, { tmux: v.tmux, cwd: v.cwd || out.get(v.tmux)?.cwd || '' });
    return [...out.values()];
  }, [sessions, tmuxList]);
  const target = (override && live.some((s) => s.tmux === override) ? override : '') || (activeTmux && live.some((s) => s.tmux === activeTmux) ? activeTmux : '') || live[0]?.tmux || '';
  const cwd = live.find((s) => s.tmux === target)?.cwd ?? '';

  // Slash commands for the target's working folder (falls back to the global list if the folder is not a project). The
  // target session goes along too: for one on another box the server answers with an empty list (this server's commands
  // are not that box's), the fallback included.
  useEffect(() => {
    let off = false;
    const sq = target ? `session=${encodeURIComponent(target)}` : '';
    const q = [cwd ? `project=${encodeURIComponent(cwd)}` : '', sq].filter(Boolean).join('&');
    api<{ commands: Cmd[] }>(`/api/commands${q ? `?${q}` : ''}`)
      .catch(() => (cwd ? api<{ commands: Cmd[] }>(`/api/commands${sq ? `?${sq}` : ''}`) : { commands: [] as Cmd[] }))
      .then((r) => { if (!off) setCmds(r.commands); })
      .catch(() => undefined);
    return () => { off = true; };
  }, [cwd, target]);

  // Auto-grow up to a maximum.
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(MAX_TEXT_HEIGHT, Math.max(56, ta.scrollHeight + 2))}px`;
  }, [text]);

  // Typing "/" at the start opens the palette; the query is the first word.
  const typed = /^\/\S*$/.exec(text.split('\n')[0]) && !text.includes('\n') ? text.slice(1) : null;
  const slashOpen = menu === 'slash' || (typed !== null && !dismissed && menu === null);
  const query = (menu === 'slash' ? filter : typed ?? '').toLowerCase();
  const matches = useMemo(() => {
    if (!slashOpen) return [];
    const q = query.replace(/^\//, '');
    const scored = cmds.filter((c) => c.name.slice(1).toLowerCase().includes(q) || (q.length > 2 && c.description.toLowerCase().includes(q)));
    scored.sort((a, b) => Number(!a.name.slice(1).toLowerCase().startsWith(q)) - Number(!b.name.slice(1).toLowerCase().startsWith(q)) || a.name.localeCompare(b.name));
    return scored.slice(0, 60);
  }, [slashOpen, query, cmds]);
  useEffect(() => { setSel(0); }, [query, slashOpen]);

  const insertAtCaret = useCallback((s: string, replaceLeadingSlash = false) => {
    const ta = taRef.current;
    if (replaceLeadingSlash) { setText(s); setHistIdx(null); requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(s.length, s.length); }); return; }
    const start = ta?.selectionStart ?? text.length;
    const end = ta?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + s + text.slice(end);
    setText(next); setHistIdx(null);
    requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(start + s.length, start + s.length); });
  }, [text]);

  const pickCommand = (c: Cmd) => {
    if (menu === 'slash') insertAtCaret(c.name + ' ');
    else insertAtCaret(c.name + ' ', true);
    setMenu(null); setFilter('');
  };

  const send = async () => {
    if (!target || !text.trim() || busy) return;
    setBusy(true); setMsg(null);
    try {
      await api(`/api/sessions/${target}/input`, { body: { text, submit: !noEnter } });
      setHistory((h) => pushHistory(h, text));
      setText(''); setHistIdx(null);
      setMsg({ ok: true, text: noEnter ? `Inserted into ${target.replace(/^cw-/, '')} (not submitted)` : `Sent to ${target.replace(/^cw-/, '')}` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally { setBusy(false); }
  };

  const browse = (dir: -1 | 1) => {
    if (!history.length) return;
    let idx = histIdx;
    if (idx === null) { if (dir === 1) return; draftRef.current = text; idx = history.length; }
    idx += dir;
    if (idx >= history.length) { setHistIdx(null); setText(draftRef.current); return; }
    idx = Math.max(0, idx);
    setHistIdx(idx); setText(history[idx]);
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashOpen && matches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => (i + 1) % matches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => (i - 1 + matches.length) % matches.length); return; }
      if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') { e.preventDefault(); pickCommand(matches[sel]); return; }
    }
    if (e.key === 'Escape' && slashOpen) { e.preventDefault(); setDismissed(true); setMenu(null); return; }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); return; }
    if (e.ctrlKey && e.key === 'ArrowUp') {
      const ta = e.currentTarget;
      if (!ta.value.slice(0, ta.selectionStart).includes('\n')) { e.preventDefault(); browse(-1); }
    } else if (e.ctrlKey && e.key === 'ArrowDown' && histIdx !== null) {
      const ta = e.currentTarget;
      if (!ta.value.slice(ta.selectionEnd).includes('\n')) { e.preventDefault(); browse(1); }
    }
  };

  const snippets = settings?.snippets ?? [];
  const writeSnippets = async (next: Array<{ name: string; text: string }>) => {
    try { await saveSettings({ snippets: next }); publish({ t: 'settings' }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const commitSnippet = async () => {
    const name = (savingName ?? '').trim();
    if (!name || !text.trim()) return;
    await writeSnippets([...snippets.filter((s) => s.name !== name), { name, text }]);
    setSavingName(null);
    setMsg({ ok: true, text: `Saved snippet “${name}”` });
  };

  const hint = !target ? 'No session to send to. Start one with “+ New session”.' : 'Ctrl+Enter to send';

  return (
    <div className="panel composer" aria-label="Prompt composer">
      <div className="panel-toolbar">
        <label className="row" title="Which Claude session receives the prompt">
          <span className="muted" style={{ fontSize: 12 }}>To</span>
          <select aria-label="Target session" value={target} onChange={(e) => setOverride(e.target.value)} disabled={!live.length} style={{ maxWidth: 220 }}>
            {!live.length && <option value="">(no live sessions)</option>}
            {live.map((s) => <option key={s.tmux} value={s.tmux}>{s.tmux.replace(/^cw-/, '')}{s.tmux === activeTmux ? ' (active)' : ''}</option>)}
          </select>
        </label>
        <button ref={slashBtn} className="btn sm" title="Slash commands, skills and plugins" aria-label="Slash commands" onClick={() => { setMenu(menu === 'slash' ? null : 'slash'); setFilter(''); }}>/</button>
        <button ref={snipBtn} className="btn sm" title="Saved snippets" onClick={() => setMenu(menu === 'snippets' ? null : 'snippets')}>Snippets ▾</button>
        <button ref={histBtn} className="btn sm" title="Recent prompts (Ctrl+Up / Ctrl+Down in the box)" onClick={() => setMenu(menu === 'history' ? null : 'history')}>History ▾</button>
        <span className="grow" />
        {savingName === null
          ? <button className="btn sm" disabled={!text.trim()} title="Save the current text as a reusable snippet" onClick={() => setSavingName('')}>Save as snippet</button>
          : (
            <span className="row">
              <input autoFocus aria-label="Snippet name" placeholder="Snippet name" value={savingName} onChange={(e) => setSavingName(e.target.value)} style={{ width: 130 }}
                onKeyDown={(e) => { if (e.key === 'Enter') void commitSnippet(); if (e.key === 'Escape') setSavingName(null); }} />
              <button className="btn sm primary" disabled={!savingName.trim()} onClick={() => void commitSnippet()}>Save</button>
              <button className="btn sm ghost" onClick={() => setSavingName(null)}>Cancel</button>
            </span>
          )}
      </div>

      <div className="cmp-body">
        <textarea
          ref={taRef} className="cmp-text" aria-label="Prompt" value={text} rows={3}
          placeholder="Write a prompt for Claude. Type / for commands and skills. Ctrl+Enter sends."
          onChange={(e) => { setText(e.target.value); setDismissed(false); setHistIdx(null); }}
          onKeyDown={onKey}
        />
      </div>

      <div className="cmp-foot">
        <button className="btn primary" disabled={!target || !text.trim() || busy} onClick={() => void send()} title={target ? 'Send to the selected session (Ctrl+Enter)' : 'Start a session first'}>
          {busy ? 'Sending…' : noEnter ? 'Insert' : 'Send'}
        </button>
        <label className="row" style={{ fontSize: 12 }} title="Paste the text into the session but do not press Enter, so you can edit it there">
          <input type="checkbox" checked={noEnter} onChange={(e) => setNoEnter(e.target.checked)} /> Insert without Enter
        </label>
        <span className="cmp-hint" role="status" style={msg ? { color: msg.ok ? 'var(--working)' : 'var(--error)' } : undefined}>{msg ? msg.text : hint}</span>
      </div>

      {slashOpen && (
        <Popover anchor={menu === 'slash' ? slashBtn.current : taRef.current} onClose={() => { setMenu(null); setDismissed(true); }} label="Slash commands">
          {menu === 'slash' && (
            <input autoFocus aria-label="Filter commands" placeholder="Filter commands…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: '100%', marginBottom: 4 }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => (matches.length ? (i + 1) % matches.length : 0)); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => (matches.length ? (i - 1 + matches.length) % matches.length : 0)); }
                else if (e.key === 'Enter' && matches[sel]) { e.preventDefault(); pickCommand(matches[sel]); }
                else if (e.key === 'Escape') { e.preventDefault(); setMenu(null); taRef.current?.focus(); }
              }} />
          )}
          {!matches.length && <div className="cmp-empty">{cmds.length ? 'No matching command.' : 'Loading commands…'}</div>}
          {matches.map((c, i) => (
            <button key={c.name} role="option" aria-selected={i === sel} className={`cmp-item ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onMouseDown={(e) => { e.preventDefault(); pickCommand(c); }} data-cmd={c.name}>
              <span className="nm">{c.name}</span><span className="ds">{c.description}</span><span className="src">{c.source}</span>
            </button>
          ))}
        </Popover>
      )}

      {menu === 'snippets' && (
        <Popover anchor={snipBtn.current} onClose={() => setMenu(null)} label="Snippets">
          {!snippets.length && <div className="cmp-empty">No snippets yet. Write a prompt and press “Save as snippet”.</div>}
          {snippets.map((s) => (
            <div key={s.name} className="row">
              <button className="cmp-item grow" role="option" title={s.text} data-snippet={s.name} onClick={() => { insertAtCaret(s.text); setMenu(null); }}>
                <span className="nm">{s.name}</span><span className="ds">{s.text.replace(/\s+/g, ' ')}</span>
              </button>
              <button className="btn sm ghost cmp-del" aria-label={`Delete snippet ${s.name}`} title="Delete this snippet" onClick={() => void writeSnippets(snippets.filter((x) => x.name !== s.name))}>✕</button>
            </div>
          ))}
        </Popover>
      )}

      {menu === 'history' && (
        <Popover anchor={histBtn.current} onClose={() => setMenu(null)} label="Prompt history">
          {!history.length && <div className="cmp-empty">Prompts you send appear here (last 200, kept in this browser).</div>}
          {[...history].reverse().slice(0, 60).map((h, i) => (
            <button key={i} className="cmp-item" role="option" title={h} onClick={() => { setText(h); setHistIdx(null); setMenu(null); taRef.current?.focus(); }}>
              <span className="ds" style={{ color: 'var(--fg)' }}>{h.replace(/\s+/g, ' ').slice(0, 140)}</span>
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}
