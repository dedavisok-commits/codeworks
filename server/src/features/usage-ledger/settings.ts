import type { Ctx } from '../../ctx.js';
import type { FeatureSettings } from '../types.js';

/** The ledger's own setting (Settings › Features, its card): how many days of daily totals are kept. */
export interface LedgerSettings { keepDays: number }
export const DEFAULT_KEEP_DAYS = 90;
export const SETTINGS_DEFAULTS: LedgerSettings = { keepDays: DEFAULT_KEEP_DAYS };

export function parseSettings(input: unknown): LedgerSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The usage ledger settings must be an object');
  const d = (input as Record<string, unknown>).keepDays;
  if (d === undefined) return { ...SETTINGS_DEFAULTS };
  if (typeof d !== 'number' || !Number.isInteger(d) || d < 7 || d > 730) throw new Error('Keep totals for must be a whole number of days from 7 to 730');
  return { keepDays: d };
}
export const ledgerSettings: FeatureSettings<LedgerSettings> = { defaults: SETTINGS_DEFAULTS, parse: parseSettings };

/** The settings now, read where the loader keeps them (the hourly prune is handed only ctx). */
export function settingsNow(ctx: Ctx): LedgerSettings {
  const raw = ctx.kv.get<unknown>('feature:usage-ledger:settings', undefined);
  if (raw === undefined) return SETTINGS_DEFAULTS;
  try { return parseSettings(raw); } catch { return SETTINGS_DEFAULTS; }
}
