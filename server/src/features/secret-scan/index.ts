import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import secretScanRoutes from './routes.js';
import { secretStore } from './store.js';

/**
 * Secret scan on the way out: before Claude's `git commit` or `git push`, CodeWorks reads what would go out
 * and refuses the command when it holds what looks like a real key, password or key file. A bridge part
 * (mods/codeworks-bridge/hooks/parts/secretScan.ts) reads the command with the guard kit's Bash reader and asks
 * /api/mod/secret-scan/check; the scan itself (scan.ts: a short list of bounded patterns, no program to install) and the git
 * reads (git.ts: the command runner, sandbox required) are CodeWorks'. A false alarm is allowed only by the owner, in the Error
 * inbox, by typing the finding's fingerprint. Findings are Error inbox rows under the Security lane's source `security`. The web
 * side: web/src/features/secret-scan/. Help: web/src/help/topics/secret-scan.md.
 */
export const feature: ServerFeature = {
  id: 'secret-scan',
  title: 'Secret scan on the way out',
  description: "Stops Claude's git commit or git push when what would go out holds what looks like a real key, password or key file, and lets only you allow a false alarm.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 12,
  routes: (app, ctx) => secretScanRoutes(app, ctx),
  stores: [{
    name: 'Secret scan results (what was blocked lately and what the owner allowed, per project; fingerprints only, never a value)',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, projectPath) => secretStore(ctx).erase(projectPath),
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const s = secretStore(ctx).get(real);
      return s.recent.length || s.allowed.length ? [{ path: 'secret-scan.json', data: `${JSON.stringify({ project: real, ...s }, null, 2)}\n` }] : [];
    },
  }],
};
