import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import { owner, ownerPossessive } from '../hooks/lib.ts'

const SID = 'sess1234-aaaa'
const ADD = 'mcp__codeworks-bridge__waiting_on_you_add'
const UPDATE = 'mcp__codeworks-bridge__waiting_on_you_update'
const LIST = 'mcp__codeworks-bridge__waiting_on_you_list'
const ADD_PATH = '/api/mod/waiting-on-you/add'
const UPDATE_PATH = '/api/mod/waiting-on-you/update'
const LIST_PATH = '/api/mod/waiting-on-you/list'
const NEXT = '/api/mod/ask-claude/next'
// What CodeWorks says (server/src/lib/waitingOnYouText.ts writes the real texts); the mod passes them on unread.
const ADDED = `Added w3 to ${ownerPossessive()} Waiting On You window. Still tell them about it in your reply.`
const LISTED = "Nothing is waiting on the owner in this project's Waiting On You window."
const LIST_FAIL = "CodeWorks couldn't show the owner's Waiting On You list right now. Carry on; if you add a task, CodeWorks refuses one whose title is already there."

type Req = { path: string; body: Record<string, unknown> }
type Answer = { status?: number; json?: Record<string, unknown> } | 'down'

/** CodeWorks and the engine beneath the plugin, as in askClaude.test.ts: requests land in `reqs`, registered tools in `tools`. */
function world(on: unknown, answer: (path: string, body: Record<string, unknown>) => Answer | undefined = () => undefined) {
  const w = { reqs: [] as Req[], tools: [] as Array<Record<string, unknown>>, permission: 0 }
  const reply = (status: number, json: Record<string, unknown>) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(json) } })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = on as any
  // The owner's name comes from DATA_DIR/owner.json, read as the session starts (no CODEWORKS_DATA_DIR or HOME beneath: /.codeworks).
  o('fs.read', async (_$: unknown, e: { path: string }) => {
    if (e.path === '/.codeworks/owner.json') return { value: '{"name":"the owner"}' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  o('session.id', async () => ({ value: SID }))
  o('session.cwd', async () => ({ value: '/srv/www/test' }))
  o('session.start', async (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  o('command.register', async (_$: unknown, e: { name: string }) => ({ value: { command: e.name } }))
  o('tool.register', async (_$: unknown, e: Record<string, unknown>) => { w.tools.push(e); return { value: { tool: `mcp__codeworks-bridge__${String(e.name)}` } } })
  o('classic.PreToolUse', async () => { w.permission++; return {} })
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    w.reqs.push({ path, body })
    const a = answer(path, body) ?? { json: { ok: true, events: 1 } }
    if (a === 'down') throw new Error('ECONNREFUSED')
    return reply(a.status ?? 200, a.json ?? {})
  })
  for (const ev of ['UserPromptSubmit', 'Stop', 'PostToolUse', 'PostToolUseFailure']) o(`classic.${ev}`, async () => ({}))
  return w
}

const sent = (w: { reqs: Req[] }, path: string) => w.reqs.filter(r => r.path === path).map(r => r.body)
const start = ($: Engine) => $.session.start({ cwd: '/srv/www/test', surface: 'terminal', isInteractive: true })

test('the three Waiting On You tools are listed up front, tell Claude what goes where, and answer with no permission check', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on, path => (path === ADD_PATH ? { json: { events: 3, ok: true, id: 'w3', text: ADDED } } : path === LIST_PATH ? { json: { events: 3, ok: true, text: LISTED } } : undefined))
  await start($)
  const tool = (name: string) => w.tools.find(t => t.name === name)!
  expect(['waiting_on_you_add', 'waiting_on_you_update', 'waiting_on_you_list'].map(n => tool(n).isDeferred)).toEqual([false, false, false])
  const add = tool('waiting_on_you_add')
  expect(String(add.description)).toContain('Put EVERY web address in urls, the exact numbered steps in steps, and a plain-words explanation of what to do and why in details')
  expect(String(add.description)).toContain('Still mention it in your reply.')
  const schema = add.inputSchema as { required: string[]; additionalProperties: boolean; properties: Record<string, { type: string }> }
  expect(schema.required).toEqual(['title', 'details'])
  expect(schema.additionalProperties).toBe(false)
  expect(Object.entries(schema.properties).map(([k, v]) => [k, v.type])).toEqual([['title', 'string'], ['details', 'string'], ['urls', 'array'], ['steps', 'array']])
  // A refused task is settled by a rewrite or by closing it, never by an answer alone.
  expect(String(tool('waiting_on_you_update').description)).toContain('When they refused a task (their Refuse button, with their words on why or what to change), rewrite it the way they asked (title, details, urls, steps, with a one-line answer) or close it with done: true and a one-line answer saying why: an answer alone leaves it marked refused. A refused plan or checklist item is reworked in its own file, then answered.')
  const upd = tool('waiting_on_you_update').inputSchema as { required: string[]; properties: Record<string, { type: string }> }
  expect(upd.required).toEqual(['id'])
  expect(Object.keys(upd.properties)).toEqual(['id', 'answer', 'title', 'details', 'urls', 'steps', 'done'])
  expect(upd.properties.done.type).toBe('boolean')
  expect(tool('waiting_on_you_list').inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false })
  expect((await $.tool.call({ tool: ADD, title: 'Sign in to Play Console', details: 'It needs you.' })).result).toBe(ADDED)
  expect((await $.tool.call({ tool: LIST })).result).toBe(LISTED)
  expect(w.permission).toBe(0)
})

