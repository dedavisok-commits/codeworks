import type { Ctx } from '../../ctx.js';
import type { NewProjectInput, NewProjectPiece } from '../types.js';
import type { Section } from '../../services/newProject.js';
import { withoutPointer } from '../../services/rulesIndex.js';
import { codeworksVersion } from './version.js';
import { layoutRow } from './collect.js';
import { recipeState } from './check.js';
import { writeSkillsPlan } from './skillsPlan.js';
import { fileWhy, isAfterKind, kindOf, memoryWhy } from './fileRules.js';
import { RECIPE_ID, readMeta, readSavedTree } from './store.js';
import { mismatchReason, readTrust } from './trust.js';

/**
 * Start from a recipe (step 3): the recipe feature's part of New project. The dialog's row sends
 * `{ recipe: <id>, useAnyway?: true }`. Nothing here changes the recipe: it is read, checked against its saved hashes, and
 * turned into a piece (files, CLAUDE.md, memory entries, layout) that New project writes into the new folder.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const heading = (t: string) => t.replace(/^#+\s*/, '').trim().toLowerCase();

/**
 * The recipe's CLAUDE.md for a new project: its title line renamed to the new project, every ticked section the recipe has
 * no section of that title for added after it, then the typed notes under Project notes. On a server with a rules index,
 * a copy of the index's pointer block the recipe carries is taken out (services/rulesIndex.ts withoutPointer): New project
 * adds the current one, so it is there once.
 */
/**
 * The text without HTML comments: Claude Code drops every `<!-- … -->` from a CLAUDE.md before Claude reads it, so a section
 * inside one is not there for Claude. An unclosed `<!--` hides the rest, so the rest is cut too. One pass (indexOf).
 */
export function stripHtmlComments(text: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const open = text.indexOf('<!--', i);
    if (open === -1) return out + text.slice(i);
    out += text.slice(i, open);
    const close = text.indexOf('-->', open + 4);
    if (close === -1) return out;
    i = close + 3;
  }
}

export function recipeClaudeMd(recipeText: string, name: string, chosen: Section[], notes: string): string {
  // The pointer block goes whole, markers and text, before the comments do: stripping only its marker comments would leave
  // its text under the block New project adds. Then comments out, for the check and the file alike: a section wrapped in
  // one would count as present but be hidden from Claude.
  let text = stripHtmlComments(withoutPointer(recipeText.replace(/\r\n/g, '\n'))).trimEnd();
  text = /^# .*/.test(text) ? text.replace(/^# .*/, `# ${name}`) : `# ${name}\n\n${text}`;
  const has = new Set([...text.matchAll(/^##\s+(.+)$/gm)].map((m) => heading(m[0])));
  // A ticked section is added unless the recipe already carries it word for word, or has a section of that title.
  const add = chosen.filter((s) => !text.includes(s.text.trim()) && !has.has(heading(`## ${s.title}`)));
  const parts = [text, ...add.map((s) => s.text.trimEnd())];
  if (notes.trim()) parts.push(`${has.has('project notes') ? '## Notes for this project' : '## Project notes'}\n\n${notes.trim()}`);
  return parts.join('\n\n') + '\n';
}

export async function newProjectFromRecipe(input: NewProjectInput, ctx: Ctx): Promise<NewProjectPiece | null> {
  const v = input.value;
  if (!isObj(v) || typeof v.recipe !== 'string' || !RECIPE_ID.test(v.recipe)) throw new Error('pick a recipe from the list');
  const meta = readMeta(v.recipe);
  if (!meta) throw new Error('that recipe is not there any more');
  const trust = readTrust(ctx, meta.id); // CodeWorks' own record, when it was saved here: the files must be as recorded
  const mismatch = mismatchReason(ctx, meta);
  if (mismatch) throw new Error(`"${meta.name}": ${mismatch}. Nothing was made`);
  const st = recipeState(meta, Date.now(), codeworksVersion(), !!trust);
  if (st.state === 'red' && v.useAnyway !== true) throw new Error(`"${meta.name}" failed its test (${st.reasons[0]}). Tick "Use it anyway" to start from it, or test it again`);
  const { files, problems } = readSavedTree(meta, trust?.files);
  if (problems.length) throw new Error(`"${meta.name}" no longer matches what was saved (${problems.slice(0, 3).join('; ')}). Test it again, or save it again from its project`);
  const claude = files['CLAUDE.md'];
  // What goes in the first commit (the tree) and what the recipe writes itself afterwards (skills, commands, agents, Plan files).
  const tree: Record<string, string> = Object.create(null);
  const extra: Record<string, string> = Object.create(null);
  // The one check (fileRules.ts fileWhy) for every file, whatever its kind and whoever saved it: any refusal stops the start.
  for (const [p, text] of Object.entries(files)) {
    const why = fileWhy(p, text);
    if (why) throw new Error(`"${meta.name}" can't be used: ${p}: ${why}`);
    if (p === 'CLAUDE.md') continue;
    if (isAfterKind(kindOf(p))) extra[p] = text; else tree[p] = text;
  }
  // Skills, commands and agents steer what a session in the new project does: only from a recipe CodeWorks itself saved here.
  const claudeFile = Object.keys(extra).find((p) => p.startsWith('.claude/'));
  if (claudeFile && !trust) throw new Error(`"${meta.name}" has ${claudeFile}, but it wasn't saved on this server, so its skills, commands and agents are not applied. Nothing was made`);
  // Memory entries and the window layout are not project files: only CodeWorks' own record of a recipe saved here is used.
  const memories = trust && Array.isArray(trust.memories) ? trust.memories : [];
  for (const m of memories) {
    const why = memoryWhy(m);
    if (why) throw new Error(`"${meta.name}" can't be used: its memory entry "${m.name}": ${why}`);
  }
  return {
    tree,
    ...(claude !== undefined ? { claudeMd: (name: string, chosen: Section[], notes: string) => recipeClaudeMd(claude, name, chosen, notes) } : {}),
    memories,
    commitMessage: `New project from the recipe "${meta.name}" (${meta.id})`,
    after: async (dir: string) => {
      const layout = trust ? trust.layout : null;
      if (layout) ctx.kv.set(layoutRow(dir), layout);
      await writeSkillsPlan(dir, extra);
    },
  };
}
