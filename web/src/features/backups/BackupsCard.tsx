import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Field, Input, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

export interface Settings { repository: string; schedule: string; keepLast: number; projects: string[] }
export const DEFAULTS: Settings = { repository: '', schedule: 'daily at 3am', keepLast: 14, projects: [] };
export interface Outcome { at: number; ok: boolean; why?: string; files?: number }
export interface Status {
  restic?: boolean;
  repository?: string;
  setUp?: boolean;
  confirmed?: boolean;
  bucketKey?: boolean;
  busy?: string | null;
  lastBackup?: Outcome | null;
  lastGood?: Outcome | null;
  lastDrill?: Outcome | null;
  lastGoodDrill?: Outcome | null;
  lastExport?: (Outcome & { warn?: string }) | null;
  late?: boolean;
  /** The last copy was held (under half the files, or no projects): the older copies are kept until it is accepted. */
  held?: boolean;
  due?: number | null;
  projects?: Array<{ name: string; path: string; chosen?: boolean }>;
  left?: Array<{ name: string; why: string }>;
}

/** What was saved, with each missing or odd field at its default. */
export function settingsOf(value: unknown): Settings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Settings>;
  return {
    repository: typeof v.repository === 'string' ? v.repository : DEFAULTS.repository,
    schedule: typeof v.schedule === 'string' ? v.schedule : DEFAULTS.schedule,
    keepLast: typeof v.keepLast === 'number' ? v.keepLast : DEFAULTS.keepLast,
    projects: Array.isArray(v.projects) ? v.projects.filter((p): p is string => typeof p === 'string') : [],
  };
}

const when = (o?: Outcome | null) => (o ? new Date(o.at).toLocaleString() : 'never');
const dim = { color: tokens.colorNeutralForeground3 } as const;

