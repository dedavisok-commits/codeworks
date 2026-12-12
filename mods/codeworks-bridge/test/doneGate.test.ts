import { expect, mock, test } from 'claude-code/testing'
import { GATE_MAX_MS, freshGateTurn, stillWorking, turnFor } from '../hooks/parts/doneGate.ts'

/**
 * The Done gate's Stop handler (hooks/parts/doneGate.ts) as a session runs it: the whole mod is loaded, so the other
 * parts' Stop handlers (Ask Claude's, the checklist's) are beneath it, and the matchers must not clash.
 */

type Req = { path: string; body: Record<string, unknown> }
type Fake = {
  reqs: Req[]
  /** Answers of /api/mod/done-gate/check and /wait, in turn; the last one repeats. */
  answers: Array<Record<string, unknown>>
  features?: string[]
  askBlock?: string
  down?: boolean
  /** These paths never answer (CodeWorks took the connection and went silent). */
  hang?: string[]
}

function fakeCodeWorks(on: unknown, f: Fake) {
  const clock = mock.clock(on as never, { now: Date.UTC(2026, 10, 1, 12, 0) }) // the Stop calls are held with withTimeout
  const o = on as (e: string, h: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  o('fs.read', async (_$: unknown, e: { path: string }) => {
    if (e.path === '/.codeworks/owner.json') return { value: '{"name":"the owner"}' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  o('session.id', async () => ({ value: 'sess1234-aaaa' }))
  o('session.cwd', async () => ({ value: '/srv/www/test' }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    if (f.down) throw new Error('connection refused')
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    f.reqs.push({ path, body })
    if (f.hang?.includes(path)) return new Promise(() => undefined)
    let json: Record<string, unknown> = { ok: true, events: 1 }
    if (path === '/api/mod/features') json = { on: f.features ?? ['done-gate'] }
    else if (path === '/api/mod/checklist') json = { file: null }
    else if (path === '/api/mod/ask-claude/stop') json = f.askBlock ? { block: f.askBlock } : {}
    else if (path.startsWith('/api/mod/done-gate/')) {
      const n = f.reqs.filter(q => q.path.startsWith('/api/mod/done-gate/')).length
      json = f.answers[Math.min(n - 1, f.answers.length - 1)] ?? { action: 'pass' }
    }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  o('prompt.submit', async (_$: unknown, e: { text: string }) => ({ text: e.text }))
  o('classic.UserPromptSubmit', async () => ({}))
  o('classic.Stop', async () => ({}))
  for (const ev of ['classic.PostToolUse', 'classic.PostToolUseFailure']) o(ev, async () => ({}))
  return clock
}

const used = (x: any, tool: string, extra: Record<string, unknown> = {}, command = 'npm run build') => // eslint-disable-line @typescript-eslint/no-explicit-any
  x.classic.PostToolUse({ tool_name: tool, tool_input: tool === 'Bash' ? { command } : {}, tool_response: {}, tool_use_id: `t${Math.random()}`, prompt_id: 'p1', ...extra })
const stop = (x: any, extra: Record<string, unknown> = {}) => x.classic.Stop({ stop_hook_active: false, prompt_id: 'p1', ...extra }) // eslint-disable-line @typescript-eslint/no-explicit-any
/** The session start asks for the feature list; a tracking hook counts nothing until it is answered. */
const warm = async (x: any, f: Fake) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  await used(x, 'Read')
  for (let i = 0; i < 50 && !f.reqs.some(q => q.path === '/api/mod/features'); i++) await new Promise(res => setTimeout(res, 10))
  await new Promise(res => setTimeout(res, 30))
}
const gateCalls = (f: Fake) => f.reqs.filter(q => q.path.startsWith('/api/mod/done-gate/'))

test('the pure parts: a new prompt starts the count afresh, and background work means the turn is not over', () => {
  const t = freshGateTurn('p1')
  t.blocks = 2
  expect(turnFor(t, 'p1')).toBe(t)
  expect(turnFor(t, 'p2')).toMatchObject({ promptId: 'p2', blocks: 0, changed: false })
  expect(turnFor(freshGateTurn(''), undefined).promptId).toBe('')
  expect(stillWorking([{ status: 'running' }])).toBe(true)
  expect(stillWorking([{ status: 'completed' }])).toBe(false)
  expect(stillWorking(undefined)).toBe(false)
  expect(GATE_MAX_MS).toBeGreaterThan(10 * 60_000)
})

test('a turn that changed files is sent back with what CodeWorks says, and the count goes with the next ask', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'Tests FAILED: widget' }, { action: 'block', text: 'Tests FAILED again' }, { action: 'pass', why: 'ok' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await used(x, 'Edit')
  const first = await stop(x)
  expect(first.block).toBe('Tests FAILED: widget')
  expect(gateCalls(f)[0]).toEqual({ path: '/api/mod/done-gate/check', body: { sessionId: 'sess1234-aaaa', attempt: 0 } })
  const second = await stop(x, { stop_hook_active: true })
  expect(second.block).toBe('Tests FAILED again')
  expect(gateCalls(f)[1].body.attempt).toBe(1)
  const third = await stop(x, { stop_hook_active: true })
  expect(third.block).toBeUndefined() // passed (or handed back): the turn ends
  expect(gateCalls(f)[2].body.attempt).toBe(2)
  // the turn is over: a new one that changes nothing asks nothing
  const n = gateCalls(f).length
  await stop(x, { prompt_id: 'p2' })
  expect(gateCalls(f).length).toBe(n)
})

test('while CodeWorks says wait, the handler asks again (the long wait for a test suite), then acts on the answer', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'wait', runId: 'r1' }, { action: 'wait', runId: 'r1' }, { action: 'block', text: 'late failure' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await used(x, 'Write')
  const r = await stop(x)
  expect(r.block).toBe('late failure')
  expect(gateCalls(f).map(q => q.path)).toEqual(['/api/mod/done-gate/check', '/api/mod/done-gate/wait', '/api/mod/done-gate/wait'])
  expect(gateCalls(f)[1].body).toEqual({ sessionId: 'sess1234-aaaa', runId: 'r1', attempt: 0 })
})

test('a bash command that only reads, a turn with no change, plan mode and background work never ask', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'no' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await used(x, 'Read')
  await used(x, 'Bash', {}, 'ls -la')
  expect((await stop(x)).block).toBeUndefined()
  await used(x, 'Edit', { prompt_id: 'p2' })
  expect((await stop(x, { prompt_id: 'p2', permission_mode: 'plan' })).block).toBeUndefined()
  expect((await stop(x, { prompt_id: 'p2', background_tasks: [{ type: 'agent', status: 'running' }] })).block).toBeUndefined()
  expect(gateCalls(f)).toEqual([])
  // the work is still counted: when the background work is done, the turn is checked
  expect((await stop(x, { prompt_id: 'p2', background_tasks: [] })).block).toBe('no')
})

test("a subagent's edit counts as a change; a failed tool call does not", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'checked' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await x.classic.PostToolUseFailure({ tool_name: 'Edit', tool_input: {}, error: 'x', tool_use_id: 't', prompt_id: 'p1' })
  expect((await stop(x)).block).toBeUndefined()
  expect(gateCalls(f)).toEqual([])
  await used(x, 'Edit', { prompt_id: 'p2', agent_id: 'agent-1' })
  expect((await stop(x, { prompt_id: 'p2' })).block).toBe('checked')
})

test("a question of the owner's or the checklist's nudge goes first: the gate is not asked when something else sends Claude back", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'gate' }], askBlock: 'A question is open' }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await used(x, 'Edit')
  expect((await stop(x)).block).toBe('A question is open')
  expect(gateCalls(f)).toEqual([])
  f.askBlock = undefined
  expect((await stop(x, { stop_hook_active: true })).block).toBe('gate')
})

