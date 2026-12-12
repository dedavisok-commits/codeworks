import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { BridgeStatus } from '../../types'
import { BASE, bandText, changesFiles, checklistLine, contextBody, mayNudge, mayRemind, midTurn, needsNudge, nudgeReasons, nudgeText, owner, parseBoardName, styleGuideBlock, styleGuideCandidates, usageBody, type Checklist } from '../lib.ts'
import { CONTEXT_MS, RECORD_MS, STOP_MS } from '../askClaude.ts'
import { askFeatures, call, keyOf, nowMs, withTimeout, type BridgePart } from './kit.ts'

/**
 * The core of the bridge mod (the part that was all of register.tsx before the parts list): token usage and context
 * fill after each turn, the status band, /cw-note and /cw-board, the project style guide in the context, the step
 * checklist's reminders, and the owner's word on a waiting console job. It also asks CodeWorks, at session start, which
 * features are on (kit.ts askFeatures), for the parts that belong to one.
 */
export const part: BridgePart = { id: 'core', order: 300 }

/** The status band's state: the same value kit.ts's call() keeps (the engine reads state only through an atom of the
 *  file that uses it). */
const status = atom({ plugin: 'codeworks-bridge', key: 'status' } as const, null)

/** What a command reads when CodeWorks gave no reply within RECORD_MS (call() still records how it ends). */
const NO_REPLY = { ok: false, json: { error: "CodeWorks didn't reply in time" } as Record<string, unknown> }

/**
 * The projectStyleGuide block this session's context carries: a string, null for none, undefined until looked
 * (a freshly reloaded mod doesn't know what the context already holds, so its first look asks for the context again).
 */
let styleSeen: string | null | undefined

/**
 * The block for the nearest docs/STYLE.md (see styleGuideCandidates), null when there is none, or undefined when
 * it couldn't look. The nearest file wins even if it can't be read. The walk stops at the repository root (a folder
 * holding .git): a guide there counts, one above it doesn't. Never throws.
 */
async function styleGuideNow($: EngineInterface): Promise<string | null | undefined> {
  try {
    for (const file of styleGuideCandidates(await $.session.cwd(), await $.env.get('HOME'))) {
      if (await $.fs.exists(file)) {
        try { return styleGuideBlock(await $.fs.read(file), file) } catch { return null /* unreadable or over 4 MiB */ }
      }
      if (await $.fs.exists(`${file.slice(0, -'/docs/STYLE.md'.length)}/.git`)) break
    }
    return null
  } catch { return undefined }
}

/**
 * This turn, as far as the checklist checks care: when it began, how many tool calls, whether one changed things,
 * whether it was nudged, and when the mid-turn check last asked CodeWorks and last reminded Claude.
 */
const freshTurn = (start: number) => ({ start, calls: 0, changed: false, nudged: false, lastCheck: 0, remindedAt: 0 })
let turn = freshTurn(Date.now())

/** The session's checklist as CodeWorks sees it (its file is named in the system prompt and kept across /clear), or null
 *  when there is no reply within `ms`. Never throws. */
async function checklistNow($: EngineInterface, ms: number): Promise<Checklist | null> {
  try {
    const r = await withTimeout($, call($, '/api/mod/checklist', { sessionId: await $.session.id() }), ms)
    return r?.ok ? (r.json as Checklist) : null
  } catch { return null }
}

/**
 * Tell CodeWorks that Claude was reminded about its checklist, and why, for the To-do & plan window's track record (only
 * Claude sees the reminder itself). Not waited for: the reminder never waits on CodeWorks. Never throws.
 */
async function noteReminder($: EngineInterface, kind: 'mid-turn' | 'end-of-turn', reasons: string[]): Promise<void> {
  try { void call($, '/api/mod/reminder', { sessionId: await $.session.id(), kind, reasons }).catch(() => undefined) } catch { /* never disturb the session */ }
}

/** The most a prompt waits, after the owner's go-ahead, for CodeWorks to open the console job's page (its answer comes within 9 s). */
const WORD_MS = 10_000

/** One question to CodeWorks' /api/mod/console/word: its reply, or null (no reply, not ok, not JSON). Never touches the band. */
async function askWord($: EngineInterface, token: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const r = await $.http.fetch(`${BASE}/api/mod/console/word`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok) return null
  try { return JSON.parse(r.text) as Record<string, unknown> } catch { return null }
}

