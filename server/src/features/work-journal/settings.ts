import type { Ctx } from '../../ctx.js';
import type { FeatureSettings } from '../types.js';

/**
 * The work journal's own settings (Settings › Features, its card): whether a project records from its first session
 * without being turned on in its dialog, and how long lines are kept.
 */
export interface JournalSettings {
  /** Start recording a project the first time one of its sessions does something (off: each project is turned on by hand). */
  recordNewProjects: boolean;
  /** Lines older than this many days are removed by the hourly keeping rule; 0 keeps them until deleted. */
  keepDays: number;
}

/** 180 days: a 15-week term with room to spare, so a course's journal is whole when it is handed in. */
export const DEFAULT_KEEP_DAYS = 180;
export const SETTINGS_DEFAULTS: JournalSettings = { recordNewProjects: false, keepDays: DEFAULT_KEEP_DAYS };

export function parseSettings(input: unknown): JournalSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The work journal settings must be an object');
  const i = input as Record<string, unknown>;
  const out: JournalSettings = { ...SETTINGS_DEFAULTS };
  if (i.recordNewProjects !== undefined) {
    if (typeof i.recordNewProjects !== 'boolean') throw new Error('"Record new projects" must be on or off');
    out.recordNewProjects = i.recordNewProjects;
  }
  if (i.keepDays !== undefined) {
    const d = i.keepDays;
    if (typeof d !== 'number' || !Number.isInteger(d) || (d !== 0 && (d < 7 || d > 3650))) throw new Error('Keep lines for must be 0 (until deleted) or a whole number of days from 7 to 3650');
    out.keepDays = d;
  }
  return out;
}

export const journalSettings: FeatureSettings<JournalSettings> = { defaults: SETTINGS_DEFAULTS, parse: parseSettings };

/** The settings now, read straight from where the loader keeps them (the hourly prune is handed only ctx). */
export function settingsNow(ctx: Ctx): JournalSettings {
  const raw = ctx.kv.get<unknown>('feature:work-journal:settings', undefined);
  if (raw === undefined) return SETTINGS_DEFAULTS;
  try { return parseSettings(raw); } catch { return SETTINGS_DEFAULTS; }
}
