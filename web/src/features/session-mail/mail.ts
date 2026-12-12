import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { pageHidden } from '../../win/parts/statusLine';

/**
 * Session mail, web side: one session's notes to and from other sessions as the server lists them
 * (server/src/features/session-mail/routes.ts, POST /api/session-mail/list, person-only), and the words every part shares.
 */
/** 'hold' is not offered: nothing in CodeWorks can let a held note in yet (no Approve card); an old 'hold' reads as refuse, as on the server. */
export type Inbound = 'default' | 'refuse';
export interface MailRow {
  id: number; at: number;
  fromSession: string; fromName: string; fromProject: string;
  toSession: string; toName: string; toProject: string;
  line: string; status: 'sent' | 'failed';
}
export interface MailState { inbound: Inbound; automatic: boolean; messages: MailRow[] }

/** What each choice does, in the words the New session row, the Settings card and Status & helpers use. */
export const INBOUND_WORDS: Record<Inbound, string> = {
  default: "Claude Code's default: let them in, except that it holds a note when this session bypasses permission prompts and the sender doesn't",
  refuse: 'Refuse them all',
};
export const INBOUND_SHORT: Record<Inbound, string> = { default: "Claude Code's default", refuse: 'refused' };
/** The cost warning beside every choice. */
export const COST_WORDS = 'Each note another session delivers here starts or joins a turn, and uses your usage like a message you type.';

const INBOUNDS: readonly string[] = ['default', 'refuse'];
export const asInbound = (x: unknown): Inbound => (x === 'hold' ? 'refuse' : typeof x === 'string' && INBOUNDS.includes(x) ? x as Inbound : 'default');

/** The reply, each part checked, so a bad or partial reply shows nothing rather than breaking a window. */
export function cleanMail(r: unknown): MailState {
  const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  const list = Array.isArray(o.messages) ? o.messages : [];
  const messages = list.filter((m): m is MailRow => !!m && typeof m === 'object' && typeof (m as MailRow).id === 'number' && typeof (m as MailRow).at === 'number'
    && typeof (m as MailRow).line === 'string' && typeof (m as MailRow).fromSession === 'string' && typeof (m as MailRow).toSession === 'string');
  return { inbound: asInbound(o.inbound), automatic: o.automatic === true, messages };
}

/** How often a session's mail is asked for again while it shows. */
export const MAIL_POLL_MS = 30_000;

/** A session's mail: asked when shown, every 30 s and on Refresh; nothing while CodeWorks is out of sight. */
export function useMail(sessionId: string, skip = false): MailState | null {
  const [state, setState] = useState<MailState | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (skip || pageHidden()) return;
    const n = ++seq.current;
    try {
      const r = await api<unknown>('/api/session-mail/list', { body: { session: sessionId } });
      if (n === seq.current) setState(cleanMail(r));
    } catch { /* keep what was shown */ }
  }, [sessionId, skip]);
  useEffect(() => {
    void load();
    const h = () => void load();
    window.addEventListener('cw-refresh', h);
    const iv = setInterval(h, MAIL_POLL_MS);
    return () => { window.removeEventListener('cw-refresh', h); clearInterval(iv); };
  }, [load]);
  return state;
}

/** "to beta-1 (beta)" or "from alpha-1 (alpha)", from this session's side. */
export function otherEnd(m: MailRow, me: string): string {
  const out = m.fromSession === me;
  const name = (out ? m.toName : m.fromName) || 'a session';
  const project = out ? m.toProject : m.fromProject;
  return `${out ? 'to' : 'from'} ${name}${project ? ` (${project})` : ''}`;
}
