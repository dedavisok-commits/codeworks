import type { On } from 'claude-code'

import { changesFiles } from '../lib.ts'
import { STOP_MS } from '../askClaude.ts'
import { call, isOn, isOnNow, nowMs, withTimeout, type BridgePart } from './kit.ts'

/**
 * The Done gate's Stop handler (server: server/src/features/done-gate/). When a turn that changed files ends,
 * CodeWorks runs the checks a person approved for the project (tests, lint, ...) and either lets the turn end or sends it
 * back with what failed; after the approved number of tries it hands the turn to the person.
 *
 * Its place: order 50, outside every other part, because it must wrap the two Stop handlers that exist. Registrations nest
 * in order, the first outermost, and a Stop handler does its work after `next(e)` returns, so the outermost runs last:
 * a question of the owner's (Ask Claude, 100) or the checklist's nudge (the core, 300) that blocks the turn is passed on
 * as it is, and the gate asks only when nothing else sent the turn back, so those come first. The Stop matcher is
 * `{ stop_hook_active: [true, false] }`: Ask Claude has `{ hook_event_name: 'Stop' }` and the core has none, and the engine
 * refuses two hooks of one mod with the same matcher; this one still matches every Stop. The tracking hook does the
 * same on tool_name (a pattern that matches every name). A failed tool call is not counted: it changed nothing the gate
 * could check, and it keeps this part to one hook on the tool path. That hook asks isOnNow, which never waits (isOn would
 * wait up to 1.5 s on each tool call while CodeWorks has not answered the feature list); before the list is answered it
 * counts nothing.
 *
 * Timing: the check can take minutes (a test suite). A hook's own time limit stops its clock while a `$` call is in flight,
 * so the handler asks CodeWorks (`/api/mod/done-gate/check`, which answers at once and is held to STOP_MS like the other Stop
 * handlers' calls) and, while it answers `wait`, asks `/api/mod/done-gate/wait`: each of those is held about 25 s by CodeWorks,
 * under the 30 s of one fetch. Tested 2026-11-01
 * with Claude Code 2.1.316: a Stop hook that waited 100 s, and another that waited over 10 minutes, over repeated fetches
 * held the turn, and its block reached Claude (the pending note has the numbers). The handler gives up after GATE_MAX_MS
 * and lets the turn end: it fails open, and CodeWorks' window says "the checks didn't finish".
 *
 * The try count is this file's own: `blocks`, per prompt (`prompt_id`). Claude Code's `stop_hook_active` can't be used,
 * since it would allow one send-back only; Claude Code itself ends a run of blocks after eight with no tool call between
 * (CLAUDE_CODE_STOP_HOOK_BLOCK_CAP), and the approved tries are at most five.
 */
export const part: BridgePart = { id: 'done-gate', feature: 'done-gate', order: 50 }

/** The longest the handler waits for the checks in all: the gate's ceiling of 10 minutes, and a minute over. */
export const GATE_MAX_MS = 11 * 60_000

/** This turn as the gate cares: which prompt it belongs to, whether a tool call changed files, how many times it was sent back. */
export type GateTurn = { promptId: string; changed: boolean; blocks: number }
export const freshGateTurn = (promptId: string): GateTurn => ({ promptId, changed: false, blocks: 0 })
let turn = freshGateTurn('')

/** The turn that `promptId` belongs to: a new prompt starts the count afresh. */
export function turnFor(t: GateTurn, promptId: string | undefined): GateTurn {
  return t.promptId === (promptId ?? '') ? t : freshGateTurn(promptId ?? '')
}

/** Whether Claude still has background work running (a coordinator's turn ends while its coder works): then the turn is not over. */
export function stillWorking(tasks: ReadonlyArray<{ status?: unknown }> | undefined): boolean {
  return !!tasks?.some(t => t.status === 'running' || t.status === 'pending')
}

export function register(on: On): void {
  on('classic.PostToolUse', { tool_name: /.*/ }, async ($, e, next) => {
    const r = await next(e)
    if (!(await isOnNow($, part.feature))) return r // no waiting here: this runs after every tool call
    turn = turnFor(turn, e.prompt_id)
    if (changesFiles(e.tool_name, e.tool_input)) turn.changed = true
    return r
  })

  on('classic.Stop', { stop_hook_active: [true, false] }, async ($, e, next) => {
    const r = await next(e)
    if (r.block || r.preventContinuation) return r // a question or the checklist sent Claude on: those come first
    if (!(await isOn($, part.feature))) return r
    turn = turnFor(turn, e.prompt_id)
    if (!turn.changed || e.permission_mode === 'plan' || stillWorking(e.background_tasks)) return r
    try {
      const sessionId = await $.session.id()
      const until = (await nowMs($)) + GATE_MAX_MS
      // The first call answers at once (it starts or joins the run); only /wait holds, and it is called over and over.
      const first = await withTimeout($, call($, '/api/mod/done-gate/check', { sessionId, attempt: turn.blocks }), STOP_MS)
      let reply = first ?? { ok: false, json: {} as Record<string, unknown> }
      while (reply.ok && reply.json.action === 'wait' && typeof reply.json.runId === 'string' && (await nowMs($)) < until) {
        reply = await call($, '/api/mod/done-gate/wait', { sessionId, runId: reply.json.runId, attempt: turn.blocks })
      }
      const text = reply.ok && reply.json.action === 'block' ? reply.json.text : undefined
      if (typeof text === 'string' && text) {
        turn.blocks++
        return { ...r, block: text }
      }
    } catch { /* never let the gate disturb the session: fail open */ }
    turn = freshGateTurn('') // the turn really ends
    return r
  })
}
