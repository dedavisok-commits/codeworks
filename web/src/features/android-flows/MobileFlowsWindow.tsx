import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Checkbox, Dropdown, Input, MessageBar, MessageBarBody, Option, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { ago } from '../../win/parts/actions';
import { useApp } from '../../store/app';
import type { WindowProps } from '../types';
import { OUTCOME_TEXT, STEP_MARK, outcomeNote, type FlowBrief, type FlowList, type RunResult } from './types';

/**
 * Mobile flows window (part of Android tools, in both editions): the phone tests written as plain files in the project's flows/ folder
 * (name.mobile.json). Lists them checked, runs one on the marked test phone or a marked emulator, shows each step's result,
 * and saves a new flow. A flow is only data; CodeWorks never runs anything a file contains beyond its fixed step words.
 */

const useStyles = makeStyles({
  wrap: { display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', minHeight: 0 },
  bar: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  body: { overflowY: 'auto', padding: '12px 14px', display: 'grid', gap: '12px', alignContent: 'start' },
  card: { display: 'grid', gap: '8px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2, minWidth: 0 },
  row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  steps: { margin: 0, paddingLeft: '22px', fontSize: tokens.fontSizeBase200, display: 'grid', gap: '2px' },
  shot: { maxWidth: '260px', maxHeight: '420px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px' },
});

const COLOR = { passed: 'success', failed: 'danger', 'could-not-run': 'warning', skipped: 'subtle' } as const;
const SAMPLE = '{\n  "schema": 1,\n  "name": "Sign in",\n  "app": "com.example.app",\n  "steps": [\n    { "launch": true },\n    { "tap": "Sign in" },\n    { "type": "sam" },\n    { "type": { "secret": "LOGIN_PASSWORD" } },\n    { "see": "Welcome" }\n  ]\n}\n';

export default function MobileFlowsWindow({ session }: WindowProps) {
  const s = useStyles();
  const project = session?.cwd ?? '';
  const q = `project=${encodeURIComponent(project)}`;
  const devices = (useApp((a) => a.android?.devices) ?? []).filter((d) => d.state === 'device' && d.testPhone);
  const [list, setList] = useState<FlowList | null>(null);
  const [err, setErr] = useState('');
  const [serial, setSerial] = useState('');
  /** The serial the idle tick was given for: the confirmation belongs to that phone only. */
  const [idleFor, setIdleFor] = useState('');
  const [open, setOpen] = useState('');
  // The result with the flow it belongs to, so a card never draws another flow's steps or pictures.
  const [shown, setShown] = useState<{ name: string; result: RunResult | null } | null>(null);
  const result = shown && shown.name === open ? shown.result : null;
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [newName, setNewName] = useState('');
  const [text, setText] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [replace, setReplace] = useState(false);
  const device = devices.some((d) => d.serial === serial) ? serial : devices[0]?.serial ?? '';
  // A change of phone (picked, or the chosen one went away and another took its place) needs the tick again.
  const idle = !!device && idleFor === device;
  const gone = !!serial && serial !== device;

  const load = useCallback(() => {
    if (!project) return Promise.resolve();
    return api<FlowList>(`/api/android-flows?${q}`).then((r) => { setList(r && Array.isArray(r.flows) ? r : { project, flows: [], suffix: '.mobile.json' }); setErr(''); }).catch((e) => setErr((e as Error).message));
  }, [project, q]);
  useEffect(() => { void load(); }, [load]);
  const anyRunning = !!list?.flows.some((f) => f.running);
  useEffect(() => {
    if (!anyRunning) return;
    const h = setInterval(() => void load(), 2000);
    return () => clearInterval(h);
  }, [anyRunning, load]);
  useEffect(() => {
    if (!open) { setShown(null); return; }
    let live = true; // a reply that comes back after the open flow changed (or the list reloaded) is dropped
    const keep = (r: RunResult | null) => { if (live) setShown({ name: open, result: r }); };
    void api<{ result: RunResult | null }>(`/api/android-flows/result?${q}&name=${encodeURIComponent(open)}`).then((r) => keep(r?.result ?? null)).catch(() => keep(null));
    return () => { live = false; };
  }, [open, q, list]);

  const run = async (f: FlowBrief) => {
    setBusy(f.name); setNote('');
    try { await api('/api/android-flows/run', { method: 'POST', body: { project, name: f.name, serial: device, idle } }); setIdleFor(''); setOpen(f.name); await load(); }
    catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  };
  const check = async () => {
    try { const r = await api<{ valid: boolean; problems: string[] }>('/api/android-flows/check', { method: 'POST', body: { text } }); setProblems(r.valid ? [] : r.problems); setNote(r.valid ? 'This flow is fine.' : ''); }
    catch (e) { setNote((e as Error).message); }
  };
  const save = async () => {
    setNote('');
    try { await api('/api/android-flows/save', { method: 'POST', body: { project, name: newName, text, replace } }); setNote(`Saved flows/${newName}.mobile.json`); setProblems([]); setNewName(''); setText(''); await load(); }
    catch (e) { setNote((e as Error).message); }
  };

  return (
    <div className={s.wrap} data-testid="mobile-flows">
      <div className={s.bar}>
        <Text weight="semibold">Mobile flows</Text>
        <Dropdown size="small" aria-label="Phone to run on" value={devices.find((d) => d.serial === device)?.model?.replace(/_/g, ' ') ?? device} selectedOptions={[device]} placeholder="No test phone connected" onOptionSelect={(_, d) => d.optionValue && setSerial(d.optionValue)} style={{ minWidth: 220 }}>
          {devices.map((d) => <Option key={d.serial} value={d.serial} text={d.model?.replace(/_/g, ' ') ?? d.serial}>{d.model?.replace(/_/g, ' ') ?? d.serial}</Option>)}
        </Dropdown>
        <Checkbox checked={idle} onChange={(_, d) => setIdleFor(d.checked ? device : '')} label="Nothing else is using this phone now" />
        <Button size="small" onClick={() => void load()}>Refresh</Button>
      </div>
      <div className={s.body}>
        {!project && <MessageBar intent="warning"><MessageBarBody>Open this window from a project's session.</MessageBarBody></MessageBar>}
        {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
        {!devices.length && <MessageBar intent="info"><MessageBarBody>No test phone or marked emulator is connected. Mark one with the switch in the Phone window; the daily phone never runs flows.</MessageBarBody></MessageBar>}
        {list?.secretsWarning && <MessageBar intent="warning"><MessageBarBody>{list.secretsWarning}</MessageBarBody></MessageBar>}
        {gone && devices.length > 0 && <MessageBar intent="warning"><MessageBarBody>The phone you picked is no longer connected, so the list now shows another one. Check it is the phone you mean and tick again before running.</MessageBarBody></MessageBar>}
        {note && <MessageBar intent="info"><MessageBarBody>{note}</MessageBarBody></MessageBar>}
        {list && !list.flows.length && <Text className={s.muted}>No flows yet. A flow is a file in the project's flows folder named like sign-in{list.suffix}. Write one below, or ask the project's session to.</Text>}
        {list?.flows.map((f) => (
          <div className={s.card} key={f.name} data-testid={`flow-${f.name}`}>
            <div className={s.row}>
              <Text weight="semibold">{f.title}</Text>
              <Text className={s.muted} size={200}>{f.file}</Text>
              {f.running ? <Badge appearance="tint" color="informative">Running</Badge>
                : f.last ? <Badge appearance="tint" color={COLOR[f.last.outcome]}>{OUTCOME_TEXT[f.last.outcome]}, {ago(f.last.endedAt)}</Badge>
                : <Badge appearance="outline">Not run yet</Badge>}
              {!f.valid && <Badge appearance="tint" color="danger">Has a problem</Badge>}
              <Button size="small" appearance="primary" disabled={!f.valid || f.running || !device || !idle || !!busy} onClick={() => void run(f)} aria-label={`Run ${f.title}`}>Run</Button>
              <Button size="small" onClick={() => setOpen(open === f.name ? '' : f.name)} aria-label={`${open === f.name ? 'Hide' : 'Show'} steps of ${f.title}`}>{open === f.name ? 'Hide' : 'Steps'}</Button>
            </div>
            {f.problems.length > 0 && <ul className={s.steps}>{f.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
            {f.usesSecrets.length > 0 && <Text size={200} className={s.muted}>Types secrets by name from .secrets.env: {f.usesSecrets.join(', ')}</Text>}
            {open === f.name && (
              <div>
                {f.running ? <Text className={s.muted}>Running. The result shows here when it finishes.</Text> : result ? (
                  <div style={{ display: 'grid', gap: 6 }}>
                    <Text size={200} className={s.muted}>{outcomeNote(result.outcome)}</Text>
                    <ol className={s.steps}>
                      {result.steps.map((st) => (
                        <li key={st.n}><Badge size="small" appearance="tint" color={COLOR[st.status]}>{STEP_MARK[st.status]}</Badge> {st.text}{st.message ? <span className={s.muted}> ({st.message})</span> : null}</li>
                      ))}
                    </ol>
                    {result.screenshots.map((n) => <img key={n} className={s.shot} alt={`Screenshot ${n}`} src={`/api/android-flows/shot?${q}&name=${encodeURIComponent(f.name)}&shot=${encodeURIComponent(n)}`} />)}
                  </div>
                ) : (
                  <ol className={s.steps}>{f.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>
                )}
              </div>
            )}
          </div>
        ))}
        <div className={s.card}>
          <Text weight="semibold">New flow</Text>
          <Input aria-label="Flow name" placeholder="name, like sign-in" value={newName} onChange={(_, d) => setNewName(d.value)} style={{ maxWidth: 260 }} />
          <Textarea aria-label="Flow file text" resize="vertical" rows={9} value={text} placeholder={SAMPLE} onChange={(_, d) => setText(d.value)} textarea={{ className: s.mono }} />
          {problems.length > 0 && <ul className={s.steps}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className={s.row}>
            <Button size="small" onClick={() => void check()} disabled={!text}>Check</Button>
            <Button size="small" appearance="primary" onClick={() => void save()} disabled={!text || !/^[a-z0-9][a-z0-9_-]{0,59}$/.test(newName) || !project}>Save</Button>
            <Checkbox checked={replace} onChange={(_, d) => setReplace(!!d.checked)} label="Replace a file with this name" />
          </div>
        </div>
      </div>
    </div>
  );
}
