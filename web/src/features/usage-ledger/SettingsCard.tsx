import { useState } from 'react';
import { Field, Input, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';

/**
 * The usage ledger's card in Settings › Features (slot settings.card): how many days of daily totals are kept. The server checks
 * the value (server/src/features/usage-ledger/settings.ts) and its plain error shows under the field.
 */
interface Value { keepDays: number }
const DEFAULTS: Value = { keepDays: 90 };

export default function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const v: Value = { ...DEFAULTS, ...(value && typeof value === 'object' ? value as Partial<Value> : {}) };
  const [days, setDays] = useState(String(v.keepDays));
  const [err, setErr] = useState('');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="ledger-settings">
      <Field label="Keep daily totals for (days, 7 to 730)" validationState={err ? 'error' : 'none'} validationMessage={err || undefined}>
        <Input
          type="number" min={7} max={730} value={days} data-testid="ledger-keep-days"
          onChange={(_, d) => setDays(d.value)}
          onBlur={() => {
            const n = Number(days);
            if (!Number.isInteger(n)) { setErr('A whole number of days, please'); return; }
            if (n !== v.keepDays) void save({ keepDays: n }).then((e) => setErr(e ?? ''));
            else setErr(''); // the saved number again: nothing to save, and no old error left under it
          }}
        />
      </Field>
      <Text size={200}>Only sessions started after this is turned on report. They send Claude Code's usage numbers to this CodeWorks only; prompts and what Claude answers are never asked for.</Text>
    </div>
  );
}
