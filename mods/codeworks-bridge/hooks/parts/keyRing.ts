import type { On, ToolSpec } from 'claude-code'

import { RECORD_MS } from '../askClaude.ts'
import { call, isOn, withTimeout, type BridgePart } from './kit.ts'

/**
 * Key ring (server: server/src/features/key-ring/): the console_key tool. During an approved console job, each key
 * the helper makes is recorded as a card: what it is, where it was put, what it can do, and a rotate-by day only when the
 * helper can justify one. Never the value: CodeWorks refuses a call any of whose fields reads like a key or a password,
 * and saves nothing from it (the tool's wording asks the same, but the server's check is the guard). The card also adds
 * one line to the job's History, so the History reads as before.
 *
 * The tool is registered at session start only when the feature is on then (a feature turned on reaches sessions started
 * after that). Its matcher on session.start is a pattern on `cwd` that matches every folder: `{}` (the core) and `{ isInteractive: [true, false] }` (Ask
 * Claude) are taken, and the engine refuses two hooks of one mod with the same matcher; this one still matches every start.
 * Turned off later: the call says so (the loader's marked 404 from /api/mod/key-ring/record, or isOn) and records nothing.
 */
export const part: BridgePart = { id: 'key-ring', feature: 'key-ring', order: 400 }

export const KEY_TOOL = 'mcp__codeworks-bridge__console_key'
export const KEY_FIELDS = ['name', 'kind', 'site', 'console_project', 'where', 'can', 'rotate_by', 'rotate_why'] as const

export const keyTool = (): ToolSpec => ({
  name: 'console_key',
  description: "Record a key you made during an approved console job, for the project's Key ring (the Dev Console's Keys tab): what the key is, where you put it, what it can do. Call it once per key, right after you have put the key where the project needs it and before console_finish; it also adds a line to the job's history. NEVER give the key's value, or any part of it: CodeWorks refuses a call any of whose fields looks like a key or a password, and records nothing from it. Give rotate_by only when you can justify the day (the provider's own rotation advice, or what the owner asked for) and say why in rotate_why; otherwise leave both out and the card says \"not set\".",
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The console job id CodeWorks gave, like "k3".' },
      name: { type: 'string', description: 'A short name for the key, like "Maps API key" (up to 80 characters).' },
      kind: { type: 'string', enum: ['api-key', 'service-account', 'oauth-client', 'signing-key', 'other'], description: 'What kind of key it is.' },
      site: { type: 'string', description: 'The console site that made it (left out: the job\'s site).' },
      console_project: { type: 'string', description: 'The project or account on that console it belongs to, like "my-app-prod".' },
      where: { type: 'string', description: 'Where you put it: a file path, or a named store (like "the project\'s .env, MAPS_KEY"). Never the value.' },
      can: { type: 'string', description: 'What it can do, in one plain line, like "Calls the Maps JavaScript API, from the site\'s address only".' },
      rotate_by: { type: 'string', description: 'The day it should be rotated by, YYYY-MM-DD; only when you can justify it.' },
      rotate_why: { type: 'string', description: 'One line on why that day (goes with rotate_by).' },
      step: { type: 'integer', minimum: 1, description: 'The number of the step under way.' },
    },
    required: ['id', 'name', 'kind', 'where', 'can'],
    additionalProperties: false,
  },
  isDeferred: false,
})

const FAIL = "CodeWorks couldn't record the key in the Key ring. Carry on, and say in your console_finish summary and your reply where the key is kept (never its value)."
const OFF = "The Key ring is turned off in CodeWorks, so nothing was recorded. Record where the key went with console_change as before (never its value)."

export function register(on: On): void {
  on('session.start', { cwd: /.*/ }, async ($, e, next) => {
    try { if (await isOn($, part.feature)) await $.tool.register(keyTool()) } catch { /* no tool: console_change still records where a key went */ }
    return next(e)
  })

  on('tool.call', { tool: KEY_TOOL }, async ($, e) => {
    if (!(await isOn($, part.feature))) return { deny: OFF }
    const id = typeof e.id === 'string' ? e.id.trim() : ''
    if (!id) return { deny: 'Give the console job id (like "k3"); nothing was recorded.' }
    // Only the card's fields go in `key`, as they were given: CodeWorks checks and cleans each one (and refuses any other).
    const key = Object.fromEntries(KEY_FIELDS.filter(k => e[k] !== undefined).map(k => [k, e[k]]))
    try {
      const sessionId = await $.session.id()
      const r = await withTimeout($, call($, '/api/mod/key-ring/record', { sessionId, id, key, ...(e.step !== undefined ? { step: e.step } : {}) }), RECORD_MS)
      if (!r) return { deny: `CodeWorks didn't reply in time, so the key may not have been recorded. ${FAIL}` }
      if (r.ok) return { result: typeof r.json.text === 'string' && r.json.text ? r.json.text : 'Recorded in the Key ring.' }
      if (r.json.featureOff === part.feature) return { deny: OFF }
      // CodeWorks' own refusals (written for Claude) pass on as they are; a bad key, a CodeWorks that isn't there (the kit's
      // own words) or a fault says what to do instead.
      const error = typeof r.json.error === 'string' ? r.json.error : ''
      if (!error || error === 'unauthorized' || error === 'CodeWorks is not running' || error.startsWith('This session has no CodeWorks key')) return { deny: FAIL }
      return { deny: error }
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))
}
