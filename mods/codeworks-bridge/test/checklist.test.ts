import { expect, mock, test } from 'claude-code/testing'
import { CHECK_EVERY_MS, QUIET_MS, REMIND_EVERY_MS, changesFiles, checklistLine, fmtMin, isReadOnlyCommand, mayRemind, midTurn, midTurnText, needsNudge, nudgeReasons, nudgeText, overEstimate, setOwner } from '../hooks/lib.ts'

setOwner('the owner')
const FILE = '/srv/www/test/.codeworks/task-sess1234.md'
/** A fixed afternoon for the tests that run on the mock clock. */
const T = Date.UTC(2026, 9, 12, 19, 0)
const MIN = 60_000

/**
 * CodeWorks beneath the plugin: /api/mod/checklist answers with `state` (changeable by the test); `asked` counts those
 * calls. With `hang` every request waits unanswered, as on a CodeWorks that can't start while systemd holds its port,
 * until the test calls the functions in `held`.
 */
function fakeCodeWorks(on: unknown, state: { value: Record<string, unknown>; asked?: number; hang?: boolean; held?: Array<() => void>; reminders?: Array<Record<string, unknown>> }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('fs.read', async (_$: unknown, e: { path: string }) => {
    if (e.path === '/.codeworks/owner.json') return { value: '{"name":"the owner"}' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.id', async () => ({ value: 'sess1234-aaaa' }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('session.cwd', async () => ({ value: '/srv/www/test' }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    if (path === '/api/mod/checklist') state.asked = (state.asked ?? 0) + 1
    if (path === '/api/mod/reminder') (state.reminders ??= []).push(e.init?.body ? JSON.parse(e.init.body) : {})
    const json = path === '/api/mod/checklist' ? state.value : { ok: true, events: 1 }
    const reply = { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
    if (state.hang) return new Promise(resolve => (state.held ??= []).push(() => resolve(reply)))
    return reply
  })
  // The engine beneath: the prompt enters as typed; no settings hooks, so the classic events answer with nothing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('prompt.submit', async (_$: unknown, e: { text: string }) => ({ text: e.text }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('classic.UserPromptSubmit', async () => ({}))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(on as any)('classic.Stop', async () => ({}))
  // Tools answer beneath the plugin as a session would.
  for (const ev of ['classic.PostToolUse', 'classic.PostToolUseFailure']) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(on as any)(ev, async () => ({}))
  }
}

/** A tool the main thread ran (a failed one counts too); `agent` makes it a subagent's. A Bash call runs `command`; `extra` adds envelope fields (permission_mode). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const used = (x: any, tool: string, agent?: string, failed = false, command = 'npm run build', extra: Record<string, unknown> = {}) => (failed ? x.classic.PostToolUseFailure : x.classic.PostToolUse)({ tool_name: tool, tool_input: tool === 'Bash' ? { command } : {}, tool_response: {}, tool_use_id: `t${Math.random()}`, error: 'x', ...(agent ? { agent_id: agent } : {}), ...extra })

/** The mid-turn reminder a tool call's result carried, if any. */
const reminder = (r: { additionalContext?: string[] }) => (r.additionalContext ?? []).find((s) => s.startsWith('CodeWorks:'))

/** The owner presses Enter as the engine raises it: prompt.submit (the turn it was typed into, if one ran), then the UserPromptSubmit hooks. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prompt = async (x: any, text: string, turnId?: string) => {
  await x.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...(turnId ? { turnId } : {}) })
  return x.classic.UserPromptSubmit({ prompt: text })
}

test('the checklist line says where the file is and how far it is', async () => {
  expect(checklistLine(null)).toBeNull()
  expect(checklistLine({ file: null })).toBeNull()
  expect(checklistLine({ file: FILE, exists: false })).toContain(`${FILE}, not written yet`)
  expect(checklistLine({ file: FILE, exists: true, done: 2, total: 5 })).toContain('2 of 5 steps ticked')
  expect(checklistLine({ file: FILE, exists: true, done: 5, total: 5 })).toContain('all 5 steps ticked')
  expect(checklistLine({ file: FILE, exists: true, done: 0, total: 0 })).toContain('no `- [ ]` steps')
  expect(checklistLine({ file: FILE, exists: false })).toContain('write the steps before you start, each with indented When/How/Who/ETA lines, and tick each as you finish it.')
})

test('the checklist line also says how long the running step has taken against its estimate, and which steps lack an ETA', async () => {
  const running = { n: 2, text: 'Add the route', workMin: 12, estimateMin: 10 }
  expect(checklistLine({ file: FILE, exists: true, done: 1, total: 4, mtime: 1, running, missing: 2 }))
    .toContain(`${FILE}, 1 of 4 steps ticked; step 2 running 12 min (estimated 10 min); 2 open steps have no ETA line. the owner follows it`)
  expect(checklistLine({ file: FILE, exists: true, done: 0, total: 3, mtime: 1, running: { ...running, n: 1, workMin: 75, estimateMin: null }, missing: 1 }))
    .toContain('0 of 3 steps ticked; step 1 running 1 h 15 min; 1 open step has no ETA line. the owner')
  // Nothing to add: the line reads as before.
  expect(checklistLine({ file: FILE, exists: true, done: 2, total: 5, mtime: 1, running: null, missing: 0 })).toContain(`${FILE}, 2 of 5 steps ticked. the owner follows it`)
  // Only for a file that counts; a malformed running step is left out.
  expect(checklistLine({ file: FILE, exists: false, running, missing: 3 })).toContain(`${FILE}, not written yet. the owner`)
  expect(checklistLine({ file: FILE, exists: true, done: 1, total: 4, mtime: 1, running: { n: 2, text: 'x', workMin: Number.NaN, estimateMin: 5 } })).toContain('1 of 4 steps ticked. the owner')
})

test('minutes in words, and when a step counts as past its estimate', async () => {
  expect([0, 25, 59, 60, 65, 120, 135].map(fmtMin)).toEqual(['0 min', '25 min', '59 min', '1 h', '1 h 5 min', '2 h', '2 h 15 min'])
  expect(overEstimate(15, 10)).toBe(false) // 10 + 5 minutes
  expect(overEstimate(16, 10)).toBe(true)
  expect(overEstimate(90, 60)).toBe(false) // 60 + half of it
  expect(overEstimate(91, 60)).toBe(true)
  expect(overEstimate(7, 2)).toBe(false) // never under 5 minutes over
  expect(overEstimate(8, 2)).toBe(true)
})

test('mayRemind: a working turn 10 minutes old; CodeWorks asked once a minute at most, Claude reminded once every 10 minutes', async () => {
  const t = { calls: 4, changed: true, turnStart: T }
  const at = T + QUIET_MS
  expect(mayRemind(t, at - 1)).toBe(false) // too early in the turn
  expect(mayRemind(t, at)).toBe(true)
  expect(mayRemind({ ...t, calls: 3 }, at)).toBe(false) // a quick turn
  expect(mayRemind({ ...t, changed: false }, at)).toBe(false) // it only read things
  expect(mayRemind({ ...t, mode: 'plan' }, at)).toBe(false) // it can't write the file
  expect(mayRemind({ ...t, mode: 'acceptEdits' }, at)).toBe(true)
  expect(mayRemind({ ...t, lastCheck: at - 30_000 }, at)).toBe(false) // asked half a minute ago
  expect(mayRemind({ ...t, lastCheck: at - CHECK_EVERY_MS }, at)).toBe(true)
  expect(mayRemind({ ...t, remindedAt: at - 5 * MIN }, at + 5 * MIN - 1)).toBe(false) // reminded under 10 minutes ago
  expect(mayRemind({ ...t, remindedAt: at }, at + REMIND_EVERY_MS)).toBe(true)
})

test('the mid-turn reminder: not written, quiet, past its estimate, both, or nothing to say', async () => {
  const t = { calls: 8, changed: true, turnStart: T }
  const now = T + 12 * MIN
  expect(midTurnText(null, t, now)).toBeNull()
  expect(midTurnText({ file: null }, t, now)).toBeNull() // not a CodeWorks-started session
  expect(midTurnText({ file: FILE, exists: false }, t, now)).toBe(`CodeWorks: you have worked 12 min this turn and your step checklist ${FILE} isn't written yet. If this task has more than one step, write it now: each step as \`- [ ] step\` with indented When/How/Who/ETA lines. the owner follows it in the To-do & plan window.`)
  expect(midTurnText({ file: FILE, exists: true, done: 0, total: 0, mtime: T }, t, now)).toContain(`your step checklist ${FILE} has no \`- [ ]\` steps yet. If this task`)
  // Quiet: unchanged for 10 minutes or more of this turn (from the turn's start when it was written before it).
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: T - 3_600_000 }, t, now)).toBe(`CodeWorks: your step checklist ${FILE} hasn't changed for 12 min while you worked (1 of 3 steps ticked). Tick each step you have finished (\`- [x]\`), and correct the When/How/Who/ETA lines of the steps ahead if the plan changed.`)
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: T + MIN }, t, now)).toContain("hasn't changed for 11 min")
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: now - 4 * MIN }, t, now)).toBeNull() // ticked 4 minutes ago
  // Everything ticked and still working: new work the list doesn't show.
  expect(midTurnText({ file: FILE, exists: true, done: 3, total: 3, mtime: T - MIN }, t, now)).toBe(`CodeWorks: your step checklist ${FILE} has all 3 steps ticked, and you have worked 12 min since it last changed. If you are on a new task with more than one step, replace the file with its steps, each with indented When/How/Who/ETA lines.`)
  // The running step well past its estimate (12 min of work on a 5 min step).
  const running = { n: 2, text: 'Add the route', workMin: 12, estimateMin: 5 }
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: now - MIN, running }, t, now)).toBe('CodeWorks: step 2 ("Add the route") has been running 12 min (estimated 5 min). If it is done, tick it; if it needs longer, update its ETA line so the owner sees a true estimate.')
  // Both, in one message.
  const both = midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: T - MIN, running }, t, now) ?? ''
  expect(both.startsWith(`CodeWorks: your step checklist ${FILE} hasn't changed for 12 min`)).toBe(true)
  expect(both).toContain('if the plan changed. Also, step 2 ("Add the route") has been running 12 min (estimated 5 min).')
  // Within its estimate, or with none: nothing to say.
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: now - MIN, running: { ...running, estimateMin: 10 } }, t, now)).toBeNull()
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: now - MIN, running: { ...running, estimateMin: null } }, t, now)).toBeNull()
  // A long step is cut to 80 characters.
  expect(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: now, running: { ...running, text: 'x'.repeat(200) } }, t, now)).toContain(`step 2 ("${'x'.repeat(79)}…") has been running`)
})

test('the end-of-turn check: only a working turn that left the checklist untouched', async () => {
  const t = { calls: 6, changed: true, turnStart: 1000 }
  expect(needsNudge(t, { file: FILE, exists: false })).toBe(true)
  expect(needsNudge(t, { file: FILE, exists: true, mtime: 500 })).toBe(true) // written before this turn
  expect(needsNudge(t, { file: FILE, exists: true, mtime: 1500 })).toBe(false) // updated this turn
  expect(needsNudge({ ...t, changed: false }, { file: FILE, exists: false })).toBe(false) // only read things
  expect(needsNudge({ ...t, calls: 2 }, { file: FILE, exists: false })).toBe(false) // a quick turn
  expect(needsNudge(t, { file: null })).toBe(false) // not a CodeWorks-started session
  expect(needsNudge({ ...t, mode: 'plan' }, { file: FILE, exists: false })).toBe(false) // plan mode can't write it
  expect(needsNudge({ ...t, mode: 'acceptEdits' }, { file: FILE, exists: false })).toBe(true)
  expect(nudgeText(FILE)).toContain(FILE)
  expect(nudgeText(FILE)).toContain('(`- [ ] step`, each with indented When/How/Who/ETA lines, ticked `- [x]` as done)')
  expect(nudgeText(FILE)).not.toContain('changed files')
})

test("each prompt carries the checklist's state", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  fakeCodeWorks(on, { value: { file: FILE, exists: true, done: 1, total: 3, mtime: 1 } })
  const r = await prompt($, 'fix the header')
  expect((r.additionalContext ?? []).join('\n')).toContain(`${FILE}, 1 of 3 steps ticked`)
})

test('a turn that edited files without touching the checklist is sent back once', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const state = { value: { file: FILE, exists: false } as Record<string, unknown> }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'build the page')
  for (const tool of ['Read', 'Read', 'Edit', 'Bash']) await used(x, tool)
  const first = await x.classic.Stop({ stop_hook_active: false })
  expect(first.block).toContain(FILE)
  const again = await x.classic.Stop({ stop_hook_active: true })
  expect(again.block).toBeUndefined()
  // Next prompt: the checklist was written during the turn, so no nudge.
  await prompt(x, 'next')
  for (const tool of ['Read', 'Edit', 'Edit', 'Edit']) await used(x, tool)
  state.value = { file: FILE, exists: true, done: 1, total: 2, mtime: Date.now() + 1000 }
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
})

test('a turn that only read things, or a session CodeWorks did not start, is never sent back', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const state = { value: { file: FILE, exists: false } as Record<string, unknown> }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'what does this do?')
  for (let i = 0; i < 6; i++) await used(x, 'Read')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
  state.value = { file: null }
  await prompt(x, 'edit')
  for (let i = 0; i < 6; i++) await used(x, 'Edit')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
})

test("a subagent's edits don't count as the main thread's work; failed tool calls do", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  fakeCodeWorks(on, { value: { file: FILE, exists: false } })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'review it')
  for (let i = 0; i < 6; i++) await used(x, 'Edit', 'agent-1')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
  await prompt(x, 'fix it')
  for (let i = 0; i < 4; i++) await used(x, 'Bash', undefined, true)
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toContain(FILE)
})

test('Bash counts as a change only when the command does not clearly just read', async () => {
  for (const c of [
    'ls -la', 'cat a.ts | head -40', 'grep -rn "a|b" src', "sed -n '1,80p' x.ts", 'git status --short', 'git -C /srv/www/x log --oneline -5',
    'git diff HEAD~1 -- src', 'cd server && ls', 'find . -name "*.ts" | xargs grep -l foo', 'wc -l a b 2>/dev/null', 'cat x 2>&1 | tail',
    'rg foo # a comment > here', "echo 'a > b; rm x'", 'git branch -a', 'ls >/dev/null', 'ps aux | grep claude',
  ]) expect(isReadOnlyCommand(c), c).toBe(true)
  for (const c of [
    'rm -rf x', 'echo hi > a.txt', 'cat a >> b', 'ls; touch x', 'git commit -m x', 'git checkout -- .', 'git branch new', 'git -c core.pager=x log',
    "sed -i 's/a/b/' f", "sed 's/a/b/' f", "sed -n 's/a/b/w out' f", 'find . -delete', 'find . -exec rm {} \\;', 'cat $(ls)', 'ls `pwd`', 'echo "$(rm x)"',
    'npm test', 'sort -o out in', 'ls | tee out', 'xargs rm', 'diff <(ls a) <(ls b)', "echo 'unclosed", 'ls &> out', 'git diff --output=x',
    // programs a read command can be told to run, and files it can be told to write (the Learning dial's review):
    'rg --pre ./x foo', 'rg --pre=./x foo', 'rg --pre-glob "*.x" foo', 'sort --compress-program=sh in', 'sort -T /tmp in', 'sort -uT /tmp in', 'sort --temporary-directory=/tmp in',
    'git grep -O foo', 'git grep -nO foo', 'git grep --open-files-in-pager=sh foo', "sed -n 's/a/b/gw out' f", "sed -n 's/a/b/e' f", "sed -n '/x/w out' f", "sed -n 'W out' f", "sed -n -f s.sed f",
  ]) expect(isReadOnlyCommand(c), c).toBe(false)
  for (const c of ["sed -ne 's/a/b/gw out' -e p f", "sed -n -e p -e 's/a/b/w out' f", "sed -n --expression='W out' f"]) expect(isReadOnlyCommand(c), c).toBe(false)
  // a path or a word that merely looks like a command is not a script; --pretty is not --pre
  for (const c of ["sed -n 1p logs/a/b/web.txt", "sed -n '1,3p' src/s/x/y/w.txt", 'rg --pretty foo', "sed -n -e p logs/a/b/e.txt"]) expect(isReadOnlyCommand(c), c).toBe(true)
  for (const c of ["sed -n 's/a/b/gp' f", "sed -n '/error/p' f", 'rg -n foo src', 'sort -u in', 'git grep -n foo']) expect(isReadOnlyCommand(c), c).toBe(true)
  expect(changesFiles('Edit', {})).toBe(true)
  expect(changesFiles('Read', {})).toBe(false)
  expect(changesFiles('Bash', { command: 'git log' })).toBe(false)
  expect(changesFiles('Bash', { command: 'git push' })).toBe(true)
  expect(changesFiles('Bash', {})).toBe(true) // no command to judge: counted
})

test('an investigation turn (read-only Bash) is never sent back, nor a turn still in plan mode', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const state = { value: { file: FILE, exists: false } as Record<string, unknown> }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'why does X fail?')
  for (const c of ['git log -5', 'grep -rn X src', 'cat src/x.ts', "sed -n '1,40p' src/y.ts"]) await used(x, 'Bash', undefined, false, c)
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
  await prompt(x, 'plan the change')
  for (let i = 0; i < 6; i++) await used(x, 'Bash', undefined, false, 'npm run build')
  expect((await x.classic.Stop({ stop_hook_active: false, permission_mode: 'plan' })).block).toBeUndefined()
})

test('a prompt typed while Claude works does not restart the turn it was typed into', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const state = { value: { file: FILE, exists: false } as Record<string, unknown> }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'build it')
  for (const tool of ['Edit', 'Edit']) await used(x, tool)
  state.value = { file: FILE, exists: true, done: 1, total: 3, mtime: Date.now() + 1000 } // ticked early in the turn
  await new Promise(r => setTimeout(r, 40))
  await prompt(x, 'also do Y', 'turn-1') // typed over the running turn
  for (const tool of ['Edit', 'Edit', 'Bash']) await used(x, tool)
  // The checklist was updated after this turn began: no nudge (a reset at the follow-up would have made it look stale).
  state.value = { ...state.value, mtime: Date.now() - 20 }
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined()
  // An idle prompt starts a new turn: the checklist is now older than the turn, so four edits get the nudge.
  await new Promise(r => setTimeout(r, 5))
  await prompt(x, 'next')
  for (let i = 0; i < 4; i++) await used(x, 'Edit')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toContain(FILE)
})

test('a quick turn ends without asking CodeWorks anything', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const state: { value: Record<string, unknown>; asked?: number } = { value: { file: FILE, exists: false } }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'hi')
  const before = state.asked ?? 0
  await used(x, 'Read')
  await x.classic.Stop({ stop_hook_active: false })
  expect(state.asked ?? 0).toBe(before)
})

test('a turn that ends starts the count afresh, so a queued prompt run as the next turn does not inherit it', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  fakeCodeWorks(on, { value: { file: FILE, exists: false } })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'small fix')
  for (let i = 0; i < 3; i++) await used(x, 'Edit')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined() // a quick turn
  // A follow-up typed during that turn (it carried the turn's id) runs as its own turn: no idle prompt.submit.
  await used(x, 'Edit')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toBeUndefined() // one call, not four
  // After a nudge, the turn Claude takes to answer it ends the count too.
  await prompt(x, 'build it')
  for (let i = 0; i < 4; i++) await used(x, 'Edit')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toContain(FILE)
  expect((await x.classic.Stop({ stop_hook_active: true })).block).toBeUndefined()
  for (let i = 0; i < 4; i++) await used(x, 'Edit')
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toContain(FILE) // a fresh turn may be nudged again
})

test('mid-turn: 10 minutes into a working turn, the next tool call carries one reminder; the one after does not', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on, { now: T })
  const state: { value: Record<string, unknown>; asked?: number } = { value: { file: FILE, exists: true, done: 1, total: 3, mtime: T - MIN } }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'build the page')
  expect(state.asked).toBe(1) // the prompt's line
  for (const tool of ['Read', 'Edit', 'Edit', 'Bash']) expect(reminder(await used(x, tool))).toBeUndefined()
  expect(state.asked).toBe(1) // too early in the turn to ask
  await clock.advance(11 * MIN)
  expect(reminder(await used(x, 'Edit'))).toBe(`CodeWorks: your step checklist ${FILE} hasn't changed for 11 min while you worked (1 of 3 steps ticked). Tick each step you have finished (\`- [x]\`), and correct the When/How/Who/ETA lines of the steps ahead if the plan changed.`)
  expect(reminder(await used(x, 'Edit'))).toBeUndefined() // the one after
  await clock.advance(5 * MIN)
  expect(reminder(await used(x, 'Edit'))).toBeUndefined() // under 10 minutes since the reminder
  expect(state.asked).toBe(2) // asked once for both
  await clock.advance(5 * MIN)
  expect(reminder(await used(x, 'Edit'))).toContain("hasn't changed for 21 min") // 10 minutes on, still unchanged: again
  // Ticked meanwhile: CodeWorks is asked, there is nothing to say, and it isn't asked again within the minute.
  await clock.advance(10 * MIN)
  state.value = { ...state.value, done: 2, mtime: clock.now() - 2 * MIN }
  expect(reminder(await used(x, 'Edit'))).toBeUndefined()
  const asked = state.asked
  expect(reminder(await used(x, 'Edit'))).toBeUndefined()
  expect(state.asked).toBe(asked)
  await clock.advance(CHECK_EVERY_MS)
  await used(x, 'Edit')
  expect(state.asked).toBe((asked ?? 0) + 1)
  // A new turn starts the clock afresh.
  await x.classic.Stop({ stop_hook_active: false })
  await prompt(x, 'next')
  for (let i = 0; i < 5; i++) expect(reminder(await used(x, 'Edit'))).toBeUndefined()
})

test('mid-turn: never for a subagent, never in plan mode, and an unwritten checklist is asked for', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on, { now: T })
  const state: { value: Record<string, unknown>; asked?: number } = { value: { file: FILE, exists: false } }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'build it')
  for (let i = 0; i < 4; i++) await used(x, 'Edit')
  await clock.advance(11 * MIN)
  const asked = state.asked
  expect(reminder(await used(x, 'Edit', 'agent-1'))).toBeUndefined() // a subagent's call
  expect(reminder(await used(x, 'Bash', undefined, false, 'npm test', { permission_mode: 'plan' }))).toBeUndefined()
  expect(state.asked).toBe(asked) // neither asked CodeWorks
  expect(reminder(await used(x, 'Edit', undefined, false, undefined, { permission_mode: 'acceptEdits' }))).toBe(`CodeWorks: you have worked 11 min this turn and your step checklist ${FILE} isn't written yet. If this task has more than one step, write it now: each step as \`- [ ] step\` with indented When/How/Who/ETA lines. the owner follows it in the To-do & plan window.`)
})

test('mid-turn: a step well past its estimate is pointed out, and the prompt line shows it', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on, { now: T })
  const running = { n: 2, text: 'Write the tests', workMin: 40, estimateMin: 10 }
  const state: { value: Record<string, unknown>; asked?: number } = { value: { file: FILE, exists: true, done: 1, total: 3, mtime: T - MIN, running, missing: 1 } }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  const line = (await prompt(x, 'carry on')).additionalContext?.join('\n') ?? ''
  expect(line).toContain(`${FILE}, 1 of 3 steps ticked; step 2 running 40 min (estimated 10 min); 1 open step has no ETA line.`)
  for (let i = 0; i < 4; i++) await used(x, 'Edit')
  await clock.advance(11 * MIN)
  state.value = { ...state.value, mtime: clock.now() - 3 * MIN, running: { ...running, workMin: 51 } } // the list moved, the step didn't
  expect(reminder(await used(x, 'Edit'))).toBe('CodeWorks: step 2 ("Write the tests") has been running 51 min (estimated 10 min). If it is done, tick it; if it needs longer, update its ETA line so the owner sees a true estimate.')
})

test("a CodeWorks that takes the connection but never answers (it can't start; systemd holds its port) holds each moment a bounded time", async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on, { now: T })
  const state: { value: Record<string, unknown>; hang?: boolean; held?: Array<() => void> } = { value: { file: FILE, exists: false }, hang: true }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  /** Run `act` while CodeWorks stays silent, moving the engine's clock 100 ms at a time: what it answered, how long it took. */
  const timed = async <R>(act: () => Promise<R>): Promise<{ ms: number; r: R | undefined }> => {
    const start = clock.now()
    let out: { r: R } | undefined
    void act().then(r => { out = { r } })
    await clock.settle()
    while (!out && clock.now() - start < 60_000) await clock.advance(100)
    return { ms: clock.now() - start, r: out?.r }
  }
  // A prompt: 1.5 s for the checklist, then Ask Claude's own 1.5 s; it goes on without the checklist's line.
  const p = await timed(() => prompt(x, 'build the page'))
  expect(p.ms).toBe(3_000)
  expect((p.r?.additionalContext ?? []).join('\n')).not.toContain(FILE)
  // Each step: Ask Claude's 1.5 s; the one that also asks for the mid-turn check (a working turn 10 minutes old): 3 s.
  for (const tool of ['Read', 'Edit', 'Edit', 'Bash']) expect((await timed(() => used(x, tool))).ms).toBe(1_500)
  await clock.advance(11 * MIN)
  const mid = await timed(() => used(x, 'Edit'))
  expect(mid.ms).toBe(3_000)
  expect(reminder(mid.r ?? {})).toBeUndefined()
  // The end of a working turn: 5 s for the checklist's nudge, then Ask Claude's own 5 s; the turn ends.
  const end = await timed(() => x.classic.Stop({ stop_hook_active: false }))
  expect(end.ms).toBe(10_000)
  expect((end.r as { block?: string } | undefined)?.block).toBeUndefined()
  for (const go of state.held?.splice(0) ?? []) go()
})

