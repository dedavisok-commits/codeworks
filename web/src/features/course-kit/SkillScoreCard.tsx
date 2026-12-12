import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Field, Input, MessageBar, MessageBarBody, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { FAT_WORDS, pct, type ScoreEstimate, type ScoreStatus } from './course';

/**
 * Score a course's skills (slot home.card): the course author's tool. Type the course address and the assignment, press
 * Estimate (the runs, what the skills add to every turn), tick that the skills are yours, press Score (real model calls on your own
 * Claude login), then Freeze this version: it pins one commit, and asks for your say-so when the score fell.
 */
export function SkillScoreCard() {
  const [source, setSource] = useState('');
  const [assignment, setAssignment] = useState('');
  const [commit, setCommit] = useState('');
  const [est, setEst] = useState<ScoreEstimate | null>(null);
  const [mine, setMine] = useState(false);
  const [status, setStatus] = useState<ScoreStatus | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [needsSay, setNeedsSay] = useState(false);
  const [frozen, setFrozen] = useState('');
  const seq = useRef(0);
  const q = `source=${encodeURIComponent(source.trim())}&assignment=${encodeURIComponent(assignment.trim())}`;
  const body = (extra: Record<string, unknown> = {}) => ({ source: source.trim(), assignment: assignment.trim(), ...(commit.trim() ? { commit: commit.trim() } : {}), ...extra });

  const load = useCallback(async () => {
    if (!source.trim() || !assignment.trim()) return;
    const n = ++seq.current;
    try { const s = await api<ScoreStatus>(`/api/course-kit/skills/status?${q}`); if (n === seq.current) setStatus(s); } catch { /* the buttons say what is wrong */ }
  }, [q, source, assignment]);
  useEffect(() => {
    if (!status?.running) return;
    const h = setInterval(() => void load(), 3000);
    return () => clearInterval(h);
  }, [status?.running, load]);

  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setError(''); setFrozen(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  const estimate = () => act('estimate', async () => { setNeedsSay(false); setEst(await api<ScoreEstimate>('/api/course-kit/skills/estimate', { body: body() })); await load(); });
  const score = () => act('score', async () => { await api('/api/course-kit/skills/score', { body: body({ confirmRuns: est!.plan.agentRuns, iWroteThese: mine }) }); await load(); });
  const stop = () => act('stop', async () => { await api('/api/course-kit/skills/stop', { body: {} }); await load(); });
  const freeze = (override: boolean) => act('freeze', async () => {
    try { const r = await api<{ commit: string; overridden: boolean }>('/api/course-kit/skills/freeze', { body: body({ commit: commit.trim() || est?.commit, ...(override ? { override: true } : {}) }) }); setFrozen(r.commit); setNeedsSay(false); await load(); }
    catch (e) { if ((e as Error).message.startsWith('Not frozen')) setNeedsSay(true); throw e; }
  });
  const last = status?.last?.outcome;

  return (
    <section aria-label="Score a course's skills" style={{ display: 'grid', gap: 8, padding: 12, borderRadius: 8, border: `1px solid ${tokens.colorNeutralStroke2}` }} data-testid="skill-score">
      <Text weight="semibold">Score a course's skills</Text>
      <Text size={200}>For a teacher: tests whether the assignment's skills make Claude behave better, with canned prompts you wrote in <code>evals/cases.json</code>. It uses your own Claude login and real usage; it shows the count first.</Text>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(12em, 1fr))', gap: 6 }}>
        <Field label="Course address or folder"><Input aria-label="Course address or folder" value={source} onChange={(_, d) => { setSource(d.value); setEst(null); }} /></Field>
        <Field label="Assignment"><Input aria-label="Assignment folder name" value={assignment} onChange={(_, d) => { setAssignment(d.value); setEst(null); }} /></Field>
        <Field label="Version (optional)" hint="A commit id; blank is the newest."><Input aria-label="Version" value={commit} onChange={(_, d) => { setCommit(d.value); setEst(null); }} /></Field>
      </div>
      {error && <MessageBar intent="error" role="alert"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      <div><Button disabled={!!busy || !source.trim() || !assignment.trim()} onClick={() => void estimate()}>{busy === 'estimate' ? 'Reading...' : 'Estimate'}</Button></div>
      {est && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="skill-estimate">
          <Text size={200}>{est.title}: {est.skillFiles} skill file{est.skillFiles === 1 ? '' : 's'}, {est.cases} case{est.cases === 1 ? '' : 's'}. This would make {est.plan.agentRuns} agent runs ({est.plan.runs} of each case, with the skills and without). Cost is capped at ${est.maxCostUsd} list price; that is not your plan's usage.</Text>
          <Text size={200}>{est.cost.parsed ? est.cost.line : `Claude Code's own figure is not available (${est.cost.why ?? 'unknown'}); a rough count from the descriptions is about ${est.rough} tokens.`}</Text>
          {est.fat && <MessageBar intent="warning"><MessageBarBody>{FAT_WORDS}</MessageBarBody></MessageBar>}
          {est.previous && <Text size={200}>The last score, at commit {est.previous.commit.slice(0, 10)}, was {pct(est.previous.score)}.</Text>}
          {est.held ? (
            <MessageBar intent="warning" data-testid="skill-held"><MessageBarBody>Score is held. {est.held}</MessageBarBody></MessageBar>
          ) : (
            <>
              <Checkbox checked={mine} onChange={(_, d) => setMine(d.checked === true)} label="I wrote these skills (the test runs them with my login)" />
              <div style={{ display: 'flex', gap: 6 }}>
                <Button appearance="primary" disabled={!!busy || !mine || !!status?.running} onClick={() => void score()}>{busy === 'score' ? 'Starting...' : `Score (${est.plan.agentRuns} runs)`}</Button>
                {status?.running && <Button disabled={!!busy} onClick={() => void stop()}>Stop</Button>}
              </div>
            </>
          )}
        </div>
      )}
      {status?.running && <Text size={200} role="status">Scoring... this can take several minutes.</Text>}
      {last && !status?.running && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="skill-result">
          {!last.ok ? <Text size={200}>The last score did not finish: {last.why}</Text> : (
            <>
              <Text size={200}>Last score (commit {status!.last!.commit.slice(0, 10)}): {pct(last.summary!.overallScore)} with the skills, {last.summary!.meanDelta === null ? 'no difference figure' : `${Math.abs(Math.round(last.summary!.meanDelta * 100))} points ${Math.round(last.summary!.meanDelta * 100) < 0 ? 'worse' : 'better'} than without`}.{last.summary!.partial ? ' Unfinished.' : ''} {last.summary!.claudeVersion ? `Claude Code ${last.summary!.claudeVersion}.` : ''} Runs vary: do not trust one score.</Text>
              {last.summary!.cases.map((c) => <Text key={c.name} size={200}>{c.name}: {pct(c.score)}</Text>)}
            </>
          )}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Button disabled={!!busy} onClick={() => void freeze(false)}>Freeze this version</Button>
            {needsSay && <Button disabled={!!busy} onClick={() => void freeze(true)}>Freeze anyway (I have read the results)</Button>}
          </div>
        </div>
      )}
      {frozen && <MessageBar intent="success" role="status"><MessageBarBody>Frozen. Give your students this version id, to type in "Exact version": <code>{frozen}</code></MessageBarBody></MessageBar>}
      {(status?.freezes ?? []).length > 0 && <Text size={200}>Frozen before: {status!.freezes.map((f) => `${f.commit.slice(0, 10)} (${pct(f.score)}${f.overridden ? ', by your say-so' : ''})`).join(', ')}.</Text>}
    </section>
  );
}
