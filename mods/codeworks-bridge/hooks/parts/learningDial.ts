import type { On } from 'claude-code'

import { call, isOn, nowMs, withTimeout, type BridgePart } from './kit.ts'

/**
 * The Learning dial's refusals (server: server/src/features/learning-dial/). At the Coach and Off levels, before a tool
 * call that changes files (the edit tools, and every Bash command),
 * this part asks CodeWorks (/api/mod/learning-dial/check) and refuses the call with the reason it gives, or lets it go.
 * Every other level goes straight through. The shell command is judged by CodeWorks with the same reader (a call that only reads is
 * let through there; Off asks for every Bash call, so no command the reader does not know can slip past).
 *
 * To keep it cheap, CodeWorks' answer says whether the level enforces anything; while it does not, the part does not ask again
 * for LEVEL_MS. A level change then reaches a running session within that time (the style and note wait for a restart).
 * The hook sees a subagent's calls too (the tool hook fires for them), so a helper cannot do what the session may not.
 *
 * Fail shut only where it is known: once CodeWorks has said the level enforces, a call it cannot get an answer for is refused
 * ("try again"); with no answer ever, or the feature off, the call goes as it would have (a start is never refused, and a
 * CodeWorks that is not running does not stop a session). Not a lock: a shell command can write a file in ways no pattern sees.
 * The matcher is its own: the other PreToolUse parts' name only Bash. Order 380: before the risky-action approval (390).
 */
export const part: BridgePart = { id: 'learning-dial', feature: 'learning-dial', order: 380 }

/** How long a "nothing is enforced here" answer is trusted, and the longest the answer is waited for. */
export const LEVEL_MS = 30_000
export const ASK_MS = 10_000
const FAIL = "CodeWorks didn't answer the Learning level check for this change, so it was not made. Try again in a moment; if it keeps failing, tell the student."

/** What the part knows from the last answer: whether the level enforces anything, and when that was learnt. */
export type Seen = { enforce: boolean; at: number }
let seen: Seen | null = null

/** Whether the last answer still lets a call go without asking. */
export function mayGo(s: Seen | null, now: number): boolean {
  return !!s && !s.enforce && now - s.at < LEVEL_MS
}

export function register(on: On): void {
  on('classic.PreToolUse', { tool: /^(?:Edit|Write|MultiEdit|NotebookEdit|Bash)$/ }, async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const tool = typeof input.tool === 'string' ? input.tool : ''
    const command = typeof input.command === 'string' ? input.command : undefined
    if (!(await isOn($, part.feature))) return next(e) // waits (1.5 s at most) only while the list is unanswered: a Coach or Off session must not start with its first edits unchecked
    const now = await nowMs($)
    if (mayGo(seen, now)) return next(e)
    const file = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : undefined
    try {
      const sessionId = await $.session.id()
      const r = await withTimeout($, call($, '/api/mod/learning-dial/check', { sessionId, tool, path: file, command: command?.slice(0, 8000) }), ASK_MS)
      if (r?.ok) {
        seen = { enforce: r.json.enforce === true, at: now }
        if (r.json.action === 'deny') return { deny: typeof r.json.why === 'string' && r.json.why ? r.json.why : 'The Learning level for this project does not allow this change.' }
        return next(e)
      }
      if (r && !r.ok && r.json.featureOff === part.feature) return next(e)
      // The loader's refusal of the caller (a session it didn't start, or one not running): nothing is enforced for it, so don't ask again soon.
      if (r && !r.ok && r.status === 403 && !seen?.enforce) { seen = { enforce: false, at: now }; return next(e) }
      if (seen?.enforce) return { deny: FAIL }
    } catch { if (seen?.enforce) return { deny: FAIL } }
    return next(e)
  }).catch(() => (seen?.enforce ? { deny: FAIL } : undefined))
}