test('waiting_on_you_add sends only what was given; blanks are refused before CodeWorks is asked; its refusals come back as they are', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let a: Answer = { json: { events: 3, ok: true, id: 'w3', text: ADDED } }
  const w = world(on, path => (path === ADD_PATH ? a : undefined))
  const add = (input: Record<string, unknown>) => $.tool.call({ tool: ADD, ...input })
  const urls = [{ url: 'https://play.google.com/console', label: 'Play Console' }]
  expect((await add({ title: 'Sign in', details: 'Why: the upload needs you.', urls, steps: ['Open it', 'Sign in'] })).result).toBe(ADDED)
  expect((await add({ title: 'Buy the domain', details: 'x' })).result).toBe(ADDED)
  expect(sent(w, ADD_PATH)).toEqual([
    { sessionId: SID, title: 'Sign in', details: 'Why: the upload needs you.', urls, steps: ['Open it', 'Sign in'] },
    { sessionId: SID, title: 'Buy the domain', details: 'x' },
  ])
  const asked = w.reqs.length
  for (const input of [{ title: ' ', details: 'x' }, { title: 'x', details: '  ' }, { details: 'x' }, { title: 'x' }, { title: 7, details: 'x' }]) {
    expect((await add(input)).deny).toBe('Give a one-line title and the details.')
  }
  expect(w.reqs.length).toBe(asked)
  a = { status: 400, json: { error: '"ftp://x" isn\'t an http or https link; only those can go in links.' } }
  expect((await add({ title: 'x', details: 'x', urls: ['ftp://x'] })).deny).toBe('"ftp://x" isn\'t an http or https link; only those can go in links.')
  a = { status: 500, json: {} }
  expect((await add({ title: 'x', details: 'x' })).deny).toBe(`CodeWorks couldn't record the task (HTTP 500). Tell ${owner()} what they have to do in your reply instead, with the links and steps.`)
  a = 'down'
  expect((await add({ title: 'x', details: 'x' })).deny).toBe(`CodeWorks is not running, so the task wasn't recorded. Tell ${owner()} what they have to do in your reply instead, with the links and steps.`)
})

test('waiting_on_you_update sends the id and what was given; a blank id is refused', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let a: Answer = { json: { events: 3, ok: true, text: `Recorded: ${owner()} sees your answer under w3 in their Waiting On You window. Carry on with what you were doing.` } }
  const w = world(on, path => (path === UPDATE_PATH ? a : undefined))
  const update = (input: Record<string, unknown>) => $.tool.call({ tool: UPDATE, ...input })
  expect((await update({ id: ' w3 ', answer: 'Open **Settings**.' })).result).toContain('under w3')
  await update({ id: 'w3', done: true, steps: ['One'] })
  expect(sent(w, UPDATE_PATH)).toEqual([{ sessionId: SID, answer: 'Open **Settings**.', id: 'w3' }, { sessionId: SID, steps: ['One'], done: true, id: 'w3' }])
  const asked = w.reqs.length
  for (const input of [{ id: ' ', answer: 'x' }, { answer: 'x' }, { id: 3 }]) expect((await update(input)).deny).toBe('Give the task id.')
  expect(w.reqs.length).toBe(asked)
  a = { status: 404, json: { error: 'There is no task "w9" in this project\'s Waiting On You window. Open: w3.' } }
  expect((await update({ id: 'w9', answer: 'x' })).deny).toBe('There is no task "w9" in this project\'s Waiting On You window. Open: w3.')
})

test("waiting_on_you_list shows CodeWorks' text; a refusal comes back as it is, anything else says it couldn't show the list", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  let a: Answer = { json: { events: 3, ok: true, text: LISTED } }
  const w = world(on, path => (path === LIST_PATH ? a : undefined))
  const list = () => $.tool.call({ tool: LIST })
  expect((await list()).result).toBe(LISTED)
  expect(sent(w, LIST_PATH)).toEqual([{ sessionId: SID }])
  a = { status: 409, json: { error: "Waiting On You works in sessions of a CodeWorks project; this session isn't in one." } }
  expect((await list()).deny).toBe("Waiting On You works in sessions of a CodeWorks project; this session isn't in one.")
  a = { status: 401, json: { error: 'unauthorized' } }
  expect((await list()).deny).toBe(LIST_FAIL)
  a = 'down'
  expect((await list()).deny).toBe(LIST_FAIL)
})

test("the Waiting On You tools' own steps don't ask CodeWorks for Ask Claude's (and Waiting On You's) next words", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const w = world(on)
  for (const tool of [ADD, UPDATE, LIST]) await $.classic.PostToolUse({ tool_name: tool, tool_input: {}, tool_response: {}, tool_use_id: tool })
  expect(sent(w, NEXT)).toEqual([])
  await $.classic.PostToolUse({ tool_name: 'Bash', tool_input: {}, tool_response: {}, tool_use_id: 'b1' })
  expect(sent(w, NEXT)).toEqual([{ sessionId: SID, at: 'tool' }])
})

test('with no hook token the add tool says to tell the owner in the reply, without asking CodeWorks', async ($, on) => {
  mock.env(on, {})
  const w = world(on)
  expect((await $.tool.call({ tool: ADD, title: 'x', details: 'y' })).deny).toBe(`CodeWorks is not running, so the task wasn't recorded. Tell ${owner()} what they have to do in your reply instead, with the links and steps.`)
  expect(w.reqs).toEqual([])
})
