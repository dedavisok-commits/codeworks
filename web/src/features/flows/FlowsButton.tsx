import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Select, Spinner, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { FLOW_NAME, SKIPPED_NOTE, describeStep, fileText, isCheck } from './text';
import type { FlowList, RecordView, Step, Summary } from './types';

/**
 * Flows: a button in the Browser window's toolbar. The dialog records what the person does in this window as flow steps,
 * shows them (and the file they would become) before anything is written, takes a name, saves on the person's press, lists the
 * project's flows and replays one. A pass means every step and check ran, not that the work is right; text here that came from the
 * page is drawn as plain text.
 */

const muted = { color: tokens.colorNeutralForeground3 } as const;
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

function StepList({ steps, onRemove }: { steps: Step[]; onRemove?: (i: number) => void }) {
  return (
    <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 2 }} aria-label="Steps">
      {steps.map((s, i) => (
        <li key={`${i}:${s.do}`} data-testid="flow-step">
          <Text size={200}>{describeStep(s)}</Text>
          {onRemove && <Button size="small" appearance="subtle" aria-label={`Remove step ${i + 1}`} onClick={() => onRemove(i)}>Remove</Button>}
        </li>
      ))}
    </ol>
  );
}

function ResultLine({ r, project }: { r: Summary; project: string }) {
  return (
    <div style={{ display: 'grid', gap: 2 }} data-testid="flow-result">
      <Text size={200} role="status"><b>{r.ok ? 'Passed' : 'Failed'}</b>: {r.ok ? `${r.ran} step${r.ran === 1 ? '' : 's'} ran and ${r.checks.length} check${r.checks.length === 1 ? '' : 's'} held. That is not proof the work is right.` : `step ${(r.failed?.index ?? 0) + 1} (${r.failed?.step ?? ''}): ${r.failed?.message ?? ''}`}</Text>
      {r.ok && r.checks.map((c, i) => <Text key={`${i}:${c}`} size={100} style={muted}>{c}</Text>)}
      {r.warnings.map((w, i) => <Text key={`${i}:${w}`} size={100} style={muted}>{w}</Text>)}
      {r.retried > 0 && <Text size={100} style={muted}>{r.retried} step{r.retried === 1 ? ' was' : 's were'} tried a second time.</Text>}
      {!r.ok && <Text size={100} style={muted}>A failure means the page changed or the app broke. Look at the page before blaming either.</Text>}
      {r.shot && <img alt="The page when the flow failed" style={{ maxWidth: '100%', border: `1px solid ${tokens.colorNeutralStroke2}` }} src={`/api/flows/shot?project=${encodeURIComponent(project)}&name=${encodeURIComponent(r.name)}&t=${r.at}`} />}
    </div>
  );
}

export interface Draft { steps: Step[]; skipped: Record<string, number>; truncated: boolean }
interface Reading { name: string; steps: Step[]; sha: string }

