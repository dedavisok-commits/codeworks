import { useEffect, useState } from 'react';
import type { ParsedPrompt, PromptChoice } from '../../win/parts/options';
import { answerShown, readPrompt } from '../../lib/answer';
import { api } from '../../lib/api';

/**
 * 1.x answer buttons (phone layout): show the real prompt box text and its real choices, and answer only that prompt.
 * Replaces the old blind "1 / 2 / 3 / Enter" keys.
 */
export default function PromptButtons({ tmux, active, compact }: { tmux: string; active: boolean; compact?: boolean }) {
  const [p, setP] = useState<ParsedPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!active) { setP(null); return; }
    let live = true;
    const load = () => readPrompt(tmux).then((x) => live && setP((old) => (old?.signature === x.signature ? old : x))).catch(() => undefined);
    void load();
    const h = setInterval(load, 1500);
    return () => { live = false; clearInterval(h); };
  }, [tmux, active]);
  const press = async (c: PromptChoice) => {
    if (!p) return;
    setBusy(true); setMsg('');
    try { const changed = await answerShown(tmux, p, c); if (changed) { setP(changed); setMsg('The question changed. Look again before answering.'); } }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  if (!active) return null;
  return (
    <div className="prompt-buttons" style={{ display: 'grid', gap: 6 }}>
      {p && (p.context.length > 0 || p.question) && !compact && <code style={{ whiteSpace: 'pre-wrap' }}>{[...p.context].join('\n')}</code>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {!p && <span className="muted">Reading the question…</span>}
        {p && p.choices.length === 0 && <span className="muted">Not a simple choice: answer it in the terminal.</span>}
        {/* The folder-trust question's choices have no number: they show just the label, and its "Yes" is the main one. */}
        {p?.choices.map((c) => <button key={c.key} className={`btn sm ${c.key === '1' || c.key === 'trust-yes' ? 'primary' : ''}`} disabled={busy} title={c.label} onClick={() => void press(c)}>{c.keys ? '' : `${c.key}. `}{c.label.length > 40 ? c.label.slice(0, 40) + '…' : c.label}</button>)}
        <button className="btn sm ghost" disabled={busy} title="Cancel / say no" onClick={() => void api(`/api/sessions/${encodeURIComponent(tmux)}/keys`, { body: { keys: ['Escape'] } })}>Esc</button>
        {msg && <span style={{ color: 'var(--error)', fontSize: 12 }}>{msg}</span>}
      </div>
    </div>
  );
}
