import { useState } from 'react';
import { Button, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import InboundChoice from './InboundChoice';
import { asInbound, type Inbound } from './mail';

/** Session mail's card in Settings › Features (slot settings.card): the default for new sessions. */
export default function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const [choice, setChoice] = useState<Inbound>(asInbound(value && typeof value === 'object' ? (value as { inbound?: unknown }).inbound : undefined));
  const [msg, setMsg] = useState('');
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="mail-settings">
      <InboundChoice label="Notes from other sessions, for new sessions" value={choice} testId="mail-settings-inbound" onChange={(v) => { setChoice(v); setMsg(''); }} />
      <Text size={200}>Refuse here holds for every new session. New session can only make one session stricter, never looser. Sessions CodeWorks starts in the folders of sessions machines run, and helper copies under .claude/worktrees/, always refuse them.</Text>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button appearance="primary" data-testid="mail-settings-save" onClick={() => void save({ inbound: choice }).then((e) => setMsg(e ?? 'Saved.'))}>Save</Button>
        {msg && <Text size={200} role="status">{msg}</Text>}
      </div>
    </div>
  );
}
