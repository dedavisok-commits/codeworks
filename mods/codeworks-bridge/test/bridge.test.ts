import { expect, mock, test } from 'claude-code/testing'

type Call = { url: string; method?: string; auth?: string; body?: Record<string, unknown> }

/**
 * Stand in for CodeWorks beneath the plugin: record every request, answer like the real routes. `down`: every request
 * refused, or with 'hang' taken but never answered (a CodeWorks that can't start while systemd holds its port).
 */
function fakeCodeWorks(on: unknown, down: boolean | 'hang' = false, sessionNouns = true) {
  const calls: Call[] = []
  if (sessionNouns) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(on as any)('session.id', async () => ({ value: 'sess-1' }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(on as any)('session.cwd', async () => ({ value: '/srv/www/test' }))
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('http.fetch', async (_$: unknown, e: { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } }) => {
    calls.push({ url: e.url, method: e.init?.method, auth: e.init?.headers?.authorization, body: e.init?.body ? JSON.parse(e.init.body) : undefined })
    if (down === 'hang') return new Promise(() => undefined)
    if (down) throw new Error('ECONNREFUSED')
    const path = new URL(e.url).pathname
    const json = path === '/api/mod/status' ? { ok: true, events: 42 } : path === '/api/mod/board' ? { ok: true, created: true, file: 'docs/design/login-flow.excalidraw' } : { ok: true, id: 7 }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  return calls
}

test('/cw-note posts the note with the bearer token', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  const calls = fakeCodeWorks(on as never)
  const r = await $.command.run({ command: 'cw-note', args: 'ship the login page' })
  expect(r.text).toContain('Pinned to the CodeWorks timeline')
  const note = calls.find((c) => c.url.endsWith('/api/mod/note'))
  expect(note?.method).toBe('POST')
  expect(note?.auth).toBe('Bearer tok123')
  expect(note?.body?.text).toBe('ship the login page')
})

test('/cw-board validates the name and asks CodeWorks to open the board', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  const calls = fakeCodeWorks(on as never)
  const bad = await $.command.run({ command: 'cw-board', args: '../x' })
  expect(bad.text).toContain('not a valid board name')
  expect(calls.length).toBe(0)
  const ok = await $.command.run({ command: 'cw-board', args: 'login-flow' })
  expect(ok.text).toContain('Created docs/design/login-flow.excalidraw')
  expect(calls.find((c) => c.url.endsWith('/api/mod/board'))?.body?.name).toBe('login-flow')
})

test('missing token: the command explains how to fix it', async ($, on) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.id', async () => ({ value: 'sess-1' }))
  mock.env(on, {})
  const r = await $.command.run({ command: 'cw-note', args: 'x' })
  expect(r.text).toContain('CODEWORKS_HOOK_TOKEN')
})

test('CodeWorks down: the command says so and the band shows disconnected on every surface', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  fakeCodeWorks(on, true)
  const down = await $.command.run({ command: 'cw-note', args: 'x' })
  expect(down.text).toContain('CodeWorks is not running')
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'codeworks-bridge', surface, component: 'AbovePrompt', props: {} as never })
    expect(await ui.find({ type: 'Text', text: /disconnected/ })).toBeDefined()
    await ui.unmount()
  }
})

test("a CodeWorks that takes the connection but never answers: a command waits 10 s at most and says so, a turn's usage report 5 s", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  const clock = mock.clock(on)
  const calls = fakeCodeWorks(on, 'hang')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.usage', async () => ({ value: { context: { tokens: 1, window: 10 }, cost: { usd: 0 }, rateLimits: [] } }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('turn.complete', async () => ({ text: 'done' }))
  /** Start `p`; it is still waiting after `ms - 1` on the engine's clock, and done at `ms`. */
  const bounded = async <R>(p: Promise<R>, ms: number): Promise<R> => {
    let done = false
    void p.then(() => { done = true })
    await clock.settle()
    await clock.advance(ms - 1)
    expect(done).toBe(false)
    await clock.advance(1)
    return p
  }
  expect((await bounded($.command.run({ command: 'cw-note', args: 'ship it' }), 10_000)).text).toBe("CodeWorks note failed: CodeWorks didn't reply in time")
  expect((await bounded($.command.run({ command: 'cw-board', args: 'login-flow' }), 10_000)).text).toBe("CodeWorks board failed: CodeWorks didn't reply in time")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await bounded(($ as any).turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer', usage: { input_tokens: 1, output_tokens: 2 } }), 5_000)
  expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/api/mod/note', '/api/mod/board', '/api/mod/usage', '/api/mod/status'])
})

