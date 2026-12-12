import type { EngineInterface, On } from 'claude-code'

import { CONTEXT_MS, STOP_MS } from '../askClaude.ts'
import { call, isOn, isOnNow, nowMs, withTimeout, type BridgePart } from './kit.ts'

/**
 * The Hard fuel stop's hooks (server: server/src/features/fuel-stop/). CodeWorks decides; this part asks and acts:
 *
 *  - a prompt, when the account (or this session) is over the ceiling its owner set: blocked with a plain reason, so it
 *    never reaches Claude (Claude Code shows the reason and keeps the typed text in the box; tried on 2.1.316);
 *  - the end of a turn: while CodeWorks says the session is over, the Stop result carries `preventContinuation` with a
 *    `stopReason`, so the Done gate's send-back, Ask Claude's question and the checklist nudge (they check it) cannot send an
 *    over-budget session back to work;
 *  - a tool call in a running turn: the first time over, a note rides with the tool's result asking Claude to finish the
 *    step and stop; if the turn is still going after a few more calls or 90 seconds, the result carries
 *    `preventContinuation` with a `stopReason`, and Claude Code ends the turn after that tool (tried on 2.1.316: "PostToolUse
 *    hook stopped continuation: <reason>"). Never mid-command: the hook runs after a tool ends. It applies to a subagent's
 *    tool calls too (tried: it stops that subagent, and the main thread carries on, so stopping only the main thread would
 *    leave subagents running).
 *
 * Its place: order 400, innermost, on purpose. The core's and Ask Claude's prompt handlers run around it and skip their work
 * for a prompt that is already blocked; their tool handlers skip a result that already stops the turn. Matchers: the
 * engine allows one hook of a mod per event and matcher, and `{}` and `{ hook_event_name }` are taken on both events, so
 * this part matches a field every such event has (`prompt_id`, `tool_use_id`), which still matches all of them.
 *
 * It fails open: no key, a CodeWorks that is down or slow (1.5 s at most), an unknown answer, or the feature turned off
 * leaves the event exactly as it was. A net against slips, not a guarantee: a turn made only of failing tools, or one long
 * command, runs on until the next prompt.
 */
export const part: BridgePart = { id: 'fuel-stop', feature: 'fuel-stop', order: 400 }

/** While under the ceiling, ask at most this often after tool calls (a call each time would double the hot path). */
export const ASK_EVERY_MS = 15_000

/** What CodeWorks answered, kept to what a hook may act on: `text` only for note, block and stop. */
export type FuelAnswer = { action: 'ok' | 'note' | 'block' | 'stop'; text: string; watch: boolean }
export function answerOf(reply: { ok: boolean; json: Record<string, unknown> } | undefined): FuelAnswer {
  const none: FuelAnswer = { action: 'ok', text: '', watch: false }
  if (!reply?.ok) return none
  const a = reply.json.action
  const text = typeof reply.json.text === 'string' ? reply.json.text.slice(0, 2000) : ''
  if ((a === 'note' || a === 'block' || a === 'stop') && text) return { action: a, text, watch: true }
  return { action: 'ok', text: '', watch: reply.json.watch === true }
}

/** Whether to ask after a tool call now: every call while watching an over-ceiling turn, else every ASK_EVERY_MS. */
export function dueToAsk(watching: boolean, lastAsk: number, now: number): boolean {
  return watching || now - lastAsk >= ASK_EVERY_MS || now < lastAsk
}

/** Said once to Claude Code's debug log: an event that lacks the field this part's matcher names (the hook still acts). */
let missingSaid = false
function noteMissing($: EngineInterface, event: string, field: string, value: unknown): void {
  if (value !== undefined || missingSaid) return
  missingSaid = true
  try { $.ui.log(`fuel stop: a ${event} event came without ${field}; the stop still acts, but a matcher that needs it may not fire on this version`, { to: 'debug' }) } catch { /* a log is a nicety */ }
}

let watching = false
let lastAsk = Number.NEGATIVE_INFINITY

export function register(on: On): void {
  on('classic.UserPromptSubmit', { prompt_id: /.*/ }, async ($, e, next) => {
    const r = await next(e)
    if (r.block || r.preventContinuation) return r
    if (!(await isOn($, part.feature))) return r
    noteMissing($, 'UserPromptSubmit', 'prompt_id', e.prompt_id)
    try {
      const sessionId = await $.session.id()
      const a = answerOf(await withTimeout($, call($, '/api/mod/fuel-stop/check', { sessionId, phase: 'prompt' }), CONTEXT_MS))
      watching = false
      if (a.action === 'block') return { ...r, block: a.text }
    } catch { /* never let the stop disturb the session: fail open */ }
    return r
  })

  on('classic.PostToolUse', { tool_use_id: /.*/ }, async ($, e, next) => {
    const r = await next(e)
    if (r.preventContinuation) return r
    if (!(await isOnNow($, part.feature))) return r // no waiting here: this runs after every tool call
    noteMissing($, 'PostToolUse', 'tool_use_id', e.tool_use_id)
    try {
      const now = await nowMs($)
      if (!dueToAsk(watching, lastAsk, now)) return r
      lastAsk = now
      const sessionId = await $.session.id()
      const a = answerOf(await withTimeout($, call($, '/api/mod/fuel-stop/check', { sessionId, phase: 'tool' }), CONTEXT_MS))
      watching = a.watch
      if (a.action === 'note') return { ...r, additionalContext: [...(r.additionalContext ?? []), a.text] }
      if (a.action === 'stop') return { ...r, preventContinuation: true, stopReason: a.text }
    } catch { /* fail open */ }
    return r
  })

  // The end of a turn. Handlers around this one (the Done gate, Ask Claude, the checklist's nudge) may send a finished turn
  // back to work; while the session is over its ceiling that must not happen, so this ends it for good: each of them
  // passes on a result that carries `preventContinuation`.
  on('classic.Stop', { prompt_id: /.*/ }, async ($, e, next) => {
    const r = await next(e)
    if (r.preventContinuation) return r
    if (!(await isOn($, part.feature))) return r
    noteMissing($, 'Stop', 'prompt_id', e.prompt_id)
    try {
      const sessionId = await $.session.id()
      const a = answerOf(await withTimeout($, call($, '/api/mod/fuel-stop/check', { sessionId, phase: 'stop' }), STOP_MS))
      if (a.action === 'stop') return { ...r, preventContinuation: true, stopReason: a.text }
    } catch { /* fail open */ }
    return r
  })
}