test('each reminder also has its reasons in short plain words, for CodeWorks to keep (the To-do & plan track record)', async () => {
  const t = { calls: 8, changed: true, turnStart: T }
  const now = T + 12 * MIN
  expect(midTurn({ file: null }, t, now)).toBeNull()
  expect(midTurn({ file: FILE, exists: false }, t, now)?.reasons).toEqual(["The checklist wasn't written after 12 min of work this turn"])
  expect(midTurn({ file: FILE, exists: true, done: 0, total: 0, mtime: T }, t, now)?.reasons).toEqual(['The checklist had no steps after 12 min of work this turn'])
  expect(midTurn({ file: FILE, exists: true, done: 3, total: 3, mtime: T - MIN }, t, now)?.reasons).toEqual(['All 3 steps were ticked, but work went on for 12 min without a new list'])
  const running = { n: 2, text: 'Add the route', workMin: 12, estimateMin: 5 }
  const both = midTurn({ file: FILE, exists: true, done: 1, total: 3, mtime: T - MIN, running }, t, now)
  expect(both?.reasons).toEqual(["The checklist hadn't changed for 12 min of work (1 of 3 steps ticked)", 'Step 2 ("Add the route") had run 12 min, estimated 5 min'])
  expect(both?.text).toBe(midTurnText({ file: FILE, exists: true, done: 1, total: 3, mtime: T - MIN, running }, t, now))
  expect(midTurn({ file: FILE, exists: true, done: 1, total: 3, mtime: now - MIN }, t, now)).toBeNull()
  expect(nudgeReasons({ file: FILE, exists: false })).toEqual(["The turn changed files but the checklist wasn't written"])
  expect(nudgeReasons({ file: FILE, exists: true, mtime: 1 })).toEqual(["The turn changed files but didn't update the checklist"])
})