test('each main-thread turn reports the context fill, its breakdown and the auto-compact point', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  const calls = fakeCodeWorks(on as never)
  const asked: unknown[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.usage', async (_$: unknown, e: { breakdown?: string }) => {
    asked.push(e.breakdown)
    return { value: { context: { tokens: 500000, window: 1000000, percent: 50, breakdown: e.breakdown ? {
      categories: [{ name: 'System prompt', kind: 'used', tokens: 3000 }, { name: 'Messages', kind: 'used', tokens: 480000 }],
      autoCompactThreshold: 967000, isAutoCompactEnabled: true, rawMaxTokens: 1000000,
    } : undefined }, cost: { usd: 0 }, rateLimits: [] } }
  })
  // The engine's own end of the turn, beneath the plugin's hook.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('turn.complete', async () => ({ text: 'done' }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await ($ as any).turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer', usage: { input_tokens: 1, output_tokens: 200, model: 'claude-opus-5-5' } })
  // The plugin then checks CodeWorks' status without waiting for it; let that finish inside the test.
  for (let i = 0; i < 50 && !calls.some((c) => c.url.endsWith('/api/mod/status')); i++) await new Promise((r) => setTimeout(r, 10))
  await new Promise((r) => setTimeout(r, 20))
  expect(asked).toEqual(['summary']) // the free local estimate, never 'full'
  const u = calls.find((c) => c.url.endsWith('/api/mod/usage'))?.body
  expect(u?.contextTokens).toBe(500000)
  expect(u?.compactThreshold).toBe(967000)
  expect(u?.breakdown).toEqual([{ name: 'System prompt', kind: 'used', tokens: 3000 }, { name: 'Messages', kind: 'used', tokens: 480000 }])
})

/** A pretend disk beneath the plugin: `files` maps absolute paths to text; edit it between calls. */
function fakeDisk(on: unknown, files: Record<string, string>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('fs.exists', async (_$: unknown, e: { path: string }) => ({ value: e.path in files }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('fs.read', async (_$: unknown, e: { path: string }) => {
    if (!(e.path in files)) throw new Error(`ENOENT: ${e.path}`)
    return { value: files[e.path] }
  })
  const invalidated: string[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('ui.invalidate', async (_$: unknown, e: { event: string }) => { invalidated.push(e.event); return { value: undefined } })
  // The engine's own context blocks, beneath the plugin's hook.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('prompt.context', async () => ({ blocks: [{ name: 'currentDate', text: "Today's date is 2026-10-10." }] }))
  return invalidated
}

const STYLE = '/srv/www/test/docs/STYLE.md'

test('a freshly loaded mod asks for the context once, even when the style guide was deleted meanwhile (a hot reload mid-session)', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  fakeCodeWorks(on as never)
  const files: Record<string, string> = {} // the old module's context held a guide; it was deleted before this module loaded
  const invalidated = fakeDisk(on, files)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.usage', async () => ({ value: { context: { tokens: 1, window: 10 }, cost: { usd: 0 }, rateLimits: [] } }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('turn.complete', async () => ({ text: 'done' }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const turn = () => ($ as any).turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer', usage: { input_tokens: 1, output_tokens: 2 } })
  await turn() // no prompt.context since this module loaded
  expect(invalidated).toEqual(['prompt.context'])
  await turn()
  expect(invalidated).toEqual(['prompt.context']) // once
  // The re-asked context has no guide; a later turn with nothing changed asks nothing.
  expect((await $.prompt.context({ blocks: [] })).blocks.map((b) => b.name)).toEqual(['currentDate'])
  await turn()
  expect(invalidated).toEqual(['prompt.context'])
  files[STYLE] = '# Style guide\n'
  await turn()
  expect(invalidated).toEqual(['prompt.context', 'prompt.context']) // added
})

test('prompt.context adds the project style guide when docs/STYLE.md exists, and nothing when it does not', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  fakeCodeWorks(on as never)
  const files: Record<string, string> = { [STYLE]: '# Style guide\n\n- Body font: Inter\n' }
  fakeDisk(on, files)
  const withGuide = await $.prompt.context({ blocks: [] })
  expect(withGuide.blocks.map((b) => b.name)).toEqual(['currentDate', 'projectStyleGuide'])
  const text = withGuide.blocks[1]?.text ?? ''
  expect(text).toContain(`This project has a style guide (${STYLE}, made in CodeWorks)`)
  expect(text).toContain('- Body font: Inter')
  delete files[STYLE]
  const without = await $.prompt.context({ blocks: [] })
  expect(without.blocks.map((b) => b.name)).toEqual(['currentDate'])
})

