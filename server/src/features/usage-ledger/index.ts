import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { projectOf } from '../../lib/normalize.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import type { ServerFeature } from '../types.js';
import { TELEMETRY_FEATURE } from '../telemetry.js';
import { claimedSession } from './otlp.js';
import { buildReport } from './report.js';
import { routes } from './routes.js';
import { ledgerSettings, settingsNow, type LedgerSettings } from './settings.js';
import { REMOVED_KEY, eraseProject, firstDay, forProject, migrate, prune } from './store.js';

/**
 * Usage ledger from Claude Code's own telemetry. Every session CodeWorks starts while this is on is told to send
 * Claude Code's OpenTelemetry export only to this CodeWorks (launch part below, merged by features/launch.ts from the fixed
 * values in features/telemetry.ts), and the listener keeps daily totals: new tokens by project, session and model, cache
 * re-reads, skills started, edits accepted and rejected. Prompt text, tool content and every other attribute stay off and are
 * never read. Tokens and shares only, no prices. Folder: otlp.ts (the reading), store.ts (the table), report.ts, routes.ts,
 * settings.ts. Web: web/src/features/usage-ledger/. Sessions already open when it is turned on send nothing until restarted.
 */
const realOr = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
/**
 * The project values a folder's rows are saved under: the listener saves the session's project as CodeWorks names it (the
 * folder's name under a root; the full path only outside every root), while Delete project and the export pass the folder's
 * path. The name is left out when another project folder has the same name (its rows could not be told apart), as erase.ts
 * does for activity events.
 */
export function ledgerKeysOf(ctx: Ctx, projectPath: string): string[] {
  const roots = scanRootsOf(ctx.settings.get());
  const name = projectOf(projectPath, roots);
  const real = realOr(projectPath);
  const twin = listProjectDirs(roots).some((p) => p.name === name && realOr(p.path) !== real);
  return [...new Set([projectPath, ...(name && !twin ? [name] : [])])];
}

export const feature: ServerFeature<LedgerSettings> = {
  id: TELEMETRY_FEATURE,
  title: 'Usage ledger',
  description: 'Has the sessions you start report Claude Code\'s own usage numbers to this CodeWorks only, and keeps daily totals by project, session, model and skill, with edits accepted and rejected. No prompt text.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: false, clean: false },
  idea: 27,
  migrate,
  settings: ledgerSettings,
  routes,
  modClaimedSession: claimedSession,
  // Programs a session runs inherit its telemetry settings and may send without a key: turned away without counting as a wrong key.
  modQuietRefusals: true,
  launch() { return { telemetry: true }; },
  stores: [{
    name: 'Usage ledger daily totals',
    where: 'db',
    perProject: true,
    // The removed-before mark only moves forward: a longer keep setting later never makes days already removed look kept.
    prune: (ctx, now) => prune(ctx.db, now, settingsNow(ctx).keepDays, (day) => {
      const was = ctx.kv.get<string | null>(REMOVED_KEY, null);
      if (!was || day > was) ctx.kv.set(REMOVED_KEY, day);
    }),
    eraseProject: async (ctx, projectPath) => { for (const k of ledgerKeysOf(ctx, projectPath)) eraseProject(ctx.db, k); },
    exportProject: (ctx, projectPath) => {
      const rows = ledgerKeysOf(ctx, projectPath).flatMap((k) => forProject(ctx.db, k)).sort((a, b) => a.day.localeCompare(b.day) || a.session.localeCompare(b.session));
      if (!rows.length) return [];
      const report = buildReport(rows, 0, rows[0].day, firstDay(ctx.db), ctx.kv.get<string | null>(REMOVED_KEY, null));
      return [{ path: 'usage-ledger.json', data: JSON.stringify({ rows, report }, null, 2) }];
    },
  }],
};