test('CodeWorks is told of each reminder Claude gets (mid-turn and the end-of-turn nudge), and of nothing else', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on, { now: T })
  const state: { value: Record<string, unknown>; asked?: number; reminders?: Array<Record<string, unknown>> } = { value: { file: FILE, exists: true, done: 1, total: 3, mtime: T - MIN } }
  fakeCodeWorks(on, state)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = $ as any
  await prompt(x, 'build the page')
  for (const tool of ['Read', 'Edit', 'Edit', 'Bash']) await used(x, tool)
  expect(state.reminders).toBeUndefined() // the prompt's line and quiet tool calls are not reminders
  await clock.advance(11 * MIN)
  expect(reminder(await used(x, 'Edit'))).toContain("hasn't changed for 11 min")
  await used(x, 'Edit') // no reminder: nothing told
  expect(state.reminders).toEqual([{ sessionId: 'sess1234-aaaa', kind: 'mid-turn', reasons: ["The checklist hadn't changed for 11 min of work (1 of 3 steps ticked)"] }])
  // The end of the turn, which left the checklist untouched: sent back once, and CodeWorks is told.
  expect((await x.classic.Stop({ stop_hook_active: false })).block).toContain(FILE)
  await new Promise(r => setTimeout(r, 0)) // the report isn't waited for (noteReminder): let it reach CodeWorks
  expect(state.reminders?.[1]).toEqual({ sessionId: 'sess1234-aaaa', kind: 'end-of-turn', reasons: ["The turn changed files but didn't update the checklist"] })
  expect((await x.classic.Stop({ stop_hook_active: true })).block).toBeUndefined()
  expect(state.reminders).toHaveLength(2)
})
