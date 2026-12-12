import { useState } from 'react';
import { Badge, Button, Input, MessageBar, MessageBarBody, Text, makeStyles, tokens } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { CHECK_WORD, DID_NOT_FINISH_WORD, NEEDS_APPROVAL_WORD, OUTCOME_WORD, STATE_WORD, agoText, coverText, forText, specLines } from './text';
import { useDone } from './useDone';
import type { CheckResult, DoneStatus, Report } from './types';

/**
 * The Plan window's Done tab: the project's done.md as the gate will run it, the exact commands a person approves,
 * the last results, and the ways out. Only the commands approved here ever run; a change Claude makes to done.md shows
 * beside the approved copy until a person approves it.
 */

const useStyles = makeStyles({
  root: { display: 'grid', gap: '12px', alignContent: 'start', padding: '10px 12px', overflowY: 'auto', height: '100%', boxSizing: 'border-box', minHeight: 0 },
  row: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  box: { display: 'grid', gap: '4px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  spec: { display: 'grid', gridTemplateColumns: 'minmax(8em, 14em) minmax(0, 1fr)', gap: '2px 10px', fontSize: tokens.fontSizeBase200 },
  label: { color: tokens.colorNeutralForeground3 },
  cmd: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' },
  pre: { margin: '4px 0 0', padding: '6px 8px', maxHeight: '240px', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, background: tokens.colorNeutralBackground3, borderRadius: '4px' },
  muted: { color: tokens.colorNeutralForeground3 },
  report: { display: 'grid', gap: '4px', padding: '6px 8px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}` },
});

const stateColor = (s: Report['state'] | CheckResult['state']): 'success' | 'danger' | 'warning' | 'informative' =>
  s === 'passed' ? 'success' : s === 'failed' ? 'danger' : s === 'incomplete' ? 'warning' : 'informative';

function Spec({ title, spec }: { title: string; spec: NonNullable<DoneStatus['approved']>['spec'] }) {
  const s = useStyles();
  return (
    <div className={s.box} role="group" aria-label={title}>
      <Text weight="semibold" size={200}>{title}</Text>
      <div className={s.spec}>
        {specLines(spec).map((l) => (
          <div key={l.label} style={{ display: 'contents' }}>
            <span className={s.label}>{l.label}</span>
            <span className={l.label === 'Tests' || l.label === 'Lint' ? s.cmd : undefined}>{l.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ReportView({ r }: { r: Report }) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  return (
    <div className={s.report} data-testid="done-report">
      <div className={s.row}>
        <Badge color={stateColor(r.state)} appearance="filled">{STATE_WORD[r.state]}</Badge>
        <Text size={200}>{agoText(r.endedAt ?? r.at)}{r.source === 'manual' ? ', run from this tab' : ''}{r.outcome ? `, ${OUTCOME_WORD[r.outcome]}${r.attempt !== undefined && r.outcome === 'blocked' ? ` (${r.attempt + 1} of ${r.tries})` : ''}` : ''}</Text>
        <Button size="small" appearance="subtle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} the checks</Button>
      </div>
      {open && (
        <>
          {r.warnings.map((w) => <Text key={w} size={200} className={s.muted}>{w}</Text>)}
          {r.checks.map((c, i) => (
            <div key={`${c.id}${i}`}>
              <div className={s.row}>
                <Badge color={stateColor(c.state)} appearance="tint">{CHECK_WORD[c.state]}</Badge>
                <Text size={200} weight="semibold">{c.label}</Text>
                {c.by === 'claude' && <Text size={200} className={s.muted}>marked by Claude, not checked by CodeWorks</Text>}
                {c.command && <code className={s.cmd}>{c.command}</code>}
                {c.command && c.sandboxed !== undefined && <Text size={200} className={s.muted}>{c.sandboxed ? 'ran confined: no network, project read-only unless writable' : 'ran without bubblewrap on this server'}</Text>}
              </div>
              {c.detail && <pre className={s.pre} aria-label={`${c.label} output`}>{c.detail}</pre>}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function DoneTab({ project }: SlotProps['plan.tab']) {
  const s = useStyles();
  const { status: d, error, busy, act, approve, changedWhileLooking, acknowledge } = useDone({ project });
  const [note, setNote] = useState('');
  if (!d) return <div className={s.root}><Text className={s.muted}>{error || 'Loading...'}</Text></div>;
  const fileSpec = d.file.read.spec;
  return (
    <div className={s.root} data-testid="done-tab">
      <div>
        <Text weight="semibold" size={400}>Done gate</Text>
        <div><Text size={200} className={s.muted}>
          When a turn that changed files ends, CodeWorks runs the commands you approved below itself and sends Claude back with what fails. After {d.approved?.spec.tries ?? 3} {(d.approved?.spec.tries ?? 3) === 1 ? 'send-back' : 'send-backs'} it hands the turn to you. It checks the end state, not what Claude says.
        </Text></div>
      </div>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}

      <div className={s.row}>
        <Badge color={d.enabled ? 'success' : 'informative'} appearance="filled">{d.enabled ? 'On for this project' : d.approved ? 'Off for this project' : 'Not set up'}</Badge>
        {!d.file.exists && <Button appearance="primary" disabled={busy} onClick={() => void act('init')}>Make a done.md</Button>}
        {d.file.exists && (
          <Button appearance={d.approved && !d.differs && !d.deps.changed.length && d.enabled ? 'secondary' : 'primary'} disabled={busy || !d.sandbox || changedWhileLooking || d.file.read.empty || d.file.tooBig || (!!d.approved && !d.differs && !d.deps.changed.length && d.enabled)} onClick={() => void approve()}>
            {d.approved && (d.differs || d.deps.changed.length) ? 'Approve this change' : d.approved && !d.enabled ? 'Turn on with these commands' : 'Approve these commands and turn on'}
          </Button>
        )}
        {d.approved && !d.running && <Button disabled={busy || !d.enabled} onClick={() => void act('run')}>Run the checks now</Button>}
        {d.running && <Button disabled={busy} onClick={() => void act('cancel')}>Stop the checks</Button>}
        {d.enabled && <Button disabled={busy} onClick={() => void act('off')}>Turn off for this project</Button>}
      </div>
      {!d.sandbox && (
        <MessageBar intent="error" data-testid="done-no-sandbox"><MessageBarBody>
          This server has no sandbox (bubblewrap), so the Done gate will not approve or run any command here: a command it runs could reach the network, the whole project and the server's files. Ask whoever runs this server to install it (apt install bubblewrap), then come back.
        </MessageBarBody></MessageBar>
      )}
      {changedWhileLooking && (
        <MessageBar intent="warning" data-testid="done-changed-while-looking"><MessageBarBody>
          <b>Changed while you were looking.</b> done.md, or a file its commands depend on, is not what you were shown (Claude may have edited it). Read what is shown now, then say you have.
          <div className={s.row} style={{ marginTop: 6 }}><Button size="small" onClick={acknowledge}>I have read the new version</Button></div>
        </MessageBarBody></MessageBar>
      )}
      {d.running && <Text size={200}>The checks are running ({forText(d.running.startedAt)} so far).</Text>}

      {d.handBack && (
        <MessageBar intent="warning" data-testid="done-handback">
          <MessageBarBody>
            {d.handBack.kind === 'did-not-finish' ? (
              <>
                <b>The checks did not finish</b> {agoText(d.handBack.at)}. {DID_NOT_FINISH_WORD} {d.handBack.failing.join('; ')}.
                <div className={s.row} style={{ marginTop: 6 }}><Button size="small" disabled={busy} onClick={() => void act('dismiss')}>Dismiss</Button></div>
              </>
            ) : d.handBack.kind === 'needs-approval' ? (
              <><b>Needs your approval again</b> {agoText(d.handBack.at)}. {NEEDS_APPROVAL_WORD} {d.handBack.failing.join('; ')}. Read it above, then approve.</>
            ) : (
              <>
                <b>Handed back to you</b> {agoText(d.handBack.at)}: Claude was sent back {d.handBack.tries} {d.handBack.tries === 1 ? 'time' : 'times'} and these still fail: {d.handBack.failing.join('; ')}.
                <div className={s.row} style={{ marginTop: 6 }}>
                  <Input size="small" aria-label="Why you are accepting it (optional)" placeholder="Why (optional)" value={note} onChange={(_, v) => setNote(v.value)} />
                  <Button size="small" disabled={busy} onClick={() => { void act('accept', { note }); setNote(''); }}>Accept anyway</Button>
                </div>
              </>
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      {d.warnings.map((w) => <MessageBar key={w} intent="warning"><MessageBarBody>{w}</MessageBarBody></MessageBar>)}

      {d.file.exists && !d.file.tooBig && <Text size={200} className={s.muted} data-testid="done-covers">{coverText(d.deps.files, d.deps.capped)}</Text>}
      {d.approved && <Spec title={`What runs (approved ${agoText(d.approved.at)})`} spec={d.approved.spec} />}
      {d.file.exists && (!d.approved || d.differs) && !d.file.tooBig && <Spec title={`What ${d.file.path} says now${d.approved ? ' (not approved yet)' : ''}`} spec={fileSpec} />}
      {!d.file.exists && <Text size={200} className={s.muted}>{d.file.path} does not exist yet. It is a plain file in the project: a test command, a lint command, the Style guide check, and whether the Requirements must be marked met. Claude can write it too, but only what you approve here runs.</Text>}

      {d.enabled && !d.running && (
        <div className={s.row}>
          <Button size="small" disabled={busy} onClick={() => { void act('accept', { note }); setNote(''); }}>Accept anyway</Button>
          <Text size={200} className={s.muted}>The next check in the next 10 minutes passes once; a later one runs as usual. This is written in the log below.</Text>
        </div>
      )}

      <div>
        <Text weight="semibold" size={300}>Last checks</Text>
        {d.reports.length === 0 && <div><Text size={200} className={s.muted}>None yet.</Text></div>}
        <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>{d.reports.map((r) => <ReportView key={r.id} r={r} />)}</div>
      </div>

      {d.log.length > 0 && (
        <div>
          <Text weight="semibold" size={300}>Log</Text>
          {d.log.slice(0, 8).map((l) => <div key={`${l.at}${l.what}`}><Text size={200} className={s.muted}>{agoText(l.at)}: {l.what === 'approved' ? 'commands approved' : l.what === 'accepted' ? `accepted anyway${l.note ? ` (${l.note})` : ''}` : 'turned off'}</Text></div>)}
        </div>
      )}
    </div>
  );
}