test('while the feature is off, a Stop asks nothing; and CodeWorks down or silent never holds or blocks the turn', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'gate' }], features: [] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await used(x, 'Edit')
  expect((await stop(x)).block).toBeUndefined()
  expect(gateCalls(f)).toEqual([])
})

test('the gate answering an error, or nothing usable, lets the turn end', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ error: 'boom' }, { action: 'block' }, { action: 'wait' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await warm(x, f)
  await used(x, 'Edit')
  expect((await stop(x)).block).toBeUndefined() // an error
  await used(x, 'Edit', { prompt_id: 'p2' })
  expect((await stop(x, { prompt_id: 'p2' })).block).toBeUndefined() // a block with no text
  await used(x, 'Edit', { prompt_id: 'p3' })
  expect((await stop(x, { prompt_id: 'p3' })).block).toBeUndefined() // a wait with no run id
})

/** Run `act` on the mock clock while CodeWorks stays silent: how long it took, in the engine's time. */
async function timed<R>(clock: { now(): number; advance(ms: number): Promise<void>; settle(): Promise<void> }, act: () => Promise<R>): Promise<{ ms: number; r: R | undefined }> {
  const start = clock.now()
  let out: { r: R } | undefined
  void act().then(r => { out = { r } })
  await clock.settle()
  while (!out && clock.now() - start < 120_000) await clock.advance(100)
  return { ms: clock.now() - start, r: out?.r }
}

test('the first call is held to the same 5 s as the other end-of-turn calls, and the tracking hook never waits for the feature list', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'block', text: 'gate' }], hang: ['/api/mod/done-gate/check', '/api/mod/features'] }
  const clock = fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  // The feature list is never answered: a tool call must not wait for it (it counts nothing yet), unlike a hook that asks isOn.
  expect((await timed(clock, () => used(x, 'Edit'))).ms).toBe(0)
  // Answered later (not hanging now): the next change is counted, and a silent /check ends the turn after STOP_MS, not minutes.
  f.hang = ['/api/mod/done-gate/check']
  await clock.advance(31_000) // the list may be asked again
  await used(x, 'Edit')
  await used(x, 'Edit')
  const end = await timed(clock, () => stop(x))
  expect((end.r as { block?: string } | undefined)?.block).toBeUndefined()
  expect(end.ms).toBeGreaterThanOrEqual(5_000)
  expect(end.ms).toBeLessThanOrEqual(8_000)
  expect(gateCalls(f).map(q => q.path)).toEqual(['/api/mod/done-gate/check'])
})
