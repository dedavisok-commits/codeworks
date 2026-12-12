import { useState } from 'react';
import type { SlotProps } from '../types';
import { fmtSpan } from '../../win/parts/statusLine';
import { INBOUND_SHORT, otherEnd, useMail, type MailRow } from './mail';

/** One note as a line: when, which way, the other session, and its first line quoted as data (never acted on). */
export function MailLine({ m, me, now }: { m: MailRow; me: string; now: number }) {
  return (
    <li data-testid="mail-row" style={{ listStyle: 'none', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'baseline' }}>
      <span style={{ opacity: 0.8 }}>{fmtSpan(now - m.at)} ago</span>
      <b>{otherEnd(m, me)}</b>
      {m.status === 'failed' && <span>(the send failed)</span>}
      <q style={{ fontStyle: 'italic', overflowWrap: 'anywhere' }}>{m.line || '(no text)'}</q>
    </li>
  );
}

/**
 * The Conversation window's Session mail strip (slot conversation.strip): drawn only when this session sent or received a
 * note from another session, or was started refusing them. One line with the latest note; Show opens the list.
 * It never sends, approves or refuses anything.
 */
export default function MailStrip({ session }: SlotProps['conversation.strip']) {
  const mail = useMail(session.id, !!session.host);
  const [open, setOpen] = useState(false);
  if (!mail || (!mail.messages.length && mail.inbound === 'default')) return null;
  const now = Date.now();
  const last = mail.messages[0];
  return (
    <div data-testid="mail-strip" role="region" aria-label="Session mail" style={{ display: 'grid', gap: 4, padding: '4px 8px', fontSize: '0.9em' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <b>Session mail</b>
        {mail.inbound !== 'default' && <span data-testid="mail-inbound">Notes from other sessions: {INBOUND_SHORT[mail.inbound]}</span>}
        {last && <span className="grow" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Latest {otherEnd(last, session.id)}: “{last.line}”</span>}
        {mail.messages.length > 0 && (
          <button className="btn sm ghost" aria-expanded={open} data-testid="mail-show" onClick={() => setOpen((x) => !x)}>
            {open ? 'Hide' : `Show all ${mail.messages.length}`}
          </button>
        )}
      </div>
      {open && <ul style={{ margin: 0, padding: 0, display: 'grid', gap: 2 }}>{mail.messages.map((m) => <MailLine key={m.id} m={m} me={session.id} now={now} />)}</ul>}
    </div>
  );
}
