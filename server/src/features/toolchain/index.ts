import type { ServerFeature } from '../types.js';
import { newProjectToolchain } from './newProject.js';

/**
 * Toolchain file (mise): New project can write a `mise.toml` with ready-made language versions into the first
 * commit, and Settings › Features has a Check that reads a project's file and says what this server lacks. mise itself comes from
 * the install step (deploy/install/steps/180-mise.*), with the Extras option. CodeWorks never runs mise on a project's files and
 * never marks one trusted (a mise.toml can carry code). Help: web/src/help/topics/toolchain.md; web side: web/src/features/toolchain/.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'toolchain',
  title: 'Toolchain file (mise)',
  description: 'Adds a Toolchain choice to New project (a mise.toml with language versions) and a check of a project\'s toolchain file.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 88,
  // No settings of its own: an empty set, so Settings › Features draws its card (the project check) under the switch.
  settings: { defaults: {}, parse: () => ({}) },
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing: the file is in the project (and git), and the check is made on request.' }],
  // Imported when asked for, so loading this module stays light.
  async routes(app, ctx) { await (await import('./routes.js')).toolchainRoutes(app, ctx); },
  newProject: (input) => newProjectToolchain(input),
  async launch(input) { return (await import('./launch.js')).toolchainLaunch(input); },
};
