import { useCallback, useEffect, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar,
  MessageBarActions, MessageBarBody, Spinner, Switch, Text, tokens,
} from '@fluentui/react-components';
import { ArrowDownload16Regular, Delete16Regular, Notebook16Regular, ShieldCheckmark16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import type { SlotProps } from '../types';
import { stateOf, useJournalStates, type JournalState } from './states';

/**
 * The Work journal dialog, opened from a project's row on Home: the switch that turns this project's journal on
 * (it is off until then), the one-time notice when "Record new projects" started it, what it holds, the "What is inside"
 * list where the person picks what goes in the packet, an optional period, a preview of the packet's start, the three
 * downloads, the fingerprint check and Delete. The lines were masked when they were kept
 * (server/src/features/work-journal/record.ts); nothing leaves the server unless a download is pressed.
 */

export interface JournalSummary {
  project: string;
  name: string;
  entries: number;
  sessions: number;
  first: number | null;
  last: number | null;
  counts: Record<string, number>;
  kinds: string[];
  labels: Record<string, string>;
  head: string;
  state: JournalState;
  started: number | null;
  noticed: boolean;
  stepsPerMonth: number;
  keepDays: number;
}
interface Preview { text: string; shown: number; total: number }
interface Check { ok: boolean; checked: number; brokenAt?: number; trimmed?: boolean; head: string }

/** How long the dialog waits after the last change of a choice before it asks for a new preview. */
export const PREVIEW_WAIT_MS = 400;

const q = encodeURIComponent;
const when = (ts: number) => new Date(ts).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** A yyyy-mm-dd box's value as the start (or the end) of that day here, in milliseconds; undefined when empty or not a date. */
export function dayMs(v: string, end = false): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const [y, m, d] = v.split('-').map(Number);
  const t = end ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d);
  return Number.isNaN(t.getTime()) ? undefined : t.getTime();
}

/** The packet's address for these choices. */
export function packetUrl(project: string, kinds: string[], from: string, to: string, extra: string): string {
  const f = dayMs(from), t = dayMs(to, true);
  return `/api/work-journal/packet?project=${q(project)}&kinds=${q(kinds.join(','))}${f !== undefined ? `&from=${f}` : ''}${t !== undefined ? `&to=${t}` : ''}${extra}`;
}

