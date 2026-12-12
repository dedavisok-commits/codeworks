import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Input, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import type { DraftBody, Guard, GuardList, Kind, Mark, Rule, TestReport, Tool } from './types';

/**
 * The Guards block of Rules & memory. Each rule of the project's CLAUDE.md (a "## " section or a bullet) is marked Advice
 * (text only), Dry run (reports what it would have refused), Enforced, or Not running / Off here when a guard is switched on but
 * cannot run. "Make this a guard" opens a card: what to match (words of a command or a path, never code), examples that must be
 * refused and examples that must pass, Run tests (on the installed copy, and the known ways round it), Dry run, Enforce. A guard
 * reads names only, and the block says so all the time. It reads only while open, and every change is the person's own press.
 */

const useStyles = makeStyles({
  root: { display: 'grid', gap: '6px', paddingBottom: '8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  toggle: {
    display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent',
    color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  row: { display: 'grid', gap: '3px', padding: '5px 8px', background: tokens.colorNeutralBackground1, borderRadius: '6px', fontSize: tokens.fontSizeBase200 },
  card: { display: 'grid', gap: '6px', padding: '8px', border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: '6px', fontSize: tokens.fontSizeBase200 },
  mark: { fontWeight: 600, fontSize: tokens.fontSizeBase100 },
});

export const MARK_TEXT: Record<Mark, string> = { advice: 'Advice', dry: 'Dry run', enforced: 'Enforced', 'not-running': 'Not running', 'off-here': 'Off in this project' };
const KIND_TEXT: Record<Kind, string> = { 'command-words': 'Refuse shell commands that hold certain words', 'path-glob': 'Refuse editing or reading files that match a path', ask: 'Stop Claude and make it ask first' };
const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
/** Pieces in backticks in a rule: a good first guess for the words of a pattern. */
export function backticked(text: string): string[] {
  const out: string[] = [];
  const parts = text.split('`');
  for (let i = 1; i < parts.length; i += 2) if (parts[i] && parts[i].length <= 80 && out.length < 5) out.push(parts[i].trim());
  return out;
}

/** What the card sends as a draft (the saved guard goes through the same shape to be compared with it). */
function draftOf(kind: Kind, askOn: 'command' | 'path', tools: Tool[], patterns: string, block: string, pass: string): DraftBody {
  const aboutPaths = kind === 'path-glob' || (kind === 'ask' && askOn === 'path');
  return { kind, ...(kind === 'ask' ? { askOn } : {}), tools: aboutPaths ? tools.filter((t) => !['Bash', 'Monitor'].includes(t)) : ['Bash', 'Monitor'], patterns: lines(patterns), examples: { block: lines(block), pass: lines(pass) } };
}
/** A draft as text to compare, cleaned as the server saves it (spaces in a pattern made one, tools without order or repeats). */
const sameDraft = (d: DraftBody): string => JSON.stringify({ ...d, tools: [...new Set(d.tools)].sort(), patterns: d.patterns.map((x) => x.replace(/\s+/g, ' ')) });

function Draft({ rule, project, guard, onDone }: { rule: Rule; project: string; guard: Guard | null; onDone: () => void }) {
  const s = useStyles();
  const [kind, setKind] = useState<Kind>(guard?.kind ?? 'command-words');
  const [askOn, setAskOn] = useState<'command' | 'path'>(guard?.askOn ?? 'command');
  const [tools, setTools] = useState<Tool[]>(guard?.tools ?? ['Edit', 'Write']);
  const [patterns, setPatterns] = useState((guard?.patterns ?? backticked(rule.text)).join('\n'));
  const [block, setBlock] = useState((guard?.examples.block ?? []).join('\n'));
  const [pass, setPass] = useState((guard?.examples.pass ?? []).join('\n'));
  const [scope, setScope] = useState<'project' | 'all'>(guard?.project === '*' ? 'all' : 'project');
  const [report, setReport] = useState<TestReport | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const aboutPaths = kind === 'path-glob' || (kind === 'ask' && askOn === 'path');
  const body = (): DraftBody => draftOf(kind, askOn, tools, patterns, block, pass);
  // The card differs from the saved guard: Dry run and Enforce would switch on the saved one, not what the card shows.
  const edited = !!guard && (scope !== (guard.project === '*' ? 'all' : 'project') || sameDraft(body()) !== sameDraft(draftOf(guard.kind, guard.askOn ?? 'command', guard.tools, guard.patterns.join('\n'), guard.examples.block.join('\n'), guard.examples.pass.join('\n'))));
  const act = async (f: () => Promise<void>) => { setBusy(true); setMsg(''); try { await f(); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  const save = () => api<{ id: string }>('/api/rule-guard/draft', { body: { project, rule: rule.id, scope, draft: body() } });
  const saveAndTest = () => act(async () => { const d = await save(); setReport(await api<TestReport>('/api/rule-guard/test', { body: { project, guard: d.id } })); onDone(); });
  const setMode = (mode: 'off' | 'dry' | 'enforce') => act(async () => {
    const id = guard?.id ?? (await save()).id;
    await api('/api/rule-guard/mode', { body: { project, guard: id, mode } });
    onDone();
  });
  const toggleTool = (t: Tool) => setTools((p) => (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]));
  return (
    <div className={s.card} role="group" aria-label={`Guard for: ${rule.text.slice(0, 60)}`}>
      <Text weight="semibold" size={200}>Make this a guard: {rule.text}</Text>
      <label style={{ display: 'grid', gap: 2 }}>What it does
        <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} aria-label="What the guard does">
          {(Object.keys(KIND_TEXT) as Kind[]).map((k) => <option key={k} value={k}>{KIND_TEXT[k]}</option>)}
        </select>
      </label>
      {kind === 'ask' && (
        <label style={{ display: 'grid', gap: 2 }}>It asks about
          <select value={askOn} onChange={(e) => setAskOn(e.target.value as 'command' | 'path')} aria-label="What it asks about">
            <option value="command">shell commands</option><option value="path">files</option>
          </select>
        </label>
      )}
      {aboutPaths && (
        <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <legend style={{ fontSize: 12 }}>Tools it covers</legend>
          {(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read'] as Tool[]).map((t) => <label key={t}><input type="checkbox" checked={tools.includes(t)} onChange={() => toggleTool(t)} /> {t}</label>)}
        </fieldset>
      )}
      <label style={{ display: 'grid', gap: 2 }}>{aboutPaths ? 'Paths, one per line (* within a name, ** anything, e.g. config/** or .env)' : 'Words, one phrase per line (a command matches when it holds every word of a phrase, e.g. git push --force)'}
        <Textarea value={patterns} onChange={(_, d) => setPatterns(d.value)} rows={3} aria-label="Patterns" />
      </label>
      <label style={{ display: 'grid', gap: 2 }}>Examples that must be refused, one per line
        <Textarea value={block} onChange={(_, d) => setBlock(d.value)} rows={2} aria-label="Examples that must be refused" />
      </label>
      <label style={{ display: 'grid', gap: 2 }}>Examples that must be let through, one per line
        <Textarea value={pass} onChange={(_, d) => setPass(d.value)} rows={2} aria-label="Examples that must be let through" />
      </label>
      <label>Covers <select value={scope} onChange={(e) => setScope(e.target.value as 'project' | 'all')} aria-label="Which projects it covers">
        <option value="project">this project only</option><option value="all">every project</option></select>
      </label>
      {scope === 'all' && <Text size={100}>This guard would act in every Claude Code session of this account, in every project, including sessions that run on their own without you watching.</Text>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button size="small" appearance="primary" disabled={busy} onClick={() => void saveAndTest()}>Save and run tests</Button>
        <Button size="small" disabled={busy || !guard || edited || !guard.tested || guard.mode === 'dry'} onClick={() => void setMode('dry')}>Dry run</Button>
        <Button size="small" disabled={busy || !guard || edited || guard.mode !== 'dry'} onClick={() => void setMode('enforce')}>Enforce</Button>
        <Button size="small" appearance="subtle" disabled={busy || !guard || guard.mode === 'off'} onClick={() => void setMode('off')}>Switch off</Button>
        {guard && <Button size="small" appearance="subtle" disabled={busy} onClick={() => void act(async () => { await api('/api/rule-guard/remove', { body: { project, guard: guard.id } }); onDone(); })}>Delete guard</Button>}
      </div>
      <Text size={100} className={s.muted}>A new guard starts switched off. After its tests pass, Dry run only reports what it would have refused; Enforce is available once it is in dry run. Changing the draft switches it off again.</Text>
      {edited && <Text size={200}>This card has changes that are not saved. Save and run tests first: Dry run and Enforce act on the saved guard.</Text>}
      {msg && <Text size={200} role="alert">{msg}</Text>}
      {report && (
        <div role="group" aria-label="Test results" style={{ display: 'grid', gap: 2 }}>
          <Text size={200} weight="semibold">{report.ok ? 'All examples did what you said.' : 'Some examples did not do what you said, so it cannot be switched on.'}</Text>
          {report.results.map((r, i) => <Text key={`${i}:${r.example}`} size={100}>{r.ok ? 'OK' : 'WRONG'}: {r.expected === 'refuse' ? 'refused as asked' : 'let through as asked'}{r.ok ? '' : ` (it ${r.got === 'refuse' ? 'refused' : r.got === 'pass' ? 'let it through' : 'did not answer'})`}: {r.example}</Text>)}
          {report.around.length > 0 && <Text size={200} weight="semibold">Ways round it that were tried</Text>}
          {report.around.map((a) => <Text key={a.label} size={100}>{a.gotThrough ? 'Got through' : 'Refused'}: {a.label}</Text>)}
          <Text size={100} className={s.muted}>{report.namesOnly}</Text>
        </div>
      )}
    </div>
  );
}

export function RuleGuard({ project }: SlotProps['rules.block']) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const [list, setList] = useState<GuardList | null>(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [drafting, setDrafting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const read = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await api<GuardList>(`/api/rule-guard?project=${encodeURIComponent(project)}`);
      if (n === seq.current) { setList(r && typeof r === 'object' && Array.isArray(r.rules) ? { ...r, orphans: Array.isArray(r.orphans) ? r.orphans : [], everywhere: Array.isArray(r.everywhere) ? r.everywhere : [], missingOn: Array.isArray(r.missingOn) ? r.missingOn : [] } : null); setError(''); }
    } catch (e) { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); }
  }, [project]);
  useEffect(() => { seq.current++; setList(null); setError(''); setDrafting(null); }, [project]);
  useEffect(() => { if (open) void read(); }, [open, read]);
  const install = async (path: 'install' | 'uninstall') => {
    setBusy(true); setError('');
    try { await api(`/api/rule-guard/${path}`, { body: {} }); await read(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const q = find.trim().toLowerCase();
  const shown = (list?.rules ?? []).filter((r) => !q || r.text.toLowerCase().includes(q)).sort((a, b) => Number(b.mark !== 'advice') - Number(a.mark !== 'advice')).slice(0, 100);
  const guarded = (list?.rules ?? []).filter((r) => r.mark !== 'advice').length;
  return (
    <div className={s.root} data-testid="rule-guard">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Guards</Text>
        <Text size={200} className={s.muted}>make a rule refuse matching calls</Text>
      </button>
      {open && (
        <div id={bodyId} style={{ display: 'grid', gap: 6 }}>
          <Text size={200} weight="semibold">{list?.namesOnly ?? 'A guard reads the names in a call. It is a net against slips, not a wall.'}</Text>
          {error && <Text size={200} role="alert">{error}</Text>}
          {!list && !error && <Text size={200}>Reading...</Text>}
          {list && (
            <>
              <Text size={200}>
                {!list.installed ? 'The rule guard is not installed, so no guard runs.' : list.current ? 'The rule guard is installed in Claude Code\'s settings.' : 'The installed rule guard is out of date.'}
                {list.installed ? ' It fails open: if it cannot run, the call goes ahead.' : ''}
                {(list.missingOn ?? []).length > 0 ? ` Not running on ${(list.missingOn ?? []).join(', ')}.` : ''}
              </Text>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(!list.installed || !list.current) && <Button size="small" appearance="primary" disabled={busy} onClick={() => void install('install')}>{list.installed ? 'Update the rule guard' : 'Install the rule guard'}</Button>}
                {(list.installed || list.entryPresent) && <Button size="small" disabled={busy} onClick={() => void install('uninstall')}>Remove all guards</Button>}
              </div>
              {list.offHere && <Text size={100} role="alert">This project's .claude settings turn hooks off, so no guard runs here.</Text>}
              <Text size={100} className={s.muted}>{guarded} of {list.rules.length} rules have a guard switched on or in dry run; the rest are Advice (text only).</Text>
              <Input value={find} onChange={(_, d) => setFind(d.value)} placeholder="Find a rule" aria-label="Find a rule" />
              {shown.map((r) => (
                <div key={r.id} className={s.row} role="group" aria-label={`Rule: ${r.text.slice(0, 60)}`}>
                  <Text size={200}><span className={s.mark}>{MARK_TEXT[r.mark]}</span> · {r.kind === 'section' ? 'section' : 'bullet'} on line {r.line}{r.required ? ' · required in every folder' : ''}</Text>
                  <Text size={200}>{r.text}</Text>
                  {r.guard && <Text size={100} className={s.muted}>Fired {r.guard.fired} times in 30 days{r.guard.mode === 'dry' ? ' (would have refused)' : r.guard.mode === 'enforce' ? ` (${r.guard.blocked} refused)` : ''}.{r.guard.tripped ? ` The breaker held it to report-only ${r.guard.tripped} ${r.guard.tripped === 1 ? 'time' : 'times'} (one session had it refuse 20 calls in a minute).` : ''}{r.guard.problem ? ` ${r.guard.problem}` : ''}</Text>}
                  <div><Button size="small" appearance="subtle" onClick={() => setDrafting(drafting === r.id ? null : r.id)}>{drafting === r.id ? 'Close' : r.guard ? 'Edit this guard' : 'Make this a guard'}</Button></div>
                  {drafting === r.id && <Draft rule={r} project={project} guard={r.guard} onDone={() => void read()} />}
                </div>
              ))}
              {list.rules.length > shown.length && <Text size={100} className={s.muted}>{list.rules.length - shown.length} more rules not shown; type in the box to find one.</Text>}
              {(list.everywhere ?? []).length > 0 && (
                <div role="group" aria-label="Guards that cover every project" style={{ display: 'grid', gap: 3 }}>
                  <Text size={200} weight="semibold">Guards that cover every project</Text>
                  {(list.everywhere ?? []).map((g) => (
                    <div key={g.id} className={s.row}>
                      <Text size={200}>{g.ruleText} ({g.mode === 'off' ? 'off' : g.mode === 'dry' ? 'dry run' : 'enforced'}). Made from a rule in another project's CLAUDE.md; it acts here too.</Text>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {g.mode !== 'off' && <Button size="small" onClick={() => void api('/api/rule-guard/mode', { body: { project, guard: g.id, mode: 'off' } }).then(read, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))}>Switch off</Button>}
                        <Button size="small" appearance="subtle" onClick={() => void api('/api/rule-guard/remove', { body: { project, guard: g.id } }).then(read, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))}>Delete guard</Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {list.orphans.length > 0 && (
                <div role="group" aria-label="Guards whose rule changed" style={{ display: 'grid', gap: 3 }}>
                  <Text size={200} weight="semibold">Rule changed since the guard was drafted</Text>
                  {list.orphans.map((g) => (
                    <div key={g.id} className={s.row}>
                      <Text size={200}>{g.ruleText} ({g.mode === 'off' ? 'off' : g.mode === 'dry' ? 'dry run' : 'enforced'})</Text>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {g.mode !== 'off' && <Button size="small" onClick={() => void api('/api/rule-guard/mode', { body: { project, guard: g.id, mode: 'off' } }).then(read, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))}>Switch off</Button>}
                        <Button size="small" appearance="subtle" onClick={() => void api('/api/rule-guard/remove', { body: { project, guard: g.id } }).then(read, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))}>Delete guard</Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          <Text size={100} className={s.muted}>CodeWorks asks no AI to write a guard and writes no script: a guard is words or paths in a data file that a fixed script reads. A session set on getting round it, or one that can edit Claude Code's settings, can.</Text>
        </div>
      )}
    </div>
  );
}