test('after a main-thread turn, a changed docs/STYLE.md asks the engine for the context again', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  fakeCodeWorks(on as never)
  const files: Record<string, string> = { [STYLE]: '# Style guide\n\n- Body font: Inter\n' }
  const invalidated = fakeDisk(on, files)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.usage', async () => ({ value: { context: { tokens: 1, window: 10 }, cost: { usd: 0 }, rateLimits: [] } }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('turn.complete', async () => ({ text: 'done' }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const turn = (agentId?: string) => ($ as any).turn.complete({ answer: 'done', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer', agentId, usage: { input_tokens: 1, output_tokens: 2 } })
  await $.prompt.context({ blocks: [] })
  await turn()
  expect(invalidated).toEqual([]) // unchanged
  files[STYLE] = '# Style guide\n\n- Body font: Roboto\n'
  await turn('agent-7')
  expect(invalidated).toEqual([]) // subagent turns don't check
  await turn()
  expect(invalidated).toEqual(['prompt.context']) // edited
  await turn()
  expect(invalidated).toEqual(['prompt.context']) // only once per change
  delete files[STYLE]
  await turn()
  expect(invalidated).toEqual(['prompt.context', 'prompt.context']) // removed
  files[STYLE] = '# Style guide\n'
  await turn()
  expect(invalidated.length).toBe(3) // added
})

test('the style guide walk stops at the repository root and at the home folder', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123', HOME: '/home/owner' })
  fakeCodeWorks(on as never, false, false)
  let cwd = '/srv/www/mono/app/web'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.cwd', async () => ({ value: cwd }))
  const files: Record<string, string> = { '/srv/www/mono/app/.git': '', '/srv/www/mono/docs/STYLE.md': '# Holds projects\n' }
  fakeDisk(on, files)
  const guide = async () => (await $.prompt.context({ blocks: [] })).blocks.find((b) => b.name === 'projectStyleGuide')?.text ?? null
  expect(await guide()).toBe(null) // above the repository root
  files['/srv/www/mono/app/docs/STYLE.md'] = '# App\n'
  expect(await guide()).toContain('(/srv/www/mono/app/docs/STYLE.md, made in CodeWorks)') // at the repository root
  files['/srv/www/mono/app/web/docs/STYLE.md'] = '# Web\n'
  expect(await guide()).toContain('(/srv/www/mono/app/web/docs/STYLE.md, made in CodeWorks)') // below it, nearest wins
  cwd = '/home/owner/proj'
  files['/home/owner/docs/STYLE.md'] = '# Home\n'
  expect(await guide()).toBe(null) // never the home folder
  files['/home/owner/proj/docs/STYLE.md'] = '# Proj\n'
  expect(await guide()).toContain('(/home/owner/proj/docs/STYLE.md, made in CodeWorks)')
})

// Each session's own key: the file CODEWORKS_KEY_FILE names, else the shared key.
test("a session CodeWorks started sends its own key, read from the file CODEWORKS_KEY_FILE names, not the shared one", async ($, on) => {
  mock.env(on, { CODEWORKS_KEY_FILE: '/keys/pane.key', CODEWORKS_HOOK_TOKEN: 'shared' })
  fakeDisk(on, { '/keys/pane.key': 'Authorization: Bearer own-key-1\n' })
  const calls = fakeCodeWorks(on as never)
  await $.command.run({ command: 'cw-note', args: 'x' })
  expect(calls.find((c) => c.url.endsWith('/api/mod/note'))?.auth).toBe('Bearer own-key-1')
})

test('a key file that is gone sends nothing (never the shared key in its place), and says there is no key', async ($, on) => {
  mock.env(on, { CODEWORKS_KEY_FILE: '/keys/gone.key', CODEWORKS_HOOK_TOKEN: 'shared' })
  fakeDisk(on, {})
  const calls = fakeCodeWorks(on as never)
  const r = await $.command.run({ command: 'cw-note', args: 'x' })
  expect(calls.length).toBe(0)
  expect(r.text).toContain('no CodeWorks key')
})

test('a blank CODEWORKS_KEY_FILE (a test copy blanks it) counts as none: the shared key goes', async ($, on) => {
  mock.env(on, { CODEWORKS_KEY_FILE: '', CODEWORKS_HOOK_TOKEN: 'shared' })
  const calls = fakeCodeWorks(on as never)
  await $.command.run({ command: 'cw-note', args: 'x' })
  expect(calls.find((c) => c.url.endsWith('/api/mod/note'))?.auth).toBe('Bearer shared')
})
