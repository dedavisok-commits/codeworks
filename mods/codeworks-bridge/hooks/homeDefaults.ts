// What the mod falls back to when CodeWorks' owner.json can't be read. A clean install always writes owner.json at setup.
export const FALLBACK_OWNER = 'the owner'
/** The folders above the projects the style-guide search never climbs into, when owner.json lists none. */
export const FALLBACK_STOP_DIRS: readonly string[] = []
