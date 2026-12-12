import { useState } from 'react';
import { Button, Checkbox, Dropdown, Field, Input, Option, Text, Textarea } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { HONEST, PRESETS, lastRunLine, nextLine, when } from './text';
import { repeatsAdd, repeatsDelete, repeatsPause, repeatsPreview, useRepeats, type Draft, type Facts, type Job, type Preview } from './useRepeats';

/**
 * The Repeating jobs section in the Up next window (slot upnext.section): this project's jobs with the next time, the last run's
 * result and cost, Pause and Delete; and a form to add one. Adding is two steps: Preview shows the exact text that will be sent, the
 * next times and the limits; the approval box and Add come only after, and the server refuses an Add that is not for exactly the
 * previewed values. A job is the project's, not this session's: every session of the project sees the same list.
 */
const blank = (f: Facts | null): Draft => ({ name: '', schedule: 'weekdays at 6am', text: '', model: 'sonnet', mode: 'manual', tokenCap: f?.defaultCap ?? 10_000_000, maxAccountPercent: f?.defaultAccountPercent ?? 50, maxWeekPercent: f?.defaultWeekPercent ?? 90, account: '1' });

export default function RepeatsSection({ project }: SlotProps['upnext.section']) {
  const { list, error, reload } = useRepeats(project);
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<Draft>(() => blank(null));
  const [pre, setPre] = useState<Preview | null>(null);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!list) return error ? <Text size={200} role="status">Repeating jobs: {error}</Text> : null;
  const full = list.jobs.length >= list.maxPerProject;
  const edit = (patch: Partial<Draft>) => { setD((x) => ({ ...x, ...patch })); setPre(null); setOk(false); };
  const run = async (fn: () => Promise<unknown>) => { setErr(''); setBusy(true); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const preview = () => run(async () => { setPre(await repeatsPreview(project, d)); setOk(false); });
  const add = () => run(async () => {
    if (!pre) return;
    await repeatsAdd(project, d, pre.approval);
    setOpen(false); setPre(null); setOk(false); setD(blank(list)); await reload();
  });
  const act = (j: Job, what: 'pause' | 'resume' | 'delete') => run(async () => {
    if (what === 'delete') await repeatsDelete(j.id); else await repeatsPause(j.id, what === 'pause');
    await reload();
  });
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="repeats-section" role="group" aria-label="Repeating jobs">
      <Text weight="semibold">Repeating jobs</Text>
      {list.jobs.length === 0 && <Text size={200}>No repeating jobs in this project.</Text>}
      {list.jobs.map((j) => (
        <div key={j.id} data-testid="repeat-job" style={{ display: 'grid', gap: 2, borderLeft: '3px solid var(--colorNeutralStroke2, #888)', paddingLeft: 8 }}>
          <Text weight="semibold">{j.name} <Text size={200}>· {j.schedule}</Text></Text>
          <Text size={200} data-testid="repeat-next">{nextLine(j)}</Text>
          <Text size={200} data-testid="repeat-last">Last: {lastRunLine(j)}</Text>
          <details>
            <summary><Text size={200}>What it sends ({j.model}, {j.mode} mode, stops at {j.tokenCap.toLocaleString('en-US')} tokens, skips at or above {j.maxAccountPercent}% of the 5-hour or {j.maxWeekPercent}% of the weekly window)</Text></summary>
            <pre style={{ whiteSpace: 'pre-wrap', margin: '4px 0', fontSize: 12 }}>{j.sends}</pre>
          </details>
          <div style={{ display: 'flex', gap: 6 }}>
            <Button size="small" disabled={busy} data-testid="repeat-pause" onClick={() => void act(j, j.paused ? 'resume' : 'pause')}>{j.paused ? 'Resume' : 'Pause'}</Button>
            <Button size="small" disabled={busy} data-testid="repeat-delete" aria-label={`Delete the job ${j.name}`} onClick={() => void act(j, 'delete')}>Delete</Button>
          </div>
        </div>
      ))}
      {!open && <div><Button size="small" disabled={full} data-testid="repeat-new" onClick={() => setOpen(true)}>{full ? `This project has ${list.maxPerProject} jobs, the most allowed` : 'New repeating job'}</Button></div>}
      {open && (
        <div style={{ display: 'grid', gap: 6 }} data-testid="repeat-form">
          <Field label="Name">
            <Input value={d.name} data-testid="repeat-name" onChange={(_, x) => edit({ name: x.value })} />
          </Field>
          <Field label="When" hint={`At most once an hour. Words like "weekdays at 6am" or a cron line like 0 6 * * 1-5 (the server's clock).`}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Input value={d.schedule} data-testid="repeat-schedule" onChange={(_, x) => edit({ schedule: x.value })} />
              <Dropdown size="small" aria-label="Pick a common schedule" placeholder="Common times" value="" selectedOptions={[]} onOptionSelect={(_, x) => edit({ schedule: x.optionValue ?? d.schedule })} style={{ minWidth: 150 }}>
                {PRESETS.map((p) => <Option key={p.schedule} value={p.schedule}>{p.label}</Option>)}
              </Dropdown>
            </div>
          </Field>
          <Field label="Message to send" hint={`Up to ${list.maxText.toLocaleString('en-US')} characters. Nobody watches a run, so say what to report.`}>
            <Textarea value={d.text} data-testid="repeat-text" resize="vertical" onChange={(_, x) => edit({ text: x.value })} />
          </Field>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Field label="Model">
              <Dropdown size="small" value={d.model} selectedOptions={[d.model]} onOptionSelect={(_, x) => edit({ model: x.optionValue ?? d.model })}>
                {list.models.map((m) => <Option key={m} value={m}>{m}</Option>)}
              </Dropdown>
            </Field>
            <Field label="Permission mode">
              <Dropdown size="small" value={d.mode} selectedOptions={[d.mode]} onOptionSelect={(_, x) => edit({ mode: x.optionValue ?? d.mode })}>
                {list.modes.map((m) => <Option key={m} value={m}>{m}</Option>)}
              </Dropdown>
            </Field>
            <Field label="Token limit per run">
              <Input type="number" min={list.minCap} max={list.maxCap} value={String(d.tokenCap)} data-testid="repeat-cap" onChange={(_, x) => edit({ tokenCap: Number(x.value) })} />
            </Field>
            <Field label="Skip at or above this % of the 5-hour window">
              <Input type="number" min={1} max={100} value={String(d.maxAccountPercent)} data-testid="repeat-percent" onChange={(_, x) => edit({ maxAccountPercent: Number(x.value) })} />
            </Field>
            <Field label="Skip at or above this % of the weekly window">
              <Input type="number" min={1} max={100} value={String(d.maxWeekPercent)} data-testid="repeat-week" onChange={(_, x) => edit({ maxWeekPercent: Number(x.value) })} />
            </Field>
          </div>
          <Text size={200}>Runs use the Main account.</Text>
          <div><Button size="small" appearance="primary" disabled={busy || !d.name.trim() || !d.text.trim()} data-testid="repeat-preview" onClick={() => void preview()}>Preview what it will send</Button> <Button size="small" onClick={() => { setOpen(false); setPre(null); setErr(''); }}>Cancel</Button></div>
          {pre && (
            <div style={{ display: 'grid', gap: 4 }} data-testid="repeat-preview-box" role="region" aria-label="What this job will send">
              <Text size={200}>It will open a new {d.model} session in this project at these times:</Text>
              <Text size={200} data-testid="repeat-times">{pre.next.map(when).join(' · ')}</Text>
              <Text size={200}>and send exactly this:</Text>
              <pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12 }} data-testid="repeat-sends">{pre.sends}</pre>
              {pre.warnings?.length ? <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="repeat-warnings">{pre.warnings.map((w) => <li key={w}><Text size={200}>{w}</Text></li>)}</ul> : null}
              <Checkbox checked={ok} data-testid="repeat-approve" label="I have read it. This is my standing word for this message, sent each time without asking me." onChange={(_, x) => setOk(x.checked === true)} />
              <div><Button size="small" appearance="primary" disabled={!ok || busy} data-testid="repeat-add" onClick={() => void add()}>Add this job</Button></div>
            </div>
          )}
        </div>
      )}
      {err && <Text size={200} role="alert" data-testid="repeat-error" style={{ color: 'var(--colorPaletteRedForeground1, #b10e1c)' }}>{err}</Text>}
      <Text size={100} style={{ opacity: 0.8 }}>{HONEST}</Text>
    </div>
  );
}
