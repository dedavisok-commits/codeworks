import type { ServerFeature } from '../types.js';
import { addExtraPlugin } from '../../services/extraPlugins.js';
import { GUIDE_DIR, GUIDE_NAME, guideInstalled, guideUsable } from './check.js';
import { guideLaunch } from './launch.js';

/**
 * The CodeWorks Guide skill: CodeWorks' own Help as a typed-only slash command, /cw-guide:ask <question>, in the
 * clean edition's package. The plugin folder (mods/codeworks-guide) is made at pack time from the Help topics, never written by
 * hand (scripts/guide-skill.ts, web/src/help/guideSkill.ts); the home edition has no folder, so the switch there changes
 * nothing. launch.ts adds it to project sessions; check.ts is the check it passes at every launch. The service tells the slash
 * list and the Skills card (services/extraPlugins.ts) it is there while the feature is on. Help: web/src/help/topics/guide-skill.md.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'guide-skill',
  title: 'CodeWorks Guide',
  description: "Adds a typed-only /cw-guide:ask command to new project sessions that answers questions about CodeWorks from its own Help (the clean edition's package only).",
  group: 'add',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 58,
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing: the guide is files made when CodeWorks is packed, and it writes nothing into a project.' }],
  service() {
    if (!guideInstalled()) return () => {};
    return addExtraPlugin('guide-skill', { name: GUIDE_NAME, dir: GUIDE_DIR, label: 'CodeWorks Guide', usable: () => guideUsable() });
  },
  launch: (input) => guideLaunch(input),
};
