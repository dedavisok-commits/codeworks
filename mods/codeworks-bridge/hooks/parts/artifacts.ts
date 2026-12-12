import type { On } from 'claude-code'

import { registerArtifacts } from '../artifacts.ts'
import type { BridgePart } from './kit.ts'

/** Notices each Artifact publish and sends it to CodeWorks, after the tool has answered (artifacts.ts). */
export const part: BridgePart = { id: 'artifacts', order: 200 }

export function register(on: On): void { registerArtifacts(on) }
