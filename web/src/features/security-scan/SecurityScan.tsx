import { useCallback, useEffect, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, MessageBar, MessageBarBody, Radio, RadioGroup,
  Select, Spinner, Text, tokens,
} from '@fluentui/react-components';
import { Shield16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import type { SlotProps } from '../types';
import { COST_WARNING, NOT_SAFE, SEVERITY_WORD, changesWhy, cleanRead, cleanStatus, readLine, usageLine, type ScanRead, type ScanStatus } from './text';

/**
 * The Security scan dialog, opened from a project's row on Home. Three parts: start a scan (the branch's changes by default,
 * or the whole repository, with the 5-hour usage and a plain cost warning shown first), read the report the plugin wrote (the
 * findings are listed here and filed in the Error inbox under Security), and tick findings to line up patch drafts in a session's
 * Up next. A finding's words are data from the scanned code and are shown as plain text. Server: server/src/features/security-scan/.
 */

const q = encodeURIComponent;
const when = (ts: number) => new Date(ts).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function ScanDialog({ project, onClose }: { project: string; onClose(): void }) {
  const [s, setS] = useState<ScanStatus | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [repeat, setRepeat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<'changes' | 'repo'>('changes');
  const [effort, setEffort] = useState('low');
  const [mode, setMode] = useState('manual');
  const [folder, setFolder] = useState('');
  const [read, setRead] = useState<ScanRead | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [sessionId, setSessionId] = useState('');

  const load = useCallback(() => api<unknown>(`/api/security-scan/status?project=${q(project)}`).then((r) => {
    const st = cleanStatus(r);
    if (!st) { setErr('CodeWorks sent an answer this page could not read.'); return; }
    setS(st); setErr('');
    setFolder((f) => f || st.reports[0] || '');
    setSessionId((id) => (st.sessions.some((x) => x.id === id) ? id : st.sessions[0]?.id ?? ''));
  }).catch((e: Error) => setErr(e.message)), [project]);
  useEffect(() => { void load(); }, [load]);

  const why = s ? changesWhy(s) : '';
  useEffect(() => { if (why && scope === 'changes') setScope('repo'); }, [why, scope]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setNote(null); setRepeat(false);
    try { await fn(); } catch (e) { setNote({ ok: false, text: (e as Error).message }); setRepeat((e as { code?: string }).code === 'scan-running'); }
    setBusy(false);
  };
  const start = (anyway = false) => act(async () => {
    const r = await api<{ uncommitted?: boolean }>('/api/security-scan/start', { body: { project, scope, effort, mode, ...(anyway ? { anyway: true } : {}) } });
    setNote({ ok: true, text: `A new session is starting with the scan lined up in its Up next.${r.uncommitted ? ' Work you have not committed is not scanned.' : ''} When the plugin asks which option to use, answer in that session. When it has finished, come back and press Read the results.` });
    await load();
  });
  const readIt = () => act(async () => {
    const r = cleanRead(await api<unknown>('/api/security-scan/read', { body: { project, folder: folder || undefined } }));
    if (!r) throw new Error('CodeWorks sent an answer this page could not read.');
    setRead(r); setPicked([]);
    await load();
  });
  const pick = () => act(async () => {
    if (!read) return;
    const r = await api<{ jobs: string[]; already: number; failed?: number }>('/api/security-scan/pick', { body: { project, folder: read.folder, ids: picked, sessionId } });
    const failed = typeof r.failed === 'number' && r.failed > 0 ? ` ${r.failed === 1 ? 'One picked draft is' : `${r.failed} picked drafts are`} already in Up next but did not send: open Up next and press Try again.` : '';
    setNote({ ok: !failed, text: `Lined up ${r.jobs.length} patch ${r.jobs.length === 1 ? 'draft' : 'drafts'} in that session's Up next${r.already ? ` (${r.already} already waiting)` : ''}. The plugin writes each one as a file; you read it and apply it yourself.${failed}` });
    setPicked([]);
  });

  const pickable = read?.findings.filter((f) => f.pickable && f.id) ?? [];
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface aria-label={`Security scan of ${s?.name ?? 'this project'}`} style={{ maxWidth: 760 }}>
        <DialogBody>
          <DialogTitle>Security scan{s ? `: ${s.name}` : ''}</DialogTitle>
          <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
            {!s && !err && <Spinner size="tiny" label="Looking at the project…" />}
            {s && (
              <>
                {!s.plugin && (
                  <MessageBar intent="warning" data-testid="scan-noplugin">
                    <MessageBarBody>
                      The Claude Security plugin is not turned on for this project, so a scan can&apos;t start. Add it in the Mods window (Find more, search for claude-security), let CodeWorks check it, and turn it on for this project.{' '}
                      <Button appearance="transparent" size="small" style={{ padding: 0, minWidth: 0, verticalAlign: 'baseline' }} onClick={() => openHelp('mods')}>How Mods work</Button>
                    </MessageBarBody>
                  </MessageBar>
                )}
                <Field label="What to scan">
                  <RadioGroup value={scope} onChange={(_, d) => setScope(d.value === 'repo' ? 'repo' : 'changes')} data-testid="scan-scope">
                    <Radio value="changes" label="The changes on this branch (costs less)" disabled={!!why} />
                    <Radio value="repo" label="The whole repository (costs more)" />
                  </RadioGroup>
                  {why && <Text size={200} data-testid="scan-why" style={{ color: tokens.colorNeutralForeground3 }}>{why}</Text>}
                </Field>
                <Field label="Effort">
                  <Select value={effort} onChange={(_, d) => setEffort(d.value)} data-testid="scan-effort">
                    <option value="low">Low (the default, costs least)</option>
                    <option value="medium">Medium</option>
                    <option value="high">High (costs most)</option>
                  </Select>
                </Field>
                <Field label="Permission mode of the scan session">
                  <Select value={mode} onChange={(_, d) => setMode(d.value === 'auto' ? 'auto' : 'manual')} data-testid="scan-mode">
                    <option value="manual">Manual (every command asks you)</option>
                    <option value="auto">Auto</option>
                  </Select>
                  {mode === 'auto' && <Text size={200} data-testid="scan-auto-warning" style={{ color: tokens.colorPaletteRedForeground1 }}>In auto mode commands run without asking, over code the scan treats as untrusted. Pick it only if you accept that.</Text>}
                </Field>
                <Text size={200} data-testid="scan-usage">{usageLine(s)}</Text>
                {s.usage.fuel && <MessageBar intent="warning"><MessageBarBody>Your fuel stop is holding new work. {s.usage.fuel}</MessageBarBody></MessageBar>}
                <Text size={200}>{COST_WARNING}</Text>
                {s.git.dirty > 0 && scope === 'changes' && <Text size={200}>This project has work that is not committed. A scan of the changes reads committed code only.</Text>}
                <div>
                  <Button appearance="primary" icon={<Shield16Regular />} disabled={busy || !s.plugin || !!s.usage.fuel} data-testid="scan-start" onClick={() => void start()}>Start the scan</Button>
                </div>
                {s.last.at && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Last scan started {when(s.last.at)}{s.last.scope ? ` (${s.last.scope === 'repo' ? 'whole repository' : 'branch changes'}${s.last.effort ? `, ${s.last.effort} effort` : ''})` : ''}.</Text>}
                {note && <MessageBar intent={note.ok ? 'success' : 'error'} role="status"><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}
                {repeat && <div><Button size="small" disabled={busy} data-testid="scan-anyway" onClick={() => void start(true)}>Start another anyway</Button></div>}

                <Text weight="semibold">Results</Text>
                {s.reports.length === 0 ? (
                  <Text size={200} data-testid="scan-noreports">No report yet. The plugin makes a CLAUDE-SECURITY folder in the project when a scan finishes.</Text>
                ) : (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
                    <Field label="Report">
                      <Select value={folder} onChange={(_, d) => setFolder(d.value)} data-testid="scan-report">
                        {s.reports.map((r) => <option key={r} value={r}>{r}</option>)}
                      </Select>
                    </Field>
                    <Button disabled={busy} data-testid="scan-read" onClick={() => void readIt()}>Read the results</Button>
                  </div>
                )}
                {read && (
                  <div data-testid="scan-results" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {read.older && <MessageBar intent="warning"><MessageBarBody>This report is for an older version of the code than the project has now.</MessageBarBody></MessageBar>}
                    <Text size={200}>{readLine(read)} {NOT_SAFE}</Text>
                    {(read.unreadable || read.findings.length === 0) && (
                      <>
                        <Text size={200}>{read.unreadable ? 'The findings file could not be read, so here is the report as plain text.' : `The report lists no findings.${read.markdown ? ' Here is its text:' : ''}`}</Text>
                        {read.markdown && <pre data-testid="scan-markdown" style={{ whiteSpace: 'pre-wrap', margin: 0, maxHeight: 240, overflow: 'auto', fontSize: 12 }}>{read.markdown}</pre>}
                      </>
                    )}
                    {read.findings.map((f, i) => (
                      <div key={`${f.id ?? 'x'}-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'start' }}>
                        <Checkbox checked={!!f.id && picked.includes(f.id)} disabled={!f.pickable || busy} aria-label={`Ask for a patch for ${f.id ?? 'this finding'}`} onChange={(_, d) => { if (f.id) toggle(f.id, d.checked === true); }} />
                        <Text size={200}><b>{f.id ?? '(no number)'}</b> · {SEVERITY_WORD[f.severity]} · {f.title}{f.file ? ` · ${f.file}${f.line ? `:${f.line}` : ''}` : ''}</Text>
                      </div>
                    ))}
                    {pickable.length > 0 && (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
                        <Field label="Send the patch requests to this session">
                          <Select value={sessionId} onChange={(_, d) => setSessionId(d.value)} data-testid="scan-session">
                            {s.sessions.length === 0 && <option value="">No session is running in this project</option>}
                            {s.sessions.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </Select>
                        </Field>
                        <Button disabled={busy || picked.length === 0 || !sessionId} data-testid="scan-pick" onClick={() => void pick()}>Ask the plugin for patches ({picked.length})</Button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="subtle" onClick={() => openHelp('security-scan')}>How the scan works</Button>
            <Button appearance="secondary" onClick={onClose} data-testid="scan-close">Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export default function SecurityScan({ project }: SlotProps['home.projectRow']) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="small" icon={<Shield16Regular />} data-testid="scan-open" aria-label={`Security scan of ${project.name}`} title="Scan this project for security problems with Anthropic's Claude Security plugin" onClick={() => setOpen(true)}>Security scan</Button>
      {open && <ScanDialog project={project.path} onClose={() => setOpen(false)} />}
    </>
  );
}
