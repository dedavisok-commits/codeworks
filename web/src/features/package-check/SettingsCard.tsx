import { useEffect, useState } from 'react';
import { Button, Checkbox, Field, Input, Radio, RadioGroup, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

/** What was saved, with each missing or odd field at its default (the server's check.ts has the same defaults). */
export interface PackageSettings { minAgeDays: number; whenUnchecked: 'let-go' | 'ask'; offline: boolean; waitMinutes: number }
export function settingsOf(value: unknown): PackageSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<PackageSettings>;
  return {
    minAgeDays: typeof v.minAgeDays === 'number' ? v.minAgeDays : 7,
    whenUnchecked: v.whenUnchecked === 'ask' ? 'ask' : 'let-go',
    offline: v.offline === true,
    waitMinutes: typeof v.waitMinutes === 'number' ? v.waitMinutes : 20,
  };
}

/** The New-package check's card in Settings › Features: the age that counts as new, what an unchecked package does, offline, and the approved packages. */
export function SettingsCard({ value, save }: SlotProps['settings.card']) {
  const s = settingsOf(value);
  const [age, setAge] = useState(String(s.minAgeDays));
  const [wait, setWait] = useState(String(s.waitMinutes));
  const w = Number(wait);
  const okWait = wait.trim() !== '' && Number.isInteger(w) && w >= 1 && w <= 120;
  const [err, setErr] = useState('');
  const [approved, setApproved] = useState<number | null>(null);
  const put = async (next: PackageSettings) => { setErr((await save(next)) ?? ''); };
  const n = Number(age);
  // An empty box reads as 0 (Number('')), which would switch the hold off: it counts as no number.
  const okAge = age.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 365;
  useEffect(() => { void api<{ approved: number }>('/api/package-check/approved').then((r) => setApproved(r.approved)).catch(() => setApproved(null)); }, []);
  const forget = async () => {
    try { await api('/api/package-check/forget', { method: 'POST', body: {} }); setApproved(0); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="package-settings">
      <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
        <Field label="A package first published fewer days ago than this is held (0 to 365)">
          <Input type="number" min={0} max={365} value={age} onChange={(_, d) => setAge(d.value)} data-testid="package-age" />
        </Field>
        <Button size="small" disabled={!okAge || n === s.minAgeDays} onClick={() => void put({ ...s, minAgeDays: n })} data-testid="package-age-save">Save</Button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
        <Field label="Refuse a held command when nobody answers within (minutes, 1 to 120)">
          <Input type="number" min={1} max={120} value={wait} onChange={(_, d) => setWait(d.value)} data-testid="package-wait" />
        </Field>
        <Button size="small" disabled={!okWait || w === s.waitMinutes} onClick={() => void put({ ...s, waitMinutes: w })} data-testid="package-wait-save">Save</Button>
      </div>
      <Field label="When a package could not be checked (a registry down or slow)">
        <RadioGroup value={s.whenUnchecked} onChange={(_, d) => void put({ ...s, whenUnchecked: d.value === 'ask' ? 'ask' : 'let-go' })} data-testid="package-unchecked">
          <Radio value="let-go" label="Let it go, with a line saying it was not checked" />
          <Radio value="ask" label="Hold it for my typed approval" />
        </RadioGroup>
      </Field>
      <Checkbox checked={s.offline} label="Offline: look nothing up (this server has no outside access)" data-testid="package-offline" onChange={(_, d) => void put({ ...s, offline: !!d.checked })} />
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <Text size={200}>{approved === null ? 'Approved packages: not read.' : `${approved} ${approved === 1 ? 'approval' : 'approvals'} for their projects (each name is still looked up every time).`}</Text>
        <Button size="small" disabled={!approved} onClick={() => void forget()} data-testid="package-forget">Forget them</Button>
      </div>
      {err && <Text size={200} role="alert">{err}</Text>}
      <Text size={100} style={{ opacity: 0.8 }}>Only package names (and an exact version when one is named) are sent, from this server, to npm, PyPI, Packagist and OSV.dev. A clean lookup says a package exists and has no known advisories; it does not say its code is safe. It applies to sessions started after it is turned on.</Text>
    </div>
  );
}
