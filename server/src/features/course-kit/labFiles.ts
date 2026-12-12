/** Skill lab: what may sit under skill-lab/skills/. Light and pure, used by the student's check and the teacher's packet reader alike. */
const SEG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
/** Why this path below skill-lab/skills/ is not a skill file, or null. Only markdown in a folder of its own: `<name>/SKILL.md` and the markdown beside it. */
export function labSkillFileProblem(rel: string): string | null {
  const parts = rel.split('/');
  if (parts.length < 2 || parts.length > 4) return 'a skill is a folder: <name>/SKILL.md';
  if (!parts.every((p) => SEG.test(p) && p !== '..')) return 'the path has a part that is not a plain name';
  if (!/\.md$/.test(parts[parts.length - 1]!)) return 'only skills (markdown files) are accepted, no scripts or other files';
  return null;
}
