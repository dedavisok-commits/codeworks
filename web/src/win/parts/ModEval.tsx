import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input, MessageBar, MessageBarBody, Select, Spinner, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import { modsEvalCancel, modsEvalPlan, modsEvalRun, modsEvalStatus, type EvalCheckKind, type EvalFormCase, type EvalPlan, type EvalStatus } from './mods';

const useStyles = makeStyles({
  box: { display: 'grid', gap: '8px', padding: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusMedium },
  muted: { color: tokens.colorNeutralForeground3 },
  row: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' },
  table: { borderCollapse: 'collapse' },
  cell: { padding: '2px 10px 2px 0', textAlign: 'left' },
});
const say = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');
export const CHECK_KINDS: Array<{ value: EvalCheckKind; label: string; hint: string }> = [
  { value: 'text', label: "The reply contains", hint: 'a word or pattern, such as hello' },
  { value: 'no-text', label: "The reply doesn't contain", hint: 'a word or pattern, such as sorry' },
  { value: 'tool', label: 'Claude uses the tool', hint: 'a tool name, such as Skill' },
  { value: 'no-tool', label: 'Claude never uses the tool', hint: 'a tool name, such as Skill' },
];
export const EXAMPLE: EvalFormCase = { id: 'greets', prompt: 'Say hello to me in one short sentence.', kind: 'text', value: '[Hh]ello' };
const fmt = (n: number | null) => (n === null ? 'not available' : n.toFixed(2));
const sign = (n: number | null) => (n === null ? 'not available' : `${n > 0 ? '+' : ''}${n.toFixed(2)}`);

/**
 * "Test its behaviour": a few plain cases, the count of runs shown first, a Run that only a person's press starts, and
 * the with-the-mod and without-it scores. It spends the person's Claude plan, so nothing here runs by itself or on a timer.
 * A test cannot check a project's rules: a test run loads no CLAUDE.md and no project settings.
 */
