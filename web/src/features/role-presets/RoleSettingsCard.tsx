import { useState } from 'react';
import { Radio, RadioGroup, Text, tokens } from '@fluentui/react-components';
import { ROLE_NOTE } from './text';
import { chooseRole, useRoleState } from './useRole';

/** Settings › Features, under the switch (slot settings.card): change the choice later. */
export function RoleSettingsCard() {
  const { state } = useRoleState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  return (
    <div style={{ display: 'grid', gap: 6 }} role="group" aria-label="Starting role" data-testid="role-settings">
      <RadioGroup value={state.role ?? ''} disabled={busy} aria-label="Starting role"
        onChange={(_, d) => { setBusy(true); setError(''); void chooseRole(d.value).then((e) => { if (e) setError(e); setBusy(false); }); }}>
        {state.roles.map((r) => <Radio key={r.id} value={r.id} label={`${r.label}: ${r.summary}`} />)}
      </RadioGroup>
      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{state.role === null ? 'No choice yet: the Home card asks.' : ROLE_NOTE} Choosing "Show me everything" puts back the model and permission defaults "Guide me" set, unless you changed them since.</Text>
      {error && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="role-settings-error">{error}</Text>}
    </div>
  );
}
