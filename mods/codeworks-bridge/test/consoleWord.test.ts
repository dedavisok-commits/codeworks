import { expect, mock, test } from 'claude-code/testing'
import { owner, ownerPossessive } from '../hooks/lib.ts'

// The owner's word on a waiting console job: the mod reports
// each prompt to CodeWorks' /api/mod/console/word and hands Claude what it says. CodeWorks decides everything (whether
// the words are his, sent from CodeWorks, and what they say); these tests stand in for it.

type Req = { path: string; body: Record<string, unknown> }
type Answer = { status?: number; json?: Record<string, unknown>; hang?: boolean }

/** CodeWorks beneath the plugin: `answer` says how each path replies (default: ok with nothing to say). */
function world(on: unknown, answer: (path: string, body: Record<string, unknown>) => Answer | undefined = () => undefined, beneath: Record<string, unknown> = {}, tools: Array<{ name: string }> = []) {
  const reqs: Req[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = on as any
  o('fs.read', async (_$: unknown, e: { path: string }) => {
    if (e.path.endsWith('/owner.json')) return { value: '{"name":"the owner"}' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  o('session.id', async () => ({ value: 'sess-w' }))
  o('session.cwd', async () => ({ value: '/srv/www/test' }))
  o('session.start', async (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  o('command.register', async (_$: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  o('tool.register', async (_$: unknown, e: { name: string }) => { tools.push(e); return { value: { tool: `mcp__codeworks-bridge__${e.name}` } } })
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    reqs.push({ path, body })
    const a = answer(path, body) ?? {}
    if (a.hang) return new Promise(() => undefined)
    const status = a.status ?? 200
    return { value: { status, ok: status < 400, headers: {}, text: JSON.stringify(a.json ?? (path === '/api/mod/checklist' ? { file: null } : { ok: true, events: 3 })) } }
  })
  o('prompt.submit', async (_$: unknown, e: { text: string }) => ({ text: e.text }))
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) o(`classic.${ev}`, async () => (ev === 'UserPromptSubmit' ? beneath : {}))
  return reqs
}

const WORD = '/api/mod/console/word'
const words = (reqs: Req[]) => reqs.filter(r => r.path === WORD).map(r => r.body)
/** The owner presses Enter: prompt.submit, then the UserPromptSubmit hooks, as the engine raises them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prompt = async (x: any, text: string) => {
  await x.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  return x.classic.UserPromptSubmit({ prompt: text }) as Promise<{ additionalContext?: string[]; block?: string }>
}
const APPROVED = `CodeWorks: ${ownerPossessive()} message "approved" approved console job k3 (Turn on the Maps API), as the card's Approve button would.`

test('every prompt is reported with the session id, and what CodeWorks says rides along for Claude', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let say: string | undefined = APPROVED
  const reqs = world(on, path => (path === WORD ? { json: { ok: true, events: 3, ...(say ? { context: say } : {}) } } : undefined))
  const r = await prompt($, 'approved')
  expect(words(reqs)).toEqual([{ sessionId: 'sess-w', prompt: 'approved' }])
  expect(r.additionalContext).toContain(APPROVED)
  // Nothing to say: nothing added.
  say = undefined
  const r2 = await prompt($, 'fix the header')
  expect(words(reqs)[1]).toEqual({ sessionId: 'sess-w', prompt: 'fix the header' })
  expect((r2.additionalContext ?? []).some(c => c.includes('console job'))).toBe(false)
})

test('opening the job\'s page takes a while: on { pending: true } the mod asks again with wait and adds that answer', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const PLAN = `${owner()} approved console job k3 (Turn on the Maps API) on Google Cloud Console. Do it now.`
  const reqs = world(on, (path, body) => (path !== WORD ? undefined : body.wait === true ? { json: { ok: true, context: `${APPROVED}\n\n${PLAN}` } } : { json: { ok: true, pending: true } }))
  const r = await prompt($, 'approved')
  expect(words(reqs)).toEqual([{ sessionId: 'sess-w', prompt: 'approved' }, { sessionId: 'sess-w', wait: true }])
  expect((r.additionalContext ?? []).join('\n')).toContain(PLAN)
})

test('a CodeWorks without the route yet (404), or one that fails, changes nothing: no context, the band stays connected', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let status = 404
  const reqs = world(on, path => (path === WORD ? { status, json: { error: status === 404 ? 'Not Found' : 'boom' } } : undefined))
  const r = await prompt($, 'approved')
  expect(words(reqs).length).toBe(1)
  expect((r.additionalContext ?? []).some(c => c.includes('console job') || c.includes('Not Found'))).toBe(false)
  const ui = await $.ui.mount({ plugin: 'codeworks-bridge', surface: 'terminal', component: 'AbovePrompt', props: {} as never })
  expect(await ui.find({ type: 'Text', text: /CodeWorks: connected/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /404|disconnected/ })).toBeUndefined()
  // A server error is just as quiet.
  status = 500
  expect(((await prompt($, 'go')).additionalContext ?? []).some(c => c.includes('boom'))).toBe(false)
  expect(await ui.find({ type: 'Text', text: /500|disconnected/ })).toBeUndefined()
  await ui.unmount()
})

test('a CodeWorks that never answers about the word holds the prompt 1.5 s at most (beside the checklist, not after it)', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  world(on, path => (path === WORD ? { hang: true } : undefined))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await x.prompt.submit({ text: 'approved', wait: false, origin: { kind: 'composer' } })
  let done = false
  const p = x.classic.UserPromptSubmit({ prompt: 'approved' }).then((r: unknown) => { done = true; return r })
  await clock.settle()
  await clock.advance(1_499)
  expect(done).toBe(false)
  await clock.advance(1)
  await p
  expect(done).toBe(true)
})

test('the wait for the rest of a pending answer is 10 s at most', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  world(on, (path, body) => (path !== WORD ? undefined : body.wait === true ? { hang: true } : { json: { ok: true, pending: true, context: 'CodeWorks: opening it' } }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await x.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } })
  let done = false
  const p = x.classic.UserPromptSubmit({ prompt: 'go' }).then((r: unknown) => { done = true; return r })
  await clock.settle()
  await clock.advance(9_999)
  expect(done).toBe(false)
  await clock.advance(1)
  const r = (await p) as { additionalContext?: string[] }
  expect(r.additionalContext).toContain('CodeWorks: opening it')
})

test('no hook token: nothing is reported', async ($, on) => {
  mock.env(on, {})
  const reqs = world(on)
  await prompt($, 'approved')
  expect(words(reqs)).toEqual([])
})

test('a prompt a settings hook blocked never reaches Claude, so it is not reported', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const reqs = world(on, undefined, { block: 'not allowed' })
  const r = await prompt($, 'approved')
  expect(r.block).toBe('not allowed')
  expect(words(reqs)).toEqual([])
})

test('the mod registers no tool for it: Claude has no way to call it', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const tools: Array<{ name: string }> = []
  const reqs = world(on, undefined, {}, tools)
  await $.session.start({ cwd: '/srv/www/test', surface: 'terminal', isInteractive: false })
  // The start's status check isn't waited for; let it finish inside the test.
  for (let i = 0; i < 50 && !reqs.some(q => q.path === '/api/mod/status'); i++) await new Promise(res => setTimeout(res, 10))
  await new Promise(res => setTimeout(res, 20))
  expect(tools.length).toBeGreaterThan(0)
  expect(tools.some(t => /word|approve|decline/i.test(t.name))).toBe(false)
})
