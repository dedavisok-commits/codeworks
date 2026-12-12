import { useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Select, Spinner, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { putInMessageBox } from '../../win/parts/messageBox';
import type { SlotProps } from '../types';
import { DISCLAIMER, buildA11yPrompt } from './prompt';
import type { A11yIssue, A11yReport, PortChoice } from './types';

/**
 * The Accessibility check: a button in the Preview toolbar. The dialog lists this project's web servers (Preview's Detected
 * ports), takes a path, runs the check on the server (axe-core in CodeWorks' own browser) and lists the problems found. It is worded as
 * "problems found", never "accessible". Nothing goes to Claude unless the person presses Send to Claude. The page text in the list
 * was masked on the server; it is drawn as plain text.
 */

const IMPACT_LABEL: Record<string, string> = { critical: 'Critical', serious: 'Serious', moderate: 'Moderate', minor: 'Minor' };

function IssueRow({ i }: { i: A11yIssue }) {
  return (
    <div role="group" aria-label={`${IMPACT_LABEL[i.impact ?? ''] ?? 'Unrated'}: ${i.help}`} data-testid="a11y-issue"
      style={{ display: 'grid', gap: 2, padding: '4px 8px', background: tokens.colorNeutralBackground1, borderRadius: 6, fontSize: tokens.fontSizeBase200 }}>
      <Text size={200}><b>{IMPACT_LABEL[i.impact ?? ''] ?? 'Unrated'}</b>: {i.help} <span style={{ color: tokens.colorNeutralForeground3 }}>({i.rule}, {i.count} element{i.count === 1 ? '' : 's'})</span></Text>
      {i.nodes.map((n, k) => (
        <div key={`${k}:${n.target}`} style={{ fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
          {n.target}{n.html ? ` : ${n.html}` : ''}
        </div>
      ))}
      {i.count > i.nodes.length && <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>and {i.count - i.nodes.length} more of the same</Text>}
      {i.helpUrl && <a href={i.helpUrl} target="_blank" rel="noreferrer noopener" style={{ fontSize: tokens.fontSizeBase100 }}>How to fix it (opens in a new tab)</a>}
    </div>
  );
}

export function A11yBody({ report }: { report: A11yReport }) {
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="a11y-report">
      <Text size={200} role="status">
        {report.violations.length === 0 ? 'The automatic check found no problems on this page. That is not a pass.' : `The automatic check found ${report.violations.length} problem${report.violations.length === 1 ? '' : 's'} on this page.`}
        {report.needsReview.length ? ` ${report.needsReview.length} more need a person to look.` : ''}
      </Text>
      <Text size={100} data-testid="a11y-seen" style={{ color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' }}>Checked: {report.finalUrl || report.url}{report.title ? ` (title: ${report.title})` : ''}</Text>
      <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>{DISCLAIMER}</Text>
      {report.violations.map((i) => <IssueRow key={`v:${i.rule}`} i={i} />)}
      {report.needsReview.length > 0 && <Text weight="semibold" size={200}>Needs a person to look ({report.needsReview.length})</Text>}
      {report.needsReview.map((i) => <IssueRow key={`n:${i.rule}`} i={i} />)}
      {report.notes.map((n, k) => <Text key={`${k}:${n}`} size={100} style={{ color: tokens.colorNeutralForeground3 }}>{n}</Text>)}
    </div>
  );
}

export function A11yDialog({ session, onClose }: { session: SlotProps['preview.button']['session']; onClose(): void }) {
  const project = session.cwd;
  const [ports, setPorts] = useState<PortChoice[] | null>(null);
  const [port, setPort] = useState('');
  const [pagePath, setPagePath] = useState('/');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [report, setReport] = useState<A11yReport | null>(null);

  useEffect(() => {
    let gone = false;
    api<{ ports?: PortChoice[] }>(`/api/preview/ports?session=${encodeURIComponent(session.id)}`)
      .then((r) => {
        if (gone) return;
        const mine = (r.ports ?? []).filter((p) => p.port >= 1024 && (p.own || (!!project && p.projectPath === project)));
        setPorts(mine);
        setPort((cur) => cur || (mine[0] ? String(mine[0].port) : ''));
      })
      .catch((e: Error) => { if (!gone) { setPorts([]); setErr(e.message); } });
    return () => { gone = true; };
  }, [session.id, project]);

  const run = async () => {
    setBusy(true); setErr(''); setNote('');
    try { setReport(await api<A11yReport>('/api/a11y-check', { body: { project, port: Number(port), path: pagePath } })); } catch (e) { setReport(null); setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  const send = () => {
    if (!report) return;
    putInMessageBox(session, buildA11yPrompt(report)).then(() => setNote('Put in the message box. It runs only when you send it.')).catch((e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
  };

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 760, width: 'calc(92vw / var(--cw-scale, 1))' }}>
        <DialogBody>
          <DialogTitle>Accessibility check</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8, maxHeight: 'calc(70dvh / var(--cw-scale, 1))', overflow: 'auto' }}>
            <Text size={200}>Opens a page this project serves in CodeWorks' own browser, runs axe-core on it and lists the problems it finds. Requests that send data are held back. Ordinary page loads (GET) still happen with the browser's logins, and the page's own scripts run, so don't check a page whose links or scripts change things when it loads.</Text>
            {ports === null && <Spinner size="tiny" label="Looking for this project's web servers..." />}
            {ports !== null && ports.length === 0 && <Text size={200} role="status">No web server of this project is running that CodeWorks can see. Start the project's dev server or open its Apache site, then open this again.</Text>}
            {ports !== null && ports.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: 8 }}>
                <Field label="Web server">
                  <Select value={port} onChange={(_, d) => setPort(d.value)}>
                    {ports.map((p) => <option key={p.port} value={String(p.port)}>{p.title}</option>)}
                  </Select>
                </Field>
                <Field label="Page (starts with /)">
                  <Input value={pagePath} onChange={(_, d) => setPagePath(d.value)} />
                </Field>
              </div>
            )}
            {busy && <Spinner size="tiny" label="Checking the page..." />}
            {err && <Text size={200} role="alert" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{err}</Text>}
            {report && <A11yBody report={report} />}
            {note && <Text size={100} role="status">{note}</Text>}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !port} onClick={() => void run()} data-testid="a11y-run">{report ? 'Check again' : 'Check this page'}</Button>
            <Button disabled={!report || report.violations.length === 0} onClick={send} data-testid="a11y-send">Send to Claude</Button>
            <Button appearance="subtle" onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export default function A11yButton({ session }: SlotProps['preview.button']) {
  const [open, setOpen] = useState(false);
  // Not for sessions on other boxes: their pages are not served from this server.
  if (session.host) return null;
  return (
    <>
      <button className="btn sm" data-testid="a11y-open" title="Check a page of this project for accessibility problems" aria-label="Accessibility check" onClick={() => setOpen(true)}>Accessibility check</button>
      {open && <A11yDialog session={session} onClose={() => setOpen(false)} />}
    </>
  );
}
