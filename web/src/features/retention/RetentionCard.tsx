import { useEffect, useState } from 'react';
import { Button, Dropdown, Field, Input, Option, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SlotProps } from '../types';

export interface Periods { eventsDays: number; errorsDays: number; clipboardKeep: number; restoreHours: number }
export const DEFAULTS: Periods = { eventsDays: 30, errorsDays: 30, clipboardKeep: 50, restoreHours: 48 };
const ROWS: Array<{ id: keyof Periods; label: string; min: number; max: number; unit: string }> = [
  { id: 'eventsDays', label: 'Activity events (what each session did; Fleet search reads these too)', min: 1, max: 3650, unit: 'days' },
  { id: 'errorsDays', label: 'Fixed and ignored errors in the Error inbox (open ones stay)', min: 1, max: 3650, unit: 'days' },
  { id: 'clipboardKeep', label: 'Clipboard history (the newest kept; pinned items stay)', min: 1, max: 1000, unit: 'items' },
  { id: 'restoreHours', label: 'Restore points (the starter stays pinned)', min: 1, max: 8760, unit: 'hours' },
];

/** What was saved, with each missing or odd field at its default. */
export function periodsOf(value: unknown): Periods {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Periods>;
  const out = { ...DEFAULTS };
  for (const r of ROWS) { const n = v[r.id]; if (typeof n === 'number' && Number.isInteger(n) && n >= r.min && n <= r.max) out[r.id] = n; }
  return out;
}

export interface Plan {
  project?: { name?: string; path?: string };
  blocked?: string[];
  records?: Array<{ id: string; label: string; count?: number; note?: string }>;
  folder?: { path?: string; files?: number; bytes?: number; partial?: boolean; git?: { repo?: boolean; unread?: boolean; uncommitted?: number; unpushed?: number; remotes?: number } | null };
  notRemoved?: string[];
  token?: string;
}
export interface Result {
  removed?: Array<{ id: string; label: string; count?: number }>;
  failed?: Array<{ id: string; label: string; why: string }>;
  folder?: { path?: string; removed?: boolean; note?: string };
  notRemoved?: string[];
}