/**
 * The owner's word on a console job this session waits on: each prompt is reported to CodeWorks, which decides. Only a message he sent this session from CodeWorks counts,
 * after the job was asked for: a go-ahead approves the job as the card's Approve button would, a clear no declines it,
 * anything else leaves the card (server: services/consoleJobs.ts byWord, lib/consoleWord.ts). Returns the line for Claude
 * about what happened (with the approved job's plan), or ''. Opening the job's page can take seconds: CodeWorks answers
 * { pending: true } within about a second, then the mod waits up to WORD_MS for the rest. Quiet: a CodeWorks that is down,
 * slow, or doesn't have the route yet (404) leaves the prompt as it was and the status band alone. Never throws.
 */
async function consoleWordNow($: EngineInterface, prompt: string): Promise<string> {
  try {
    const token = await keyOf($)
    if (!token || !prompt.trim()) return ''
    const sessionId = await $.session.id()
    const first = await withTimeout($, askWord($, token, { sessionId, prompt }), CONTEXT_MS)
    const parts = [typeof first?.context === 'string' ? first.context : '']
    if (first?.pending === true) {
      const later = await withTimeout($, askWord($, token, { sessionId, wait: true }), WORD_MS)
      parts.push(typeof later?.context === 'string' ? later.context : '')
    }
    return parts.map(p => p.trim()).filter(Boolean).join('\n\n')
  } catch { return '' }
}

