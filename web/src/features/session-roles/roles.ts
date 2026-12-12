import type { NewSessionFill } from '../types';

/** What GET /api/session-roles sends for one role (server/src/features/session-roles/roles.ts RoleView). */
export interface RoleBrief {
  name: string; source: 'project' | 'user'; description: string; model?: string; mode?: string; effort?: string;
  skills: string[]; message: string; usable: boolean; problems: string[]; shadows?: boolean;
}
export interface RolesAnswer { roles: RoleBrief[]; starters: RoleBrief[]; copyable: string[]; note: string | null }
/** The part of GET /api/control/claude/skills this row reads. */
export interface SkillBrief { name: string; title?: string; source: string; origin: string }

/** The values a role fills into the dialog: only what the role names (a box the role leaves out is left as it was). */
export function fillOf(r: RoleBrief): NewSessionFill {
  return {
    ...(r.model ? { model: r.model } : {}), ...(r.mode ? { mode: r.mode } : {}), ...(r.effort ? { effort: r.effort } : {}),
    prompt: r.message, name: r.name,
  };
}

/**
 * The skills a role names that this machine does not have, for this project. The list holds every project's skills, so a project
 * skill counts only when it belongs to this project. Null when the list is unknown (not loaded, or incomplete): then nothing is
 * claimed missing.
 */
export function missingSkills(role: Pick<RoleBrief, 'skills'>, skills: readonly SkillBrief[] | null, complete: boolean, project: string | null): string[] | null {
  if (!skills || !complete) return null;
  const have = new Set<string>();
  for (const s of skills) {
    if (s.source === 'project' && s.origin !== project) continue;
    have.add(s.name); if (s.title) have.add(s.title);
  }
  return role.skills.filter((n) => !have.has(n));
}

/** The skills the Role box lists as a recipe browser (picking one makes the first message `/name`): the person's, this project's and plugins'. */
export function browsableSkills(skills: readonly SkillBrief[] | null, project: string | null): SkillBrief[] {
  return (skills ?? []).filter((s) => (s.source === 'user' || s.source === 'plugin' || (s.source === 'project' && s.origin === project)) && /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,59}$/.test(s.name)).slice(0, 80);
}

/** The first message a skill pick makes. */
export const skillMessage = (name: string) => `/${name} `;
