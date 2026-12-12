import { useState } from 'react';
import { Button, Field, Input, Switch, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { idleProblem, memoryProblem, WAKE_COST } from './text';

interface Value { auto: boolean; idleMinutes: number; memoryUnderPercent: number | null }

/**
 * Sleep's card in Settings › Features (slot settings.card). The timer is a separate yes from the feature's switch: it says in plain
 * words what it will do (closes idle sessions, never desks, helpers, pinned or busy ones) before it is turned on.
 */
export default function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Value>;
  const [auto, setAuto] = useState(v.auto === true);
  const [idle, setIdle] = useState(String(v.idleMinutes ?? 30));
  const [mem, setMem] = useState(v.memoryUnderPercent != null ? String(v.memoryUnderPercent) : '');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const bad = idleProblem(idle) ?? memoryProblem(mem);
  const submit = async () => {
    setErr(''); setSaved(false);
    const e = await save({ auto, idleMinutes: Number(idle), memoryUnderPercent: mem.trim() === '' ? null : Number(mem) });
    if (e) setErr(e); else setSaved(true);
  };
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="sleep-settings">
      <Text size={200}>With this feature on you have the Sleep button, the pin and Wake on Home. The timer below is a separate yes, and is off until you turn it on.</Text>
      <Switch checked={auto} onChange={(_, d) => setAuto(d.checked)} data-testid="sleep-auto" label="Put idle sessions to sleep by themselves" />
      <Text size={200}>When on: a session that has done nothing for the time below, and has nothing running, nothing waiting on you, no attached terminal, no unsent text and no pin, is closed to free its memory. Its conversation stays on disk and it wakes when you answer it. Always-on background sessions, helpers and sessions on other boxes are never touched. {WAKE_COST}</Text>
      <Field label="Idle time before it sleeps (minutes)" validationState={idleProblem(idle) ? 'error' : 'none'} validationMessage={idleProblem(idle) ?? undefined}>
        <Input type="number" min={5} max={1440} value={idle} data-testid="sleep-idle" onChange={(_, d) => { setIdle(d.value); setSaved(false); }} />
      </Field>
      <Field label="Only while available memory is under this percent (optional)" hint="Blank: sleep by the idle time alone. With a number: only the idlest session sleeps, and only while memory is short." validationState={memoryProblem(mem) ? 'error' : 'none'} validationMessage={memoryProblem(mem) ?? undefined}>
        <Input type="number" min={1} max={90} value={mem} data-testid="sleep-memory" onChange={(_, d) => { setMem(d.value); setSaved(false); }} />
      </Field>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button appearance="primary" disabled={!!bad} data-testid="sleep-save" onClick={() => void submit()}>Save</Button>
        {saved && <Text size={200} data-testid="sleep-saved">Saved.</Text>}
        {err && <Text size={200} role="alert">{err}</Text>}
      </div>
    </div>
  );
}
