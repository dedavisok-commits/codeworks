import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { RULES_OPEN_EVENT, type RulesOpenDetail } from '../../win/parts/rulesOpen';
import { putInMessageBox } from '../../win/parts/messageBox';
import type { BudgetReport, Finding } from './types';

/**
 * The Budget block of Rules & memory. A list, not a grade: every instruction file Claude Code loads with its lines, size and
 * about-tokens (characters divided by four, said so), the memory index cut-off, repeated lines, and lines naming a file or npm script
 * the project lacks. Nothing here changes a file: "Open it" only moves the editor or the memory list to the place. It reads only
 * while open.
 */

const useStyles = makeStyles({
  root: { display: 'grid', gap: '6px', paddingBottom: '8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  toggle: {
    display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent',
    color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  table: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto auto', gap: '2px 10px', fontSize: tokens.fontSizeBase200, alignItems: 'baseline' },
  num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  finding: { display: 'grid', gap: '2px', padding: '4px 8px', background: tokens.colorNeutralBackground1, borderRadius: '6px', fontSize: tokens.fontSizeBase200 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
});

const KIND_LABEL: Record<Finding['kind'], string> = { duplicate: 'Repeated line', 'missing-path': 'File not found', 'missing-script': 'Script not found', 'past-cut': 'Past the memory cut-off' };
const about = (n: number) => `about ${n.toLocaleString('en-US')}`;
const kb = (b: number) => (b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`);

export function BudgetBody({ report, onOpen, onAudit }: { report: BudgetReport; onOpen: (f: Finding) => void; onAudit: () => void }) {
  const s = useStyles();
  const always = report.files.filter((f) => f.load === 'always');
  const demand = report.files.filter((f) => f.load === 'on demand');
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <Text size={200} className={s.muted} title={report.formula}>Token figures are estimates ({report.formula}). Run /context in a session for the exact count.</Text>
      <div className={s.table} role="table" aria-label="Instruction files loaded for every request">
        <Text size={100} weight="semibold" role="columnheader">File</Text><Text size={100} weight="semibold" className={s.num} role="columnheader">Lines</Text><Text size={100} weight="semibold" className={s.num} role="columnheader">Size</Text><Text size={100} weight="semibold" className={s.num} role="columnheader">Tokens</Text>
        {always.map((f, i) => (
          <div key={`${i}:${f.label}`} style={{ display: 'contents' }} role="row">
            <span role="cell" title={f.note}>{f.label}{f.note ? ' *' : ''}</span><span className={s.num} role="cell">{f.lines}</span><span className={s.num} role="cell">{kb(f.bytes)}</span><span className={s.num} role="cell">{about(f.tokens)}</span>
          </div>
        ))}
        <span role="cell"><b>Total per request</b></span><span className={s.num} role="cell"><b>{report.total.lines}</b></span><span className={s.num} role="cell"><b>{kb(report.total.bytes)}</b></span><span className={s.num} role="cell"><b>{about(report.total.tokens)}</b></span>
      </div>
      {always.some((f) => f.note) && always.filter((f) => f.note).map((f, i) => <Text key={`${i}:${f.label}`} size={100} className={s.muted}>* {f.note}</Text>)}
      {demand.length > 0 && (
        <Text size={200} className={s.muted}>
          Read only when needed, so not in the total: {demand.map((f) => `${f.label} (${about(f.tokens)} tokens)`).join('; ')}.
        </Text>
      )}
      {report.memoryIndex && (
        <Text size={200}>
          Memory index: {report.memoryIndex.lines} lines, {kb(report.memoryIndex.bytes)}.{' '}
          {report.memoryIndex.cut
            ? `Claude reads only the first ${report.memoryIndex.loadedLines} (the limit is ${report.limits.memoryIndexLines} lines or ${report.limits.memoryIndexBytes / 1024} KB); ${report.memoryIndex.pastCut} entries are past it.`
            : `All of it is within the ${report.limits.memoryIndexLines} lines or ${report.limits.memoryIndexBytes / 1024} KB Claude reads at the start.`}
        </Text>
      )}
      <Text size={200} className={s.muted}>Memory folder read: {report.memoryDir}</Text>
      <Text weight="semibold" size={200}>Findings ({report.findings.length})</Text>
      {report.findings.length === 0 && <Text size={200} className={s.muted}>Nothing found: no repeated lines, missing files or scripts, or entries past the cut-off.</Text>}
      {report.findings.map((f, i) => (
        <div key={`${i}:${f.kind}:${f.file}:${f.line}`} className={s.finding} role="group" aria-label={`${KIND_LABEL[f.kind]} in ${f.file}, line ${f.line}`}>
          <Text size={200}><b>{KIND_LABEL[f.kind]}</b> in {f.file}, line {f.line}</Text>
          <span className={s.code}>{f.text}</span>
          <Text size={100} className={s.muted}>{f.why}{f.also?.length ? ` Also at ${f.also.map((a) => `${a.file} line ${a.line}`).join('; ')}.` : ''} Nothing is changed for you.</Text>
          {f.open ? <Button size="small" appearance="subtle" style={{ justifySelf: 'start' }} onClick={() => onOpen(f)}>Open it</Button> : <Text size={100} className={s.muted}>This file is not editable in this window.</Text>}
        </div>
      ))}
      {report.partial && <Text size={100} className={s.muted}>Some files or lines were left out because there was too much to read.</Text>}
      {report.notes.map((n, i) => <Text key={`${i}:${n}`} size={100} className={s.muted}>{n}</Text>)}
      <div style={{ display: 'grid', gap: 2, justifyItems: 'start' }}>
        <Button size="small" onClick={onAudit}>Put /doctor prompt-audit in the message box</Button>
        <Text size={100} className={s.muted}>That asks Claude to look for near-matches and lines that contradict each other. It spends usage, and it runs only when you send it.</Text>
      </div>
    </div>
  );
}

export function RuleBudget({ session, project }: SlotProps['rules.block']) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const [report, setReport] = useState<BudgetReport | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  // Only the newest read's answer is shown: a slower answer for the project shown before never lands under this one.
  const seq = useRef(0);
  const read = useCallback(async () => {
    const n = ++seq.current;
    try { const r = await api<BudgetReport>(`/api/rule-budget?project=${encodeURIComponent(project)}`); if (n !== seq.current) return; setReport(r); setError(''); } catch (e) { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); }
  }, [project]);
  useEffect(() => { seq.current++; setReport(null); setError(''); }, [project]);
  useEffect(() => { if (open) void read(); }, [open, read]);
  const openIt = (f: Finding) => {
    if (!f.open) return;
    const detail: RulesOpenDetail = { project, ...(f.open.where === 'claude-md' ? { line: f.open.line } : { memoryFile: f.open.file }) };
    window.dispatchEvent(new CustomEvent(RULES_OPEN_EVENT, { detail }));
  };
  const audit = () => {
    putInMessageBox(session, '/doctor prompt-audit').then(() => setNote('Put in the message box. It spends usage when you send it.')).catch((e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
  };
  return (
    <div className={s.root} data-testid="rule-budget">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Budget</Text>
        <Text size={200} className={s.muted}>what the rules cost per request</Text>
      </button>
      {open && (
        <div id={bodyId} style={{ display: 'grid', gap: 6 }}>
          {error && <Text size={200} role="alert" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{error}</Text>}
          {!report && !error && <Text size={200}>Reading...</Text>}
          {report && <BudgetBody report={report} onOpen={openIt} onAudit={audit} />}
          {note && <Text size={100} className={s.muted}>{note}</Text>}
          <Button size="small" appearance="subtle" style={{ justifySelf: 'start' }} onClick={() => void read()}>Read again</Button>
        </div>
      )}
    </div>
  );
}
