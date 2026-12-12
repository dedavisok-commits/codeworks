import type { On } from 'claude-code'

/**
 * The bridge parts every edition has (the home edition's own are in
 * homeParts/index.ts). A part is one file here exporting `part` (its id, feature and order) and `register(on)`; kit.ts
 * says how to write one.
 *
 * The engine follows `on` only into functions named in the mod's own files, so this list is code: each part has one
 * import line (A to Z by name) and one call line in registerParts (lowest order first, ties by id), and nothing else
 * here changes when a part is added. git merges this file with merge=union (.gitattributes), so two branches that each
 * add a part keep both lines; server/test/bridgeParts.test.ts fails when a line is missing or out of order.
 */

import { register as artifacts } from './artifacts.ts'
import { register as askClaude } from './askClaude.ts'
import { register as core } from './core.tsx'
import { register as dbRestore } from './dbRestore.ts'
import { register as doneGate } from './doneGate.ts'
import { register as fuelStop } from './fuelStop.ts'
import { register as geminiTools } from './geminiTools.ts'
import { register as handoffDesk } from './handoffDesk.ts'
import { register as keyRing } from './keyRing.ts'
import { register as learningDial } from './learningDial.ts'
import { register as logMonitors } from './logMonitors.ts'
import { register as packageCheck } from './packageCheck.ts'
import { register as riskApprovals } from './riskApprovals.ts'
import { register as secondLook } from './secondLook.ts'
import { register as secretScan } from './secretScan.ts'
import { register as securityLane } from './securityLane.ts'

/** Registers every part on the list, in order: the first registered is outermost (its hooks run around the later ones'). */
export function registerParts(on: On): void {
  doneGate(on)
  askClaude(on)
  artifacts(on)
  core(on)
  learningDial(on)
  riskApprovals(on)
  secretScan(on)
  packageCheck(on)
  dbRestore(on)
  fuelStop(on)
  geminiTools(on)
  handoffDesk(on)
  keyRing(on)
  secondLook(on)
  securityLane(on)
  logMonitors(on)
}
