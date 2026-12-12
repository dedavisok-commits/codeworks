import type { On, ToolSpec } from 'claude-code'

import { RECORD_MS } from '../askClaude.ts'
import { call, isOn, withTimeout, type BridgePart } from './kit.ts'

/**
 * Handoff Desk (server: server/src/features/handoff-desk/): the handoff_request tool. A session that finds work
 * belonging to another project also drops a request (the target project, a short title, the full prompt) on the owner's
 * Handoff Desk, beside whatever it tells him in its reply; the owner reads it in the Handoff Desk window and presses Send to put it in that project's Up next.
 * Nothing here sends anything to another session: CodeWorks only keeps the request until the owner acts on it.
 *
 * The tool is registered at session start only when the feature is on then (a feature turned on reaches sessions started
 * after that). Its session.start matcher combines two fields every start has (`isInteractive` with both values and `cwd`
 * with a pattern matching every folder): `{}` (the core), `{ isInteractive: [true, false] }` (Ask AI) and
 * a `cwd` pattern alone (Key ring) are taken, and the engine refuses two hooks of one mod with the same matcher; this one still
 * matches every start. Turned off later: the call says so (the loader's marked 404, or isOn) and adds nothing.
 */
export const part: BridgePart = { id: 'handoff-desk', feature: 'handoff-desk', order: 400 }

export const HANDOFF_TOOL = 'mcp__codeworks-bridge__handoff_request'

export const handoffTool = (): ToolSpec => ({
  name: 'handoff_request',
  description: "Hand work that belongs to ANOTHER CodeWorks project to the owner's Handoff Desk, where they can read it and send it to that project's session with one press. It doesn't replace what your rules say to tell them in your reply; the request also waits on the Desk. Give the target project (its folder, an absolute path, or its name as CodeWorks shows it), a short title, and the full prompt that project's session should get, written so it stands on its own (what is wrong, where, what to do, how to check it). The owner reads the whole prompt, may edit it, and decides whether to send it into a session of that project; nothing is sent without their press, so never word it as already approved. Not for work in your own project. Never put keys or passwords in it.",
  inputSchema: {
    type: 'object',
    properties: {
      project: { type: 'string', description: 'The project the work belongs to: its folder (absolute path) or its name as CodeWorks shows it.' },
      title: { type: 'string', description: 'A short title, one line (up to 200 characters).' },
      prompt: { type: 'string', description: "The full prompt for that project's session (up to 19,500 characters)." },
    },
    required: ['project', 'title', 'prompt'],
    additionalProperties: false,
  },
  isDeferred: false,
})

const FAIL = "CodeWorks couldn't put the request on the Handoff Desk. Give the owner the prompt for that project's session in your reply instead, in a code block."
const OFF = "The Handoff Desk is turned off in CodeWorks, so nothing was added. Give the owner the prompt for that project's session in your reply instead, in a code block."

export function register(on: On): void {
  on('session.start', { isInteractive: [true, false], cwd: /.*/ }, async ($, e, next) => {
    try { if (await isOn($, part.feature)) await $.tool.register(handoffTool()) } catch { /* no tool: the session gives the prompt in its reply, as before */ }
    return next(e)
  })

  on('tool.call', { tool: HANDOFF_TOOL }, async ($, e) => {
    if (!(await isOn($, part.feature))) return { deny: OFF }
    const str = (x: unknown) => (typeof x === 'string' ? x : '')
    const project = str(e.project).trim()
    const title = str(e.title).trim()
    const prompt = str(e.prompt)
    if (!project || !title || !prompt.trim()) return { deny: 'Give the target project, a short title and the full prompt; nothing was added.' }
    try {
      const sessionId = await $.session.id()
      const r = await withTimeout($, call($, '/api/mod/handoff-desk/add', { sessionId, project, title, prompt }), RECORD_MS)
      if (!r) return { deny: `CodeWorks didn't reply in time, so the request may not be on the Desk. ${FAIL}` }
      if (r.ok) return { result: typeof r.json.text === 'string' && r.json.text ? r.json.text : 'Put on the Handoff Desk.' }
      if (r.json.featureOff === part.feature) return { deny: OFF }
      // CodeWorks' own refusals (written for Claude) pass on as they are; a bad key, a CodeWorks that isn't there or a
      // fault says what to do instead.
      const error = typeof r.json.error === 'string' ? r.json.error : ''
      if (!error || error === 'unauthorized' || error === 'CodeWorks is not running' || error.startsWith('This session has no CodeWorks key')) return { deny: FAIL }
      return { deny: error }
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))
}
