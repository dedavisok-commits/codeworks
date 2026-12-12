import type { Ctx } from '../../ctx.js';
import type { FeatureSettings } from '../types.js';

/** The Portfolio board's own setting (Settings › Features, its card): after how many days of nothing a project is flagged "gone quiet". */
export interface PortfolioSettings { quietDays: number }
export const DEFAULT_QUIET_DAYS = 14;
export const SETTINGS_DEFAULTS: PortfolioSettings = { quietDays: DEFAULT_QUIET_DAYS };

export function parseSettings(input: unknown): PortfolioSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The Portfolio board settings must be an object');
  const d = (input as Record<string, unknown>).quietDays;
  if (d === undefined) return { ...SETTINGS_DEFAULTS };
  if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 365) throw new Error('Gone quiet after must be a whole number of days from 1 to 365');
  return { quietDays: d };
}
export const portfolioSettings: FeatureSettings<PortfolioSettings> = { defaults: SETTINGS_DEFAULTS, parse: parseSettings };

/** The settings now, read where the loader keeps them. */
export function settingsNow(ctx: Ctx): PortfolioSettings {
  const raw = ctx.kv.get<unknown>('feature:portfolio:settings', undefined);
  if (raw === undefined) return SETTINGS_DEFAULTS;
  try { return parseSettings(raw); } catch { return SETTINGS_DEFAULTS; }
}
