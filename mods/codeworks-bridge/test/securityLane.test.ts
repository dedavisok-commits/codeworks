import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { CODE_FILE } from '../hooks/parts/securityLane.ts'

/**
 * The Security lane's two bridge pieces (hooks/parts/securityLane.ts) as a session runs them, with the whole mod loaded (so its
 * session.start and PostToolUse matchers must not clash with the other parts'). Server side: server/test/features/security-lane.test.ts.
 */

const TOOL = 'mcp__codeworks-bridge__security_finding_add'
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
    if (path === '/api/mod/features') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ on: o.features ?? ['security-lane'] }) } }
    const a = o.answer?.(path, body) ?? { json: { ok: true, events: 1 } }
    if (a === 'down') throw new Error('ECONNREFUSED')
    const status = a.status ?? 200
    return { value: { status, ok: status < 300, headers: a.headers ?? {}, text: JSON.stringify(a.json ?? {}) } }
  })
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) h(`classic.${ev}`, async () => ({}))
  return w
}

const start = ($: Engine) => $.session.start({ cwd: '/srv/projects/demo', surface: 'terminal', isInteractive: true })
const edits = (w: ReturnType<typeof world>) => w.reqs.filter(q => q.path === '/api/mod/security-lane/edit')
/** The session start asks for the feature list; the edit hook counts nothing until it is answered. */
const warm = async (x: any, w: ReturnType<typeof world>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  await x.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: 'w', prompt_id: 'p1' })
  for (let i = 0; i < 50 && !w.reqs.some(q => q.path === '/api/mod/features'); i++) await new Promise(res => setTimeout(res, 10))
  await new Promise(res => setTimeout(res, 30))
}
const used = (x: any, tool: string, input: Record<string, unknown>) => // eslint-disable-line @typescript-eslint/no-explicit-any
  x.classic.PostToolUse({ tool_name: tool, tool_input: input, tool_response: {}, tool_use_id: `t${Math.random()}`, prompt_id: 'p1' })

test('the pure parts: which files are sent', () => {
  for (const f of ['/p/a.php', '/p/a.TSX', '/p/b.html', '/p/c.py']) expect([f, CODE_FILE.test(f)]).toEqual([f, true])
  for (const f of ['/p/a.md', '/p/a.json', '/p/a.php.bak', '/p/Makefile']) expect([f, CODE_FILE.test(f)]).toEqual([f, false])
})

test('with the feature on, security_finding_add is listed up front and the other parts\' tools are still there', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  const tool = w.tools.find(t => t.name === 'security_finding_add')!
  expect(tool.isDeferred).toBe(false)
  const schema = tool.inputSchema as { properties: Record<string, unknown>; additionalProperties: boolean }
  expect(Object.keys(schema.properties)).toEqual(['findings', 'reviewed'])
  expect(schema.additionalProperties).toBe(false)
  expect(String(tool.description)).toContain('NEVER put code, passwords or keys')
  expect(w.tools.some(t => t.name === 'console_key')).toBe(false) // key-ring is not in this list
  expect(w.tools.some(t => t.name === 'console_change')).toBe(true)
})

test('with the feature off at session start there is no tool, and a call records nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { features: [] })
  await start($)
  expect(w.tools.some(t => t.name === 'security_finding_add')).toBe(false)
  const r = await $.tool.call({ tool: TOOL, findings: [], reviewed: true })
  expect(r.deny).toMatch(/^The Security lane is turned off/)
  expect(w.reqs.some(q => q.path === '/api/mod/security-lane/finding')).toBe(false)
})

test('sends the findings as given with the review flag, and passes CodeWorks\' answer or refusal on', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let mode: 'ok' | 'refuse' | 'down' | 'off' = 'ok'
  const w = world(on, {
    answer: p => {
      if (p !== '/api/mod/security-lane/finding') return undefined
      if (mode === 'ok') return { json: { ok: true, events: 2, text: 'Recorded 1 finding in the Error inbox under Security.' } }
      if (mode === 'refuse') return { status: 400, json: { error: 'Finding 1 looks like it holds a key or a password.' } }
      if (mode === 'off') return { status: 404, json: { error: 'Not found', featureOff: 'security-lane' }, headers: { 'x-codeworks-feature-off': 'security-lane' } }
      return 'down'
    },
  })
  await start($)
  const findings = [{ title: 'Input printed raw', why: 'A visitor can add script.', file: 'a.php', line: 2 }]
  expect((await $.tool.call({ tool: TOOL, findings, reviewed: true })).result).toBe('Recorded 1 finding in the Error inbox under Security.')
  expect(w.reqs.filter(q => q.path === '/api/mod/security-lane/finding').map(q => q.body)).toEqual([{ sessionId: 'sess1234-aaaa', findings, reviewed: true }])
  mode = 'refuse'
  expect((await $.tool.call({ tool: TOOL, findings })).deny).toBe('Finding 1 looks like it holds a key or a password.')
  mode = 'down'
  expect((await $.tool.call({ tool: TOOL, findings })).deny).toMatch(/^CodeWorks couldn't record the findings/)
  mode = 'off'
  expect((await $.tool.call({ tool: TOOL, findings })).deny).toMatch(/^The Security lane is turned off/)
})

test('after an edit of a code file only its path goes to CodeWorks, and the session\'s tool result is left as it was', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, w)
  const r = await used(x, 'Write', { file_path: '/srv/projects/demo/a.php', content: '<?php eval($x);' })
  expect(r.additionalContext).toBeUndefined()
  await used(x, 'Edit', { file_path: '/srv/projects/demo/b.js', old_string: 'a', new_string: 'el.innerHTML = t' })
  await used(x, 'MultiEdit', { file_path: '/srv/projects/demo/c.py', edits: [{ old_string: 'a', new_string: 'os.system(c)' }] })
  expect(edits(w).map(q => q.body)).toEqual([
    { sessionId: 'sess1234-aaaa', path: '/srv/projects/demo/a.php' },
    { sessionId: 'sess1234-aaaa', path: '/srv/projects/demo/b.js' },
    { sessionId: 'sess1234-aaaa', path: '/srv/projects/demo/c.py' },
  ])
})

test('files it does not cover and other tools send nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, w)
  await used(x, 'Write', { file_path: '/srv/projects/demo/notes.md', content: 'eval(x)' })
  await used(x, 'Bash', { command: 'echo hi' })
  expect(edits(w)).toEqual([])
})

test('a CodeWorks that is down or says the feature is off never disturbs an edit, and an off feature sends nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { answer: p => (p === '/api/mod/security-lane/edit' ? 'down' : undefined) })
  await start($)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, w)
  const r = await used(x, 'Write', { file_path: '/srv/projects/demo/a.php', content: 'eval(1);' })
  expect(r.block).toBeUndefined()
  expect(r.preventContinuation).toBeUndefined()
})

test('with the feature off, an edit sends nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { features: [] })
  await start($)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, w)
  await used(x, 'Write', { file_path: '/srv/projects/demo/a.php', content: 'eval(1);' })
  expect(edits(w)).toEqual([])
})
