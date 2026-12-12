import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { KEY_FIELDS } from '../hooks/parts/keyRing.ts'

/**
 * The Key ring's console_key tool (hooks/parts/keyRing.ts) as a session runs it, with the whole mod loaded (so its
 * session.start matcher must not clash with Ask Claude's or the core's). Server side: server/test/features/key-ring.test.ts.
 */

const TOOL = 'mcp__codeworks-bridge__console_key'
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
    if (path === '/api/mod/features') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ on: o.features ?? ['key-ring'] }) } }
    const a = o.answer?.(path, body) ?? { json: { ok: true, events: 1 } }
    if (a === 'down') throw new Error('ECONNREFUSED')
    const status = a.status ?? 200
    return { value: { status, ok: status < 300, headers: a.headers ?? {}, text: JSON.stringify(a.json ?? {}) } }
  })
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) h(`classic.${ev}`, async () => ({}))
  return w
}

const start = ($: Engine) => $.session.start({ cwd: '/srv/projects/demo', surface: 'terminal', isInteractive: true })
const CARD = { id: 'k3', name: 'Maps API key', kind: 'api-key', where: '/srv/projects/demo/.env (MAPS_KEY)', can: 'Calls the Maps API from the site only' }

test('with the feature on, console_key is listed up front; it never asks for a value', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  const tool = w.tools.find(t => t.name === 'console_key')!
  expect(tool.isDeferred).toBe(false)
  const schema = tool.inputSchema as { required: string[]; additionalProperties: boolean; properties: Record<string, unknown> }
  expect(schema.required).toEqual(['id', 'name', 'kind', 'where', 'can'])
  expect(schema.additionalProperties).toBe(false)
  expect(Object.keys(schema.properties)).toEqual(['id', ...KEY_FIELDS, 'step'])
  expect(String(tool.description)).toContain("NEVER give the key's value")
  expect(String(tool.description)).toContain('"not set"')
  // The other parts' tools are still there: the matchers did not clash.
  expect(w.tools.some(t => t.name === 'console_change')).toBe(true)
})

test('with the feature off at session start, there is no console_key tool, and a call records nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { features: [] })
  await start($)
  expect(w.tools.some(t => t.name === 'console_key')).toBe(false)
  expect(w.tools.some(t => t.name === 'console_change')).toBe(true)
  const r = await $.tool.call({ tool: TOOL, ...CARD })
  expect(r.deny).toMatch(/^The Key ring is turned off in CodeWorks/)
  expect(w.reqs.some(q => q.path === '/api/mod/key-ring/record')).toBe(false)
})

test('sends only the card fields as given, under key, with the job id and step; passes CodeWorks\' answer on', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { answer: p => (p === '/api/mod/key-ring/record' ? { json: { ok: true, events: 2, text: 'Recorded Maps API key in the Key ring (r1).' } } : undefined) })
  await start($)
  const r = await $.tool.call({ tool: TOOL, ...CARD, rotate_by: '2027-05-01', rotate_why: 'Google advises 90 days', step: 3 })
  expect(r.result).toBe('Recorded Maps API key in the Key ring (r1).')
  const sent = w.reqs.filter(q => q.path === '/api/mod/key-ring/record').map(q => q.body)
  expect(sent).toEqual([{
    sessionId: 'sess1234-aaaa', id: 'k3', step: 3,
    key: { name: 'Maps API key', kind: 'api-key', where: CARD.where, can: CARD.can, rotate_by: '2027-05-01', rotate_why: 'Google advises 90 days' },
  }])
})

test("CodeWorks' refusal is passed on as written; a missing job id, a fault, the off marker and a dead CodeWorks say what to do", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let mode: 'refuse' | 'off' | 'down' | 'bad' = 'refuse'
  world(on, {
    answer: p => {
      if (p !== '/api/mod/key-ring/record') return undefined
      if (mode === 'refuse') return { status: 400, json: { error: 'The where looks like it holds a key or a password, so nothing was recorded.' } }
      if (mode === 'off') return { status: 404, json: { error: 'Not found', featureOff: 'key-ring' }, headers: { 'x-codeworks-feature-off': 'key-ring' } }
      if (mode === 'bad') return { status: 401, json: { error: 'unauthorized' } }
      return 'down'
    },
  })
  await start($)
  expect((await $.tool.call({ tool: TOOL, ...CARD, id: ' ' })).deny).toMatch(/^Give the console job id/)
  expect((await $.tool.call({ tool: TOOL, ...CARD })).deny).toBe('The where looks like it holds a key or a password, so nothing was recorded.')
  mode = 'bad'
  expect((await $.tool.call({ tool: TOOL, ...CARD })).deny).toMatch(/^CodeWorks couldn't record the key/)
  mode = 'down'
  expect((await $.tool.call({ tool: TOOL, ...CARD })).deny).toMatch(/^CodeWorks couldn't record the key/)
  mode = 'off'
  expect((await $.tool.call({ tool: TOOL, ...CARD })).deny).toMatch(/^The Key ring is turned off/)
  // From then on the feature is off for this session: nothing more is sent.
  expect((await $.tool.call({ tool: TOOL, ...CARD })).deny).toMatch(/^The Key ring is turned off/)
})
