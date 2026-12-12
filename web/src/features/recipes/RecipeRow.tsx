import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Checkbox, Dropdown, Field, Option, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { STATE_WORDS, addsLine, dayOf, optionLabel, type RecipeBrief, type RecipePick } from './recipes';

const PLAIN = '';

/**
 * Start from (slot newProject.row): the recipe picker in the New project dialog. It defaults to a plain project and says what a
 * recipe adds. The value it sets is `{ recipe, useAnyway? }`, which the server's recipes part turns into files, CLAUDE.md,
 * memory and layout. A recipe that failed its test is marked, not hidden, and is only used when the person ticks "Use it anyway".
 */
export function RecipeRow({ value, setValue }: { root: string; name: string; value: unknown; setValue(v: unknown): void }) {
  const [list, setList] = useState<RecipeBrief[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const pick = (value ?? undefined) as RecipePick | undefined;

  const load = useCallback(async () => {
    try { setList((await api<{ recipes: RecipeBrief[] }>('/api/recipes')).recipes); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // A recipe that is gone (removed here or elsewhere) takes the choice back to a plain project.
  useEffect(() => { if (list && pick && !list.some((r) => r.id === pick.recipe)) setValue(undefined); }, [list, pick, setValue]);

  const chosen = list?.find((r) => r.id === pick?.recipe);
  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setError('');
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="recipe-row">
      <Field label="Start from" hint={list && !list.length ? 'No recipes yet. On Home, a project\'s Save as recipe keeps its setup here.' : 'A plain project is just a folder with git and a CLAUDE.md. A recipe adds the setup it was saved with.'}>
        <Dropdown aria-label="Start from" value={chosen ? optionLabel(chosen) : 'Plain project'} selectedOptions={[chosen?.id ?? PLAIN]} disabled={!list?.length}
          onOptionSelect={(_, d) => setValue(d.optionValue ? { recipe: d.optionValue } satisfies RecipePick : undefined)} style={{ minWidth: 0, width: '100%' }}>
          <Option value={PLAIN}>Plain project</Option>
          {(list ?? []).map((r) => <Option key={r.id} value={r.id} text={optionLabel(r)}>{optionLabel(r)}</Option>)}
        </Dropdown>
      </Field>
      {error && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="recipe-error">{error}</Text>}
      {chosen && (
        <div style={{ display: 'grid', gap: 6, padding: 10, borderRadius: 8, border: `1px solid ${tokens.colorNeutralStroke2}` }} data-testid="recipe-details">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Badge appearance="tint" color={STATE_WORDS[chosen.state].color} data-testid="recipe-state">{STATE_WORDS[chosen.state].badge}</Badge>
            <Text size={200}>Made {dayOf(chosen.createdAt)} with CodeWorks {chosen.madeWith.codeworks}{chosen.madeWith.claudeCode ? ` and Claude Code ${chosen.madeWith.claudeCode}` : ''}, from {chosen.from}.{chosen.tested ? ` Tested ${dayOf(chosen.tested.at)}.` : ''}</Text>
          </div>
          {chosen.description && <Text size={200}>{chosen.description}</Text>}
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{addsLine(chosen.adds)} Sections of your main CLAUDE.md are added only when you tick them.</Text>
          {chosen.reasons.map((r) => <Text key={r} size={200} style={{ color: chosen.state === 'red' ? tokens.colorPaletteRedForeground1 : tokens.colorPaletteMarigoldForeground1 }}>{r}.</Text>)}
          {chosen.state === 'red' && (
            <Checkbox checked={pick?.useAnyway === true} onChange={(_, d) => setValue({ recipe: chosen.id, ...(d.checked ? { useAnyway: true } : {}) } satisfies RecipePick)} label="Use it anyway" />
          )}
          <details>
            <summary style={{ cursor: 'pointer' }}>What its test checked, and its files</summary>
            <ul style={{ margin: '6px 0', paddingLeft: 18 }}>
              {(chosen.tested?.checks ?? []).map((c) => <li key={c.name}><Text size={200}>{c.ok ? 'Passed' : 'Failed'}: {c.name} ({c.detail})</Text></li>)}
            </ul>
            <Text size={200} style={{ fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' }}>{chosen.paths.join('  ')}</Text>
          </details>
          {chosen.command && (
            <details>
              <summary style={{ cursor: 'pointer' }}>Its own test command (runs only when you press Run)</summary>
              <pre style={{ margin: '6px 0', padding: 8, borderRadius: 6, background: tokens.colorNeutralBackground3, whiteSpace: 'pre-wrap', fontFamily: tokens.fontFamilyMonospace, fontSize: 12 }} data-testid="recipe-command">{chosen.command}</pre>
              <Text size={200} style={{ display: 'block', color: tokens.colorNeutralForeground3 }} data-testid="recipe-command-note">
                {chosen.commandBy === 'owner' ? 'Typed by you in Save as recipe on this server.' : 'Not recorded as typed on this server.'}{' '}
                {chosen.sandboxed ? 'It runs sandboxed: a scratch copy of the recipe\'s files only, no network, none of this server\'s other files, for up to a minute.' : 'This server has no working sandbox, so it is not run.'}
              </Text>
              {chosen.runWhy && <Text size={200} role="status" style={{ display: 'block', color: tokens.colorPaletteMarigoldForeground1 }} data-testid="recipe-run-why">{chosen.runWhy}.</Text>}
              <Button size="small" disabled={!!busy || !chosen.canRun} aria-label="Run the recipe's test command in the sandbox" onClick={() => void act('run', async () => { await api(`/api/recipes/${chosen.id}/test-command`, { body: { command: chosen.command } }); })}>{busy === 'run' ? 'Running…' : 'Run'}</Button>
              {chosen.commandResult && <Text size={200} style={{ display: 'block' }} data-testid="recipe-command-result">{chosen.commandResult.ok ? 'Passed' : `Failed (exit ${chosen.commandResult.exit ?? 'none'})`}{chosen.commandResult.sandboxed ? ' in the sandbox' : ''} on {dayOf(chosen.commandResult.at)}. {chosen.commandResult.outputWithheld ? 'What it printed is hidden: it is shown only to you, in your own browser. Reload CodeWorks if this is your browser.' : chosen.commandResult.output.trim().slice(-300)}</Text>}
            </details>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <Button size="small" disabled={!!busy} aria-label="Test the recipe again" onClick={() => void act('test', async () => { await api(`/api/recipes/${chosen.id}/test`, { method: 'POST', body: {} }); })}>{busy === 'test' ? 'Testing…' : 'Test again'}</Button>
            <Button size="small" appearance="subtle" disabled={!!busy} aria-label="Remove the recipe" onClick={() => { if (confirm(`Remove the recipe "${chosen.name}"? Projects made from it keep their files.`)) void act('remove', async () => { await api(`/api/recipes/${chosen.id}`, { method: 'DELETE' }); setValue(undefined); }); }}>Remove recipe</Button>
          </div>
        </div>
      )}
    </div>
  );
}
