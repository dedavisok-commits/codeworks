import { useState } from 'react';
import { Button, Checkbox, Field, Input, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { HONEST } from './text';
import type { RiskSettings, SwitchableClass } from './types';

/** The classes, as the card lists them (the server's classes.ts has the same ids, words and labels). */
export const CLASSES: Array<{ id: SwitchableClass; label: string; examples: string }> = [
  { id: 'delete', label: 'Deleting files in bulk or throwing away changes', examples: 'rm -r, rm *, find -delete, git clean -f, git reset --hard' },
  { id: 'force-push', label: 'Force-pushing', examples: 'git push -f, --force-with-lease, +branch, --delete' },
  { id: 'database', label: 'Changing a database', examples: 'migrations; SQL that drops, alters, deletes or updates' },
  { id: 'deploy', label: 'Deploying or publishing', examples: 'deploy.sh, npm run deploy, npm publish, kubectl apply' },
  { id: 'skip-checks', label: 'Skipping checks', examples: 'git commit --no-verify, HUSKY=0' },
];

const DEFAULTS: RiskSettings = { classes: { delete: true, 'force-push': true, database: true, deploy: true, 'skip-checks': true }, waitMinutes: 20 };

/** What was saved, with each missing or odd field at its default. */
export function settingsOf(value: unknown): RiskSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<RiskSettings>;
  const classes = { ...DEFAULTS.classes };
  if (v.classes && typeof v.classes === 'object') for (const c of CLASSES) if (typeof v.classes[c.id] === 'boolean') classes[c.id] = v.classes[c.id];
  return { classes, waitMinutes: typeof v.waitMinutes === 'number' ? v.waitMinutes : DEFAULTS.waitMinutes };
}

/** Risk-tiered approvals' card in Settings › Features (slot settings.card): each class on or off, and how long a command waits. */
export function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const s = settingsOf(value);
  const [wait, setWait] = useState(String(s.waitMinutes));
  const [err, setErr] = useState('');
  const put = async (next: RiskSettings) => { setErr((await save(next)) ?? ''); };
  const n = Number(wait);
  const okWait = Number.isInteger(n) && n >= 1 && n <= 120;
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="risk-settings">
      <Text size={200}>Held before they run, for a typed approval (a restore point of the project is taken first):</Text>
      {CLASSES.map((c) => (
        <Checkbox key={c.id} checked={s.classes[c.id]} data-testid={`risk-class-${c.id}`}
          label={`${c.label} (${c.examples})`}
          onChange={(_, d) => void put({ ...s, classes: { ...s.classes, [c.id]: !!d.checked } })} />
      ))}
      <Text size={200}>A command CodeWorks couldn&apos;t read in full (over 64 KB, nested too deep, or shell text it can&apos;t follow) is always held: that has no switch.</Text>
      <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
        <Field label="Refuse a held command when nobody answers within (minutes, 1 to 120)">
          <Input type="number" min={1} max={120} value={wait} onChange={(_, d) => setWait(d.value)} data-testid="risk-wait" />
        </Field>
        <Button size="small" disabled={!okWait || n === s.waitMinutes} onClick={() => void put({ ...s, waitMinutes: n })} data-testid="risk-wait-save">Save</Button>
      </div>
      {err && <Text size={200} role="alert">{err}</Text>}
      <Text size={100} style={{ opacity: 0.8 }}>{HONEST} It applies to sessions started after it is turned on.</Text>
    </div>
  );
}
