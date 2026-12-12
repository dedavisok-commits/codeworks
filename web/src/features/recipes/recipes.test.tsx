import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { addsLine, dayOf, optionLabel, initialTicks, type RecipeBrief } from './recipes';

// Project recipes: the picker row in New project and the words for a recipe.
// cd web && NODE_ENV=test npx vitest run src/features/recipes
const brief = (over: Partial<RecipeBrief> = {}): RecipeBrief => ({
  id: 'starter-ab12', name: 'Starter', description: 'for classes', createdAt: new Date(2026, 10, 1, 12).getTime(), madeWith: { codeworks: '2.0.0', claudeCode: null }, from: 'origin',
  state: 'good', reasons: [], tested: { at: new Date(2026, 10, 2, 12).getTime(), ok: true, checks: [{ name: 'CLAUDE.md reads', ok: true, detail: 'plain text with a heading' }] },
  command: null, commandBy: null, sandboxed: true, canRun: false, runWhy: null, commandResult: null, adds: { files: 3, claudeMd: true, plan: 1, skills: 1, layout: true, memories: 0 }, paths: ['CLAUDE.md', 'src/a.js'], ...over,
});
const hoisted = vi.hoisted(() => ({ list: [] as unknown[], calls: [] as string[] }));
vi.mock('../../lib/api', () => ({
  api: async (p: string, o?: { method?: string }) => { hoisted.calls.push(`${o?.method ?? 'GET'} ${p}`); return p === '/api/recipes' ? { recipes: hoisted.list } : {}; },
}));
const { RecipeRow } = await import('./RecipeRow');
afterEach(() => { cleanup(); hoisted.calls = []; });

describe('words', () => {
  it('says what a recipe adds, and labels the picker with date and test state', () => {
    expect(addsLine(brief().adds)).toBe('Adds its CLAUDE.md, 3 files, Plan cards, 1 skill file, the window layout.');
    expect(addsLine({ files: 0, claudeMd: false, plan: 0, skills: 0, layout: false, memories: 2 })).toBe('Adds 2 memory entries.');
    expect(optionLabel(brief({ state: 'amber' }))).toBe('Starter · 2026-11-01 · Check it');
    // The browser's own day, never the UTC day: a recipe saved late in the evening is not dated tomorrow.
    expect(optionLabel(brief({ createdAt: new Date(2026, 10, 12, 23, 30).getTime() }))).toBe('Starter · 2026-11-12 · Tested');
    expect(dayOf(new Date(2026, 0, 5, 0, 10).getTime())).toBe('2026-01-05');
  });
  it('ticks what the server ticked, never a locked item', () => {
    expect(initialTicks({ project: '/p', items: [
      { id: 'a', group: 'files', label: 'a', bytes: 1, ticked: true, locked: false },
      { id: 'b', group: 'files', label: 'b', bytes: 1, ticked: true, locked: true },
      { id: 'c', group: 'memory', label: 'c', bytes: 1, ticked: false, locked: false },
    ] })).toEqual(['a']);
  });
});

describe('RecipeRow', () => {
  it('starts as a plain project and offers the recipes', async () => {
    hoisted.list = [brief()];
    const set = vi.fn();
    render(<RecipeRow root="/r" name="x" value={undefined} setValue={set} />);
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Start from' }) as HTMLInputElement).disabled).toBe(false));
    expect(screen.getByRole('combobox', { name: 'Start from' })).toHaveProperty('value', 'Plain project');
    expect(screen.queryByTestId('recipe-details')).toBeNull();
  });

  it('shows what the chosen recipe adds, its date, its test, and no "use anyway" while it is good', async () => {
    hoisted.list = [brief()];
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'starter-ab12' }} setValue={vi.fn()} />);
    const d = await screen.findByTestId('recipe-details');
    expect(d.textContent).toContain('Made 2026-11-01 with CodeWorks 2.0.0');
    expect(d.textContent).toContain('Adds its CLAUDE.md');
    expect(screen.getByTestId('recipe-state').textContent).toBe('Tested');
    expect(screen.queryByLabelText('Use it anyway')).toBeNull();
  });

  it('says the command\'s output is hidden when the server withheld it, and shows it when it did not', async () => {
    const result = { at: Date.UTC(2026, 10, 2), ok: true, exit: 0, sandboxed: true };
    hoisted.list = [brief({ command: 'npm test', commandBy: 'owner', canRun: true, commandResult: { ...result, output: '', outputWithheld: true } })];
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'starter-ab12' }} setValue={vi.fn()} />);
    expect((await screen.findByTestId('recipe-command-result')).textContent).toMatch(/What it printed is hidden: it is shown only to you, in your own browser/);
    cleanup();
    hoisted.list = [brief({ command: 'npm test', commandBy: 'owner', canRun: true, commandResult: { ...result, output: 'all 3 passed\n' } })];
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'starter-ab12' }} setValue={vi.fn()} />);
    const shown = (await screen.findByTestId('recipe-command-result')).textContent ?? '';
    expect(shown).toContain('all 3 passed');
    expect(shown).not.toContain('hidden');
  });

    it('marks a failed recipe red and uses it only when "Use it anyway" is ticked', async () => {
    hoisted.list = [brief({ state: 'red', reasons: ['Its test failed on 2026-11-02: x'] })];
    const set = vi.fn();
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'starter-ab12' }} setValue={set} />);
    expect((await screen.findByTestId('recipe-state')).textContent).toBe('Test failed');
    fireEvent.click(screen.getByLabelText('Use it anyway'));
    expect(set).toHaveBeenCalledWith({ recipe: 'starter-ab12', useAnyway: true });
  });

  it('takes the choice back when the recipe is gone, and shows the command in full before Run', async () => {
    hoisted.list = [];
    const set = vi.fn();
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'gone-0000' }} setValue={set} />);
    await waitFor(() => expect(set).toHaveBeenCalledWith(undefined));
    cleanup();
    hoisted.list = [brief({ command: 'npm test', commandBy: 'owner', canRun: true })];
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'starter-ab12' }} setValue={vi.fn()} />);
    expect((await screen.findByTestId('recipe-command')).textContent).toBe('npm test');
    expect(screen.getByTestId('recipe-command-note').textContent).toContain('Typed by you');
    expect(screen.getByTestId('recipe-command-note').textContent).toContain('sandboxed');
    expect(hoisted.calls.some((c) => c.includes('test-command'))).toBe(false); // nothing runs until Run is pressed
    cleanup();
    hoisted.list = [brief({ command: 'npm test', commandBy: null, sandboxed: false, canRun: false, runWhy: 'The sandbox program (bubblewrap) isn\'t installed on this server, so a recipe\'s test command is not run' })];
    render(<RecipeRow root="/r" name="x" value={{ recipe: 'starter-ab12' }} setValue={vi.fn()} />);
    expect((await screen.findByTestId('recipe-run-why')).textContent).toContain('isn\'t installed');
    expect((screen.getByLabelText('Run the recipe\'s test command in the sandbox') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('recipe-command-note').textContent).toContain('no working sandbox');
  });
});
