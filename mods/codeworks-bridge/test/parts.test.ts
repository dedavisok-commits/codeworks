import { describe, expect, mock, test } from 'claude-code/testing'

import { base, parse } from '../hooks/kit/bashWords.mjs'
import { ASK_EVERY_MS, FEATURE_OFF_HEADER, FeatureList, REFRESH_MS } from '../hooks/parts/kit.ts'

/**
 * The bridge parts' kit (hooks/parts/kit.ts): which features a session counts as on. The list's rules are plain state;
 * the session start's ask goes through the mod as a session runs it.
 */

describe('the feature list', () => {
  test('until CodeWorks answers, every feature is off and the list is asked again every 30 s', () => {
    const f = new FeatureList()
    expect(f.answered()).toBe(false)
    expect(f.isOn('zz-feature')).toBe(false)
    expect(f.shouldAsk(1_000)).toBe(true)
    f.asked(1_000)
    expect(f.shouldAsk(1_000 + ASK_EVERY_MS - 1)).toBe(false)
    expect(f.shouldAsk(1_000 + ASK_EVERY_MS)).toBe(true)
    // A reply that isn't the list (a 404's body, an error) leaves it unanswered: no answer is never "off for life".
    expect(f.answer({ error: 'Not found' })).toBe('not a list')
    expect(f.answer(null)).toBe('not a list')
    expect(f.answered()).toBe(false)
  })

  test('once answered, what it names is on and nothing else; it is asked again every 5 minutes', () => {
    const f = new FeatureList()
    f.asked(0)
    expect(f.answer({ on: ['zz-feature', 7, 'zz-two'] })).toBe('taken')
    expect(f.isOn('zz-feature')).toBe(true)
    expect(f.isOn('zz-two')).toBe(true)
    expect(f.isOn('zz-other')).toBe(false)
    expect(f.shouldAsk(ASK_EVERY_MS)).toBe(false)
    expect(f.shouldAsk(REFRESH_MS - 1)).toBe(false)
    expect(f.shouldAsk(REFRESH_MS)).toBe(true)
  })

  test('a later answer only takes features off: one turned on reaches sessions started after that', () => {
    const f = new FeatureList()
    f.answer({ on: ['zz-feature', 'zz-two'] })
    f.answer({ on: ['zz-two', 'zz-new'] })
    expect(f.isOn('zz-feature')).toBe(false)
    expect(f.isOn('zz-two')).toBe(true)
    expect(f.isOn('zz-new')).toBe(false)
    // A failed re-ask changes nothing.
    expect(f.answer({ error: 'Not found' })).toBe('not a list')
    expect(f.isOn('zz-two')).toBe(true)
  })

  test('a later answer that would take off every feature still on is skipped (a CodeWorks starting up again)', () => {
    const f = new FeatureList()
    f.answer({ on: ['zz-feature', 'zz-two'] })
    expect(f.answer({ on: [] })).toBe('all off')
    expect(f.answer({ on: ['zz-other'] })).toBe('all off')
    expect(f.isOn('zz-feature')).toBe(true)
    expect(f.isOn('zz-two')).toBe(true)
    // Taking off some is taken; the last one going alone is skipped the same way, but its marked 404 still turns it off.
    expect(f.answer({ on: ['zz-two'] })).toBe('taken')
    expect(f.isOn('zz-feature')).toBe(false)
    expect(f.answer({ on: [] })).toBe('all off')
    expect(f.isOn('zz-two')).toBe(true)
    expect(f.offReply('/api/mod/zz-two/run', 404, { error: 'Not found', featureOff: 'zz-two' })).toBe(true)
    expect(f.isOn('zz-two')).toBe(false)
    // A first answer with nothing on is an answer like any other.
    const g = new FeatureList()
    expect(g.answer({ on: [] })).toBe('taken')
    expect(g.answered()).toBe(true)
    expect(g.answer({ on: [] })).toBe('taken')
  })

  test('a part with no feature is always on, answered or not', () => {
    const f = new FeatureList()
    expect(f.isOn(undefined)).toBe(true)
    f.answer({ on: [] })
    expect(f.isOn(undefined)).toBe(true)
  })

  test("only the loader's marked 404 from an on feature's own route turns it off; a route's own 404 changes nothing", () => {
    const f = new FeatureList()
    f.answer({ on: ['zz-feature', 'zz-two'] })
    const notFound = { error: 'Not found' }
    // A handler's own "no such item" 404: no marker.
    expect(f.offReply('/api/mod/zz-feature/check', 404, { error: 'No such item' })).toBe(false)
    expect(f.offReply('/api/mod/zz-feature/check', 404, notFound, { 'content-type': 'application/json' })).toBe(false)
    // Marked for another feature, another status, not a feature's own route, a feature not on: nothing.
    expect(f.offReply('/api/mod/zz-feature/check', 404, { ...notFound, featureOff: 'zz-two' })).toBe(false)
    expect(f.offReply('/api/mod/zz-feature/check', 500, { ...notFound, featureOff: 'zz-feature' })).toBe(false)
    expect(f.offReply('/api/mod/zz-feature', 404, { ...notFound, featureOff: 'zz-feature' })).toBe(false)
    expect(f.offReply('/api/mod/zz-other/check', 404, { ...notFound, featureOff: 'zz-other' })).toBe(false)
    expect(f.isOn('zz-feature')).toBe(true)
    // The marker in the body, or in the header alone.
    expect(f.offReply('/api/mod/zz-feature/check', 404, { ...notFound, featureOff: 'zz-feature' })).toBe(true)
    expect(f.isOn('zz-feature')).toBe(false)
    expect(f.offReply('/api/mod/zz-two/run?x=1', 404, {}, { [FEATURE_OFF_HEADER]: 'zz-two' })).toBe(true)
    expect(f.isOn('zz-two')).toBe(false)
  })
})

