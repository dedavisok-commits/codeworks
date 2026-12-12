import { expect, mock, test } from 'claude-code/testing'
import { ASK_EVERY_MS, answerOf, dueToAsk } from '../hooks/parts/fuelStop.ts'

/**
 * The Hard fuel stop's hooks (hooks/parts/fuelStop.ts) as a session runs them: the whole mod is loaded, so the core's and
 * Ask Claude's handlers are around them and the matchers must not clash.
 */

type Req = { path: string; body: Record<string, unknown> }
type Fake = {
  reqs: Req[]
  /** Answers of /api/mod/fuel-stop/check, in turn; the last one repeats. */
  answers: Array<Record<string, unknown>>
  features?: string[]
  down?: boolean
  hang?: boolean
}

function fakeCodeWorks(on: unknown, f: Fake) {
  const clock = mock.clock(on as never, { now: Date.UTC(2026, 10, 2, 12, 0) })
  const o = on as (e: string, h: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  o('fs.read', async (_$: unknown, e: { path: string }) => {
    if (e.path === '/.codeworks/owner.json') return { value: '{"name":"Owner"}' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  o('session.id', async () => ({ value: 'sess1234-aaaa' }))
  o('session.cwd', async () => ({ value: '/srv/projects/test' }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    if (f.down) throw new Error('connection refused')
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    f.reqs.push({ path, body })
    let json: Record<string, unknown> = { ok: true, events: 1 }
    if (path === '/api/mod/features') json = { on: f.features ?? ['fuel-stop'] }
    else if (path === '/api/mod/checklist') json = { file: null }
    else if (path.startsWith('/api/mod/ask-claude')) json = {}
    else if (path === '/api/mod/fuel-stop/check') {
      if (f.hang) return new Promise(() => undefined)
      const n = f.reqs.filter(q => q.path === '/api/mod/fuel-stop/check').length
      json = f.answers[Math.min(n - 1, f.answers.length - 1)] ?? { action: 'ok' }
    }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  o('prompt.submit', async (_$: unknown, e: { text: string }) => ({ text: e.text }))
  o('classic.UserPromptSubmit', async () => ({}))
  o('classic.Stop', async () => ({}))
  for (const ev of ['classic.PostToolUse', 'classic.PostToolUseFailure']) o(ev, async () => ({}))
  return clock
}

const prompt = (x: any, extra: Record<string, unknown> = {}) => x.classic.UserPromptSubmit({ prompt: 'do it', prompt_id: 'p1', ...extra }) // eslint-disable-line @typescript-eslint/no-explicit-any
const tool = (x: any, extra: Record<string, unknown> = {}) => x.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {}, tool_use_id: `t${Math.random()}`, prompt_id: 'p1', ...extra }) // eslint-disable-line @typescript-eslint/no-explicit-any
/** The session start asks for the feature list; a hook on the tool path does nothing until it is answered. */
const warm = async (x: any, f: Fake) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  await x.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: 'w', prompt_id: 'w0' })
  for (let i = 0; i < 50 && !f.reqs.some(q => q.path === '/api/mod/features'); i++) await new Promise(res => setTimeout(res, 10))
  await new Promise(res => setTimeout(res, 30))
}
const stopEv = (x: any, extra: Record<string, unknown> = {}) => x.classic.Stop({ stop_hook_active: false, prompt_id: 'p1', ...extra }) // eslint-disable-line @typescript-eslint/no-explicit-any
const checks = (f: Fake) => f.reqs.filter(q => q.path === '/api/mod/fuel-stop/check')

test('the pure parts: an answer is read narrowly, and the ask is due every 15 s unless an over-ceiling turn is watched', () => {
  expect(answerOf(undefined)).toEqual({ action: 'ok', text: '', watch: false })
  expect(answerOf({ ok: false, json: { action: 'block', text: 'no' } })).toEqual({ action: 'ok', text: '', watch: false })
  expect(answerOf({ ok: true, json: { action: 'block', text: 'paused' } })).toEqual({ action: 'block', text: 'paused', watch: true })
  expect(answerOf({ ok: true, json: { action: 'stop' } })).toEqual({ action: 'ok', text: '', watch: false }) // no reason, no stop
  expect(answerOf({ ok: true, json: { action: 'explode', text: 'x' } }).action).toBe('ok')
  expect(answerOf({ ok: true, json: { action: 'ok', watch: true } }).watch).toBe(true)
  expect(dueToAsk(false, 0, 1000)).toBe(false)
  expect(dueToAsk(false, 0, ASK_EVERY_MS)).toBe(true)
  expect(dueToAsk(true, 0, 1)).toBe(true)
  expect(dueToAsk(false, 5000, 100)).toBe(true) // the clock went backwards
})

test('a prompt over the ceiling is blocked with CodeWorks\' reason; under it, nothing changes', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'ok' }, { action: 'block', text: 'Paused by CodeWorks\' fuel stop: over budget.' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  expect((await prompt(x)).block).toBeUndefined()
  const r = await prompt(x, { prompt_id: 'p2' })
  expect(r.block).toBe("Paused by CodeWorks' fuel stop: over budget.")
  expect(checks(f)[1].body).toEqual({ sessionId: 'sess1234-aaaa', phase: 'prompt' })
})

