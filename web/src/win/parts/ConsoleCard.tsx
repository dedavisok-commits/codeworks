import { useEffect, useMemo, useState } from 'react';
import { Button, Card, Text, makeStyles, tokens } from '@fluentui/react-components';
import { Globe24Filled } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { launchFolderOf, projectOfCwd } from './folderBrowser';
import {
  CONSOLE_POLL_MS, approvedByLine, cardJob, changesOf, consoleAct, progressLine, useCardShown, useConsoleStore, useProjectJobs,
} from './consoleJobs';

/**
 * The console helper's card in the Conversation window, where question cards show. When this
 * session has asked to set something up on a developer console website (bridge tool console_request) it lists the site,
 * the title and the numbered steps with Approve and Decline; he approves once and the session does the whole job. A job the
 * session asks for while working on his own typed order approves itself: its card says "Approved by your message". While it works the card says which step it is on and the newest
 * change, with Stop. When the job ends (done, declined or stopped) the card
 * goes at once; what it did is in the Dev Console window's History. A session that ends stops its job (the server marks it
 * 'stopped' the next time the list is read, and sends no message for it), so the card goes the moment the session is done
 * and asks for the list again, rather than lingering with Approve buttons for a job nobody can do any more.
 */

const useStyles = makeStyles({
  card: { minWidth: 0, borderLeft: `4px solid ${tokens.colorPaletteDarkOrangeBorder2}`, padding: '14px 18px', gap: '10px' },
  head: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' },
  steps: { margin: 0, paddingLeft: '22px', display: 'grid', gap: '4px' },
  actions: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

export default function ConsoleCard({ session }: { session: SessionView }) {
  const s = useStyles();
  const projects = useApp((a) => a.projects);
  const project = projectOfCwd(projects, launchFolderOf(session))?.path ?? null;
  const waiting = useConsoleStore((c) => c.waiting);
  // Asked once for this project, again on every console_job event, and every 5 s while a job of this session works.
  const { jobs, reload } = useProjectJobs(project, (list) => (list.some((j) => j.sessionId === session.id && j.status === 'approved') ? CONSOLE_POLL_MS : 0));
  const ended = session.status === 'done';
  // The session's end is what stops its job: read the list again then, so the server records the stop and every window agrees.
  useEffect(() => { if (ended) void reload(); }, [ended, reload]);
  const [busy, setBusy] = useState<'approve' | 'decline' | 'stop' | ''>('');
  const [error, setError] = useState('');
  // The project's own list wins; a waiting job it hasn't listed (a folder that is no project, or an answer not in yet) comes from the shared one.
  const job = useMemo(() => {
    const mine = (jobs ?? []).filter((j) => j.sessionId === session.id);
    const extra = waiting.filter((j) => j.sessionId === session.id && !mine.some((m) => m.id === j.id));
    return cardJob([...mine, ...extra], session.id);
  }, [jobs, waiting, session.id]);
  // The waiting job on screen, for Send's "approved" typed in the chat (consoleJobs.ts useCardShown): only a card that showed.
  const shownId = job && !ended && job.status === 'waiting' ? job.id : null;
  useEffect(() => {
    if (!shownId) return;
    useCardShown.getState().show(session.id, shownId);
    return () => useCardShown.getState().hide(session.id, shownId); // another window showing it keeps it
  }, [session.id, shownId]);
  if (!job || ended) return null;

  const act = async (action: 'approve' | 'decline' | 'stop') => {
    setBusy(action); setError('');
    try { await consoleAct(job.id, action, job.project); await reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const newest = changesOf(job).at(-1);
  const byMessage = approvedByLine(job);
  return (
    <Card className={s.card} data-testid="console-card" data-status={job.status} data-job={job.id}>
      <div className={s.head}>
        <Globe24Filled />
        <Text weight="semibold" size={400}>{job.status === 'waiting' ? `Console job · ${job.site}` : `Console job · ${job.site} · ${job.title}`}</Text>
      </div>
      {job.status === 'waiting' && (
        <>
          <Text weight="semibold" data-testid="console-title">{job.title}</Text>
          <ol className={s.steps} data-testid="console-steps">{job.steps.map((st, i) => <li key={i}>{st}</li>)}</ol>
          <Text size={200} className={s.muted}>Approve it once and Claude does the whole job in CodeWorks' browser. The Dev Console window shows it live.</Text>
          <div className={s.actions}>
            <Button appearance="primary" disabled={!!busy} data-testid="console-approve" onClick={() => void act('approve')}>{busy === 'approve' ? 'Approving…' : 'Approve'}</Button>
            <Button disabled={!!busy} data-testid="console-decline" onClick={() => void act('decline')}>{busy === 'decline' ? 'Declining…' : 'Decline'}</Button>
          </div>
        </>
      )}
      {job.status === 'approved' && (
        <>
          {byMessage && <Text size={200} data-testid="console-approved-by">{byMessage}</Text>}
          <Text weight="semibold" data-testid="console-progress">{progressLine(job)}</Text>
          {newest && <Text size={200} className={s.muted} data-testid="console-newest">{`Latest: ${newest.text}`}</Text>}
          <div className={s.actions}>
            <Button disabled={!!busy} data-testid="console-stop" title="Stop this console job now: its page closes and Claude is told to stop" onClick={() => void act('stop')}>{busy === 'stop' ? 'Stopping…' : 'Stop'}</Button>
          </div>
        </>
      )}
      {error && <Text size={200} className={s.error} role="alert" data-testid="console-error">{error}</Text>}
    </Card>
  );
}
