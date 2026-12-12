import { useCallback, useEffect, useState } from 'react';
import { Button, MessageBar, MessageBarBody, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { FAT_WORDS, LAB_MODE_WORDS, RUNS_VARY, pct, dayOf, type LabEstimate, type LabStatus } from './course';

/**
 * Skill lab, the student's part of the Assignment tab: where the skill and the practice cases are, what a check would
 * cost, Check my skill (quick or full) and the newest reports. A real check is held with every real run until the owner decides; the
 * estimate and the files check still work. It runs on your own login.
 */
export function SkillLabPanel({ project }: { project: string }) {
  const [st, setSt] = useState<LabStatus | null>(null);
  const [est, setEst] = useState<LabEstimate | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const q = encodeURIComponent(project);
  const load = useCallback(async () => { try { setSt(await api<LabStatus>(`/api/course-kit/lab/status?project=${q}`)); } catch (e) { setError((e as Error).message); } }, [q]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!st?.running) return;
    const h = setInterval(() => void load(), 3000);
    return () => clearInterval(h);
  }, [st?.running, load]);

  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  const estimate = (mode: 'quick' | 'full') => act('estimate', async () => { setEst(await api<LabEstimate>('/api/course-kit/lab/estimate', { body: { project, mode } })); });
  const check = () => act('check', async () => { await api('/api/course-kit/lab/check', { body: { project, mode: est!.mode, confirmRuns: est!.plan.agentRuns } }); await load(); });
  const stop = () => act('stop', async () => { await api('/api/course-kit/lab/stop', { body: {} }); await load(); });
  const box = { display: 'grid', gap: 6, padding: '8px 10px', borderRadius: 6, border: `1px solid ${tokens.colorNeutralStroke2}` } as const;

  if (!st) return <div style={box}><Text>{error || 'Loading...'}</Text></div>;
  return (
    <div style={box} data-testid="skill-lab">
      <Text weight="semibold">Skill lab: check my skill</Text>
      <Text size={200}>Write your skill as <code>skill-lab/skills/&lt;a name&gt;/SKILL.md</code> and the cases you practise on in <code>skill-lab/cases.json</code>. Only skills (markdown) are accepted: no scripts. Found: {st.skills.length ? st.skills.join(', ') : 'no skill yet'}; {st.cases} practice case{st.cases === 1 ? '' : 's'}.</Text>
      {st.problems.map((p) => <MessageBar key={p} intent="warning"><MessageBarBody>{p}.</MessageBarBody></MessageBar>)}
      {error && <MessageBar intent="error" role="alert"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button disabled={!!busy || !!st.running} onClick={() => void estimate('quick')}>Estimate a quick check</Button>
        <Button disabled={!!busy || !!st.running} onClick={() => void estimate('full')}>Estimate a full check</Button>
      </div>
      {est && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="lab-estimate">
          <Text size={200}>{LAB_MODE_WORDS[est.mode]}</Text>
          <Text size={200}>This would make {est.plan.agentRuns} agent run{est.plan.agentRuns === 1 ? '' : 's'} on your own Claude login and usage. Cost is capped at ${est.maxCostUsd} list price, which is not your plan's usage. {est.cost.parsed ? est.cost.line : `A rough count is about ${est.rough} tokens added to every turn.`}</Text>
          {est.fat && <MessageBar intent="warning"><MessageBarBody>{FAT_WORDS}</MessageBarBody></MessageBar>}
          {est.held ? (
            <MessageBar intent="warning" data-testid="lab-held"><MessageBarBody>Checking is held. {est.held}</MessageBarBody></MessageBar>
          ) : (
            <div><Button appearance="primary" disabled={!!busy || !!st.running || est.problems.length > 0} onClick={() => void check()}>{busy === 'check' ? 'Starting...' : `Check my skill (${est.plan.agentRuns} runs)`}</Button></div>
          )}
        </div>
      )}
      {st.running && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Text size={200} role="status">Checking ({st.running.mode})... this can take several minutes.</Text><Button size="small" disabled={!!busy} onClick={() => void stop()}>Stop</Button></div>
      )}
      {st.reports.map((r) => (
        <div key={r.at} data-testid="lab-report">
          <Text size={200} weight="semibold">{r.mode === 'full' ? 'Full check' : 'Quick check'} · {dayOf(r.at)}</Text>
          {!r.outcome.ok ? <Text size={200} as="p">Did not finish: {r.outcome.why}</Text> : (
            <>
              <Text size={200} as="p">Score {pct(r.outcome.summary!.overallScore)}{r.mode === 'full' ? (r.outcome.summary!.meanDelta === null ? '' : `, ${r.outcome.summary!.meanDelta >= 0 ? '+' : ''}${Math.round(r.outcome.summary!.meanDelta * 100)} points compared with no skill`) : '. A quick check has no no-skill run to compare with'}.{r.outcome.summary!.partial ? ' Unfinished.' : ''}</Text>
              {r.outcome.summary!.cases.map((c) => <Text key={c.name} size={200} as="p">{c.name}: {pct(c.score)}</Text>)}
            </>
          )}
        </div>
      ))}
      <Text size={200}>{RUNS_VARY} Hand in carries your newest full check and says if the skill changed after it.</Text>
    </div>
  );
}
