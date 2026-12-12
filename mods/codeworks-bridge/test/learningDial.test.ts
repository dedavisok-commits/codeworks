import { expect, mock, test } from 'claude-code/testing'
import { LEVEL_MS, mayGo } from '../hooks/parts/learningDial.ts'

/**
 * The Learning dial's refusals (hooks/parts/learningDial.ts) as a session runs them: the whole mod is loaded, so the other
 * parts' hooks are there too and the matchers must not clash.
 */

type Req = { path: string; body: Record<string, unknown> }
type Fake = { reqs: Req[]; answer: Record<string, unknown> | null; features?: string[]; ran?: number; refuse?: boolean; answers?: Array<Record<string, unknown>> }

function fakeCodeWorks(on: unknown, f: Fake) {
  const clock = mock.clock(on as never, { now: Date.UTC(2026, 10, 9, 12, 0) })
  const o = on as (e: string, h: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  o('fs.read', async (_$: unknown, e: { path: string }) => { throw new Error(`ENOENT: ${e.path}`) })
  o('session.id', async () => ({ value: 'sess1234-aaaa' }))
  o('session.cwd', async () => ({ value: '/srv/projects/test' }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    f.reqs.push({ path, body })
    let json: Record<string, unknown> = { ok: true, events: 1 }
    if (path === '/api/mod/features') json = { on: f.features ?? ['learning-dial'] }
    else if (path === '/api/mod/checklist') json = { file: null }
    else if (path === '/api/mod/learning-dial/check' && f.answers?.length) json = f.answers.shift()!
    else if (path === '/api/mod/learning-dial/check' && f.refuse) return { value: { status: 403, ok: false, headers: {}, text: JSON.stringify({ error: 'not ours' }) } }
    else if (path === '/api/mod/learning-dial/check') json = f.answer ?? { action: 'allow', enforce: false, level: 'just-do-it' }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  o('classic.PreToolUse', async () => ({}))
  o('tool.call', async () => { f.ran = (f.ran ?? 0) + 1; return { result: { text: 'ran' } } })
  return clock
}
const asks = (f: Fake) => f.reqs.filter(q => q.path === '/api/mod/learning-dial/check')

test('an answer that enforces nothing is trusted for a while, and then it is asked again', () => {
  expect(mayGo(null, 0)).toBe(false)
  expect(mayGo({ enforce: false, at: 1000 }, 1000 + LEVEL_MS - 1)).toBe(true)
  expect(mayGo({ enforce: false, at: 1000 }, 1000 + LEVEL_MS)).toBe(false)
  expect(mayGo({ enforce: true, at: 1000 }, 1001)).toBe(false)
})

test('Coach: an edit CodeWorks refuses is refused with its words; the file and tool are sent', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: { action: 'deny', enforce: true, level: 'coach', why: 'The student writes src/main.py themselves.' } }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await x.tool.call({ tool: 'Edit', file_path: '/srv/projects/test/src/main.py', old_string: 'a', new_string: 'b' })
  expect(r.isError).toBe(true)
  expect(String(r.text)).toMatch(/student writes src\/main\.py/)
  expect(f.ran).toBeUndefined()
  expect(asks(f)[0].body).toMatchObject({ sessionId: 'sess1234-aaaa', tool: 'Edit', path: '/srv/projects/test/src/main.py' })
})

test('a level that enforces nothing is asked once and then trusted; Bash is judged by CodeWorks, not here', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: null }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await x.tool.call({ tool: 'Bash', command: 'git status' })).isError).toBeFalsy()
  expect(asks(f)).toHaveLength(1)
  expect(asks(f)[0].body).toMatchObject({ tool: 'Bash', command: 'git status' })
  expect((await x.tool.call({ tool: 'Write', file_path: '/srv/projects/test/a.txt', content: 'x' })).isError).toBeFalsy()
  expect((await x.tool.call({ tool: 'Bash', command: 'rg --pre ./x foo' })).isError).toBeFalsy()
  expect(asks(f)).toHaveLength(1)
  expect(f.ran).toBe(3)
})

test('Off: every Bash call is asked about (a command the reader cannot place is not waved through here)', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: { action: 'deny', enforce: true, level: 'off', why: 'Off: edits nothing.' } }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await x.tool.call({ tool: 'Bash', command: 'sort --compress-program=sh in' })).isError).toBe(true)
  expect((await x.tool.call({ tool: 'Bash', command: 'git status' })).isError).toBe(true)
  expect(asks(f)).toHaveLength(2)
})

test("the loader's refusal of the caller (403) means nothing is enforced for this session, and is not asked again soon", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: null, refuse: true }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await x.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b' })).isError).toBeFalsy()
  expect((await x.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b' })).isError).toBeFalsy()
  expect(asks(f)).toHaveLength(1)
})

test('the feature off asks nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: { action: 'deny', enforce: true, level: 'off', why: 'x' }, features: [] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await x.tool.call({ tool: 'Edit', file_path: '/srv/projects/test/a.txt', old_string: 'a', new_string: 'b' })).isError).toBeFalsy()
  expect(asks(f)).toEqual([])
})

test('a 403 after an answer that enforces does not end the fail-closed state', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: null, answers: [{ action: 'allow', enforce: true, level: 'coach' }], refuse: true }
  const clock = fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await x.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b' })).isError).toBeFalsy()
  await clock.advance(1000)
  const r = await x.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b' })
  expect(r.isError).toBe(true)
  expect(String(r.text)).toMatch(/didn't answer the Learning level check/)
})
