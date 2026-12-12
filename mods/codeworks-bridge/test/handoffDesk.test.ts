import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

/**
 * The Handoff Desk's handoff_request tool (hooks/parts/handoffDesk.ts) as a session runs it, with the whole mod loaded (so
 * its session.start matcher must not clash with the core's, Ask Claude's or the Key ring's). Server side:
 * server/test/features/handoff-desk.test.ts.
 */

const TOOL = 'mcp__codeworks-bridge__handoff_request'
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
    if (path === '/api/mod/features') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ on: o.features ?? ['handoff-desk', 'key-ring'] }) } }
    const a = o.answer?.(path, body) ?? { json: { ok: true, events: 1 } }
    if (a === 'down') throw new Error('ECONNREFUSED')
    const status = a.status ?? 200
    return { value: { status, ok: status < 300, headers: a.headers ?? {}, text: JSON.stringify(a.json ?? {}) } }
  })
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) h(`classic.${ev}`, async () => ({}))
  return w
}


const start = ($: Engine) => $.session.start({ cwd: '/srv/projects/demo', surface: 'terminal', isInteractive: true })
const REQ = { project: 'shared-theme', title: 'Fix the header colour', prompt: 'The header is unreadable in dark mode; fix it in theme.css and check both themes.' }

test('with the feature on, handoff_request is listed up front; the other parts\' tools are still there', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  const tool = w.tools.find(t => t.name === 'handoff_request')!
  expect(tool.isDeferred).toBe(false)
  const schema = tool.inputSchema as { required: string[]; additionalProperties: boolean }
  expect(schema.required).toEqual(['project', 'title', 'prompt'])
  expect(schema.additionalProperties).toBe(false)
  expect(String(tool.description)).toContain('nothing is sent without their press')
  expect(w.tools.some(t => t.name === 'console_key')).toBe(true)
  expect(w.tools.some(t => t.name === 'waiting_on_you_add')).toBe(true)
})

test('with the feature off at session start, there is no tool, and a call adds nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { features: [] })
  await start($)
  expect(w.tools.some(t => t.name === 'handoff_request')).toBe(false)
  const r = await $.tool.call({ tool: TOOL, ...REQ })
  expect(r.deny).toMatch(/^The Handoff Desk is turned off/)
  expect(w.reqs.some(q => q.path === '/api/mod/handoff-desk/add')).toBe(false)
})

test('sends the three fields with the session id; passes CodeWorks\' answer on', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { answer: p => (p === '/api/mod/handoff-desk/add' ? { json: { ok: true, events: 2, text: 'Put on the Handoff Desk as h1, for shared-theme.' } } : undefined) })
  await start($)
  const r = await $.tool.call({ tool: TOOL, ...REQ })
  expect(r.result).toBe('Put on the Handoff Desk as h1, for shared-theme.')
  expect(w.reqs.filter(q => q.path === '/api/mod/handoff-desk/add').map(q => q.body)).toEqual([{ sessionId: 'sess1234-aaaa', ...REQ }])
})

test("CodeWorks' refusal is passed on as written; empty fields, a fault, the off marker and a dead CodeWorks say what to do", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let mode: 'refuse' | 'off' | 'down' | 'bad' = 'refuse'
  world(on, {
    answer: p => {
      if (p !== '/api/mod/handoff-desk/add') return undefined
      if (mode === 'refuse') return { status: 400, json: { error: "That is this session's own project (demo)." } }
      if (mode === 'off') return { status: 404, json: { error: 'Not found', featureOff: 'handoff-desk' }, headers: { 'x-codeworks-feature-off': 'handoff-desk' } }
      if (mode === 'bad') return { status: 401, json: { error: 'unauthorized' } }
      return 'down'
    },
  })
  await start($)
  expect((await $.tool.call({ tool: TOOL, ...REQ, prompt: '  ' })).deny).toMatch(/^Give the target project/)
  expect((await $.tool.call({ tool: TOOL, ...REQ })).deny).toBe("That is this session's own project (demo).")
  mode = 'bad'
  expect((await $.tool.call({ tool: TOOL, ...REQ })).deny).toMatch(/^CodeWorks couldn't put the request/)
  mode = 'down'
  expect((await $.tool.call({ tool: TOOL, ...REQ })).deny).toMatch(/^CodeWorks couldn't put the request/)
  mode = 'off'
  expect((await $.tool.call({ tool: TOOL, ...REQ })).deny).toMatch(/^The Handoff Desk is turned off/)
  expect((await $.tool.call({ tool: TOOL, ...REQ })).deny).toMatch(/^The Handoff Desk is turned off/)
})
