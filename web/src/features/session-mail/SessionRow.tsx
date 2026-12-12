import { useEffect, useState } from 'react';
import { Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import InboundChoice from './InboundChoice';
import { asInbound, type Inbound } from './mail';

/**
 * A row of the New session dialog (slot newSession.row): what happens to notes other sessions send this one. It shows
 * the Settings default until changed (and sends nothing then: the server applies that default); a choice goes to the start
 * as parts['session-mail'] = { inbound } (the server's launch part, features/session-mail/launch.ts, where the strictest
 * choice wins). When Settings says refuse, "Claude Code's default" is not offered: it would not be applied.
 */
export default function SessionRow({ value, setValue }: SlotProps['newSession.row']) {
  const given = value && typeof value === 'object' ? asInbound((value as { inbound?: unknown }).inbound) : null;
  const [choice, setChoice] = useState<Inbound>(given ?? 'default');
  const [settingsRefuse, setSettingsRefuse] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ value?: unknown }>('/api/features/session-mail/settings').then((r) => {
      const d = r && typeof r === 'object' && r.value && typeof r.value === 'object' ? asInbound((r.value as { inbound?: unknown }).inbound) : 'default';
      if (!live) return;
      setSettingsRefuse(d === 'refuse');
      if (!given || d === 'refuse') setChoice(d === 'refuse' ? 'refuse' : (given ?? d)); // shown only: with no change here, the server uses the Settings default itself
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <InboundChoice label="Notes from other sessions" value={choice} testId="mail-session-inbound" only={settingsRefuse ? ['refuse'] : undefined} onChange={(v) => { setChoice(v); setValue({ inbound: v }); }} />
      {settingsRefuse && <Text size={200} data-testid="mail-session-locked">Settings refuses notes for every new session, so this session refuses them too: New session can only make a session stricter.</Text>}
    </div>
  );
}
