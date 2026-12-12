import type { On, ToolSpec } from 'claude-code'

import { RECORD_MS } from '../askClaude.ts'
import { call, isOn, withTimeout, type BridgePart } from './kit.ts'

/**
 * Second look (server: server/src/features/second-look/): the report_findings tool. A reviewer session that Second
 * look started reports its ranked findings once; CodeWorks checks that this session is that review's reviewer, masks every
 * value and writes the review in CodeWorks' private reviews folder (a plan-mode session cannot write files itself).
 *
 * Registered at session start only in a reviewer session (its launch part sets the environment name SECOND_LOOK_REVIEW) and only while the feature is on then. The session.start matcher combines two fields
 * (`{}`, `{ isInteractive }` and `{ cwd }` are taken by the core, Ask Claude and the Key ring); it still matches every start.
 * Turned off later: the call says so and records nothing.
 */
export const part: BridgePart = { id: 'second-look', feature: 'second-look', order: 410 }

export const FINDINGS_TOOL = 'mcp__codeworks-bridge__report_findings'

export const findingsTool = (): ToolSpec => ({
  name: 'report_findings',
  description: 'Report the findings of a Second look review, once, when you have finished reading. Rank nothing yourself: give each finding its severity. Give at most 32; prefer a few sure findings to many doubtful ones. An empty list means you found nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      review: { type: 'string', description: 'The review id from your instructions (8 characters).' },
      summary: { type: 'string', maxLength: 600, description: 'One sentence on what you looked at and your overall view.' },
      findings: {
        type: 'array',
        maxItems: 32,
        items: {
          type: 'object',
          properties: {
            file: { type: 'string', description: "The file, as a path from the project's top." },
            line: { type: 'integer', minimum: 0, description: 'The line (0 when it is about the whole file).' },
            severity: { type: 'string', enum: ['high', 'medium', 'low'] },
            category: { type: 'string', enum: ['bug', 'security', 'test', 'design', 'style', 'other'] },
            summary: { type: 'string', maxLength: 300, description: 'One line: what is wrong.' },
            scenario: { type: 'string', maxLength: 800, description: 'What goes wrong, for whom, and when.' },
          },
          required: ['file', 'severity', 'summary'],
          additionalProperties: false,
        },
      },
    },
    required: ['review', 'findings'],
    additionalProperties: false,
  },
  isDeferred: false,
})

const FAIL = "CodeWorks couldn't record the findings. Write them in your reply instead, briefly, and stop."
const OFF = 'Second look is turned off in CodeWorks, so nothing was recorded. Write your findings in your reply instead, briefly, and stop.'

export function register(on: On): void {
  on('session.start', { cwd: /.*/, isInteractive: [true, false] }, async ($, e, next) => {
    // Only a reviewer session has the tool: Second look's launch part sets SECOND_LOOK_REVIEW for it, and for no other session.
    try { if ((await $.env.get('SECOND_LOOK_REVIEW')) && (await isOn($, part.feature))) await $.tool.register(findingsTool()) } catch { /* no tool: the findings stay in the reply */ }
    return next(e)
  })

  on('tool.call', { tool: FINDINGS_TOOL }, async ($, e) => {
    if (!(await isOn($, part.feature))) return { deny: OFF }
    const review = typeof e.review === 'string' ? e.review.trim() : ''
    if (!review) return { deny: 'Give the review id from your instructions; nothing was recorded.' }
    try {
      const sessionId = await $.session.id()
      const r = await withTimeout($, call($, '/api/mod/second-look/report', { sessionId, review, summary: e.summary, findings: e.findings }), RECORD_MS)
      if (!r) return { deny: `CodeWorks didn't reply in time, so the findings may not have been recorded. ${FAIL}` }
      if (r.ok) return { result: typeof r.json.text === 'string' && r.json.text ? r.json.text : 'Recorded.' }
      if (r.json.featureOff === part.feature) return { deny: OFF }
      const error = typeof r.json.error === 'string' ? r.json.error : ''
      if (!error || error === 'unauthorized' || error === 'CodeWorks is not running' || error.startsWith('This session has no CodeWorks key')) return { deny: FAIL }
      return { deny: error }
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))
}
