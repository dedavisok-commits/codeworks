import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarBody, Spinner, Text, tokens } from '@fluentui/react-components';
import { CalendarClock16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openHelp } from '../../help/open';
import { cleanWeekly, modeLine, weeklyWord, type Weekly } from './text';

/**
 * The weekly deep pass (follow-on), in the Error inbox's button row: a button that says whether the pass is on, and a dialog
 * that shows exactly what a week's run sends, when, on which model and which guards will not act, before it is turned on. It is off
 * until then. The job is an ordinary repeating job (see the Repeating jobs window); server: server/src/features/security-lane/weekly.ts.
 */
const when = (ts: number) => new Date(ts).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function WeeklyPass({ project }: { project: string | null }) {
  // The job can pause itself, run or be changed in the Repeating jobs window while the inbox stays open: read it again when the
  // inbox changes and whenever the dialog opens, so the button word, Last run and Next runs are never an old picture.
  const version = useApp((a) => a.errorsVersion);
  const [w, setW] = useState<Weekly | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!project) { setW(null); return; }
    try { setW(cleanWeekly(await api<unknown>(`/api/security-lane/weekly?project=${encodeURIComponent(project)}`))); } catch { setW(null); }
  }, [project]);
  useEffect(() => { void load(); }, [load, version]);

  const set = async (on: boolean) => {
    if (!project || !w) return;
    setBusy(true); setErr('');
    try { await api('/api/security-lane/weekly', { body: { project, on, ...(on ? { approval: w.preview.approval } : {}) } }); await load(); setOpen(false); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  if (!project || !w) return null;
  return (
    <>
      <Button size="small" appearance="subtle" icon={<CalendarClock16Regular />} data-testid="weekly-open" onClick={() => { setErr(''); setOpen(true); void load(); }} aria-label={`Weekly security pass: ${weeklyWord(w)}`}>Weekly pass: {weeklyWord(w)}</Button>
      {open && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setOpen(false); }}>
          <DialogSurface aria-label="Weekly security pass" style={{ maxWidth: 640 }}>
            <DialogBody>
              <DialogTitle>Weekly security pass</DialogTitle>
              <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {!w.available && <MessageBar intent="warning"><MessageBarBody>The weekly pass is a repeating job, and Repeating jobs is off. Turn it on in Settings › Features first.</MessageBarBody></MessageBar>}
                {!w.git && <MessageBar intent="warning"><MessageBarBody>This project isn&apos;t a git repository, so there are no branch changes to review.</MessageBarBody></MessageBar>}
                <Text size={200}>Once a week ({w.preview.schedule}) CodeWorks opens a session of its own on the {w.preview.model} model, asks it to run Claude&apos;s /security-review on this project&apos;s branch and to record what it finds under Security in the Error inbox. It uses your Claude allowance each time it runs. It is off until you turn it on, and you can turn it off here or delete it in the Repeating jobs window.</Text>
                <Text size={200}>It sends this, after one line telling the session that nobody is watching:</Text>
                <pre data-testid="weekly-sends" style={{ whiteSpace: 'pre-wrap', margin: 0, maxHeight: 200, overflow: 'auto', fontSize: 12 }}>{w.preview.sends}</pre>
                <Text size={200} data-testid="weekly-limits">{modeLine(w.preview.mode)}{w.preview.tokenCap ? ` Each run stops at about ${w.preview.tokenCap.toLocaleString('en-US')} tokens (an estimate).` : ''}</Text>
                {w.preview.next.length > 0 && <Text size={200}>Next runs: {w.preview.next.map(when).join('; ')}.</Text>}
                {w.preview.warnings.map((x) => <Text key={x} size={200} style={{ color: tokens.colorNeutralForeground3 }}>{x}</Text>)}
                {w.last && <Text size={200}>Last run: {w.last.status}{w.last.why ? ` (${w.last.why})` : ''}.</Text>}
                {w.paused && <Text size={200}>Paused{w.pausedWhy ? `: ${w.pausedWhy}` : ''}.</Text>}
                <Text size={200} weight="semibold">No findings does not mean the code is safe.</Text>
                {err && <MessageBar intent="error" role="status"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
                {busy && <Spinner size="tiny" />}
              </DialogContent>
              <DialogActions>
                <Button appearance="subtle" onClick={() => openHelp('security-lane')}>What it does not catch</Button>
                {w.on ? <Button disabled={busy} data-testid="weekly-off" onClick={() => void set(false)}>Turn off</Button>
                  : <Button appearance="primary" disabled={busy || !w.available || !w.git} data-testid="weekly-on" onClick={() => void set(true)}>{w.paused ? 'Resume weekly pass' : 'Turn on weekly pass'}</Button>}
                <Button appearance="secondary" onClick={() => setOpen(false)}>Close</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}
