import type { On } from 'claude-code'

import { registerAskClaude } from '../askClaude.ts'
import type { BridgePart } from './kit.ts'

/**
 * Ask Claude, Waiting On You, Error cleanup, the Code window's editor_state and the console helper's tools (askClaude.ts).
 * First of all: its hooks run around the core's, so a checklist nudge and a question both get through.
 */
export const part: BridgePart = { id: 'ask-claude', order: 100 }

export function register(on: On): void { registerAskClaude(on) }