export function register(on: On): void {
  on('session.start', async ($, e, next) => {
    void askFeatures($)
    await $.command.register({ name: 'cw-board', description: 'Open (or create) a CodeWorks design board in docs/design/', argumentHint: '<name>' })
    await $.command.register({ name: 'cw-note', description: 'Pin a note to the CodeWorks dashboard timeline', argumentHint: '<text>' })
    void call($, '/api/mod/status')
    return next(e)
  })

  // Per-turn token usage and live context fill: the numbers hooks don't carry.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      try {
        const sessionId = await $.session.id()
        // 'summary' asks for /context's breakdown as a local estimate (no API calls); without it if that ever fails.
        const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage())
        // configDir: the Claude account this session runs on (claude2 sets CLAUDE_CONFIG_DIR; '' is Main), so CodeWorks
        // files the 5-hour and weekly readings under the right account.
        let configDir = ''
        try { configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? '' } catch { /* Main */ }
        await withTimeout($, call($, '/api/mod/usage', { ...usageBody(sessionId, e.usage, usage.context, usage.cost?.usd, usage.rateLimits), ...contextBody(usage.context?.breakdown), configDir }), STOP_MS)
        void call($, '/api/mod/status')
      } catch { /* never let reporting disturb the session */ }
      // docs/STYLE.md added, edited or removed since the context was built: have the engine ask prompt.context again.
      try {
        const now = await styleGuideNow($)
        if (now !== undefined && now !== styleSeen) {
          // After a reload the mod can't know whether the context has the guide (or a since-deleted one), so it asks
          // once then too: when the context already matched, the re-asked context is the same text and the cache stays.
          styleSeen = now
          $.ui.invalidate('prompt.context')
        }
      } catch { /* never let the style check disturb the session */ }
    }
    return done
  })

  // A prompt submitted while the session is idle starts a new turn: count afresh. One typed (or a notification delivered)
  // while a turn runs carries that turn's id and belongs to it, so the running turn's counts stay.
  on('prompt.submit', async ($, e, next) => {
    if (!e.turnId) turn = freshTurn(await nowMs($))
    return next(e)
  })

  // The step checklist is mandatory: its state rides along with each prompt (added context, so the
  // system prompt and its cache are untouched).
  // The owner's word on a waiting console job rides along too (consoleWordNow), asked beside the checklist; a prompt a
  // settings hook blocked never reaches Claude, so it isn't reported.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    const r = await next(e)
    try {
      const prompt = (e as { prompt?: unknown }).prompt
      const word = r.block || r.preventContinuation || typeof prompt !== 'string' ? Promise.resolve('') : consoleWordNow($, prompt)
      const [checklist, said] = await Promise.all([checklistNow($, CONTEXT_MS), word])
      const add = [said, checklistLine(checklist)].filter((x): x is string => !!x)
      return add.length ? { ...r, additionalContext: [...(r.additionalContext ?? []), ...add] } : r
    } catch { return r }
  })

  // Count the main thread's tool calls, done or failed, and whether one changed files: an edit, or a Bash command that
  // doesn't clearly only read (subagents' work is their own).
  const count = (name: string, input: unknown, agentId: string | undefined) => { if (agentId === undefined) { turn.calls++; if (changesFiles(name, input)) turn.changed = true } }
  on('classic.PostToolUseFailure', async ($, e, next) => { count(e.tool_name, e.tool_input, e.agent_id); return next(e) })

  // Mid-turn (so a checklist doesn't go stale while a long turn works): after a main-thread tool call in a working turn
  // at least 10 minutes old, CodeWorks is asked (at most once a minute) whether the checklist is unwritten, hasn't moved
  // for 10 minutes, or has a step well past its estimate; if so, the reminder rides along with the tool's result (added
  // context), at most once every 10 minutes. Never in plan mode, never for a subagent's call.
  on('classic.PostToolUse', async ($, e, next) => {
    count(e.tool_name, e.tool_input, e.agent_id)
    const r = await next(e)
    if (e.agent_id !== undefined) return r
    try {
      const cur = turn // the turn this call belongs to, even if a new one starts while CodeWorks answers
      const now = await nowMs($)
      const t = { calls: cur.calls, changed: cur.changed, turnStart: cur.start, mode: e.permission_mode, lastCheck: cur.lastCheck, remindedAt: cur.remindedAt }
      if (!mayRemind(t, now)) return r
      cur.lastCheck = now // before asking, so parallel tool calls ask once
      const due = midTurn(await checklistNow($, CONTEXT_MS), t, now)
      if (!due) return r
      cur.remindedAt = now
      await noteReminder($, 'mid-turn', due.reasons)
      return { ...r, additionalContext: [...(r.additionalContext ?? []), due.text] }
    } catch { return r }
  })

  // A turn that changed files but left the checklist untouched is sent back once to write or tick it. Never in plan mode
  // (Claude can't write it there), and CodeWorks is only asked when the turn's own counts allow a nudge. A turn that
  // really ends starts the count afresh, so a prompt queued during it that runs as the next turn doesn't inherit it.
  on('classic.Stop', async ($, e, next) => {
    const r = await next(e)
    if (r.block || r.preventContinuation) return r // another hook sends Claude on (or the fuel stop ends the turn for good): the same turn carries on, or stays ended
    const ended = async () => { turn = freshTurn(await nowMs($)); return r }
    if (e.stop_hook_active || turn.nudged) return ended()
    const t = { calls: turn.calls, changed: turn.changed, turnStart: turn.start, mode: e.permission_mode }
    if (!mayNudge(t)) return ended()
    try {
      const c = await checklistNow($, STOP_MS)
      if (!c?.file || !needsNudge(t, c)) return ended()
      turn.nudged = true
      await noteReminder($, 'end-of-turn', nudgeReasons(c))
      return { ...r, block: nudgeText(c.file) }
    } catch { return ended() }
  })

  // The project's style guide (docs/STYLE.md, made in CodeWorks) rides in every conversation's first-message context.
  on('prompt.context', async ($, e, next) => {
    const r = await next(e)
    try {
      const now = await styleGuideNow($)
      if (now === undefined) return r
      styleSeen = now
      if (now === null) return r
      return { ...r, blocks: [...r.blocks.filter(b => b.name !== 'projectStyleGuide'), { name: 'projectStyleGuide', text: now }] }
    } catch { return r }
  })

  on('command.run', { command: 'cw-note' }, async ($, e) => {
    const text = e.args.trim()
    if (!text) return { text: 'Usage: /cw-note <text>  pins a note to the CodeWorks timeline.' }
    const r = (await withTimeout($, call($, '/api/mod/note', { text, sessionId: await $.session.id() }), RECORD_MS)) ?? NO_REPLY
    return { text: r.ok ? `Pinned to the CodeWorks timeline: "${text.slice(0, 80)}"` : `CodeWorks note failed: ${String(r.json.error ?? 'unknown error')}` }
  })

  on('command.run', { command: 'cw-board' }, async ($, e) => {
    const parsed = parseBoardName(e.args)
    if ('error' in parsed) return { text: parsed.error }
    const r = (await withTimeout($, call($, '/api/mod/board', { name: parsed.name, cwd: await $.session.cwd(), sessionId: await $.session.id() }), RECORD_MS)) ?? NO_REPLY
    if (!r.ok) return { text: `CodeWorks board failed: ${String(r.json.error ?? 'unknown error')}` }
    const file = String(r.json.file)
    return {
      text: `${r.json.created ? 'Created' : 'Opened'} ${file}; it is open in the CodeWorks Design Board.`,
      context: [`The design board for this request is ${file} (Excalidraw JSON). ${owner()} edits it in CodeWorks; read it to see the design.`],
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s: BridgeStatus | null = await read($, status)
    if (e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Text color={s?.connected ? 'green' : s ? 'yellow' : undefined} dimColor={!s?.connected}>
          {s?.connected ? '● ' : '○ '}{bandText(s)}
        </Text>
      </Box>
    )
  })
}
