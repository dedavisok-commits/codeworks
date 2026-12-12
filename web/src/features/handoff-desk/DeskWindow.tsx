import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { openHelp } from '../../help/open';
import { fmtSpan } from '../../win/parts/statusLine';
import type { WindowProps } from '../types';
import { DESK_CHANGED, headerWith, useDesk, type DeskRequest, type DeskSession } from './desk';

/**
 * The Handoff Desk window (server: server/src/features/handoff-desk/). Every request a session dropped for another
 * project with handoff_request, oldest first, in full: where it came from, where it would go, the title and the whole
 * prompt, both editable. Send puts the text as shown into the chosen session's Up next (the server checks everything again
 * first); Dismiss takes it off. With no session running in the target project, "Start a session there" opens New session
 * for that project; once the session runs it is offered under Send to. Nothing is sent on a timer, and there is no Send all: each request needs its own press.
 */

const sessionWords = (s: DeskSession) => `${s.name || s.tmux || s.id.slice(0, 8)}${s.status === 'working' ? ' (working)' : ''}`;

function RequestCard({ r, now }: { r: DeskRequest; now: number }) {
  const [title, setTitle] = useState(r.title);
  const [prompt, setPrompt] = useState(r.prompt);
  const [target, setTarget] = useState(r.sessions[0]?.id ?? '');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  // A new list from the server (another device's edit) replaces what is shown only while nothing here was changed.
  const [base, setBase] = useState({ title: r.title, prompt: r.prompt, editedAt: r.editedAt });
  // The edit the boxes' text was loaded from: every press names it, so the server refuses a press made over a newer edit.
  const [shownEdit, setShownEdit] = useState(r.editedAt);
  const edited = title !== base.title || prompt !== base.prompt;
  useEffect(() => {
    if (r.title === base.title && r.prompt === base.prompt && r.editedAt === base.editedAt) return;
    if (!edited || (title === r.title && prompt === r.prompt)) { setTitle(r.title); setPrompt(r.prompt); setShownEdit(r.editedAt); }
    setBase({ title: r.title, prompt: r.prompt, editedAt: r.editedAt });
  }, [r.title, r.prompt, r.editedAt]);
  // Boxes that come to match the request as it is now (typed back, say) are that edit: the presses name it.
  useEffect(() => {
    if (shownEdit === r.editedAt || title !== r.title || prompt !== r.prompt) return;
    setShownEdit(r.editedAt); setBase({ title: r.title, prompt: r.prompt, editedAt: r.editedAt });
  }, [title, prompt, r.title, r.prompt, r.editedAt, shownEdit]);
  // Another window saved an edit after these boxes were loaded: every press would be refused until the owner takes it.
  // Only once the list has caught up (base is the request as listed): right after this card's own Save, base and the
  // boxes are the saved edit while the list still shows the one before it, and that is no newer edit.
  const newer = shownEdit !== r.editedAt && base.editedAt === r.editedAt;
  const loadNewer = () => {
    setTitle(r.title); setPrompt(r.prompt); setShownEdit(r.editedAt);
    setBase({ title: r.title, prompt: r.prompt, editedAt: r.editedAt }); setMsg(null);
  };
  const shown = { id: r.id, addedAt: r.addedAt, ...(shownEdit !== undefined ? { editedAt: shownEdit } : {}) };
  useEffect(() => { if (!r.sessions.some((s) => s.id === target)) setTarget(r.sessions[0]?.id ?? ''); }, [r.sessions, target]);

  const act = async (what: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(what); setMsg(null);
    try { await fn(); if (done) setMsg({ text: done, kind: 'info' }); window.dispatchEvent(new Event(DESK_CHANGED)); } catch (e) {
      setMsg({ text: (e as Error).message, kind: 'error' });
      // Refused because the request changed: ask for the list again, so the newer text is offered here.
      if (e instanceof ApiError && e.status === 409) window.dispatchEvent(new Event(DESK_CHANGED));
    }
    setBusy('');
  };
  // New session for that project; once it runs it shows under Send to, and Send puts the request in its Up next (checked as always).
  const startThere = () => window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { home: true, project: r.to.projectPath } }));
  const id = `desk-${r.id}`;
  return (
    <section data-testid="desk-request" aria-labelledby={`${id}-head`} style={{ display: 'grid', gap: 6, padding: 8, borderRadius: 8, border: '1px solid var(--cw-border, #8884)' }}>
      <div id={`${id}-head`} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <b>{r.id}</b>
        <span data-testid="desk-route">From <b>{r.from.project}</b>{r.fromRunning ? '' : ' (that session has ended)'} for <b>{r.to.project}</b></span>
        <span className="grow" />
        <span title={`Dropped ${new Date(r.addedAt).toLocaleString()}; it goes by itself ${new Date(r.expiresAt).toLocaleString()} if nobody sends or dismisses it.`}>waiting {fmtSpan(now - r.addedAt)}</span>
      </div>
      <div className="files-banner info" role="note">
        This is a session&apos;s own text. Read all of it before you send it: it goes to that project&apos;s session as a prompt, as if you typed it.
        {r.masked ? ' Something in it looked like a key or a password and was masked.' : ''}
      </div>
      {newer && (
        <div className="files-banner warn" role="status" data-testid="desk-newer" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="grow">
            This request was edited in another window after you started changing it here. Save edits, Send and Dismiss are
            refused until you load the newer text. Your text stays in the boxes until then: copy anything you want to keep.
          </span>
          <button className="btn sm" data-testid="desk-load-newer" disabled={!!busy} onClick={loadNewer}>Load the newer text</button>
        </div>
      )}
      <label htmlFor={`${id}-title`}>Title</label>
      <input id={`${id}-title`} data-testid="desk-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      <label htmlFor={`${id}-prompt`}>The whole prompt</label>
      <div data-testid="desk-header" style={{ fontSize: '0.9em', opacity: 0.8 }}>Send puts this line in front of it: {headerWith(r, title)}</div>
      <textarea id={`${id}-prompt`} data-testid="desk-prompt" rows={8} value={prompt} onChange={(e) => setPrompt(e.target.value)} style={{ resize: 'vertical', fontFamily: 'inherit' }} />
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {r.sessions.length ? (
          <>
            <label htmlFor={`${id}-to`}>Send to</label>
            <select id={`${id}-to`} data-testid="desk-target" value={target} onChange={(e) => setTarget(e.target.value)}>
              {r.sessions.map((s) => <option key={s.id} value={s.id}>{sessionWords(s)}</option>)}
            </select>
            <button className="btn sm primary" data-testid="desk-send" disabled={!!busy || !target}
              aria-label={`Send ${r.id} to the chosen session's Up next`}
              onClick={() => void act('send', () => api('/api/handoff-desk/send', { body: { ...shown, session: target, title, prompt } }))}>
              Send
            </button>
          </>
        ) : (
          <>
            <span data-testid="desk-no-session">No session is running in {r.to.project}.</span>
            <button className="btn sm" data-testid="desk-start" disabled={!!busy} onClick={startThere}>Start a session there</button>
          </>
        )}
        <button className="btn sm" data-testid="desk-save" disabled={!!busy || !edited}
          onClick={() => void act('save', async () => {
            // What was kept (masked) is what the boxes show from now on.
            const out = await api<{ request?: { title?: unknown; prompt?: unknown; editedAt?: unknown } }>('/api/handoff-desk/edit', { body: { ...shown, title, prompt } });
            const t = typeof out?.request?.title === 'string' ? out.request.title : title;
            const p = typeof out?.request?.prompt === 'string' ? out.request.prompt : prompt;
            const at = typeof out?.request?.editedAt === 'number' ? out.request.editedAt : shownEdit;
            setTitle(t); setPrompt(p); setBase({ title: t, prompt: p, editedAt: at }); setShownEdit(at);
          }, 'Saved.')}>
          Save edits
        </button>
        <button className="btn sm ghost" data-testid="desk-dismiss" disabled={!!busy} aria-label={`Dismiss ${r.id}`}
          onClick={() => void act('dismiss', () => api('/api/handoff-desk/dismiss', { body: shown }))}>
          Dismiss
        </button>
      </div>
    </section>
  );
}

export default function DeskWindow({ session }: WindowProps) {
  const { requests, loaded, error, reload } = useDesk();
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const iv = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(iv); }, []);
  void session;
  return (
    <div data-testid="handoffdesk" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, height: '100%', minHeight: 0, overflow: 'auto' }}>
      <div className="files-head">
        <b className="grow">Handoff Desk</b>
        <button className="btn sm" onClick={() => void reload()}>⟳ Reload</button>
        <button className="btn sm ghost" onClick={() => openHelp('handoffdesk')}>How it works</button>
      </div>
      <p style={{ margin: 0 }}>
        Requests sessions made for other projects. Nothing goes anywhere until you press Send. It covers only requests made
        through it: Claude Code&apos;s own messages between sessions don&apos;t pass through here.
      </p>
      {error && <div className="files-banner warn" role="status">{error}</div>}
      {!loaded && !error && <div className="empty">Reading the Desk…</div>}
      {loaded && !error && !requests.length && <div className="empty" data-testid="desk-empty">No requests are waiting.</div>}
      {requests.map((r) => <RequestCard key={r.id} r={r} now={now} />)}
    </div>
  );
}
