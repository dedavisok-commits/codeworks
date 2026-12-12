import { RETENTION_DEFAULTS, RETENTION_LIMITS, setRetentionSource, type Retention } from '../../lib/retention.js';
import type { ServerFeature } from '../types.js';
import retentionRoutes from './routes.js';

/**
 * Data and retention: how long CodeWorks keeps its own records (the activity record, the error inbox's
 * fixed and ignored entries, the clipboard history, the ordinary restore points; lib/retention.ts is where the stores read
 * them), and Delete project (erase.ts), which removes what CodeWorks keeps about one project and, only if the person chooses
 * it with a typed confirmation, the project folder. Off: every period goes back to its default (what CodeWorks always kept)
 * and the routes answer the marked 404. Help: web/src/help/topics/retention.md.
 */

const LABELS: Record<keyof Retention, string> = {
  eventsDays: 'Activity events (days)',
  errorsDays: 'Fixed and ignored errors (days)',
  clipboardKeep: 'Clipboard items kept',
  restoreHours: 'Restore points (hours)',
};

/** The settings value from what was sent or saved: every field a whole number inside its limits, the rest its default. */
export function parseRetention(input: unknown): Retention {
  if (input === undefined || input === null) return { ...RETENTION_DEFAULTS };
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('The periods must be sent as an object.');
  const v = input as Record<string, unknown>;
  const out = { ...RETENTION_DEFAULTS };
  for (const k of Object.keys(RETENTION_LIMITS) as Array<keyof Retention>) {
    if (v[k] === undefined) continue;
    const n = v[k];
    const l = RETENTION_LIMITS[k];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < l.min || n > l.max) throw new Error(`${LABELS[k]} must be a whole number from ${l.min} to ${l.max}.`);
    out[k] = n;
  }
  return out;
}

export const feature: ServerFeature<Retention> = {
  id: 'retention',
  title: 'Data and retention',
  description: 'Lets you choose how long CodeWorks keeps its own records, and delete what it keeps about a project.',
  group: 'serv',
  edition: 'both',
  // On in both: its periods start at what CodeWorks always kept, so turning it on changes nothing until a period is changed.
  defaultOn: { home: true, clean: true },
  idea: 83,
  settings: { defaults: { ...RETENTION_DEFAULTS }, parse: parseRetention },
  routes: (app, ctx) => retentionRoutes(app, ctx),
  service: (_ctx, f) => {
    setRetentionSource(() => f.settings());
    return () => setRetentionSource(null);
  },
};
