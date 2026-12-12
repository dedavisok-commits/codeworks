/** Project recipes on the web side: the server's shapes (server/src/features/recipes/routes.ts) and the words for them. */

export type RecipeState = 'good' | 'amber' | 'red';
export interface RecipeCheck { name: string; ok: boolean; detail: string }
export interface RecipeBrief {
  id: string; name: string; description: string; createdAt: number;
  madeWith: { codeworks: string; claudeCode: string | null };
  from: string;
  state: RecipeState; reasons: string[];
  tested: { at: number; ok: boolean; checks: RecipeCheck[] } | null;
  command: string | null;
  /** Who wrote the command, by CodeWorks' own record: 'owner' (typed in Save as recipe on this server), else null. */
  commandBy: 'owner' | null;
  /** Whether this server has a working sandbox; the command only ever runs inside it. */
  sandboxed: boolean;
  /** Run would work now; when it would not, runWhy says why in plain words. */
  canRun: boolean;
  runWhy: string | null;
  /** `outputWithheld`: the server didn't count the call as the owner's own browser's, so `output` is empty on purpose. */
  commandResult: { at: number; ok: boolean; exit: number | null; output: string; sandboxed?: boolean; outputWithheld?: boolean } | null;
  adds: { files: number; claudeMd: boolean; plan: number; skills: number; layout: boolean; memories: number };
  paths: string[];
}

export type RecipeGroup = 'claudeMd' | 'plan' | 'skills' | 'layout' | 'memory' | 'files';
export interface CollectItem { id: string; group: RecipeGroup; label: string; bytes: number; ticked: boolean; locked: boolean; why?: string }
export interface Checklist { project: string; items: CollectItem[]; truncated?: string }

/** The value this feature's New project row sends (POST /api/projects/new body.parts.recipes). */
export interface RecipePick { recipe: string; useAnyway?: boolean }

export const STATE_WORDS: Record<RecipeState, { badge: string; color: 'success' | 'warning' | 'danger' }> = {
  good: { badge: 'Tested', color: 'success' },
  amber: { badge: 'Check it', color: 'warning' },
  red: { badge: 'Test failed', color: 'danger' },
};

export const GROUP_TITLE: Record<RecipeGroup, string> = {
  claudeMd: 'CLAUDE.md',
  plan: 'Plan cards and requirements',
  skills: 'Skills, commands and agents',
  layout: 'Window layout',
  memory: 'Memory entries (they hold your habits and names, so none is ticked to begin with)',
  files: 'Folder layout and files',
};

export const GROUP_ORDER: readonly RecipeGroup[] = ['claudeMd', 'plan', 'skills', 'layout', 'memory', 'files'];

/** The day as YYYY-MM-DD in the browser's own time zone (never the UTC day: an evening save is not dated tomorrow). */
export const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** What a recipe puts in a new project, in a sentence. */
export function addsLine(a: RecipeBrief['adds']): string {
  const bits: string[] = [];
  if (a.claudeMd) bits.push('its CLAUDE.md');
  if (a.files) bits.push(`${a.files} file${a.files === 1 ? '' : 's'}`);
  if (a.plan) bits.push('Plan cards');
  if (a.skills) bits.push(`${a.skills} skill${a.skills === 1 ? '' : ' and command'} file${a.skills === 1 ? '' : 's'}`);
  if (a.layout) bits.push('the window layout');
  if (a.memories) bits.push(`${a.memories} memory entr${a.memories === 1 ? 'y' : 'ies'}`);
  return bits.length ? `Adds ${bits.join(', ')}.` : 'Adds nothing.';
}

export const optionLabel = (r: RecipeBrief) => `${r.name} · ${dayOf(r.createdAt)} · ${STATE_WORDS[r.state].badge}`;

/** The ticked ids of a checklist, to begin with: what the server marked ticked. */
export const initialTicks = (c: Checklist): string[] => c.items.filter((i) => i.ticked && !i.locked).map((i) => i.id);
