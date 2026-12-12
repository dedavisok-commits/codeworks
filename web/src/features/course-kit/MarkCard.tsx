import { useCallback, useEffect, useState } from 'react';
import { Button, Checkbox, Field, Input, MessageBar, MessageBarBody, Select, Text, Textarea, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { bandWords, pct, dayOf, pickDiffers, type HeldSet, type PacketView } from './course';

/**
 * Mark skill-lab hand-ins (slot home.card): the teacher's inbox. Take a student's hand-in zip in (read strictly, only skills
 * accepted), keep the held-back cases here (they never go to a student), run them on a packet's skill with the teacher's own login, and
 * download a CSV. Runs vary, so it shows how many cases beat the no-skill run, never one mark; the teacher's judgment stays above it.
 * The course and assignment a packet is marked against are the TEACHER's pick (kept while packets are opened in turn), never the
 * packet's claim: the claim is shown beside the pick, and a run against a pick that differs needs the teacher's tick.
 */
export function MarkCard() {
  const [packets, setPackets] = useState<PacketView[] | null>(null);
  const [sets, setSets] = useState<HeldSet[]>([]);
  const [held, setHeld] = useState(false);
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState('');
  const [pick, setPick] = useState({ course: '', assignment: '' });
  const [anyway, setAnyway] = useState(false);
  const [cases, setCases] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try { const r = await api<{ packets: PacketView[]; running: unknown; held: boolean }>('/api/course-kit/lab/mark/packets'); setPackets(Array.isArray(r?.packets) ? r.packets : []); setHeld(!!r?.held); setRunning(!!r?.running); } catch (e) { setError((e as Error).message); }
  }, []);
  const loadSets = useCallback(async () => {
    try { const r = await api<{ sets: HeldSet[] }>('/api/course-kit/lab/mark/sets'); setSets(Array.isArray(r?.sets) ? r.sets : []); } catch { /* none yet */ }
  }, []);
  useEffect(() => { void load(); void loadSets(); }, [load, loadSets]);
  useEffect(() => { if (!running) return; const h = setInterval(() => void load(), 3000); return () => clearInterval(h); }, [running, load]);

  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setError(''); setMsg(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  const upload = (f: File) => act('upload', async () => { const fd = new FormData(); fd.append('file', f); await api('/api/course-kit/lab/mark/upload', { body: fd }); await load(); });
  const p = packets?.find((x) => x.id === open) ?? null;
  const picked = !!pick.course.trim() && !!pick.assignment.trim();
  const differs = p ? pickDiffers(p, pick) : false;
  const loadCases = async (course: string, assignment: string) => {
    setCases('');
    if (!course.trim() || !assignment.trim()) return;
    try { const r = await api<{ cases: unknown }>(`/api/course-kit/lab/mark/cases?course=${encodeURIComponent(course.trim())}&assignment=${encodeURIComponent(assignment.trim())}`); if (r?.cases) setCases(JSON.stringify(r.cases, null, 2)); } catch { /* none yet */ }
  };
  const choose = (course: string, assignment: string) => { setPick({ course, assignment }); setAnyway(false); void loadCases(course, assignment); };
  const openIt = (x: PacketView) => { setOpen(x.id === open ? '' : x.id); setAnyway(false); };
  const saveCases = () => act('cases', async () => { let raw: unknown; try { raw = JSON.parse(cases); } catch { throw new Error('The cases are not valid JSON'); } const r = await api<{ cases: number }>('/api/course-kit/lab/mark/cases', { body: { course: pick.course.trim(), assignment: pick.assignment.trim(), cases: raw } }); setMsg(`Saved ${r.cases} held-back case${r.cases === 1 ? '' : 's'} on this server.`); await loadSets(); });
  const run = () => act('run', async () => {
    const body = { packet: p!.id, course: pick.course.trim(), assignment: pick.assignment.trim() };
    const e = await api<{ plan: { agentRuns: number } | null; why: string | null }>('/api/course-kit/lab/mark/estimate', { body });
    if (!e.plan) throw new Error(e.why ?? 'There is nothing to run');
    await api('/api/course-kit/lab/mark/run', { body: { ...body, anyway, confirmRuns: e.plan.agentRuns } });
    setMsg(`Running ${e.plan.agentRuns} agent runs on your login, against ${body.course} / ${body.assignment}.`); await load();
  });
  const remove = () => act('delete', async () => { await api('/api/course-kit/lab/mark/delete', { body: { packet: p!.id } }); setOpen(''); await load(); });
  const csv = () => act('csv', async () => {
    const res = await api<Response>('/api/course-kit/lab/mark/csv', { raw: true });
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = 'skill-lab-marks.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  const setKey = (s: { course: string; assignment: string }) => JSON.stringify([s.course, s.assignment]);

  return (
    <section aria-label="Mark skill-lab hand-ins" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, padding: 12, borderRadius: 8, border: `1px solid ${tokens.colorNeutralStroke2}` }} data-testid="mark-card">
      <Text weight="semibold">Mark skill-lab hand-ins</Text>
      <Text size={200}>For a teacher. Take in a student's hand-in zip: only the skill is read, and anything but a skill stops it. The held-back cases stay on this server. A run uses your own Claude login and usage, and runs vary, so this shows how many cases beat the no-skill run, not a mark.</Text>
      {held && <MessageBar intent="warning" data-testid="mark-held"><MessageBarBody>Mark runs are held until the owner decides (the same hold as every real behaviour test). Taking packets in and reading them still works.</MessageBarBody></MessageBar>}
      {error && <MessageBar intent="error" role="alert"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {msg && <Text size={200} role="status">{msg}</Text>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label><Text size={200}>Take in a hand-in (.zip) </Text><input type="file" accept=".zip,application/zip" aria-label="Take in a hand-in zip" disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} /></label>
        <Button size="small" disabled={!!busy || !packets?.length} onClick={() => void csv()}>Download CSV</Button>
      </div>
      {(packets ?? []).map((x) => (
        <div key={x.id} style={{ display: 'grid', gap: 4, padding: 6, borderRadius: 6, border: `1px solid ${tokens.colorNeutralStroke2}` }} data-testid="packet">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Text weight="semibold">{x.label}</Text>
            <Text size={200}>{x.title ?? x.assignment ?? '?'} · {dayOf(x.at)} · {x.problems.length ? 'not accepted' : `${x.skills.length} skill file${x.skills.length === 1 ? '' : 's'}`}</Text>
            <Button size="small" appearance="subtle" aria-expanded={open === x.id} onClick={() => openIt(x)}>{open === x.id ? 'Close' : 'Open'}</Button>
          </div>
          {x.problems.length > 0 && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{x.problems.join('; ')}. It is not run.</Text>}
          {x.marks[0]?.outcome.ok && x.marks[0].outcome.summary && <Text size={200}>Your run{x.marks[0].course ? ` (against ${x.marks[0].course} / ${x.marks[0].assignment}${x.marks[0].differs ? ', not what the packet claims' : ''})` : ''}: {pct(x.marks[0].outcome.summary.overallScore)}. {x.marks[0].outcome.summary.partial ? 'Unfinished: no band (run it again to finish).' : bandWords(x.marks[0].outcome.summary.cases)}</Text>}
          {x.marks[0] && !x.marks[0].outcome.ok && <Text size={200}>Your last run did not finish: {x.marks[0].outcome.why}</Text>}
        </div>
      ))}
      {p && (
        <div style={{ display: 'grid', gap: 6 }} data-testid="packet-open">
          <Text size={200}>Skill files: {p.skills.join(', ') || 'none'}.</Text>
          {p.studentReport && <Text size={200}>The student's own check ({p.studentReport.mode}): {pct(p.studentReport.overallScore)}. {p.studentReport.note}</Text>}
          <Field label="Mark against (your saved held-back cases)">
            <Select aria-label="Mark against" value={sets.some((s) => s.course === pick.course && s.assignment === pick.assignment) ? setKey(pick) : ''} onChange={(_, d) => { if (!d.value) return; const [c, a] = JSON.parse(d.value) as [string, string]; choose(c, a); }}>
              <option value="">{sets.length ? 'Pick a saved set...' : 'No saved sets yet: type a course and assignment below'}</option>
              {sets.map((s) => <option key={setKey(s)} value={setKey(s)}>{s.course} / {s.assignment} ({s.cases} case{s.cases === 1 ? '' : 's'})</option>)}
            </Select>
          </Field>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Field label="Course (your pick)"><Input aria-label="Course (your pick)" value={pick.course} onChange={(_, d) => { setPick((x) => ({ ...x, course: d.value })); setAnyway(false); }} onBlur={() => void loadCases(pick.course, pick.assignment)} /></Field>
            <Field label="Assignment (your pick)"><Input aria-label="Assignment (your pick)" value={pick.assignment} onChange={(_, d) => { setPick((x) => ({ ...x, assignment: d.value })); setAnyway(false); }} onBlur={() => void loadCases(pick.course, pick.assignment)} /></Field>
          </div>
          <Text size={200} data-testid="packet-claim">The packet says: course {p.course ?? '(none)'} · assignment {p.assignment ?? '(none)'}. It comes from the student's server, so it does not choose the cases.</Text>
          {differs && (
            <MessageBar intent="warning" data-testid="pick-differs"><MessageBarBody>
              Your pick ({pick.course.trim()} / {pick.assignment.trim()}) is not what the packet claims. A run is refused unless you tick the box.
              <Checkbox label="Mark against my pick anyway" checked={anyway} onChange={(_, d) => setAnyway(d.checked === true)} />
            </MessageBarBody></MessageBar>
          )}
          <Field label="Held-back cases for your pick (JSON; they stay on this server)" hint="The same shape as practice cases: id, prompt and checks (regex, tool_used)."><Textarea aria-label="Held-back cases" rows={6} value={cases} onChange={(_, d) => setCases(d.value)} /></Field>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button disabled={!!busy || !cases.trim() || !picked} onClick={() => void saveCases()}>Save held-back cases</Button>
            <Button appearance="primary" disabled={!!busy || held || running || p.problems.length > 0 || !picked || (differs && !anyway)} onClick={() => void run()}>{busy === 'run' ? 'Starting...' : 'Run held-back cases'}</Button>
            <Button appearance="subtle" disabled={!!busy} onClick={() => void remove()}>Delete this packet</Button>
          </div>
        </div>
      )}
    </section>
  );
}