test('the session start asks CodeWorks which features are on, with the session id; a CodeWorks without the route leaves the band alone', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok123' })
  const reqs: Array<{ path: string; body: Record<string, unknown> }> = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = on as any
  o('fs.read', async (_$: unknown, e: { path: string }) => { throw new Error(`ENOENT: ${e.path}`) })
  o('session.id', async () => ({ value: 'sess-1' }))
  o('session.cwd', async () => ({ value: '/srv/www/test' }))
  o('session.start', async (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  o('command.register', async (_$: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  o('tool.register', async (_$: unknown, e: { name: string }) => ({ value: { tool: `mcp__codeworks-bridge__${e.name}` } }))
  o('clock.every', async () => ({ value: { cancel: () => undefined } }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    reqs.push({ path, body: e.init?.body ? JSON.parse(e.init.body) : {} })
    if (path === '/api/mod/features') return { value: { status: 404, ok: false, headers: {}, text: '{"error":"Not found"}' } }
    return { value: { status: 200, ok: true, headers: {}, text: '{"ok":true,"events":3}' } }
  })
  await $.session.start({ cwd: '/srv/www/test', surface: 'terminal', isInteractive: true })
  // The start's asks aren't waited for; let them finish inside the test.
  for (let i = 0; i < 50 && !(reqs.some(q => q.path === '/api/mod/status') && reqs.some(q => q.path === '/api/mod/features')); i++) await new Promise(res => setTimeout(res, 10))
  await new Promise(res => setTimeout(res, 20))
  expect(reqs.filter(q => q.path === '/api/mod/features')).toEqual([{ path: '/api/mod/features', body: { sessionId: 'sess-1' } }])
  const ui = await $.ui.mount({ plugin: 'codeworks-bridge', surface: 'terminal', component: 'AbovePrompt', props: {} as never })
  expect(await ui.find({ type: 'Text', text: /connected/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /404|disconnected/ })).toBeUndefined()
  await ui.unmount()
})

test("the mod's copy of the Bash command reader loads in the mod", () => {
  expect(parse('a | /usr/bin/tmux kill-server').map(c => base(c.words[0]?.text ?? ''))).toEqual(['a', 'tmux'])
})