/** Save what the server sends as an attachment, fetched first so a refusal shows as an error, not a silent nothing. */
async function download(url: string): Promise<void> {
  const res = await api<Response>(url, { raw: true });
  const blob = await res.blob();
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'work-journal.md';
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

const SWITCH_LABEL: Record<JournalState, string> = {
  recording: 'Recording this project',
  paused: 'Paused: nothing is kept for this project',
  off: 'Off: nothing is kept for this project',
};

export function JournalDialog({ project, onClose }: { project: string; onClose(): void }) {
  const [s, setS] = useState<JournalSummary | null>(null);
  const [err, setErr] = useState('');
  const [previewErr, setPreviewErr] = useState('');
  const [picked, setPicked] = useState<string[] | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const reloadStates = useJournalStates((st) => st.load);

  const load = useCallback(() => api<JournalSummary>(`/api/work-journal?project=${q(project)}`).then((r) => { setS(r); setPicked((p) => p ?? r.kinds); setErr(''); }).catch((e: Error) => setErr(e.message)), [project]);
  useEffect(() => { void load(); }, [load]);

  const kinds = picked ?? [];
  const key = `${kinds.join(',')}|${from}|${to}|${s?.entries ?? -1}`;
  useEffect(() => {
    if (!s || !picked) return;
    // Nothing ticked: no packet to show (the server reads no kinds as every kind), so no preview is asked for.
    if (!picked.length) { setPreview(null); setPreviewErr(''); return; }
    let gone = false;
    const timer = setTimeout(() => {
      api<Preview>(packetUrl(project, picked, from, to, '&preview=1'))
        .then((p) => { if (!gone) { setPreview(p); setPreviewErr(''); } })
        .catch((e: Error) => { if (!gone) setPreviewErr(e.message); });
    }, PREVIEW_WAIT_MS);
    return () => { gone = true; clearTimeout(timer); };
  // Only the choices (in `key`) ask again: a new summary object with the same lines doesn't.
  }, [key, project]);

  const act = (fn: () => Promise<unknown>) => { setBusy(true); setErr(''); void fn().catch((e: Error) => setErr(e.message)).finally(() => setBusy(false)); };
  const toggle = (k: string, on: boolean) => setPicked((p) => { const set = new Set(p ?? []); if (on) set.add(k); else set.delete(k); return (s?.kinds ?? []).filter((x) => set.has(x)); });
  const changed = () => Promise.all([load(), reloadStates(true)]);

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface aria-label={`Work journal of ${s?.name ?? 'this project'}`} style={{ maxWidth: 760 }}>
        <DialogBody>
          <DialogTitle>Work journal{s ? `: ${s.name}` : ''}</DialogTitle>
          <DialogContent>
            {err && <MessageBar intent="error" data-testid="wj-error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
            {!s && !err && <Spinner size="tiny" label="Reading the journal…" />}
            {s && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {s.state === 'recording' && !s.noticed && (
                  <MessageBar intent="info" layout="multiline" data-testid="wj-notice">
                    <MessageBarBody>
                      The journal started recording this project{s.started ? ` on ${when(s.started)}` : ''}, because &quot;Record new projects&quot; is
                      on in Settings › Features. It keeps your prompts, Claude&apos;s replies and steps, commits and tests, masked, on this server only.
                      Turn it off below if you don&apos;t want this project recorded.
                    </MessageBarBody>
                    <MessageBarActions>
                      <Button size="small" data-testid="wj-notice-ok" onClick={() => act(() => api('/api/work-journal/noticed', { method: 'PUT', body: { project } }).then(changed))}>Got it</Button>
                    </MessageBarActions>
                  </MessageBar>
                )}
                <Switch
                  data-testid="wj-recording" checked={s.state === 'recording'} disabled={busy}
                  label={SWITCH_LABEL[s.state]}
                  onChange={(_, d) => act(() => api<JournalSummary>('/api/work-journal/recording', { method: 'PUT', body: { project, on: d.checked } }).then(changed))}
                />
                <Text data-testid="wj-facts">
                  {s.entries
                    ? `${s.entries} lines in ${s.sessions} session${s.sessions === 1 ? '' : 's'}, from ${when(s.first!)} to ${when(s.last!)}.`
                    : s.state === 'recording' ? 'Nothing kept yet. The journal starts with the next thing a session does in this project.' : 'Nothing kept. Turn the switch on to start keeping a journal of this project.'}
                </Text>
                <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                  It shows only what happened in CodeWorks, with keys, passwords and web address queries hidden; Claude&apos;s replies can still
                  quote files and output, so read the preview before you hand it in. It supports a conversation about how the work was made; it never
                  scores anyone. Lines are kept {s.keepDays ? `for ${s.keepDays} days` : 'until you delete them'}. <Button appearance="transparent" size="small" style={{ padding: 0, minWidth: 0, verticalAlign: 'baseline' }} onClick={() => openHelp('work-journal')}>What it can and can&apos;t show</Button>
                </Text>
                <fieldset style={{ border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: 4, padding: '4px 10px' }}>
                  <legend>What is inside</legend>
                  {s.kinds.map((k) => (
                    <Checkbox key={k} data-testid={`wj-kind-${k}`} checked={kinds.includes(k)} onChange={(_, d) => toggle(k, d.checked === true)} label={`${s.labels[k] ?? k} (${s.counts[k] ?? 0})`} />
                  ))}
                </fieldset>
                <div style={{ display: 'flex', gap: 12 }}>
                  <Field label="From (optional)"><Input type="date" value={from} onChange={(_, d) => setFrom(d.value)} data-testid="wj-from" /></Field>
                  <Field label="To (optional)"><Input type="date" value={to} onChange={(_, d) => setTo(d.value)} data-testid="wj-to" /></Field>
                </div>
                <Field
                  label={preview ? `Preview: the start of the packet (${preview.shown < preview.total ? `its first ${preview.shown} of ${preview.total} lines` : `all ${preview.total} lines`})` : 'Preview'}
                  validationState={previewErr ? 'error' : 'none'} validationMessage={previewErr || undefined}
                >
                  <pre data-testid="wj-preview" tabIndex={0} aria-label="Preview of the packet" style={{ maxHeight: 240, overflow: 'auto', margin: 0, padding: 8, whiteSpace: 'pre-wrap', fontSize: 12, background: tokens.colorNeutralBackground3, borderRadius: 4 }}>
                    {!kinds.length ? 'Nothing is ticked, so the packet would be empty. Tick what it should hold.' : preview?.text ?? '…'}
                  </pre>
                </Field>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Button icon={<ArrowDownload16Regular />} appearance="primary" disabled={busy || !kinds.length} data-testid="wj-download-md" onClick={() => act(() => download(packetUrl(project, kinds, from, to, '&format=md')))}>Download (Markdown)</Button>
                  <Button icon={<ArrowDownload16Regular />} disabled={busy || !kinds.length} data-testid="wj-download-html" onClick={() => act(() => download(packetUrl(project, kinds, from, to, '&format=html')))}>Download (web page)</Button>
                  <Button icon={<ArrowDownload16Regular />} disabled={busy || !kinds.length} data-testid="wj-download-jsonl" onClick={() => act(() => download(packetUrl(project, kinds, from, to, '&format=jsonl')))}>Download raw lines</Button>
                  <Button icon={<ShieldCheckmark16Regular />} disabled={busy} data-testid="wj-check" onClick={() => act(() => api<Check>(`/api/work-journal/check?project=${q(project)}`).then(setCheck))}>Check fingerprints</Button>
                </div>
                {check && (
                  <MessageBar intent={check.ok ? 'success' : 'warning'} data-testid="wj-check-result">
                    <MessageBarBody>
                      {check.ok
                        ? `All ${check.checked} lines match their fingerprints.${check.trimmed ? ' (Lines before the first one kept are gone, so the check starts there. The keeping rule removes old lines; lines deleted from the start another way look the same.)' : ''}${check.head ? ` Newest fingerprint: ${check.head}` : ''}`
                        : `Line ${check.brokenAt} doesn't match its fingerprint: the journal was changed after it was written.`}
                    </MessageBarBody>
                  </MessageBar>
                )}
                {s.head && !check && <Text size={200} style={{ wordBreak: 'break-all' }} data-testid="wj-head">Newest fingerprint: <code>{s.head}</code></Text>}
                {asking ? (
                  <MessageBar intent="warning" data-testid="wj-delete-ask">
                    <MessageBarBody>Delete this project&apos;s whole journal? It can&apos;t be brought back. The switch stays as it is.</MessageBarBody>
                    <MessageBarActions>
                      <Button size="small" data-testid="wj-delete-yes" onClick={() => { setAsking(false); act(() => api(`/api/work-journal?project=${q(project)}`, { method: 'DELETE' }).then(() => { setCheck(null); return changed(); })); }}>Delete</Button>
                      <Button size="small" data-testid="wj-delete-no" onClick={() => setAsking(false)}>Keep it</Button>
                    </MessageBarActions>
                  </MessageBar>
                ) : null}
              </div>
            )}
          </DialogContent>
          <DialogActions>
            {s && s.entries > 0 && !asking && <Button icon={<Delete16Regular />} appearance="subtle" data-testid="wj-delete" onClick={() => setAsking(true)}>Delete journal…</Button>}
            <Button appearance="secondary" onClick={onClose} data-testid="wj-close">Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const STATE_WORD: Record<JournalState, string> = { recording: 'recording', paused: 'paused', off: 'off' };

/** The project row's button (slot home.projectRow): says whether this project's journal is recording, paused or off. */
export default function JournalButton({ project }: SlotProps['home.projectRow']) {
  const [open, setOpen] = useState(false);
  const answer = useJournalStates((s) => s.answer);
  const load = useJournalStates((s) => s.load);
  useEffect(() => { void load(); }, [load]);
  const st = stateOf(answer, project.path);
  const fresh = st?.state === 'recording' && !st.noticed;
  const word = st ? STATE_WORD[st.state] : null;
  return (
    <>
      <Button
        size="small" icon={<Notebook16Regular />} data-testid="wj-open" appearance={fresh ? 'primary' : 'secondary'}
        aria-label={`Work journal of ${project.name}${word ? `: ${word}` : ''}${fresh ? ', just started' : ''}`}
        title="The record of how the work in this project was made, and its hand-in packet"
        onClick={() => setOpen(true)}
      >
        Work journal{word ? `: ${word}` : ''}{fresh ? ' (new)' : ''}
      </Button>
      {open && <JournalDialog project={project.path} onClose={() => { setOpen(false); void load(true); }} />}
    </>
  );
}