export function FlowsDialog({ session, win, rec, draft, setDraft, onStart, onStop, onClose, firstFailure = '' }: {
  session: SlotProps['browser.button']['session']; win: string; rec: RecordView | null; draft: Draft | null; setDraft(d: Draft | null): void;
  onStart(): Promise<string>; onStop(): Promise<string>; onClose(): void;
  /** An error from the toolbar's Stop recording, shown when the dialog opens with it. */
  firstFailure?: string;
}) {
  const project = session.cwd;
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [checkText, setCheckText] = useState('');
  const [checkPath, setCheckPath] = useState('');
  const [list, setList] = useState<FlowList | null>(null);
  const [port, setPort] = useState('');
  const [msg, setMsg] = useState('');
  const [failure, setFailure] = useState(firstFailure);
  // A toolbar Stop recording that fails while this dialog is already open shows here too, not only one that opens it.
  useEffect(() => { if (firstFailure) setFailure(firstFailure); }, [firstFailure]);
  const [busy, setBusy] = useState('');
  const [replace, setReplace] = useState(false);
  const [fresh, setFresh] = useState<Record<string, Summary>>({});
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [reading, setReading] = useState<Reading | null>(null);
  void win;

  const reload = useCallback(() => api<FlowList>(`/api/flows?project=${encodeURIComponent(project)}`).then((l) => { setList(l); setPort((c) => c || (l.ports?.[0] ? String(l.ports[0].port) : '')); }).catch((e) => setFailure(err(e))), [project]);
  useEffect(() => { void reload(); }, [reload]);
  const ports = list?.ports ?? [];

  const start = async () => { setFailure(''); setMsg(''); const e = await onStart(); if (e) setFailure(e); };
  const stop = async () => { const e = await onStop(); if (e) setFailure(e); };
  const save = async (overwrite: boolean) => {
    if (!draft) return;
    setBusy('save'); setFailure(''); setMsg('');
    try {
      const r = await api<{ saved: string; steps: number; checks: number; sha: string }>('/api/flows/save', { body: { project, name, description: desc, steps: draft.steps, overwrite } });
      setMsg(`Saved ${r.saved}. ${r.checks === 0 ? 'It has no check yet, so a pass will prove little.' : ''}`.trim());
      setSeen((x) => ({ ...x, [name]: r.sha }));
      setDraft(null); setReplace(false); void reload();
    } catch (e) { const m = err(e); setFailure(m); setReplace(/already a flow/.test(m)); }
    setBusy('');
  };
  const run = async (n: string, sha: string) => {
    setBusy(`run:${n}`); setFailure(''); setMsg(''); setReading(null);
    try {
      const r = await api<{ result: Summary; summary: string }>('/api/flows/run', { body: { project, name: n, port: Number(port), session: session.id, sha } });
      setSeen((x) => ({ ...x, [n]: sha }));
      setFresh((f) => ({ ...f, [n]: r.result })); void reload();
    } catch (e) { setFailure(err(e)); }
    setBusy('');
  };
  /** Replay shows the steps first unless the person has just read or saved this very file; the file may have changed since (Claude can write it). */
  const replay = async (n: string) => {
    setFailure(''); setMsg('');
    try {
      const r = await api<{ flow: { steps: Step[] }; sha: string }>(`/api/flows/file?project=${encodeURIComponent(project)}&name=${encodeURIComponent(n)}`);
      if (seen[n] === r.sha) await run(n, r.sha); else setReading({ name: n, steps: r.flow.steps, sha: r.sha });
    } catch (e) { setFailure(err(e)); }
  };
  const addCheck = (st: Step) => { if (draft) setDraft({ ...draft, steps: [...draft.steps, st] }); setCheckText(''); setCheckPath(''); };

  const nameOk = FLOW_NAME.test(name);
  const hasCheck = !!draft?.steps.some(isCheck);
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 820, width: 'calc(92vw / var(--cw-scale, 1))' }}>
        <DialogBody>
          <DialogTitle>Flows: save this browser run as a test</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10, maxHeight: 'calc(72dvh / var(--cw-scale, 1))', overflow: 'auto' }}>
            <Text size={200}>Record what you do in this Browser window (addresses, clicks, typing, Enter). CodeWorks shows the steps first; nothing is written to the project until you press Save. Replay runs the saved file again in a fresh page and says pass or fail. A pass means every step and check ran, not that the work is right, and recorded clicks break when the page changes.</Text>
            <Text size={100} style={muted}>{SKIPPED_NOTE} Text typed into a password field is never kept: the step names a secret (such as PASSWORD) and Replay reads its value from flows/.secrets.env in the project, which you keep out of git.</Text>

            <section aria-label="Record" style={{ display: 'grid', gap: 6 }}>
              <Text weight="semibold">Record</Text>
              {!rec?.on
                ? <div><Button appearance="primary" onClick={() => void start()} data-testid="flow-record">Record this window</Button></div>
                : (
                  <div style={{ display: 'grid', gap: 6 }}>
                    <Text size={200} role="status" data-testid="flow-recording">Recording: {rec.steps.length} step{rec.steps.length === 1 ? '' : 's'} so far{rec.typing ? ' (typing...)' : ''}. Use the page in the Browser window as normal.</Text>
                    <div><Button onClick={() => void stop()} data-testid="flow-stop">Stop and review</Button></div>
                  </div>
                )}
            </section>

            {draft && (
              <section aria-label="Review" style={{ display: 'grid', gap: 6 }} data-testid="flow-draft">
                <Text weight="semibold">Review before saving</Text>
                {draft.steps.length === 0 ? <Text size={200}>Nothing was recorded.</Text> : <StepList steps={draft.steps} onRemove={(i) => setDraft({ ...draft, steps: draft.steps.filter((_, k) => k !== i) })} />}
                <Text size={100} style={muted}>Read every step before you save. A detection can miss a secret in text you pasted or typed; whatever is shown here is what gets written, so Remove a step that holds one.</Text>
                {draft.truncated && <Text size={100} role="status">The recording hit the 200 step limit; the rest was not kept.</Text>}
                {Object.keys(draft.skipped).length > 0 && <Text size={100} style={muted}>Left out: {Object.entries(draft.skipped).map(([k, n]) => `${n} ${k}`).join('; ')}.</Text>}
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 6, alignItems: 'end' }}>
                  <Field label="Add a check: this text is on the page"><Input value={checkText} onChange={(_, d) => setCheckText(d.value)} /></Field>
                  <Button disabled={!checkText.trim()} onClick={() => addCheck({ do: 'expectText', text: checkText.trim() })}>Add</Button>
                  <Field label="Add a check: the address is (starts with /)"><Input value={checkPath} onChange={(_, d) => setCheckPath(d.value)} /></Field>
                  <Button disabled={!checkPath.startsWith('/')} onClick={() => addCheck({ do: 'expectAddress', path: checkPath.trim() })}>Add</Button>
                </div>
                {!hasCheck && <Text size={200} role="status" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>This flow has no check. It passes if every step can be done, which proves little: add a check.</Text>}
                <Field label="Name (lower-case letters, digits and hyphens)" validationMessage={name && !nameOk ? 'Use lower-case letters, digits and hyphens.' : undefined}>
                  <Input value={name} onChange={(_, d) => { setName(d.value); setReplace(false); }} />
                </Field>
                <Field label="What it checks (optional)"><Input value={desc} onChange={(_, d) => setDesc(d.value)} /></Field>
                <details>
                  <summary>The file that will be written: flows/{nameOk ? name : '<name>'}.flow.json</summary>
                  <pre style={{ overflow: 'auto', maxHeight: 200, fontSize: tokens.fontSizeBase100 }} data-testid="flow-file">{fileText(name || '<name>', desc, draft.steps)}</pre>
                </details>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button appearance="primary" disabled={!nameOk || draft.steps.length === 0 || busy === 'save'} onClick={() => void save(replace)} data-testid="flow-save">{replace ? 'Replace the saved flow' : 'Save'}</Button>
                  <Button appearance="subtle" onClick={() => { setDraft(null); setReplace(false); }}>Discard</Button>
                </div>
              </section>
            )}

            <section aria-label="Saved flows" style={{ display: 'grid', gap: 6 }}>
              <Text weight="semibold">Saved flows in this project</Text>
              {ports.length > 0 && (
                <Field label="Replay against this web server of the project">
                  <Select value={port} onChange={(_, d) => setPort(d.value)}>{ports.map((p) => <option key={p.port} value={String(p.port)}>{p.title}</option>)}</Select>
                </Field>
              )}
              {ports.length === 0 && <Text size={100} style={muted}>No web server of this project is running that CodeWorks can see, so Replay is not available yet.</Text>}
              {list === null && <Spinner size="tiny" label="Reading the flows..." />}
              {list && list.flows.length === 0 && <Text size={200}>No flows saved yet.</Text>}
              {list?.flows.map((f) => {
                const r = fresh[f.name] ?? list.results[f.name];
                return (
                  <div key={f.name} role="group" aria-label={`Flow ${f.name}`} style={{ display: 'grid', gap: 4, padding: '4px 8px', background: tokens.colorNeutralBackground1, borderRadius: 6 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <Text size={200}><b>{f.name}</b> ({f.steps} step{f.steps === 1 ? '' : 's'}, {f.checks} check{f.checks === 1 ? '' : 's'}){f.problem ? ` - can't be used: ${f.problem}` : ''}</Text>
                      <Button size="small" disabled={!!f.problem || !port || !!busy} onClick={() => void replay(f.name)} data-testid={`flow-replay-${f.name}`}>{busy === `run:${f.name}` ? 'Replaying...' : 'Replay'}</Button>
                    </div>
                    {f.checks === 0 && !f.problem && <Text size={100} style={muted}>No check: a pass would prove little.</Text>}
                    {r && <ResultLine r={r} project={project} />}
                  </div>
                );
              })}
            </section>
            {reading && (
              <section aria-label="Steps to replay" style={{ display: 'grid', gap: 6 }} data-testid="flow-reading">
                <Text weight="semibold">Read the steps of {reading.name} before it replays</Text>
                <Text size={100} style={muted}>The file may have been changed since you last saw it (Claude can write these files). A replay clicks and types in a fresh page of your project's server.</Text>
                <StepList steps={reading.steps} />
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button appearance="primary" disabled={!port || !!busy} onClick={() => void run(reading.name, reading.sha)} data-testid="flow-replay-confirm">Replay these steps</Button>
                  <Button appearance="subtle" onClick={() => setReading(null)}>Cancel</Button>
                </div>
              </section>
            )}
            {busy.startsWith('run:') && <Spinner size="tiny" label="Replaying in a fresh page..." />}
            {failure && <Text size={200} role="alert" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{failure}</Text>}
            {msg && <Text size={200} role="status">{msg}</Text>}
          </DialogContent>
          <DialogActions><Button appearance="subtle" onClick={onClose}>Close</Button></DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export default function FlowsButton({ session, win }: SlotProps['browser.button']) {
  const [open, setOpen] = useState(false);
  const [rec, setRec] = useState<RecordView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState('');
  const [stopFailure, setStopFailure] = useState('');
  const remote = !!session.host;
  const q = `session=${encodeURIComponent(session.id)}&win=${encodeURIComponent(win)}`;
  // A recording that is already on (the page was reloaded, or another dialog started it) shows at once.
  useEffect(() => {
    if (remote) return;
    let gone = false;
    api<RecordView>(`/api/flows/record?${q}`).then((r) => { if (!gone && r.on) setRec(r); }).catch(() => undefined);
    return () => { gone = true; };
  }, [q, remote]);
  const on = !!rec?.on;
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => { api<RecordView>(`/api/flows/record?${q}`).then((r) => setRec(r.on ? r : null)).catch(() => undefined); }, 2000);
    return () => clearInterval(t);
  }, [on, q]);
  const onStart = async (): Promise<string> => {
    try { setDraft(null); setRec(await api<RecordView>('/api/flows/record', { body: { session: session.id, win, on: true } })); setOpen(false); setNote('Recording. Use the page, then press Stop on the Flows button.'); return ''; } catch (e) { return err(e); }
  };
  const onStop = async (): Promise<string> => {
    try {
      const r = await api<RecordView>('/api/flows/record', { body: { session: session.id, win, on: false } });
      setRec(null); setNote(''); setDraft({ steps: r.steps, skipped: r.skipped, truncated: r.truncated }); setOpen(true);
      return '';
    } catch (e) { return err(e); }
  };
  // Not for sessions on other boxes: their pages are not served from this server.
  if (remote) return null;
  return (
    <>
      <Button size="small" appearance={on ? 'primary' : 'secondary'} data-testid="flows-open" title={on ? 'Recording this window. Open the Flows dialog' : 'Record what you do in this window as a test file, and replay saved ones'} onClick={() => setOpen(true)}
        style={on ? { background: '#dc2626', border: 'none' } : undefined}>{on ? `Recording (${rec?.steps.length ?? 0})` : 'Flows'}</Button>
      {on && <Button size="small" data-testid="flows-stop" onClick={() => void onStop().then((e) => { if (e) { setStopFailure(e); setOpen(true); } })}>Stop recording</Button>}
      {on && note && <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{note}</span>}
      {open && <FlowsDialog session={session} win={win} rec={rec} draft={draft} setDraft={setDraft} onStart={onStart} onStop={onStop} firstFailure={stopFailure} onClose={() => { setOpen(false); setStopFailure(''); }} />}
    </>
  );
}
