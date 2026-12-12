import { useEffect, useState } from 'react';
import { Button, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { heldLine, HONEST, WATCH_MS } from './text';

/**
 * The Conversation window's strip for a handoff the cold-start check looked at (slot conversation.strip): what it found, and for a
 * fresh clear it held, Ask Claude to fix it (the ordinary Send, one turn, only on the press) and Clear anyway. Warnings are shown
 * without holding anything. Nothing once the handoff was carried on.
 */
export default function CheckStrip({ session }: SlotProps['conversation.strip']) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [asked, setAsked] = useState(false);
  const h = session.handoff;
  const c = h?.check;
  // A rewritten file is a new look: the earlier ask is over.
  useEffect(() => { setAsked(false); }, [c?.mtime]);
  if (!h || !c || h.next || h.fresh?.state === 'done' || h.fresh?.state === 'clearing') return null;
  const blocks = Array.isArray(c.blocks) ? c.blocks : [];
  const warns = Array.isArray(c.warns) ? c.warns : [];
  if (!blocks.length && !warns.length) return null;
  const fresh = h.mode === 'fresh';
  // Held only while the fresh clear is still waiting: not after it failed, was done or carried on, and not after the day it is watched.
  const waiting = fresh && (!h.fresh || h.fresh.state === 'waiting') && Date.now() - h.askedAt <= WATCH_MS;
  const held = waiting && blocks.length > 0 && c.override !== true;
  const version = { session: session.id, mtime: c.mtime, size: c.size };
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setErr(''); try { await f(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <div data-testid="handoff-check" style={{ display: 'grid', gap: 6, padding: '8px 12px', borderLeft: '4px solid #d97706' }}>
      {blocks.length > 0 && <Text weight="semibold" data-testid="handoff-check-held">{held ? heldLine(blocks) : `The handoff file has problems: ${blocks.join('; ')}.${c.override ? ' You chose to clear anyway.' : ''}`}</Text>}
      {warns.length > 0 && (
        <div data-testid="handoff-check-warns"><Text size={200}>Worth a look (nothing is held for these):</Text><ul style={{ margin: 0, paddingLeft: 20 }}>{warns.map((w, i) => <li key={i}><Text size={200}>{w}</Text></li>)}</ul></div>
      )}
      <Text size={200}>{HONEST}</Text>
      {blocks.length > 0 && !fresh && <Text size={200}>This is a notice only: nothing is cleared in this mode.</Text>}
      {blocks.length > 0 && fresh && !waiting && <Text size={200}>The clear is no longer waiting, so there is nothing to choose here.</Text>}
      {held && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button size="small" appearance="primary" disabled={busy || !session.tmux || asked} data-testid="handoff-check-fix"
            onClick={() => void act(async () => { await api('/api/handoff-check/fix', { body: version }); setAsked(true); })}>
            {asked ? 'Asked Claude to fix it' : 'Ask Claude to fix it'}
          </Button>
          <Button size="small" disabled={busy} data-testid="handoff-check-anyway" onClick={() => void act(() => api('/api/handoff-check/override', { body: version }))}>Clear anyway</Button>
        </div>
      )}
      {err && <Text size={200} role="alert">{err}</Text>}
    </div>
  );
}
