import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { insertIntoMessageBox } from '../../win/parts/messageBox';
import type { SessionView } from '../../lib/types';
import { sessionLabel } from '../../lib/sessionLabel';
import { forServer, isOlder, load, save, sessionInProject, type DiffComment, type Shown } from './store';

interface Built { text: string; chars: number; max: number; tooLong: boolean; masked: boolean; noteSecret: boolean }

const sideWord = (c: DiffComment) => (c.side === 'new' ? 'new' : 'old');
export const UP_NEXT_WORDS = 'Up next sends it as a normal message when the session is free: it waits while Claude works and while the session\'s step checklist has unticked steps.';
export const BOX_WORDS = 'The message box puts it in this session\'s Conversation window, unsent, for you to read and send.';
export const OTHER_PROJECT = "These comments are on a project this window's session doesn't work in, so they can't be sent to it. Open the Changes window of a session in this project.";

/**
 * The "Line comments (n)" bar: the project's comments waiting to be sent, Review and send (the message they make is built
 * by the server and shown in full first; then Up next or the message box, CodeWorks' existing ways in), and Clear. Sent
 * comments are taken off the list; nothing is ever typed into a session someone is using. They go only to a session working
 * in the project they were written on (the window's project can be changed by its picker or a terminal link).
 */
export default function CommentBar({ project, session, list, setList, compact, shown }: {
  project: string; session: SessionView; list: DiffComment[]; setList: (next: DiffComment[]) => boolean; compact?: boolean;
  /** The diff open now, to draw comments written on an older diff of it. */
  shown?: Shown;
}) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<{ built: Built; ids: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const dialog = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  // The review box takes the focus when it opens, and gives it back to Review and send when it closes.
  useEffect(() => {
    if (!review) return;
    dialog.current?.focus();
    const back = opener.current;
    return () => { back?.focus(); };
  }, [review]);

  if (!list.length && !msg) return null;
  const onBox = !!session.host;
  const inProject = sessionInProject(session.cwd, project);
  const anyOlder = list.some((c) => isOlder(c, shown));

  const build = async () => {
    setBusy(true); setMsg(null);
    try {
      const built = await api<Built>('/api/diff-comments/message', { body: { sessionId: session.id, project, notes: list.map(forServer) } });
      setReview({ built, ids: list.map((c) => c.id) });
    } catch (e) { setMsg({ text: (e as Error).message, kind: 'error' }); }
    finally { setBusy(false); }
  };
  /** Takes the sent comments off the list (any written meanwhile stay). */
  const done = (ids: string[], text: string) => {
    const sent = new Set(ids);
    save(project, load(project).filter((c) => !sent.has(c.id)));
    setReview(null); setOpen(false);
    setMsg({ text, kind: 'info' });
  };
  const toUpNext = async () => {
    if (!review) return;
    setBusy(true);
    try {
      const r = await api<{ job: { id: string } }>(`/api/sessions/${encodeURIComponent(session.id)}/up-next`, { body: { text: review.built.text } });
      done(review.ids, `Lined up in this session's Up next as ${r.job.id}. ${UP_NEXT_WORDS}`);
    } catch (e) { setMsg({ text: `Couldn't add it to Up next: ${(e as Error).message}`, kind: 'error' }); }
    finally { setBusy(false); }
  };
  const toBox = async () => {
    if (!review) return;
    setBusy(true);
    try {
      if (await insertIntoMessageBox(session.id, review.built.text)) done(review.ids, 'Put in the Conversation window\'s message box, not sent. Read it there and press Send.');
      else setMsg({ text: 'No Conversation window shows this session, so there is no message box to put it in. Open one, or use Add to Up next.', kind: 'error' });
    } catch (e) { setMsg({ text: (e as Error).message, kind: 'error' }); }
    finally { setBusy(false); }
  };
  const clear = () => {
    if (!window.confirm(`Delete all ${list.length} line comment${list.length === 1 ? '' : 's'} on this project without sending ${list.length === 1 ? 'it' : 'them'}?`)) return;
    setList([]); setMsg(null);
  };
  const remove = (id: string) => setList(list.filter((c) => c.id !== id));
  /** Esc closes the review box; Tab stays inside it. */
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); setReview(null); return; }
    if (e.key !== 'Tab' || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !(x as HTMLButtonElement).disabled);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  return (
    <div className="cw-dc-bar" role="region" aria-label="Line comments" data-testid="diff-comments-bar">
      {list.length > 0 && (
        <div className="cw-dc-row">
          <button className="btn sm ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="diff-comments-toggle">
            {open ? '▼' : '▶'} Line comments ({list.length})
          </button>
          {anyOlder && !compact && <span className="muted">some were written on an older diff</span>}
          <span className="grow" />
          {onBox
            ? <span className="muted">Line comments work only for sessions on this server.</span>
            : <button ref={opener} className="btn sm primary" disabled={busy || !inProject} title={inProject ? undefined : OTHER_PROJECT} onClick={() => void build()} data-testid="diff-comments-review">Review and send…</button>}
          <button className="btn sm" onClick={clear} aria-label="Delete all line comments">Clear</button>
        </div>
      )}
      {list.length > 0 && !onBox && !inProject && <div className="muted" data-testid="diff-comments-other-project">{OTHER_PROJECT}</div>}
      {open && list.length > 0 && (
        <ul className="cw-dc-list">
          {list.map((c) => (
            <li key={c.id} data-testid={`diff-comment-${c.id}`}>
              <span className="mono">{c.path}:{c.line}</span> <span className="muted">({sideWord(c)})</span>
              {isOlder(c, shown) && <span className="cw-dc-older" title="The file has changed since: the comment stays, and Claude finds the place by the quoted line">written on an older diff</span>}
              <span className="cw-dc-note">{c.note}</span>
              <button className="btn sm ghost" onClick={() => remove(c.id)} aria-label={`Delete the comment on ${c.path} line ${c.line}`}>×</button>
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">
          {msg.text}<button className="btn sm ghost" onClick={() => setMsg(null)} aria-label="Close">×</button>
        </div>
      )}
      {review && (
        <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setReview(null); }}>
          <div ref={dialog} tabIndex={-1} className="modal" role="dialog" aria-modal="true" aria-label="Send line comments" onKeyDown={keys} style={{ maxWidth: 820, width: 'calc(90vw / var(--cw-scale, 1))', outline: 'none' }} data-testid="diff-comments-dialog">
            <header>Send {review.ids.length === 1 ? 'this comment' : `these ${review.ids.length} comments`} to {sessionLabel(session)}</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>This is exactly what Claude will get, as one message:</p>
              <pre className="cw-dc-preview" data-testid="diff-comments-preview">{review.built.text}</pre>
              {review.built.noteSecret && <p className="files-banner warn" role="alert" data-testid="diff-comments-note-secret">One of your own comments looks like it holds a key or password. Your words are sent as you wrote them: check them before sending.</p>}
              {review.built.masked && <p className="muted">Something in a quoted line looked like a key or password, so it is masked.</p>}
              {review.built.tooLong
                ? <p className="files-banner warn" role="alert">It is {review.built.chars.toLocaleString()} characters, over the {review.built.max.toLocaleString()} one message can hold. Delete some comments and send the rest first.</p>
                : <p className="muted">{UP_NEXT_WORDS} {BOX_WORDS}</p>}
            </div>
            <footer>
              <button className="btn" onClick={() => setReview(null)}>Cancel</button>
              <button className="btn" disabled={busy || review.built.tooLong} onClick={() => void toBox()} data-testid="diff-comments-box">Put in the message box</button>
              <button className="btn primary" disabled={busy || review.built.tooLong} onClick={() => void toUpNext()} data-testid="diff-comments-upnext">Add to Up next</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
