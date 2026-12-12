import type { EngineInterface, On } from 'claude-code'

import { riskClasses, type RiskClass } from '../risk.ts'
import { call, isOn, nowMs, withTimeout, type BridgePart } from './kit.ts'

/**
 * Risk-tiered approvals' hold (server: server/src/features/risk-approvals/). Before a shell command in one of the
 * dangerous classes (../risk.ts: deleting in bulk, force-pushing, changing a database, deploying, skipping checks), it asks
 * CodeWorks to hold it: CodeWorks takes a restore point of the project and shows the person a card where they type a word
 * to let it run. The command waits here until CodeWorks says so.
 *
 * It only ever lets the command go exactly as it would have gone without it (`next(e)`), or refuses it: it never answers
 * "allow". It fails shut for a class that fired: when CodeWorks doesn't answer, answers something it doesn't understand,
 * keeps it waiting past HOLD_MAX_MS, or the hook itself fails (the `.catch` below), the command is refused with a plain
 * reason, because a hook that runs out of time lets the call through. Two things let a command go without asking: the
 * feature being off (or CodeWorks never having answered which features are on, as for every part), and CodeWorks saying
 * 'go' (the owner switched that class off). Only the person can approve, in CodeWorks' own window, through a route that
 * refuses calls from a session's programs; nothing the session types into its terminal reaches it.
 *
 * Trust: 'allow' and 'go' are taken from whatever answers on CodeWorks' port with this session's key. A program that took
 * that port (CodeWorks stopped, something else listening) or that holds the key could answer them, and the command would go
 * as it would have without this feature. The net is against slips by a session, not against a program already on this
 * server with the session's own rights (Help, "What this does not catch").
 *
 * The whole command goes to CodeWorks, and again with every wait: CodeWorks shows the person all of it (or refuses to hold
 * one it can't show in full), and an approval counts only for the command it was given for, byte for byte.
 *
 * Order 390: it wraps Database restore points' hold (400), so a command is approved before the database copy is taken
 * (the copy is then as fresh as it can be, and a refused command costs no copy).
 */
export const part: BridgePart = { id: 'risk-approvals', feature: 'risk-approvals', order: 390 }

/** The longest a command is held here, whatever CodeWorks says (it refuses at the owner's own limit, 20 minutes at first). */
export const HOLD_MAX_MS = 125 * 60_000
/** One call to CodeWorks: each wait is held about 25 s there. */
const CALL_MS = 30_000

/** What a hold says when CodeWorks can't be heard, or the check can't finish, for the feature named. */
export const noAnswer = (who: string): string => `CodeWorks didn't answer, so this command was refused: it needs the person's typed approval first (${who}). Try it again in a moment, or tell the person.`
export const failed = (who: string): string => `This command needs the person's typed approval in CodeWorks first (${who}), and the check could not finish, so it was refused. Try it again in a moment, or tell the person.`
const FAILED = failed('Risk-tiered approvals')

/** What CodeWorks says about a hold: null lets the command go as it would have; a string refuses it with that reason. */
export async function holdFor($: EngineInterface, command: string, classes: RiskClass[]): Promise<string | null> {
  return holdAt($, { start: '/api/mod/risk-approvals/hold', wait: '/api/mod/risk-approvals/wait', feature: part.feature ?? 'risk-approvals', who: 'Risk-tiered approvals' }, command, { classes })
}

/**
 * The hold loop every typed-approval feature's part uses (Risk-tiered approvals here, the New-package check's
 * parts/packageCheck.ts): ask CodeWorks at `start` with the command and `body`, then wait at `wait` until the person answers.
 * null lets the command go as it would have (only on 'go' or 'allow', or the feature turned off); anything else is a refusal
 * with a plain reason: it fails shut.
 */
export async function holdAt($: EngineInterface, at: { start: string; wait: string; feature: string; who: string }, command: string, body: Record<string, unknown>): Promise<string | null> {
  const NO_ANSWER = noAnswer(at.who)
  const sessionId = await $.session.id()
  const until = (await nowMs($)) + HOLD_MAX_MS
  const ask = () => withTimeout($, call($, at.start, { sessionId, command, ...body }), CALL_MS)
  let reply = await ask()
  let fresh = 0
  for (;;) {
    if (!reply) return NO_ANSWER
    if (!reply.ok) {
      // The feature turned off in CodeWorks: the command goes as it would have without it.
      if (reply.json.featureOff === at.feature) return null
      const error = typeof reply.json.error === 'string' ? reply.json.error : ''
      return error && error !== 'unauthorized' && error !== 'CodeWorks is not running' ? `${error} (${at.who} refused this command.)` : NO_ANSWER
    }
    const action = reply.json.action
    if (action === 'go' || action === 'allow') return null
    if (action === 'deny') return typeof reply.json.why === 'string' && reply.json.why ? reply.json.why : 'The person refused this command in CodeWorks.'
    const holdId = reply.json.holdId
    if (action === 'unknown') {
      // CodeWorks restarted and doesn't know the hold any more: ask for a new one (a new card), a few times.
      if (++fresh > 2) return NO_ANSWER
      reply = await ask()
      continue
    }
    if (action !== 'wait' || typeof holdId !== 'string') return NO_ANSWER
    if ((await nowMs($)) >= until) return 'Nobody approved this command in CodeWorks in time, so it was refused. Tell the person what you wanted to run and why.'
    reply = (await withTimeout($, call($, at.wait, { sessionId, holdId, command }), CALL_MS)) ?? { ok: true, json: { action: 'wait', holdId } }
  }
}

export function register(on: On): void {
  // `{ tool: ['Bash'] }`, not `{ tool: 'Bash' }`: that matcher is Database restore points' (the engine refuses two alike).
  on('classic.PreToolUse', { tool: ['Bash'] }, async ($, e, next) => {
    if (e.tool !== 'Bash' || typeof e.command !== 'string') return next(e)
    const classes = riskClasses(e.command)
    if (!classes.length) return next(e)
    if (!(await isOn($, part.feature))) return next(e)
    const why = await holdFor($, e.command, classes)
    return why === null ? next(e) : { deny: why }
  }).catch(() => ({ deny: FAILED }))
}
