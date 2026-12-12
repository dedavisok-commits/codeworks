import { useState } from 'react';
import { Button, Field, Input, Text } from '@fluentui/react-components';
import { HONEST, parseCeiling, standingLine } from './text';
import { fuelSet, useFuel, type AccountStatus } from './useFuel';

/**
 * The Hard fuel stop's card in Settings › Features (slot settings.card): each account's ceiling as a percent of the
 * 5-hour limit (90 until the owner changes it), and a button for none. The generic settings route is not used: a ceiling
 * is changed through the person-only route, which the server refuses from a Claude session.
 */
function AccountRow({ a, onSaved, many }: { a: AccountStatus; onSaved(): void; many: boolean }) {
  const [text, setText] = useState(a.ceiling === null ? '' : String(a.ceiling));
  const [err, setErr] = useState('');
  const save = async (value: number | null) => {
    setErr('');
    try { await fuelSet({ scope: 'account', account: a.id }, value); if (value === null) setText(''); onSaved(); } catch (e) { setErr((e as Error).message); }
  };
  const n = parseCeiling(text);
  return (
    <div style={{ display: 'grid', gap: 4 }} data-testid={`fuel-settings-${a.id}`}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'end', flexWrap: 'wrap' }}>
        <Field label={`${many ? `${a.name}: s` : 'S'}top everything at this percent of the 5-hour limit`} validationState={err ? 'error' : 'none'} validationMessage={err || undefined}>
          <Input type="number" min={1} max={100} value={text} data-testid={`fuel-ceiling-${a.id}`} onChange={(_, d) => setText(d.value)} />
        </Field>
        <Button size="small" appearance="primary" disabled={n === null || n === a.ceiling} data-testid={`fuel-ceiling-save-${a.id}`} onClick={() => void save(n)}>Save</Button>
        <Button size="small" disabled={a.ceiling === null} data-testid={`fuel-ceiling-none-${a.id}`} onClick={() => void save(null)}>No ceiling</Button>
      </div>
      <Text size={200}>{a.ceiling === null ? 'No ceiling on this account.' : standingLine(a.standing)}</Text>
    </div>
  );
}

export default function SettingsCard() {
  const { status, error, reload } = useFuel();
  if (!status) return <Text size={200}>{error ? `The fuel stop's status: ${error}` : 'Reading the fuel stop…'}</Text>;
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="fuel-settings">
      {status.accounts.map((a) => <AccountRow key={`${a.id}:${a.ceiling}`} a={a} many={status.accounts.length > 1} onSaved={() => void reload()} />)}
      <Text size={200}>Until you change it, the ceiling is {status.defaultCeiling}%. It warns when a ceiling is 80% reached. A single session can have its own in the New session dialog or the Up next window.</Text>
      <Text size={100} style={{ opacity: 0.8 }}>{HONEST}</Text>
    </div>
  );
}
