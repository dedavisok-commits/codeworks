import { EDU_DEFAULT, type ServerFeature } from '../types.js';

/**
 * Start links (Education): a web address ending `#start?project=<name>&mode=<mode>&q=<message>` that opens CodeWorks on
 * the New session dialog filled in. It never starts a session: the person presses Start. The reader, banner and "Copy as start link"
 * are web side (web/src/features/start-links/); the part after # never reaches this server. The only route is the folder check the
 * banner uses. Help: web/src/help/topics/start-links.md.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'start-links',
  title: 'Start links',
  description: 'Lets a web address open New session with a project, a mode and a first message filled in (never started by itself), and adds Copy as start link.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 103,
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing: a link carries its values in the address, and the server only checks a folder.' }],
  async routes(app, ctx) {
    // A folder from a link gets the checks a start does (real path, project roots, locked folders); it only answers, and starts nothing.
    app.get('/api/start-links/check', async (req) => {
      const q = (req.query as { folder?: unknown } | undefined)?.folder;
      if (typeof q !== 'string' || !q) return { ok: false, why: 'No folder was given.' };
      try {
        const at = ctx.sessions.folderOf(q);
        if (at.kind !== 'project') return { ok: false, why: 'That folder is not inside a project.' };
        const why = ctx.sessions.startWhy(at);
        return why ? { ok: false, why } : { ok: true };
      } catch (e) { return { ok: false, why: (e as Error).message }; }
    });
  },
};
