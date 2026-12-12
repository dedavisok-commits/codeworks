import type { On } from 'claude-code'

import { packagesIn } from '../packages.ts'
import { failed, holdAt } from './riskApprovals.ts'
import { isOn, type BridgePart } from './kit.ts'

/**
 * New-package check's hold (server: server/src/features/package-check/). Before a shell command that adds a package
 * (an install, a package runner, or a commit, whose dependency lists CodeWorks reads itself), it sends CodeWorks the command
 * and the packages read from it (../packages.ts). CodeWorks looks each one up in its public registry and answers 'go', or
 * holds the command on Risk-tiered approvals' typed-approval card (the same hold loop, holdAt, and the same server store).
 *
 * It only lets the command go as it would have, or refuses it, and fails shut like Risk-tiered approvals: no answer, a bad
 * answer, a refusal of the call, the wait running out or the hook failing (the `.catch`) refuse the command. The feature off
 * (or CodeWorks not having answered which features are on) lets it go as before. Its own matcher (`{ tool: /^Bash$/ }`)
 * because `{ tool: 'Bash' }` and `{ tool: ['Bash'] }` are taken; order 395: after the risky-action approval
 * (390), before the database copy (400).
 */
export const part: BridgePart = { id: 'package-check', feature: 'package-check', order: 395 }

const WHO = 'New-package check'

export function register(on: On): void {
  on('classic.PreToolUse', { tool: /^Bash$/ }, async ($, e, next) => {
    if (e.tool !== 'Bash' || typeof e.command !== 'string') return next(e)
    const adds = packagesIn(e.command)
    if (!adds) return next(e)
    if (!(await isOn($, part.feature))) return next(e)
    const why = await holdAt($, { start: '/api/mod/package-check/check', wait: '/api/mod/package-check/wait', feature: 'package-check', who: WHO }, e.command, adds)
    return why === null ? next(e) : { deny: why }
  }).catch(() => ({ deny: failed(WHO) }))
}
