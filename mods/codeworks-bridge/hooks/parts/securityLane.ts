import type { On, ToolSpec } from 'claude-code'

import { RECORD_MS } from '../askClaude.ts'
import { call, isOn, isOnNow, withTimeout, type BridgePart } from './kit.ts'

/**
 * Security lane (server: server/src/features/security-lane/). Two things for a session:
 *
 * 1. The pattern check. After an edit (Edit, Write or MultiEdit) of a code file, only its path goes to CodeWorks
 *    (/api/mod/security-lane/edit), which reads the whole file from disk (so a row's line is the file's line) and matches a short list of risky shapes (SQL joined from request input, innerHTML
 *    assigned, eval, ...) and files what it finds in the Error inbox under Security. No model, no download, no tokens; it
 *    changes nothing for the session (the hook returns what it was given). The list lives on the server only, so there is
 *    one copy. Its PostToolUse matcher is a pattern on tool_name that matches only the edit tools: the Done gate has one that
 *    matches every name, and the engine refuses two hooks of one mod with the same matcher. It asks isOnNow, which never
 *    waits (this runs after tool calls); before CodeWorks has answered the feature list it does nothing.
 * 2. The security_finding_add tool. The Error inbox's Security check button lines /security-review up in Up next; Claude
 *    records each finding it gives with this tool (title, a sentence on why, file and line; never code or values: the server
 *    refuses text that reads like a key), and calls it once more with reviewed true when the review is done. The tool is
 *    registered at session start only when the feature is on then; its matcher on session.start is a pattern on `surface`
 *    that matches every start (`{}`, `{ isInteractive: ... }` and `{ cwd: ... }` are taken).
 */
export const part: BridgePart = { id: 'security-lane', feature: 'security-lane', order: 410 }

export const FINDING_TOOL = 'mcp__codeworks-bridge__security_finding_add'
/** The code files the server's list covers; anything else is not sent. */
export const CODE_FILE = /\.(?:php|phtml|inc|js|jsx|ts|tsx|mjs|cjs|vue|svelte|html?|py)$/i
/** How long the pattern check may hold a tool call. */
export const EDIT_MS = 1_000

export const findingTool = (): ToolSpec => ({
  name: 'security_finding_add',
  description: "Record security findings in CodeWorks' Error inbox (Security filter), after running /security-review because the Security check button asked for it. One entry per finding: a short title, one plain sentence on why it matters, and the file (inside this project) and line when there are some. NEVER put code, passwords or keys in an entry; describe the problem in words (CodeWorks refuses an entry that reads like a key). When the review is finished call it once more with reviewed true, and an empty findings list if there was nothing to report, so CodeWorks can show when the last check ran.",
  inputSchema: {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        maxItems: 20,
        description: 'The findings of this call (at most 20; send more in another call).',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'A few words on what the problem is, like "User input printed without escaping".' },
            why: { type: 'string', description: 'One plain sentence on why it matters and what to do.' },
            file: { type: 'string', description: 'The file, inside this project (absolute, or from the project folder).' },
            line: { type: 'integer', minimum: 1, description: 'The line in that file.' },
            severity: { type: 'string', enum: ['low', 'medium', 'high'], description: 'How serious it is (medium when you are unsure).' },
          },
          required: ['title', 'why'],
          additionalProperties: false,
        },
      },
      reviewed: { type: 'boolean', description: 'True on the last call, when the review is finished.' },
    },
    additionalProperties: false,
  },
  isDeferred: false,
})

const FAIL = "CodeWorks couldn't record the findings in the Error inbox. Say them in your reply instead, in words and without code or values."
const OFF = "The Security lane is turned off in CodeWorks, so nothing was recorded. Say the findings in your reply instead."

export function register(on: On): void {
  on('session.start', { surface: /.*/ }, async ($, e, next) => {
    try { if (await isOn($, part.feature)) await $.tool.register(findingTool()) } catch { /* no tool: Claude says the findings in its reply */ }
    return next(e)
  })

  on('tool.call', { tool: FINDING_TOOL }, async ($, e) => {
    if (!(await isOn($, part.feature))) return { deny: OFF }
    try {
      const sessionId = await $.session.id()
      const r = await withTimeout($, call($, '/api/mod/security-lane/finding', { sessionId, findings: e.findings, reviewed: e.reviewed }), RECORD_MS)
      if (!r) return { deny: `CodeWorks didn't reply in time, so the findings may not have been recorded. ${FAIL}` }
      if (r.ok) return { result: typeof r.json.text === 'string' && r.json.text ? r.json.text : 'Recorded in the Error inbox.' }
      if (r.json.featureOff === part.feature) return { deny: OFF }
      // CodeWorks' own refusals are written for Claude and pass on as they are; a bad key or a CodeWorks that isn't there says what to do instead.
      const error = typeof r.json.error === 'string' ? r.json.error : ''
      if (!error || error === 'unauthorized' || error === 'CodeWorks is not running' || error.startsWith('This session has no CodeWorks key')) return { deny: FAIL }
      return { deny: error }
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))

  on('classic.PostToolUse', { tool_name: /^(?:Edit|Write|MultiEdit)$/ }, async ($, e, next) => {
    const r = await next(e)
    if (!(await isOnNow($, part.feature))) return r // no waiting here: this runs after every edit
    try {
      const file = typeof e.tool_input?.file_path === 'string' ? e.tool_input.file_path : ''
      if (!file || !CODE_FILE.test(file)) return r
      const sessionId = await $.session.id()
      await withTimeout($, call($, '/api/mod/security-lane/edit', { sessionId, path: file }), EDIT_MS)
    } catch { /* never let the check disturb the session */ }
    return r
  })
}
