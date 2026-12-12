import { useState } from 'react';
import { Field, Input, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';

/** The Portfolio board's card in Settings › Features (slot settings.card): after how many days of nothing a project is flagged. The server checks the value and its plain error shows under the field. */
interface Value { quietDays: number }
const DEFAULTS: Value = { quietDays: 14 };

export default function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const v: Value = { ...DEFAULTS, ...(value && typeof value === 'object' ? value as Partial<Value> : {}) };
  const [days, setDays] = useState(String(v.quietDays));
  const [err, setErr] = useState('');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="portfolio-settings">
      <Field label="Flag a project as gone quiet after (days, 1 to 365)" validationState={err ? 'error' : 'none'} validationMessage={err || undefined}>
        <Input
          type="number" min={1} max={365} value={days} data-testid="portfolio-quiet-days"
          onChange={(_, d) => setDays(d.value)}
          onBlur={() => {
            const n = Number(days);
            if (!Number.isInteger(n)) { setErr('A whole number of days, please'); return; }
            if (n !== v.quietDays) void save({ quietDays: n }).then((e) => setErr(e ?? ''));
          }}
        />
      </Field>
      <Text size={200}>Quiet means no commit, no change to the plan files and no session activity for that long.</Text>
    </div>
  );
}