const size = (b = 0) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} bytes`);
const dim = { color: tokens.colorNeutralForeground3 } as const;

/** The periods: one number per record, saved together. */
function PeriodsPart({ value, save }: SlotProps['settings.card']) {
  const p = periodsOf(value);
  const [draft, setDraft] = useState<Record<keyof Periods, string>>(() => Object.fromEntries(ROWS.map((r) => [r.id, String(p[r.id])])) as Record<keyof Periods, string>);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const parsed = Object.fromEntries(ROWS.map((r) => [r.id, Number(draft[r.id])])) as unknown as Periods;
  const bad = ROWS.find((r) => !Number.isInteger(parsed[r.id]) || parsed[r.id] < r.min || parsed[r.id] > r.max);
  const changed = ROWS.some((r) => parsed[r.id] !== p[r.id]);
  const shorter = ROWS.filter((r) => !bad && parsed[r.id] < p[r.id]);
  const put = async (next: Periods) => { setDone(''); const e = await save(next); setErr(e ?? ''); if (!e) setDone('Saved.'); };
  return (
    <div style={{ display: 'grid', gap: 6 }} role="group" aria-label="How long CodeWorks keeps its own records">
      <Text size={200}>How long CodeWorks keeps its own records. The starting values are what it always kept.</Text>
      {ROWS.map((r) => (
        <Field key={r.id} label={`${r.label} (${r.min} to ${r.max} ${r.unit})`}>
          <Input type="number" min={r.min} max={r.max} value={draft[r.id]} onChange={(_, d) => setDraft({ ...draft, [r.id]: d.value })} data-testid={`retention-${r.id}`} />
        </Field>
      ))}
      {shorter.length > 0 && <Text size={200} role="note" data-testid="retention-shorter" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>Shorter than now: {shorter.map((r) => r.label.split(' (')[0].toLowerCase()).join(', ')}. Older records go at the next clean-up and can&apos;t be brought back. A work journal or hand-in that needs them loses them too.</Text>}
      {!bad && parsed.restoreHours < 48 && <Text size={200} role="note" data-testid="retention-restore-short" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>Restore points under 48 hours: a change made yesterday evening may have no copy left to put back the next morning.</Text>}
      <div style={{ display: 'flex', gap: 6 }}>
        <Button size="small" appearance="primary" disabled={!!bad || !changed} onClick={() => void put(parsed)} data-testid="retention-save">Save</Button>
        <Button size="small" onClick={() => { setDraft(Object.fromEntries(ROWS.map((r) => [r.id, String(DEFAULTS[r.id])])) as Record<keyof Periods, string>); }} data-testid="retention-defaults">Back to the starting values</Button>
      </div>
      {bad && <Text size={200} role="alert">{bad.label.split(' (')[0]}: a whole number from {bad.min} to {bad.max}.</Text>}
      {err && <Text size={200} role="alert">{err}</Text>}
      {done && <Text size={200} role="status">{done}</Text>}
      <Text size={200} style={dim}>Claude Code&apos;s own records of the conversations (its transcripts) are Claude Code&apos;s files, kept on Claude Code&apos;s own schedule: these periods don&apos;t change them.</Text>
    </div>
  );
}

/** Delete project: pick a project, look at the list of what goes, type its name. */
function DeletePart() {
  const projects = useApp((s) => s.projects) ?? [];
  const [project, setProject] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  useEffect(() => { setPlan(null); setConfirm(''); setErr(''); }, [project]);

  const look = async () => {
    setBusy(true); setErr(''); setResult(null);
    try { setPlan(await api<Plan>(`/api/retention/erase-preview?project=${encodeURIComponent(project)}`)); } catch (e) { setErr((e as Error).message || 'That did not work.'); setPlan(null); } finally { setBusy(false); }
  };
  const name = plan?.project?.name ?? '';
  const go = async () => {
    setBusy(true); setErr('');
    try {
      setResult(await api<Result>('/api/retention/erase', { body: { project: plan?.project?.path ?? project, token: plan?.token, confirm } }));
      setPlan(null); setConfirm('');
      void useApp.getState().loadProjects?.();
    } catch (e) { setErr((e as Error).message || 'That did not work.'); } finally { setBusy(false); }
  };
  const blocked = Array.isArray(plan?.blocked) && plan.blocked.length > 0;
  const folder = plan?.folder;
  const ready = !!plan && !blocked && confirm === name && !!name;
  const picked = projects.find((p) => p.path === project);

  return (
    <div style={{ display: 'grid', gap: 6 }} role="group" aria-label="Delete project" data-testid="retention-delete">
      <Text weight="semibold">Delete project</Text>
      <Text size={200}>Removes what CodeWorks keeps about one project. The project&apos;s folder always stays: CodeWorks doesn&apos;t remove project folders yet.</Text>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Dropdown aria-label="Project to delete" placeholder="Pick a project" value={picked?.name ?? ''} selectedOptions={project ? [project] : []} onOptionSelect={(_, d) => setProject(d.optionValue ?? '')} style={{ minWidth: 180 }}>
          {projects.map((p) => <Option key={p.path} value={p.path} text={p.name}>{p.name}</Option>)}
        </Dropdown>
        <Button size="small" disabled={!project || busy} onClick={() => void look()} data-testid="retention-preview">Show what would go</Button>
      </div>
      {plan && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="retention-plan">
          {blocked && (plan.blocked ?? []).map((b) => <Text key={b} size={200} role="alert">{b}</Text>)}
          <Text size={200} weight="semibold">CodeWorks&apos; records of {name} that go:</Text>
          <ul aria-label="Records that go" style={{ margin: 0, paddingLeft: 18 }}>
            {(plan.records ?? []).map((r) => <li key={r.id}><Text size={200}>{r.label}{typeof r.count === 'number' ? `: ${r.count}` : ''}{r.note ? ` (${r.note})` : ''}</Text></li>)}
          </ul>
          <Text size={200} weight="semibold">Never removed by this:</Text>
          <ul aria-label="Never removed" style={{ margin: 0, paddingLeft: 18 }}>
            {(plan.notRemoved ?? []).map((n) => <li key={n}><Text size={200} style={dim}>{n}</Text></li>)}
          </ul>
          {folder && (
            <div style={{ display: 'grid', gap: 4, borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: 4 }}>
              <Text size={200} data-testid="retention-folder">The folder holds {folder.partial ? 'at least ' : ''}{folder.files ?? 0} files, {size(folder.bytes)}{folder.partial ? ' (only part of it could be counted)' : ''}.
                {!folder.git ? ' Not a git repository: this folder may be the only copy.'
                  : folder.git.unread ? " It is a git repository, but its git state couldn't be read."
                    : ` Git: ${folder.git.uncommitted ?? 0} changes not committed, ${folder.git.unpushed ?? 0} commits on no remote${folder.git.remotes ? '' : ' (it has no remote: this folder may be the only copy)'}.`}</Text>
              <Text size={200} weight="semibold" data-testid="retention-folder-note">CodeWorks doesn&apos;t remove project folders yet: remove it yourself.</Text>
              <Field label="The folder's path, to copy">
                <Input readOnly value={folder.path ?? ''} data-testid="retention-folder-path" />
              </Field>
            </div>
          )}
          <Field label={`Type the project's name, ${name}, to delete`}>
            <Input value={confirm} onChange={(_, d) => setConfirm(d.value)} disabled={blocked} data-testid="retention-confirm" />
          </Field>
          <div><Button size="small" appearance="primary" disabled={!ready || busy} onClick={() => void go()} data-testid="retention-erase">Delete the records</Button></div>
        </div>
      )}
      {err && <Text size={200} role="alert">{err}</Text>}
      {result && (
        <div style={{ display: 'grid', gap: 4 }} role="status" data-testid="retention-result">
          <Text size={200} weight="semibold">Removed:</Text>
          <ul aria-label="Removed" style={{ margin: 0, paddingLeft: 18 }}>
            {(result.removed ?? []).map((r) => <li key={r.id}><Text size={200}>{r.label}{typeof r.count === 'number' ? `: ${r.count}` : ''}</Text></li>)}
          </ul>
          {(result.failed ?? []).length > 0 && <Text size={200} role="alert">Not removed: {(result.failed ?? []).map((f) => `${f.label} (${f.why})`).join('; ')}</Text>}
          <Text size={200}>The folder {result.folder?.path ?? ''} is kept. {result.folder?.note ?? "CodeWorks doesn't remove project folders yet: remove it yourself."}</Text>
        </div>
      )}
    </div>
  );
}

/** Data and retention's card in Settings › Features (slot settings.card). */
export default function RetentionCard(props: SlotProps['settings.card']) {
  return (
    <div style={{ display: 'grid', gap: 12 }} data-testid="retention-card">
      <PeriodsPart {...props} />
      <DeletePart />
    </div>
  );
}
