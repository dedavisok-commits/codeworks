import { useState } from 'react';
import { Field, Input, Switch, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';

/**
 * The work journal's card in Settings › Features (slot settings.card): "Record new projects" (off to start with: each
 * project is turned on in its own dialog) and how many days lines are kept. The server checks the values
 * (server/src/features/work-journal/settings.ts) and its plain error shows under the field.
 */
interface Value { recordNewProjects: boolean; keepDays: number }
const DEFAULTS: Value = { recordNewProjects: false, keepDays: 180 };

export default function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const v: Value = { ...DEFAULTS, ...(value && typeof value === 'object' ? value as Partial<Value> : {}) };
  const [days, setDays] = useState(String(v.keepDays));
  const [err, setErr] = useState('');
  const put = async (next: Value) => setErr((await save(next)) ?? '');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="wj-settings">
      <Switch
        data-testid="wj-record-new" checked={v.recordNewProjects}
        label="Record new projects: start a project's journal the first time one of its sessions works, without turning it on in its dialog"
        onChange={(_, d) => void put({ ...v, recordNewProjects: d.checked })}
      />
      <Field label="Keep lines for (days; 0 keeps them until you delete them)" validationState={err ? 'error' : 'none'} validationMessage={err || undefined}>
        <Input
          type="number" min={0} max={3650} value={days} data-testid="wj-keep-days"
          onChange={(_, d) => setDays(d.value)}
          onBlur={() => {
            // An emptied box is no number (Number('') is 0, which would mean keep forever): nothing is saved.
            const n = /^\s*\d+\s*$/.test(days) ? Number(days) : NaN;
            if (Number.isInteger(n) && n !== v.keepDays) void put({ ...v, keepDays: n }); else if (!Number.isInteger(n)) setErr('A whole number of days, please');
          }}
        />
      </Field>
      <Text size={200}>A project starts recording only when it is turned on: in its Work journal dialog on Home, or by this setting. Its dialog shows a notice the first time this setting starts one.</Text>
    </div>
  );
}
