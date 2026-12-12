import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

/**
 * The Gemini tools make_image and watch_video (hooks/parts/geminiTools.ts) as a session runs them, with the whole mod loaded
 * (so its session.start matcher must not clash with the other parts'). Server side: server/test/features/gemini-tools.test.ts.
 */

const IMAGE = 'mcp__codeworks-bridge__make_image'
const VIDEO = 'mcp__codeworks-bridge__watch_video'
type Req = { path: string; body: Record<string, unknown>; timeoutMs?: number }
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
  h('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string; timeoutMs?: number } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    w.reqs.push({ path, body, timeoutMs: e.init?.timeoutMs })
    if (path === '/api/mod/features') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ on: o.features ?? ['gemini-tools', 'handoff-desk', 'key-ring'] }) } }
    const a = o.answer?.(path, body) ?? { json: { ok: true, events: 1 } }
    if (a === 'down') throw new Error('ECONNREFUSED')
    const status = a.status ?? 200
    return { value: { status, ok: status < 300, headers: a.headers ?? {}, text: JSON.stringify(a.json ?? {}) } }
  })
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) h(`classic.${ev}`, async () => ({}))
  return w
}

const start = ($: Engine) => $.session.start({ cwd: '/srv/projects/demo', surface: 'terminal', isInteractive: true })

test('with the feature on, both tools are listed up front; the other parts\' tools are still there', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  await start($)
  const image = w.tools.find(t => t.name === 'make_image')!
  const video = w.tools.find(t => t.name === 'watch_video')!
  expect(image.isDeferred).toBe(false)
  expect(video.isDeferred).toBe(false)
  expect((image.inputSchema as { required: string[] }).required).toEqual(['prompt'])
  expect((video.inputSchema as { required: string[] }).required).toEqual(['source'])
  expect(String(image.description)).toContain('generated-images')
  expect(w.tools.some(t => t.name === 'handoff_request')).toBe(true)
  expect(w.tools.some(t => t.name === 'console_key')).toBe(true)
})

test('with the feature off at session start, there are no tools, and a call does nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { features: [] })
  await start($)
  expect(w.tools.some(t => t.name === 'make_image' || t.name === 'watch_video')).toBe(false)
  expect((await $.tool.call({ tool: IMAGE, prompt: 'a lighthouse' })).deny).toMatch(/^The Gemini tools are turned off/)
  expect((await $.tool.call({ tool: VIDEO, source: 'clip.mp4' })).deny).toMatch(/^The Gemini tools are turned off/)
  expect(w.reqs.some(q => q.path.startsWith('/api/mod/gemini-tools/'))).toBe(false)
})

test('make_image sends its fields with the session id and a long time limit, and passes the answer on', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { answer: p => (p === '/api/mod/gemini-tools/image' ? { json: { ok: true, text: 'Made with Gemini and saved at /srv/projects/demo/generated-images/x.jpg' } } : undefined) })
  await start($)
  const r = await $.tool.call({ tool: IMAGE, prompt: 'a lighthouse at sunrise', aspect_ratio: '16:9', name: 'lighthouse' })
  expect(r.result).toBe('Made with Gemini and saved at /srv/projects/demo/generated-images/x.jpg')
  const sent = w.reqs.filter(q => q.path === '/api/mod/gemini-tools/image')
  expect(sent.map(q => q.body)).toEqual([{ sessionId: 'sess1234-aaaa', prompt: 'a lighthouse at sunrise', aspect_ratio: '16:9', name: 'lighthouse' }])
  expect(sent[0]!.timeoutMs).toBe(450_000)
})

test('watch_video sends the source and question; leaves the question out when not given', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, { answer: p => (p === '/api/mod/gemini-tools/video' ? { json: { ok: true, text: 'Gemini watched clip.mp4.\n\n00:01 a bird' } } : undefined) })
  await start($)
  expect((await $.tool.call({ tool: VIDEO, source: 'clip.mp4', question: 'What is at 0:05?' })).result).toBe('Gemini watched clip.mp4.\n\n00:01 a bird')
  await $.tool.call({ tool: VIDEO, source: 'https://youtu.be/jNQXAC9IVRw' })
  const sent = w.reqs.filter(q => q.path === '/api/mod/gemini-tools/video')
  expect(sent.map(q => q.body)).toEqual([
    { sessionId: 'sess1234-aaaa', source: 'clip.mp4', question: 'What is at 0:05?' },
    { sessionId: 'sess1234-aaaa', source: 'https://youtu.be/jNQXAC9IVRw' },
  ])
  expect(sent[0]!.timeoutMs).toBe(590_000)
})

test("CodeWorks' refusal is passed on as written; empty fields, a bad key, a dead CodeWorks and the off marker say what to do", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let mode: 'refuse' | 'off' | 'down' | 'bad' = 'refuse'
  const w = world(on, {
    answer: p => {
      if (!p.startsWith('/api/mod/gemini-tools/')) return undefined
      if (mode === 'refuse') return { status: 429, json: { error: "This project has used today's 50 pictures." } }
      if (mode === 'off') return { status: 404, json: { error: 'Not found', featureOff: 'gemini-tools' }, headers: { 'x-codeworks-feature-off': 'gemini-tools' } }
      if (mode === 'bad') return { status: 401, json: { error: 'unauthorized' } }
      return 'down'
    },
  })
  await start($)
  expect((await $.tool.call({ tool: IMAGE, prompt: '  ' })).deny).toMatch(/^Describe the picture/)
  expect((await $.tool.call({ tool: VIDEO, source: '' })).deny).toMatch(/^Give the video/)
  expect(w.reqs.some(q => q.path.startsWith('/api/mod/gemini-tools/'))).toBe(false)
  expect((await $.tool.call({ tool: IMAGE, prompt: 'a cat' })).deny).toBe("This project has used today's 50 pictures.")
  mode = 'bad'
  expect((await $.tool.call({ tool: IMAGE, prompt: 'a cat' })).deny).toMatch(/^CodeWorks couldn't reach Gemini/)
  mode = 'down'
  expect((await $.tool.call({ tool: VIDEO, source: 'clip.mp4' })).deny).toMatch(/^CodeWorks couldn't reach Gemini/)
  mode = 'off'
  expect((await $.tool.call({ tool: VIDEO, source: 'clip.mp4' })).deny).toMatch(/^The Gemini tools are turned off/)
})
