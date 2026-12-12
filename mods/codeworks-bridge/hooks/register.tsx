import type { Register } from 'claude-code'

import { registerHomeParts } from './homeParts/index.ts'
import { registerParts } from './parts/index.ts'

/**
 * The module Claude Code loads (hooks.json). Everything the mod does is a bridge part: the parts every edition has (parts/index.ts: Ask Claude, Artifacts, the core, and features' parts), then the home
 * edition's own (homeParts/index.ts, empty in the clean edition). Each list registers its parts in order.
 */
export const register: Register = on => {
  registerParts(on)
  registerHomeParts(on)
}