export function ModEval({ modKey }: { modKey: string }) {
  const s = useStyles();
  const [cases, setCases] = useState<EvalFormCase[]>([]);
  const [runs, setRuns] = useState(1);
  const [plan, setPlan] = useState<EvalPlan | null>(null);
  const [st, setSt] = useState<EvalStatus | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = async () => { try { const x = await modsEvalStatus(modKey); if (alive.current) { setSt(x); return x; } } catch (e) { if (alive.current) setErr(say(e)); } return null; };
  useEffect(() => { setSt(null); setPlan(null); setErr(''); void load(); }, [modKey]);
  const running = !!st?.running;
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [running, modKey]);
  const edit = (i: number, patch: Partial<EvalFormCase>) => { setCases((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x))); setPlan(null); };
  const showCost = async () => {
    setBusy(true); setErr('');
    try { setPlan((await modsEvalPlan(modKey, cases, runs)).plan); } catch (e) { setErr(say(e)); setPlan(null); } finally { setBusy(false); }
  };
  const run = async () => {
    if (!plan) return;
    setBusy(true); setErr('');
    try { await modsEvalRun(modKey, cases, runs, plan.agentRuns); await load(); } catch (e) { setErr(say(e)); } finally { setBusy(false); }
  };
  const last = st?.last ?? null;
  return (
    <div className={s.box} data-testid="mods-eval">
      <Text weight="semibold">Test its behaviour</Text>
      <Text size={200} className={s.muted}>Write a few things a person might ask, and one check each. Claude Code runs each with the mod loaded and again without it, so you can see what the mod changes. It runs Claude on your own plan, only when you press Run, and never by itself. In a test Claude can use the mod's skills and nothing else: it can't read files, run commands or reach the network. It cannot test a project's rules: a test loads no CLAUDE.md and no project settings. A few cases is a sample, not proof.</Text>
      {err && <MessageBar intent="error"><MessageBarBody data-testid="mods-eval-error">{err}</MessageBarBody></MessageBar>}
      {cases.map((c, i) => (
        <div key={i} className={s.box} data-testid="mods-eval-case">
          <Field label="Name (letters, digits, dashes)"><Input value={c.id} onChange={(_, d) => edit(i, { id: d.value })} disabled={running} /></Field>
          <Field label="What the person asks"><Textarea value={c.prompt} onChange={(_, d) => edit(i, { prompt: d.value })} rows={2} disabled={running} /></Field>
          <div className={s.row}>
            <Field label="Pass when"><Select value={c.kind} onChange={(_, d) => edit(i, { kind: d.value as EvalCheckKind })} disabled={running}>{CHECK_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</Select></Field>
            <Field label={CHECK_KINDS.find((k) => k.value === c.kind)!.hint}><Input value={c.value} onChange={(_, d) => edit(i, { value: d.value })} disabled={running} /></Field>
            <Button size="small" disabled={running} onClick={() => { setCases((x) => x.filter((_, j) => j !== i)); setPlan(null); }}>Remove case</Button>
          </div>
        </div>
      ))}
      <div className={s.row}>
        <Button size="small" disabled={running || cases.length >= 5} onClick={() => { setCases((c) => [...c, { ...EXAMPLE, id: c.length ? `case-${c.length + 1}` : EXAMPLE.id }]); setPlan(null); }}>{cases.length ? 'Add a case' : 'Add an example case'}</Button>
        <Field label="Runs of each case"><Select value={String(runs)} onChange={(_, d) => { setRuns(Number(d.value)); setPlan(null); }} disabled={running}>{[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
        <Button size="small" disabled={busy || running || cases.length === 0} onClick={() => void showCost()}>Show what it will use</Button>
      </div>
      {plan && !running && (
        <div data-testid="mods-eval-plan">
          <Text>{`${plan.agentRuns} runs of Claude on your plan: ${plan.agentRunsWith} with the mod and ${plan.agentRunsWithout} without it (${plan.cases} ${plan.cases === 1 ? 'case' : 'cases'} × ${plan.runs} ${plan.runs === 1 ? 'run' : 'runs'} × 2). No other model calls.`}</Text>
          <div className={s.row}><Button appearance="primary" size="small" disabled={busy} onClick={() => void run()}>{`Run ${plan.agentRuns} runs`}</Button></div>
        </div>
      )}
      {running && (
        <div className={s.row} data-testid="mods-eval-running">
          <Spinner size="tiny" /><Text>{`Running ${st!.running!.plan.agentRuns} runs. This can take several minutes.`}</Text>
          <Button size="small" onClick={() => void modsEvalCancel(modKey).then(() => load())}>Stop</Button>
        </div>
      )}
      {last && !running && (
        <div data-testid="mods-eval-result">
          {last.outcome.ok ? (
            <>
              <Text weight="semibold">Last test: {last.outcome.summary.meanDelta === null ? 'no comparison' : `the mod changed the score by ${sign(last.outcome.summary.meanDelta)} on average`}</Text>
              {last.outcome.summary.partial && <Text className={s.muted}>{last.outcome.summary.partialReason === 'stopped' ? 'You stopped it' : `Stopped early (${last.outcome.summary.partialReason ?? 'unfinished'})`}: not every run was made.</Text>}
              <table className={s.table}>
                <thead><tr><th className={s.cell}>Case</th><th className={s.cell}>With the mod</th><th className={s.cell}>Difference</th></tr></thead>
                <tbody>{last.outcome.summary.cases.map((c) => (
                  <tr key={c.name} data-testid="mods-eval-row"><td className={s.cell}>{c.name}</td><td className={s.cell}>{fmt(c.score)}</td><td className={s.cell}>{sign(c.delta)}</td></tr>
                ))}</tbody>
              </table>
              <Text size={200} className={s.muted}>A score is the share of checks that passed (1.00 is all). The difference is the score with the mod minus the score without it: a case that passes just as well without the mod shows the mod did nothing for it. {last.outcome.summary.claudeVersion ? `Run by Claude Code ${last.outcome.summary.claudeVersion}. ` : ''}Few cases are a sample, not proof.</Text>
            </>
          ) : <Text data-testid="mods-eval-failed">The last test did not finish: {last.outcome.why}</Text>}
        </div>
      )}
    </div>
  );
}