test('a running turn: the note rides with the tool result, then the stop ends the turn after a step', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'note', text: 'Finish the step and stop.' }, { action: 'ok', watch: true }, { action: 'stop', text: 'Stopped by CodeWorks\' fuel stop after this step.' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  const first = await tool(x)
  expect(first.additionalContext).toContain('Finish the step and stop.')
  expect(first.preventContinuation).toBeFalsy()
  // watching now: asked after every call, not every 15 s
  const second = await tool(x)
  expect(second.preventContinuation).toBeFalsy()
  const third = await tool(x)
  expect(third.preventContinuation).toBe(true)
  expect(third.stopReason).toBe("Stopped by CodeWorks' fuel stop after this step.")
  expect(checks(f).map(q => q.body.phase)).toEqual(['tool', 'tool', 'tool'])
})

test("under the ceiling a tool call asks at most every 15 s, and a subagent's call is asked about like the main thread's", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'ok' }] }
  const clock = fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await tool(x)
  await tool(x)
  await tool(x, { agent_id: 'agent-1' })
  expect(checks(f).length).toBe(1)
  await clock.advance(ASK_EVERY_MS + 1)
  await tool(x, { agent_id: 'agent-1' })
  expect(checks(f).length).toBe(2)
})

test('it fails open: CodeWorks down, silent or answering nonsense leaves the prompt and the tool result alone', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'nope' }], hang: true }
  const clock = fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  const p = prompt(x)
  await new Promise(res => setTimeout(res, 20))
  await clock.advance(2000)
  expect((await p).block).toBeUndefined()
  f.hang = false
  f.answers = [{ garbage: true }]
  expect((await prompt(x, { prompt_id: 'p3' })).block).toBeUndefined()
  f.down = true
  await clock.advance(ASK_EVERY_MS + 1)
  expect((await tool(x)).preventContinuation).toBeFalsy()
})

test('with the feature off nothing is asked and nothing is blocked, even if CodeWorks would say stop', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'nope' }], features: [] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  expect((await prompt(x)).block).toBeUndefined()
  expect((await tool(x)).preventContinuation).toBeFalsy()
  expect(checks(f)).toEqual([])
})

test('at the end of a turn, an over-budget session is ended for good: the other Stop handlers cannot send it back to work', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'stop', text: "Stopped by CodeWorks' fuel stop: over budget." }, { action: 'ok' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  const r = await stopEv(x)
  expect(r.preventContinuation).toBe(true)
  expect(r.stopReason).toBe("Stopped by CodeWorks' fuel stop: over budget.")
  expect(r.block).toBeUndefined() // no handler around it turned the stop into a send-back
  expect(checks(f)[0].body).toEqual({ sessionId: 'sess1234-aaaa', phase: 'stop' })
  expect((await stopEv(x, { prompt_id: 'p2' })).preventContinuation).toBeFalsy() // under the ceiling the turn ends as it would
})
