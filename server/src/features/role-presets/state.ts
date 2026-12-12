import { ROLE_IDS, type RoleId, type RoleSettings } from './roles.js';

/** What the feature keeps (kv `feature:role-presets:settings`). */
export interface RolePresetSettings {
  /** The choice, or null until one is made. */
  role: RoleId | null;
  /** The defaults as they were before "Guide me" changed them, so "Show me everything" can put them back. */
  before: RoleSettings | null;
  /** What "Guide me" wrote; put back only while the person has not changed them since. */
  applied: RoleSettings | null;
  /** A guided first project has been made. */
  firstProject: boolean;
}
export const ROLE_DEFAULTS: RolePresetSettings = { role: null, before: null, applied: null, firstProject: false };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function roleSettings(v: unknown): RoleSettings | null {
  if (v === null || v === undefined) return null;
  if (!isObj(v) || typeof v.defaultMode !== 'string' || typeof v.defaultModel !== 'string' || typeof v.allowBypass !== 'boolean' || typeof v.coordinator !== 'boolean'
    || v.defaultMode.length > 40 || v.defaultModel.length > 40) throw new Error('those saved defaults are not valid');
  return { defaultMode: v.defaultMode, defaultModel: v.defaultModel, allowBypass: v.allowBypass, coordinator: v.coordinator };
}

/** The whole value from what was sent or saved; throws in plain words. */
export function parseRoleSettings(input: unknown): RolePresetSettings {
  if (input === undefined || input === null || (isObj(input) && Object.keys(input).length === 0)) return { ...ROLE_DEFAULTS };
  if (!isObj(input)) throw new Error('the settings must be an object');
  const role = input.role === undefined || input.role === null ? null : input.role;
  if (role !== null && !(ROLE_IDS as readonly unknown[]).includes(role)) throw new Error('role must be "guide" or "all"');
  if (input.firstProject !== undefined && typeof input.firstProject !== 'boolean') throw new Error('firstProject must be true or false');
  return { role: role as RoleId | null, before: roleSettings(input.before), applied: roleSettings(input.applied), firstProject: input.firstProject === true };
}
