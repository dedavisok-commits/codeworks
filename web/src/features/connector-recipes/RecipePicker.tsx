import { useEffect, useState } from 'react';
import { Button, Dropdown, Input, MessageBar, MessageBarBody, Option, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import type { SlotProps } from '../types';
import { cleanFill, cleanRecipes, costLine, type RecipeView } from './recipes';

/**
 * Connector recipes (server: server/src/features/connector-recipes/), the row at the top of the Add connector dialog
 * (slot connectors.start). Pick a recipe and its details show: safe settings, what it can still do, what it does not stop,
 * what leaves the computer, whether it is pinned, its cost line and when it was checked. "Use this recipe" fills the form's
 * boxes; nothing is added until the form's Preview and Apply, as for any connector.
 */
const List = ({ label, items }: { label: string; items: string[] }) => (items.length ? (
  <div><Text size={200} weight="semibold">{label}</Text><ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{items.map((t) => <li key={t}><Text size={200}>{t}</Text></li>)}</ul></div>
) : null);

export default function RecipePicker({ fill }: SlotProps['connectors.start']) {
  const [recipes, setRecipes] = useState<RecipeView[]>([]);
  const [pick, setPick] = useState<RecipeView | null>(null);
  const [blanks, setBlanks] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [used, setUsed] = useState('');
  useEffect(() => {
    let live = true;
    api<unknown>('/api/connector-recipes').then((r) => { if (live) setRecipes(cleanRecipes(r)); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, []);
  const choose = (id: string) => { setPick(recipes.find((r) => r.id === id) ?? null); setBlanks({}); setError(''); setUsed(''); };
  const use = async () => {
    if (!pick) return;
    setError('');
    try {
      const f = cleanFill(await api<unknown>('/api/connector-recipes/build', { body: { id: pick.id, blanks } }));
      if (!f) { setError('The answer could not be read.'); return; }
      fill({ ...f, fromKeyRecipe: f.secretRows.length > 0 });
      setUsed(`The form below is filled in from "${pick.title}". Your scope and project were kept. Check it, type any key, then press Preview.`);
    } catch (e) { setError((e as Error).message); }
  };
  if (!recipes.length && !error) return null;
  return (
    <section aria-label="Start from a recipe" data-testid="recipe-picker" style={{ display: 'grid', gap: 8, padding: 10, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: 6 }}>
      <Text weight="semibold">Start from a recipe</Text>
      <Dropdown placeholder="Pick a checked recipe (or fill the form yourself)" aria-label="Recipe" value={pick?.title ?? ''} selectedOptions={pick ? [pick.id] : []}
        onOptionSelect={(_, d) => choose(d.optionValue ?? '')}>
        {recipes.map((r) => <Option key={r.id} value={r.id} text={r.title}>{r.title}</Option>)}
      </Dropdown>
      {pick && (
        <div style={{ display: 'grid', gap: 6 }} data-testid="recipe-details">
          <Text size={200}>{pick.summary}</Text>
          <List label="Safe settings" items={pick.safeSettings} />
          <List label="It can still" items={pick.stillCan} />
          <List label="It does not stop" items={pick.doesNotStop} />
          <Text size={200}><b>Leaves this computer:</b> {pick.sendsOff}</Text>
          <Text size={200}><b>Pinned:</b> {pick.pin.what}</Text>
          {pick.needs && <Text size={200}><b>Needs first:</b> {pick.needs}</Text>}
          {pick.signIn && <Text size={200}><b>Sign-in:</b> {pick.signIn}</Text>}
          {pick.secrets.map((s) => <Text key={s.name} size={200}><b>Key {s.name}:</b> {s.why} Type it in the form's secret row. It is kept in Claude's own owner-only file, so the form blocks Preview while "one project, shared in its .mcp.json" is picked.</Text>)}
          <Text size={200}>{costLine(pick.cost)}{pick.cost.tokens === null ? ` ${pick.cost.note}` : ''}</Text>
          <Text size={200}>Last checked {pick.checked.on} by {pick.checked.by}. Read more: <a href={pick.docs} target="_blank" rel="noreferrer">{pick.docs}</a></Text>
          {pick.blanks.map((b) => (
            <Input key={b.id} aria-label={b.label} placeholder={`${b.label}, e.g. ${b.example}`} value={blanks[b.id] ?? ''} onChange={(_, d) => setBlanks({ ...blanks, [b.id]: d.value })} />
          ))}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Button size="small" appearance="primary" onClick={() => void use()} data-testid="recipe-use">Use this recipe</Button>
            <Button size="small" appearance="subtle" onClick={() => openHelp('connector-recipes')}>About recipes</Button>
          </div>
        </div>
      )}
      <Text size={200} role="status">{used}</Text>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
    </section>
  );
}
