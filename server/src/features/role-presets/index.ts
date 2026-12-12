import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { newProjectFirst } from './newProject.js';
import { parseRoleSettings, ROLE_DEFAULTS, type RolePresetSettings } from './state.js';

/**
 * Role presets and a first real project (Education): on a new server a card on Home asks "Guide me" or "Show me
 * everything". Guide me sets a short window list, a simple starting layout, a cheaper model and ask-first permissions, and offers
 * a guided first project (a small broken page to fix and watch in Preview). Both choices keep every window one click away
 * ("Show all windows"). The choice can be changed in Settings › Features. Help: web/src/help/topics/role-presets.md; web side:
 * web/src/features/role-presets/. Built on written assumptions (the pending note and Help say them): two choices rather than
 * four roles; the table of what each sets is roles.ts.
 */
export const feature: ServerFeature<RolePresetSettings> = {
  id: 'role-presets',
  title: 'Role presets and a first project',
  description: 'Offers new users "Guide me" (a short window list, a simple layout, a cheaper model) or "Show me everything", and a guided first project.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 25,
  settings: { defaults: ROLE_DEFAULTS, parse: parseRoleSettings },
  stores: [{ name: 'The chosen role', where: 'kv', perProject: false, whyNotPerProject: "It is a choice about this CodeWorks and its settings, not about a project; the starter files live in the project the person made." }],
  // Imported when asked for, so loading this module stays light.
  async routes(app, ctx, f) { await (await import('./routes.js')).roleRoutes(app, ctx, f); },
  newProject: (input, ctx, f) => newProjectFirst(input, ctx, f),
};
