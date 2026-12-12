import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Input, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { RULES_INSERT_EVENT, RULES_MEMORY_EVENT, type RulesInsertDetail, type RulesMemoryDetail } from '../../win/parts/rulesOpen';
import type { SaidReport, Suggestion } from './types';

/**
 * The "Said more than once" block of Rules & memory: short proposed rules from corrections you typed more than once to this
 * project's sessions ("Not yet:" notes and lines that start like a correction), each with its evidence and your own quoted lines. It
 * only suggests. Add to CLAUDE.md puts the line (as edited here) at the end of the CLAUDE.md editor, unsaved; Add to memory adds a row
 * to the Add to memory form, unsaved; Not a rule is remembered so it does not come back. Nothing is written until you press Save in
 * the editor or the memory form. It reads only while open, and the lines are shown to you here only.
 */

const useStyles = makeStyles({
  root: { display: 'grid', gap: '6px', paddingBottom: '8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  toggle: {
    display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent',
    color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  card: { display: 'grid', gap: '4px', padding: '6px 8px', background: tokens.colorNeutralBackground1, borderRadius: '6px', fontSize: tokens.fontSizeBase200 },
  quote: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 },
});

/** An answer from the server with every field present, so a partial or older answer can't make a part throw. */
export function normalise(r: unknown): SaidReport | null {
  const d = r as Partial<SaidReport> | null;
  if (!d || typeof d !== 'object' || !Array.isArray(d.suggestions)) return null;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  return {
    project: typeof d.project === 'string' ? d.project : '', min: n(d.min) || 2, moreHidden: n(d.moreHidden), dismissedHidden: n(d.dismissedHidden), coveredHidden: n(d.coveredHidden),
    scanned: { sessions: n(d.scanned?.sessions), messages: n(d.scanned?.messages) }, claudeMdLines: typeof d.claudeMdLines === 'number' ? d.claudeMdLines : null,
    claudeMdState: typeof d.claudeMdState === 'string' ? d.claudeMdState : '', note: typeof d.note === 'string' ? d.note : '',
    suggestions: d.suggestions.filter((s): s is Suggestion => !!s && typeof s === 'object' && typeof (s as Suggestion).line === 'string').map((s) => ({
      line: s.line, count: n(s.count), sessions: n(s.sessions), notYet: n(s.notYet), tokens: Array.isArray(s.tokens) ? s.tokens.filter((t) => typeof t === 'string') : [],
      quotes: Array.isArray(s.quotes) ? s.quotes.filter((q) => !!q && typeof q.text === 'string').map((q) => ({ text: q.text, at: n(q.at), session: String(q.session ?? ''), notYet: q.notYet === true })) : [],
    })),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const when = (ms: number) => new Date(ms).toLocaleDateString();

/** The evidence line: "Said 4 times in 3 sessions. Not yet, 2 times." */
export function evidence(s: Suggestion): string {
  return `Said ${plural(s.count, 'time', 'times')} in ${plural(s.sessions, 'session', 'sessions')}.${s.notYet ? ` Not yet, ${plural(s.notYet, 'time', 'times')}.` : ''}`;
}

function Card({ s, project, mdLines, onDismiss }: { s: Suggestion; project: string; mdLines: number | null; onDismiss: (s: Suggestion) => void }) {
  const css = useStyles();
  const [line, setLine] = useState(s.line);
  const text = line.replace(/\s+/g, ' ').trim().slice(0, 200);
  const toRules = () => {
    // The Rules & memory window answers in its own message bar (added, already there, or can't be edited).
    window.dispatchEvent(new CustomEvent<RulesInsertDetail>(RULES_INSERT_EVENT, { detail: { project, line: text } }));
  };
  const toMemory = () => {
    window.dispatchEvent(new CustomEvent<RulesMemoryDetail>(RULES_MEMORY_EVENT, { detail: { project, name: text.slice(0, 80), body: text } }));
  };
  return (
    <div className={css.card} role="group" aria-label={`Proposed rule: ${s.line.slice(0, 60)}`}>
      <Input value={line} onChange={(_, d) => setLine(d.value)} aria-label="Proposed rule, you can change it" maxLength={200} />
      <Text size={100}>{evidence(s)}</Text>
      <details>
        <summary style={{ cursor: 'pointer' }}>Your own words ({s.quotes.length})</summary>
        {s.quotes.map((q, i) => <p key={`${i}:${q.at}`} className={css.quote}>{when(q.at)}{q.notYet ? ' · Not yet' : ''} · session {q.session}: {q.text}</p>)}
      </details>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button size="small" onClick={toRules} disabled={!text}>Add to CLAUDE.md</Button>
        <Button size="small" onClick={toMemory} disabled={!text}>Add to memory</Button>
        <Button size="small" appearance="subtle" onClick={() => onDismiss(s)}>Not a rule</Button>
      </div>
      <Text size={100} className={css.muted}>
        {mdLines !== null ? `CLAUDE.md has ${mdLines} lines now (Claude Code's own advice is to keep a file under 200). ` : ''}CLAUDE.md may be committed and shared with others, so check the line first.
      </Text>
    </div>
  );
}

export function RememberThis({ project }: SlotProps['rules.block']) {
  const css = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const [report, setReport] = useState<SaidReport | null>(null);
  const [error, setError] = useState('');
  const [min, setMin] = useState(2);
  /** Counts the reads, so an answer that arrives after the project or the number changed is dropped. */
  const seq = useRef(0);
  const read = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await api<unknown>(`/api/remember-this?project=${encodeURIComponent(project)}&min=${min}`);
      if (n === seq.current) { setReport(normalise(r)); setError(''); }
    } catch (e) { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); }
  }, [project, min]);
  useEffect(() => { seq.current++; setReport(null); setError(''); }, [project]);
  useEffect(() => { if (open) void read(); }, [open, read]);
  const dismiss = async (s: Suggestion) => {
    try { await api('/api/remember-this/dismiss', { body: { project, tokens: s.tokens } }); await read(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const reset = async () => {
    try { await api('/api/remember-this/reset', { body: { project } }); await read(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className={css.root} data-testid="remember-this">
      <button type="button" className={css.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Said more than once</Text>
        <Text size={200} className={css.muted}>rules you keep repeating</Text>
      </button>
      {open && (
        <div id={bodyId} style={{ display: 'grid', gap: 6 }}>
          {error && <Text size={200} role="alert">{error}</Text>}
          {!report && !error && <Text size={200}>Reading...</Text>}
          {report && report.suggestions.length === 0 && <Text size={200} className={css.muted}>Nothing found yet: no correction typed {min} or more times to this project's sessions.</Text>}
          {report?.suggestions.map((s, i) => <Card key={`${i}:${s.tokens.join('.')}`} s={s} project={project} mdLines={report.claudeMdLines} onDismiss={(x) => void dismiss(x)} />)}
          {report && report.moreHidden > 0 && <Text size={100} className={css.muted}>{plural(report.moreHidden, 'more is', 'more are')} not shown (five at a time).</Text>}
          {report && (report.coveredHidden > 0 || report.dismissedHidden > 0) && (
            <Text size={100} className={css.muted}>
              {report.coveredHidden > 0 ? `${plural(report.coveredHidden, 'proposal is', 'proposals are')} hidden because CLAUDE.md or memory already says it. ` : ''}
              {report.dismissedHidden > 0 ? `${plural(report.dismissedHidden, 'proposal is', 'proposals are')} hidden because you said Not a rule. ` : ''}
              {report.dismissedHidden > 0 && <Button size="small" appearance="transparent" onClick={() => void reset()}>Bring them back</Button>}
            </Text>
          )}
          {report && <Text size={100} className={css.muted}>Found {plural(report.scanned.messages, 'line that looks', 'lines that look')} like a correction in the last {plural(report.scanned.sessions, 'session', 'sessions')} of this project (up to 40, the last 90 days). {report.note}</Text>}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12 }}>Only if said at least{' '}
              <select value={min} onChange={(e) => setMin(Number(e.target.value))} aria-label="Smallest number of times a line was said">
                {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} times</option>)}
              </select>
            </label>
            <Button size="small" appearance="subtle" onClick={() => void read()}>Look again</Button>
          </div>
          <Text size={100} className={css.muted}>These are your own typed words, found by the words they share (no AI is asked), shown only to you here. A line that looks like a key or password is left out. Nothing is written to a file until you press Save.</Text>
        </div>
      )}
    </div>
  );
}
