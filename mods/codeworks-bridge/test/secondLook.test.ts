import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

/**
 * Second look's report_findings tool (hooks/parts/secondLook.ts) as a session runs it, with the whole mod loaded (so its
 * session.start matcher must not clash with Ask Claude's or the core's). Server side: server/test/features/second-look.test.ts.
 */

const TOOL = 'mcp__codeworks-bridge__report_findings'
type Req = { path: string; body: Record<string, unknown> }
type Answer = { status?: number; json?: Record<string, unknown>; headers?: Record<string, string> }

function world(on: unknown, o: { features?: string[]; answer?: (path: string, body: Record<string, unknown>) => Answer | 'down' | undefined } = {}) {
  const w = { reqs: [] as Req[], tools: [] as Array<Record<string, unknown>> }
  const h = on as (e: string, f: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  h('fs.read', async (_$: unknown, e: { path: string }) => {
    if (e.path === '/.codeworks/owner.json') return { value: '{"name":"Sam"}' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  h('session.id', async () => ({ value: 'sess1234-aaaa' }))
  h('session.cwd', async () => ({ value: '/srv/projects/demo' }))
  h('session.start', async (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  h('command.register', async (_$: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  h('tool.register', async (_$: unknown, e: Record<string, unknown>) => { w.tools.push(e); return { value: { tool: `mcp__codeworks-bridge__${String(e.name)}` } } })
  h('classic.PreToolUse', async () => ({}))
  h('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    w.reqs.push({ path, body })
    if (path === '/api/mod/features') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ on: o.features ?? ['second-look'] }) } }
    const a = o.answer?.(path, body) ?? { json: { ok: true, events: 1 } }
    if (a === 'down') throw new Error('ECONNREFUSED')
    const status = a.status ?? 200
    return { value: { status, ok: status < 300, headers: a.headers ?? {}, text: JSON.stringify(a.json ?? {}) } }
  })
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) h(`classic.${ev}`, async () => ({}))
  return w
}

const start = ($: Engine) => $.session.start({ cwd: '/srv/projects/demo', surface: 'terminal', isInteractive: true })
const FINDINGS = [{ file: 'src/a.ts', line: 3, severity: 'high', summary: 'Off by one', scenario: 'The last item is skipped.' }]

test('in a reviewer session with the feature on, report_findings is listed up front and the other parts\' tools are still there (the matchers do not clash)', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok', SECOND_LOOK_REVIEW: 'ab12cd34' })
  const w = world(on)
  await start($)
  const tool = w.tools.find(t => t.name === 'report_findings')!
  expect(tool.isDeferred).toBe(false)
  const schema = tool.inputSchema as { required: string[]; additionalProperties: boolean }
  expect(schema.required).toEqual(['review', 'findings'])
  expect(schema.additionalProperties).toBe(false)
  expect(w.tools.some(t => t.name === 'console_change')).toBe(true)
})

test('an ordinary session (no reviewer mark in its environment) has no report_findings tool', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  expect(w.tools.some(t => t.name === 'report_findings')).toBe(false)
  expect(w.tools.some(t => t.name === 'console_change')).toBe(true)
})

test('with the feature off at session start there is no tool, and a call records nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok', SECOND_LOOK_REVIEW: 'ab12cd34' })
  const w = world(on, { features: [] })
  await start($)
  expect(w.tools.some(t => t.name === 'report_findings')).toBe(false)
  const r = await $.tool.call({ tool: TOOL, review: 'ab12cd34', findings: FINDINGS })
  expect(r.deny).toMatch(/^Second look is turned off/)
  expect(w.reqs.some(q => q.path === '/api/mod/second-look/report')).toBe(false)
})

test('sends the review id and the findings as given, and passes CodeWorks\' answer on', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok', SECOND_LOOK_REVIEW: 'ab12cd34' })
  const w = world(on, { answer: p => (p === '/api/mod/second-look/report' ? { json: { ok: true, text: 'Recorded 1 finding.' } } : undefined) })
  await start($)
  const r = await $.tool.call({ tool: TOOL, review: 'ab12cd34', summary: 'One.', findings: FINDINGS })
  expect(r.result).toBe('Recorded 1 finding.')
  expect(w.reqs.filter(q => q.path === '/api/mod/second-look/report').map(q => q.body)).toEqual([{ sessionId: 'sess1234-aaaa', review: 'ab12cd34', summary: 'One.', findings: FINDINGS }])
  expect((await $.tool.call({ tool: TOOL, review: ' ', findings: [] })).deny).toMatch(/^Give the review id/)
})

test("CodeWorks' refusal is passed on as written; a fault, a dead CodeWorks and the off marker say what to do", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok', SECOND_LOOK_REVIEW: 'ab12cd34' })
  let mode: 'refuse' | 'off' | 'down' | 'bad' = 'refuse'
  world(on, {
    answer: p => {
      if (p !== '/api/mod/second-look/report') return undefined
      if (mode === 'refuse') return { status: 403, json: { error: 'Only the session that Second look started for this review can report it.' } }
      if (mode === 'off') return { status: 404, json: { error: 'Not found', featureOff: 'second-look' }, headers: { 'x-codeworks-feature-off': 'second-look' } }
      if (mode === 'bad') return { status: 401, json: { error: 'unauthorized' } }
      return 'down'
    },
  })
  await start($)
  const call = () => $.tool.call({ tool: TOOL, review: 'ab12cd34', findings: FINDINGS })
  expect((await call()).deny).toBe('Only the session that Second look started for this review can report it.')
  mode = 'bad'
  expect((await call()).deny).toMatch(/^CodeWorks couldn't record the findings/)
  mode = 'down'
  expect((await call()).deny).toMatch(/^CodeWorks couldn't record the findings/)
  mode = 'off'
  expect((await call()).deny).toMatch(/^Second look is turned off/)
})
