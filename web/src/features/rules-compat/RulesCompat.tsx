import { useCallback, useEffect, useId, useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { RULES_INSERT_EVENT, type RulesInsertDetail } from '../../win/parts/rulesOpen';
import type { CompatReport } from './types';

/**
 * The AGENTS.md block of Rules & memory: which rules file Claude will read by default, the project's AGENTS.md read only, a
 * warning while a new CLAUDE.md would hide it, and a button that puts the `@AGENTS.md` line into the CLAUDE.md editor (unsaved: Save is
 * the person's). It reads when the window opens (a few small files), and shows the file's text only while open.
 */

const IMPORT_LINE = '@AGENTS.md';
const useStyles = makeStyles({
  root: { display: 'grid', gap: '6px', paddingBottom: '8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  toggle: {
    display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent',
    color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  text: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, maxHeight: '240px', overflowY: 'auto', padding: '6px', background: tokens.colorNeutralBackground1, borderRadius: '6px' },
});

export function RulesCompat({ project }: SlotProps['rules.block']) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const [report, setReport] = useState<CompatReport | null>(null);
  const [error, setError] = useState('');
  const read = useCallback(async () => {
    try {
      const r = await api<CompatReport>(`/api/rules-compat?project=${encodeURIComponent(project)}`);
      setReport(r && typeof r === 'object' && r.agents && r.loads ? r : null); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [project]);
  useEffect(() => { setReport(null); setError(''); void read(); }, [read]);
  const has = report?.agents.state === 'ok';
  const addLine = () => window.dispatchEvent(new CustomEvent<RulesInsertDetail>(RULES_INSERT_EVENT, { detail: { project, line: IMPORT_LINE } }));
  // Nothing to say (no AGENTS.md anywhere, no error): stay out of the way.
  if (!report && !error) return null;
  if (report && report.agents.state === 'missing' && !error) return null;
  return (
    <div className={s.root} data-testid="rules-compat">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">AGENTS.md</Text>
        <Text size={200} className={s.muted}>{report?.trap ? 'a new CLAUDE.md here would hide it' : 'the shared instructions file'}</Text>
      </button>
      {report?.trap && <Text size={200} role="alert">Claude reads AGENTS.md here only because there is no CLAUDE.md. Saving a new CLAUDE.md would hide it unless it has the {IMPORT_LINE} line.</Text>}
      {open && (
        <div id={bodyId} style={{ display: 'grid', gap: 6 }}>
          {error && <Text size={200} role="alert">{error}</Text>}
          {report && <Text size={200}>{report.loads.line}</Text>}
          {report && report.agents.error && <Text size={200} className={s.muted}>{report.agents.error}</Text>}
          {has && <pre className={s.text} aria-label="AGENTS.md, read only">{report!.agents.text}</pre>}
          {has && <Text size={100} className={s.muted}>Read only. Only the AGENTS.md at the top of the project is shown, not ones in subfolders.</Text>}
          {has && !report!.imports && (
            <div style={{ display: 'grid', gap: 2, justifyItems: 'start' }}>
              <Button size="small" onClick={addLine}>Add the {IMPORT_LINE} line to CLAUDE.md</Button>
              <Text size={100} className={s.muted}>This puts the line at the end of the CLAUDE.md editor on the left. It is not saved until you press Save there.</Text>
            </div>
          )}
          {has && report!.imports && <Text size={100} className={s.muted}>CLAUDE.md already has the {IMPORT_LINE} line.</Text>}
        </div>
      )}
    </div>
  );
}
