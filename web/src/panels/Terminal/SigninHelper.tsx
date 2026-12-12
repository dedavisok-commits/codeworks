import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import type { SessionView } from '../../lib/types';

/**
 * The sign-in helper: a bar over the Terminal window of a CodeWorks sign-in session (Settings ›
 * Claude accounts › Sign in, named "sign in · <account>") while Claude Code's login screen waits for a code. Open sign-in
 * page opens the address Claude Code printed (read off the screen by the server, its wrapped lines joined: only Claude's
 * own sign-in hosts); the Login code box with Paste and Send puts the code into the waiting prompt and presses Enter.
 * The code lives only in this box until it is sent: nothing keeps or logs it (server services/sessions.ts sendSigninCode).
 */

/** The name every sign-in session starts with (server services/accounts.ts SIGNIN_PREFIX). */
export const SIGNIN_PREFIX = 'sign in · ';
/** A session the helper may show for: a CodeWorks sign-in session on this box. The server checks again. */
export const isSigninSession = (s: Pick<SessionView, 'name' | 'host' | 'status'>): boolean =>
  !!s.name?.startsWith(SIGNIN_PREFIX) && !s.host && s.status !== 'done' && s.status !== 'failed';

const HOSTS = new Set(['claude.com', 'claude.ai', 'platform.claude.com']);
/** The server only gives Claude's own sign-in addresses; checked here as well before it becomes a link. */
export function safeSigninUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try { const x = new URL(u); return x.protocol === 'https:' && HOSTS.has(x.hostname) && !x.username && !x.password && !x.port ? x.href : null; } catch { return null; }
}

export interface HelperState { waiting: boolean; typed: boolean; url: string | null }
const POLL_MS = 2000;

export default function SigninHelper({ tmux }: { tmux: string }) {
  const [state, setState] = useState<HelperState | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>();
  const say = (text: string, bad = false, ms = 8000) => {
    clearTimeout(noteTimer.current);
    setNote({ text, bad });
    noteTimer.current = setTimeout(() => setNote(null), ms);
  };

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      if (stop) return;
      if (document.visibilityState === 'visible') {
        try {
          const s = await api<HelperState>(`/api/sessions/${encodeURIComponent(tmux)}/signin-helper`);
          if (!stop) setState({ waiting: !!s.waiting, typed: !!s.typed, url: safeSigninUrl(s.url) });
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) { if (!stop) setState(null); return; } // not a sign-in session: stop asking
        }
      }
      if (!stop) timer = setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => { stop = true; clearTimeout(timer); clearTimeout(noteTimer.current); };
  }, [tmux]);

  const paste = async () => {
    try { setCode((await navigator.clipboard.readText()).trim()); } catch { say('Clipboard blocked: click in the Login code box and press Ctrl+V.', true); }
  };
  const send = async () => {
    const c = code.trim();
    if (!c || busy) return;
    setBusy(true);
    try {
      await api(`/api/sessions/${encodeURIComponent(tmux)}/signin-code`, { body: { code: c } });
      setCode('');
      setState((s) => (s ? { ...s, waiting: false } : s));
      say('Login code sent. Claude Code checks it now; Settings › Claude accounts shows the new login within a few seconds.', false, 15000);
    } catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };

  if (!state?.waiting) return note ? <div className={`term-signin ${note.bad ? 'bad' : ''}`} data-testid="signin-helper-note" role="status">{note.text}</div> : null;
  return (
    <div className="term-signin" data-testid="signin-helper" role="group" aria-label="Sign in to Claude">
      <span className="term-signin-what">Claude is waiting for a login code.</span>
      {state.url
        ? <a className="btn sm primary" href={state.url} target="_blank" rel="noopener noreferrer" data-testid="signin-open">Open sign-in page ↗</a>
        : <span className="muted" data-testid="signin-no-url">The sign-in address isn't on the screen.</span>}
      <label className="term-signin-code">
        <span>Login code</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }}
          placeholder="Paste the code from the sign-in page" autoComplete="off" spellCheck={false} data-testid="signin-code" aria-label="Login code" />
      </label>
      <button type="button" className="btn sm" onClick={() => void paste()} data-testid="signin-paste">Paste</button>
      <button type="button" className="btn sm primary" disabled={!code.trim() || busy} onClick={() => void send()} data-testid="signin-send">{busy ? 'Sending…' : 'Send'}</button>
      {state.typed && <span className="muted" data-testid="signin-typed">Something is already typed at the prompt: clear it in the terminal first (Backspace).</span>}
      {note && <span className={note.bad ? 'term-signin-bad' : 'muted'} role="status" data-testid="signin-helper-note">{note.text}</span>}
    </div>
  );
}