/** Backups' card in Settings › Features (slot settings.card). */
export default function BackupsCard({ value, save }: SlotProps['settings.card']) {
  const s = settingsOf(value);
  const [st, setSt] = useState<Status | null>(null);
  const [repo, setRepo] = useState(s.repository);
  const [schedule, setSchedule] = useState(s.schedule);
  const [keep, setKeep] = useState(String(s.keepLast));
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [password, setPassword] = useState('');
  const [last4, setLast4] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(async () => { try { setSt(await api<Status>('/api/backups')); } catch (e) { setErr((e as Error).message); } }, []);
  useEffect(() => { void load(); }, [load]);
  // The reloads after a download starts (so Last archive shows how it went): never left running once the card is gone.
  const reloads = useRef<number[]>([]);
  useEffect(() => () => { for (const id of reloads.current) window.clearTimeout(id); reloads.current = []; }, []);

  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setErr(''); setMsg('');
    try { await fn(); } catch (e) { setErr((e as Error).message || 'That did not work.'); } finally { setBusy(''); void load(); }
  };
  const putSettings = (next: Settings) => act('save', async () => { const e = await save(next); if (e) throw new Error(e); setMsg('Saved.'); });
  const n = Number(keep);
  const s3 = repo.trim().startsWith('s3:');
  const projects = Array.isArray(st?.projects) ? st.projects : [];
  const ticked = projects.filter((x) => x.chosen !== false).map((x) => x.path);
  const toggle = (p: string, on: boolean) => {
    const all = projects.map((x) => x.path);
    const next = on ? [...new Set([...ticked, p])] : ticked.filter((x) => x !== p);
    // An empty list means every project (server included.ts), so the last ticked one can't be unticked.
    if (!next.length) return;
    void putSettings({ ...s, projects: next.length === all.length ? [] : next });
  };
  const download = () => act('export', async () => {
    const { ticket } = await api<{ ticket: string }>('/api/backups/export-ticket', { body: { projects: s.projects } });
    const a = document.createElement('a');
    a.href = `/api/backups/export?ticket=${encodeURIComponent(ticket)}`;
    a.rel = 'noopener';
    // A download, never a visit: an answer that fails before the archive starts can't replace the CodeWorks page.
    a.download = '';
    document.body.appendChild(a); a.click(); a.remove();
    setMsg('The download has started. If it fails, Last archive says why.');
    // Twice: a quick failure shows after 5 seconds, a slower one (a big project's records) after 15.
    for (const id of reloads.current) window.clearTimeout(id);
    reloads.current = [5000, 15000].map((ms) => window.setTimeout(() => { void load(); }, ms));
  });

  return (
    <div style={{ display: 'grid', gap: 10 }} data-testid="backups-card">
      {st && st.restic === false && <Text size={200} role="alert">restic is not installed on this server, so backups can&apos;t run. Take everything with me still works.</Text>}
      <div style={{ display: 'grid', gap: 6 }} role="group" aria-label="Where and when">
        <Field label="Where the copies go: s3:https://host/bucket for a bucket you own, or a folder on another disk (/mnt/...)">
          <Input value={repo} onChange={(_, d) => setRepo(d.value)} data-testid="backups-repository" />
        </Field>
        <Field label="When (for example: daily at 3am, every monday at 9, weekdays at 6:15)">
          <Input value={schedule} onChange={(_, d) => setSchedule(d.value)} data-testid="backups-schedule" />
        </Field>
        <Field label="Copies kept (1 to 365; older ones are removed)">
          <Input type="number" min={1} max={365} value={keep} onChange={(_, d) => setKeep(d.value)} data-testid="backups-keep" />
        </Field>
        <div><Button size="small" disabled={!!busy || !Number.isInteger(n) || n < 1 || n > 365} onClick={() => void putSettings({ ...s, repository: repo.trim(), schedule: schedule.trim(), keepLast: n })} data-testid="backups-save">Save</Button></div>
      </div>

      {st?.repository && !st.confirmed && (
        <div style={{ display: 'grid', gap: 6 }} role="group" aria-label="Recovery password">
          {s3 && !st.bucketKey && !st.setUp && (
            <>
              <Field label="The bucket's access key"><Input value={keyId} onChange={(_, d) => setKeyId(d.value)} data-testid="backups-key-id" /></Field>
              <Field label="Its secret"><Input type="password" value={secret} onChange={(_, d) => setSecret(d.value)} data-testid="backups-key-secret" /></Field>
            </>
          )}
          {!password && <div><Button size="small" appearance="primary" disabled={!!busy} data-testid="backups-setup"
            onClick={() => void act('setup', async () => { const r = await api<{ password: string }>('/api/backups/setup', { body: s3 ? { keyId, secret } : {} }); setPassword(r.password); setKeyId(''); setSecret(''); })}>{st.setUp ? 'Show the recovery password again' : 'Make the recovery password'}</Button></div>}
          {password && (
            <>
              <Text size={200} weight="semibold">Your recovery password, shown only now. Write it down somewhere safe: without it the copies can&apos;t be opened by anyone, CodeWorks included.</Text>
              <Input readOnly value={password} aria-label="Recovery password" data-testid="backups-password" />
            </>
          )}
          <Field label="Type the password's last four characters, to show it is written down">
            <Input value={last4} maxLength={4} onChange={(_, d) => setLast4(d.value)} data-testid="backups-last4" />
          </Field>
          <div><Button size="small" disabled={last4.length !== 4 || !!busy} data-testid="backups-confirm"
            onClick={() => void act('confirm', async () => { await api('/api/backups/confirm', { body: { last4 } }); setPassword(''); setLast4(''); setMsg('Backups will now run on the schedule.'); })}>Confirm</Button></div>
        </div>
      )}

      {st?.confirmed && (
        <div style={{ display: 'grid', gap: 6 }} role="group" aria-label="Backups">
          <Text size={200} data-testid="backups-last">Last good backup: {when(st.lastGood)}.{st.lastBackup && !st.lastBackup.ok ? ` The last try failed: ${st.lastBackup.why ?? 'no reason given'}` : st.lastBackup?.why ? ` ${st.lastBackup.why}` : ''}{st.late ? ' A backup is late.' : ''}</Text>
          {st.held && (
            <div style={{ display: 'grid', gap: 4 }} data-testid="backups-held">
              <Text size={200}>Every backup keeps the older copies until a copy is back to at least half the files, or you say the smaller copy is right (for example, you removed a project on purpose).</Text>
              <div><Button size="small" disabled={!!busy || !!st.busy} data-testid="backups-accept-smaller" onClick={() => void act('accept', async () => { await api('/api/backups/accept-smaller', { body: {} }); setMsg('The next backup clears the older copies again.'); })}>The smaller copy is right</Button></div>
            </div>
          )}
          <Text size={200} data-testid="backups-drill">Restore drill last passed: {when(st.lastGoodDrill)}.{st.lastDrill && !st.lastDrill.ok ? ` The last drill failed: ${st.lastDrill.why ?? 'no reason given'}` : ''}</Text>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button size="small" disabled={!!busy || !!st.busy} onClick={() => void act('run', async () => { const r = await api<Outcome>('/api/backups/run', { body: {} }); setMsg(r.ok ? 'Backed up.' : `The backup failed: ${r.why ?? ''}`); })} data-testid="backups-run">Back up now</Button>
            <Button size="small" disabled={!!busy || !!st.busy} onClick={() => void act('drill', async () => { const r = await api<Outcome>('/api/backups/drill', { body: {} }); setMsg(r.ok ? 'The newest copy came back whole.' : `The drill failed: ${r.why ?? ''}`); })} data-testid="backups-drill-run">Restore drill</Button>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gap: 4 }} role="group" aria-label="Projects in a copy">
        <Text size={200} weight="semibold">Projects in a copy</Text>
        {projects.map((p) => <Checkbox key={p.path} checked={p.chosen !== false} disabled={!!busy || (p.chosen !== false && ticked.length === 1)} label={p.name} onChange={(_, d) => toggle(p.path, !!d.checked)} />)}
        {ticked.length === 1 && projects.length > 0 && <Text size={200} style={dim}>A copy needs at least one project: tick another before unticking this one.</Text>}
        {(st?.left ?? []).map((l) => <Text key={l.name} size={200} style={dim}>{l.name}: left out. {l.why}</Text>)}
        <Text size={200} style={dim}>A copy also holds CodeWorks&apos; own records (without your logins). Not yet: database dumps.</Text>
      </div>

      <div style={{ display: 'grid', gap: 4 }} role="group" aria-label="Take everything with me">
        <Text size={200} weight="semibold">Take everything with me</Text>
        <Text size={200}>One archive of the projects above, their conversations and CodeWorks&apos; records about them, with a README, to keep when this server goes away. It is not encrypted: project files and conversations can hold passwords and keys.</Text>
        <div><Button size="small" disabled={!!busy} onClick={() => void download()} data-testid="backups-export">Take everything with me</Button></div>
        {st?.lastExport && <Text size={200} data-testid="backups-last-export">Last archive: {when(st.lastExport)}, {st.lastExport.ok ? (st.lastExport.warn ? `made, with a warning: ${st.lastExport.warn}` : 'made.') : `failed: ${st.lastExport.why ?? 'no reason given'}`}</Text>}
      </div>
      {err && <Text size={200} role="alert">{err}</Text>}
      {msg && <Text size={200} role="status">{msg}</Text>}
    </div>
  );
}
