import type { ServerFeature } from '../types.js';

/**
 * Session roles: a Role box at the top of the New session dialog. A role is a plain Markdown file in a `.claude/roles`
 * folder (the person's own, or the project's) that fills in the dialog's model, mode, effort and first message, so a named job
 * ("Reviewer") starts the same way each time. CodeWorks reads the files (Claude Code's own --agent is not used: Coordinator
 * sessions already use it, and a role must not replace a session's system prompt). The dialog's boxes stay editable, and a role
 * never changes a session after it starts. Help: web/src/help/topics/session-roles.md; web side: web/src/features/session-roles/.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'session-roles',
  title: 'Session roles',
  description: 'Adds a Role box to New session that fills in the model, mode, effort and first message from a plain role file, with four starter roles.',
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 56,
  stores: [{ name: 'Role files', where: 'files', perProject: false, whyNotPerProject: "It keeps nothing of its own: roles are plain files the person (or a project) writes in a .claude/roles folder, which CodeWorks only reads; it writes one only when the person presses Copy to my roles, into their own folder." }],
  // Imported when asked for, so loading this module stays light.
  async routes(app, ctx) { await (await import('./routes.js')).roleRoutes(app, ctx); },
};
