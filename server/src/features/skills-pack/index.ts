import type { ServerFeature } from '../types.js';
import { addExtraPlugin } from '../../services/extraPlugins.js';
import { PACK_DIR, PACK_NAME, readPack } from './check.js';
import { skillsPackLaunch } from './launch.js';

/**
 * The CodeWorks skills pack: six slash commands that match its windows, typed as /cw:ready-for-review, /cw:park,
 * /cw:verify-in-preview, /cw:explain-this-change, /cw:plan-from-requirements and /cw:fault-first-tests. The files are plain Markdown in
 * mods/codeworks-skills (a second plugin, so the switch can turn it off without touching the bridge mod); each has
 * disable-model-invocation, so its description is not in any session's context and it runs only when typed. launch.ts adds the
 * folder to new project sessions; check.ts is the check the folder passes at every launch. The service only tells the slash
 * list and the Control page's Skills card (services/extraPlugins.ts) that the pack is there while the feature is on.
 * Help: web/src/help/topics/skills-pack.md.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'skills-pack',
  title: 'CodeWorks skills pack',
  description: 'Adds six typed-only slash commands to new project sessions: /cw:ready-for-review, /cw:park, /cw:verify-in-preview, /cw:explain-this-change, /cw:plan-from-requirements and /cw:fault-first-tests.',
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 57,
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing: the skills are files shipped with CodeWorks, and they write only into the project when a person types one.' }],
  service() {
    return addExtraPlugin('skills-pack', { name: PACK_NAME, dir: PACK_DIR, label: 'CodeWorks skills pack', usable: () => readPack().problems.length === 0 });
  },
  launch: (input) => skillsPackLaunch(input),
};
