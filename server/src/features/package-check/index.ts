import type { ServerFeature } from '../types.js';
import { ACCEPTED_KEY, DEFAULT_SETTINGS, parseSettings, type PackageSettings } from './check.js';
import { packageRoutes } from './routes.js';

/**
 * New-package check (Safety). Before a command adds a package (npm, pnpm, yarn, bun, npx and dlx, pip, uv,
 * pipx, poetry, pipenv, composer), or a commit adds one to a dependency list, each new name is looked up in its public
 * registry: does it exist, how old is it, are there known advisories for the version you get. A package that passes goes
 * with one Activity line; one that doesn't exist, is new, has an advisory or comes from outside the registry holds the
 * command for the person's typed approval, on Risk-tiered approvals' card (the same hold store and checks). Only package
 * names leave this server. The bridge part is mods/codeworks-bridge/hooks/parts/packageCheck.ts, its reader hooks/packages.ts.
 */
export const feature: ServerFeature<PackageSettings> = {
  id: 'package-check',
  title: 'New-package check',
  description: "Looks up each package a session is about to add (does it exist, how old is it, known advisories) and holds a doubtful one for your typed approval. Only package names leave this server.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 72,
  settings: { defaults: DEFAULT_SETTINGS, parse: parseSettings },
  routes(app, ctx, f) { return packageRoutes(app, ctx, f); },
  stores: [{
    name: 'Approved packages',
    where: 'kv',
    perProject: true,
    eraseProject(ctx, projectPath) {
      const all = ctx.kv.get<Record<string, unknown>>(ACCEPTED_KEY, {});
      if (all && typeof all === 'object' && Object.hasOwn(all, projectPath)) { delete all[projectPath]; ctx.kv.set(ACCEPTED_KEY, all); }
    },
    exportProject(ctx, projectPath) {
      const all = ctx.kv.get<Record<string, unknown>>(ACCEPTED_KEY, {});
      const list = all && typeof all === 'object' && Object.hasOwn(all, projectPath) ? all[projectPath] : [];
      return [{ path: 'approved-packages.json', data: `${JSON.stringify(list, null, 2)}\n` }];
    },
  }, {
    name: 'Registry answers (cache)',
    where: 'kv',
    perProject: false,
    whyNotPerProject: 'A registry answer is about a public package name, the same for every project; it is kept a day at most.',
  }],
};
