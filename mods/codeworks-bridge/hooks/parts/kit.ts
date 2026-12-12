import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { BASE, keyInHeader } from '../lib.ts'

/**
 * The bridge parts' kit: the types every part file uses, and the few calls a part
 * needs to talk to CodeWorks. A part imports these by name (`import { call, isOn } from './kit.ts'`): the engine follows
 * `$` and `on` only into functions named at the top of a file or imported by name from the mod's own files, never into
 * one reached through an object, so the kit is a set of functions, not an object handed to each part.
 *
 * A part file (hooks/parts/<name>.ts, or hooks/homeParts/<name>.ts for one the clean edition leaves out):
 *
 *   import type { On } from 'claude-code'
 *   import { call, isOn, type BridgePart } from './kit.ts'          (homeParts: '../parts/kit.ts')
 *   export const part: BridgePart = { id: 'my-part', feature: 'my-feature', order: 400 }
 *   export function register(on: On): void {
 *     on('classic.Stop', { stop_hook_active: [true, false] }, async ($, e, next) => {
 *       const r = await next(e)                                  (Stop and PostToolUse chain: always call next, pass
 *       if (!(await isOn($, part.feature))) return r              on what it returns)
 *       ...
 *     })
 *   }
 *
 * and one import line and one call line in its list (parts/index.ts or homeParts/index.ts). A part with `feature` does
 * nothing while that feature is off: every hook of it asks isOn first and passes the event on unchanged when it says no,
 * and it registers its hooks itself (never hands `on` to another function), so the list check can count them.
 *
 * Matchers: the engine refuses a second hook of one mod on the same event with the same matcher, and then the whole mod
 * fails to load. Each hook's matcher must be one no other hook of the mod uses on that event (scripts/bridge-parts.ts
 * check refuses two alike). Where `{}` (none) and `{ hook_event_name: 'Stop' }` are taken, as on classic.Stop, add a
 * field of the event with every value it can take, such as `{ stop_hook_active: [true, false] }`, or combine fields
 * (`{ hook_event_name: 'Stop', stop_hook_active: [true, false] }`): each still matches every event, and all of them run,
 * in registration order.
 */

/** One bridge part: who it is, the feature it belongs to (none: always on), and where its hooks stand. */
export type BridgePart = {
  /** Its file's name, lower case with dashes: "ask-claude" for parts/askClaude.ts. */
  id: string
  /** The CodeWorks feature it belongs to (server/src/features/<id>/): it does nothing while that feature is off. */
  feature?: string
  /**
   * Where its hooks stand among the others': lowest first, ties by id. Registrations nest in order, the first
   * outermost: its hooks run around those of every part after it. Ask Claude 100, Artifacts 200, the core of the mod
   * 300; a new part takes 400 or more unless it must wrap an earlier one (say why in a comment beside it).
   */
  order: number
}

/** The kit's calls, as one type (a part imports each by name). */
export type BridgeKit = {
  call: typeof call
  withTimeout: typeof withTimeout
  isOn: typeof isOn
  isOnNow: typeof isOnNow
}

/** The status band's state (the core part draws it; every call here keeps it). Each file that reads or writes it
 *  makes its own atom of the same plugin and key: the engine reads state only through an atom of the file that uses it. */
const status = atom({ plugin: 'codeworks-bridge', key: 'status' } as const, null)

/**
 * This session's CodeWorks key: the key file of the pane CodeWorks started it in
 * (CODEWORKS_KEY_FILE), else the shared key (CODEWORKS_HOOK_TOKEN). '' when there is neither. Never throws.
 */
export async function keyOf($: EngineInterface): Promise<string> {
  try {
    const file = await $.env.get('CODEWORKS_KEY_FILE')
    if (file) return keyInHeader(await $.fs.read(file)) ?? ''
    return (await $.env.get('CODEWORKS_HOOK_TOKEN')) || ''
  } catch { return '' }
}

/** How often an unanswered feature list is asked for again. */
export const ASK_EVERY_MS = 30_000
/** How often an answered list is asked for again, so a feature turned off reaches parts that never call its routes. */
export const REFRESH_MS = 5 * 60_000
/** The longest isOn waits for an ask already on its way while the list is unanswered (a hook's own short wait). */
export const WAIT_MS = 1_500
/** The longest an ask for the feature list waits (nothing waits on it longer than WAIT_MS). */
const FEATURES_MS = 10_000
/** The marker on the loader's 404 for a feature that is off: `x-codeworks-feature-off: <id>`, and `featureOff: '<id>'`
 *  in the body `{ error: 'Not found', featureOff: '<id>' }`. */
export const FEATURE_OFF_HEADER = 'x-codeworks-feature-off'

/**
 * What this session knows of CodeWorks' features: the list CodeWorks gave (`POST /api/mod/features`), or none yet, and
 * the features turned off since. Plain state with no `$`, so its rules are tested on their own (test/parts.test.ts).
 */
export class FeatureList {
  /** The features on, as CodeWorks first answered less any turned off since; null until it has answered. */
  private on: Set<string> | null = null
  /** When the list was last asked for (the engine's clock). */
  private askedAt = Number.NEGATIVE_INFINITY

  /** Note an ask made at `now`. */
  asked(now: number): void { this.askedAt = now }
  /**
   * Take CodeWorks' reply (`{ on: string[] }`); anything else leaves the list as it was ('not a list'). The first answer
   * sets the list; a later one only takes features off it (one turned on reaches sessions started after that, never this
   * one). A later answer that would take off every feature still on is skipped ('all off'): more likely a CodeWorks
   * starting up again than an owner who turned everything off at once, and the next ask, or a feature's own marked 404,
   * still turns them off. Says what it did ('taken').
   */
  answer(reply: unknown): 'taken' | 'not a list' | 'all off' {
    const on = reply && typeof reply === 'object' ? (reply as { on?: unknown }).on : undefined
    if (!Array.isArray(on)) return 'not a list'
    const now = new Set(on.filter((x): x is string => typeof x === 'string'))
    if (this.on === null) { this.on = now; return 'taken' }
    const kept = [...this.on].filter(id => now.has(id))
    if (this.on.size > 0 && kept.length === 0) return 'all off'
    this.on = new Set(kept)
    return 'taken'
  }
  /** Whether the list was answered. */
  answered(): boolean { return this.on !== null }
  /** Whether a feature is on; no feature (a part that belongs to none) is always on. */
  isOn(featureId: string | undefined): boolean {
    if (!featureId) return true
    return !!this.on?.has(featureId)
  }
  /** Whether to ask for the list (again) at `now`: every ASK_EVERY_MS while unanswered, every REFRESH_MS after. */
  shouldAsk(now: number): boolean { return now - this.askedAt >= (this.on === null ? ASK_EVERY_MS : REFRESH_MS) }
  /**
   * A reply from `path`: when it is the loader's "this feature is off" 404 for an on feature's own `/api/mod/<id>/...`
   * route (FEATURE_OFF_HEADER, or `featureOff: '<id>'` in the body), that feature is off from now on, and this says so
   * (true). Any other 404, such as a route's own "no such item", changes nothing.
   */
  offReply(path: string, status: number, json: Record<string, unknown>, headers?: Record<string, string>): boolean {
    if (status !== 404) return false
    const id = /^\/api\/mod\/([a-z][a-z0-9-]*)\/[^/?#]/.exec(path)?.[1]
    if (!id || !this.on?.has(id)) return false
    const header = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === FEATURE_OFF_HEADER)?.[1]
    if (json.featureOff !== id && header !== id) return false
    this.on.delete(id)
    return true
  }
}

/** This session's feature list (the mod's module state: a reload starts it afresh, and session.start asks again). */
const features = new FeatureList()

/**
 * Call a CodeWorks mod endpoint with this session's key (keyOf); records connected/disconnected in the band's state. A
 * hook that waits for it waits through withTimeout at most: a CodeWorks that can't start still takes the connection
 * (systemd holds its port) and never answers, and the engine's own limit is 30 s. The loader's marked 404 from an on
 * feature's own route (FeatureList.offReply) means CodeWorks turned that feature off: from then on isOn says so, and the
 * band is left alone. `opts.timeoutMs`: how long the fetch itself may take (the engine's default is 30 s, ten minutes at
 * most), for a route that does minutes of work (the Gemini tools).
 */
export async function call($: EngineInterface, path: string, body?: unknown, opts?: { timeoutMs?: number }): Promise<{ ok: boolean; json: Record<string, unknown>; status?: number }> {
  const token = await keyOf($)
  if (!token) {
    await update($, status, () => ({ connected: false, events: 0, error: 'no CodeWorks key' }))
    return { ok: false, json: { error: 'This session has no CodeWorks key (CODEWORKS_KEY_FILE / CODEWORKS_HOOK_TOKEN: install the CodeWorks hooks first)' } }
  }
  try {
    const r = await $.http.fetch(`${BASE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    })
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(r.text) } catch { /* not json */ }
    if (!r.ok) {
      if (features.offReply(path, r.status, json, r.headers)) return { ok: false, json, status: r.status }
      await update($, status, s => ({ connected: r.status !== 401, events: s?.events ?? 0, error: r.status === 401 ? 'bad token' : `HTTP ${r.status}` }))
      return { ok: false, json, status: r.status }
    }
    if (typeof json.events === 'number') {
      const events = json.events
      await update($, status, () => ({ connected: true, events, error: '' }))
    } else {
      await update($, status, s => ({ connected: true, events: (s?.events ?? 0) + 1, error: '' }))
    }
    return { ok: true, json }
  } catch {
    await update($, status, s => ({ connected: false, events: s?.events ?? 0, error: 'CodeWorks is not running' }))
    return { ok: false, json: { error: 'CodeWorks is not running' } }
  }
}

/** `p`'s value, or undefined when it fails or `ms` pass first (on the engine's clock; the timer goes when `p` settles). */
export function withTimeout<T>($: EngineInterface, p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    let timer: { cancel: () => void } | undefined
    try { timer = $.clock.after(ms, () => resolve(undefined)) } catch { /* no clock: wait for p alone */ }
    p.then(v => { timer?.cancel(); resolve(v) }, () => { timer?.cancel(); resolve(undefined) })
  })
}

/** Now, by the engine's clock ($.clock: a test's mock clock), or the process's own when that can't answer. Never throws. */
export async function nowMs($: EngineInterface): Promise<number> {
  try {
    const t = await $.clock.now()
    if (Number.isFinite(t)) return t
  } catch { /* no clock beneath: the process's own */ }
  return Date.now()
}

/** The ask on its way, if any: isOn waits for it (WAIT_MS at most) while the list is unanswered. */
let asking: Promise<void> | null = null

/**
 * Ask CodeWorks which features are on for this session (`POST /api/mod/features` `{ sessionId }` → `{ on: string[] }`).
 * The core part asks at session start; isOn asks again (every ASK_EVERY_MS while unanswered, every REFRESH_MS after).
 * One ask at a time. Quiet: no key, a CodeWorks that is down, slow or without the route leaves the band alone and the
 * list as it was. Never throws.
 */
export async function askFeatures($: EngineInterface): Promise<void> {
  if (asking) return asking
  const ask = async (): Promise<void> => {
    try {
      features.asked(await nowMs($))
      const token = await keyOf($)
      if (!token) return
      const sessionId = await $.session.id()
      const r = await withTimeout($, $.http.fetch(`${BASE}/api/mod/features`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      }), FEATURES_MS)
      if (r?.ok && features.answer(JSON.parse(r.text)) === 'all off') {
        $.ui.log('CodeWorks answered that no feature is on any more; the list is kept until the next ask (it may be starting up again)', { to: 'debug' })
      }
    } catch { /* unanswered: asked again later */ }
  }
  asking = ask().finally(() => { asking = null })
  return asking
}

/**
 * Whether a feature is on for this session (a part with no feature: always). Until CodeWorks has answered the list,
 * every feature counts as off: an ask already on its way is waited for (WAIT_MS at most), and the list is asked for
 * again at most every ASK_EVERY_MS, so no answer is never "off for life". Once answered, the list stands for the
 * session's life (a feature turned on reaches sessions started after that), except that a feature turned off leaves it:
 * by the loader's marked 404 from its own route, or by a later ask (every REFRESH_MS). Never throws.
 */
export async function isOn($: EngineInterface, featureId: string | undefined): Promise<boolean> {
  if (!featureId) return true
  try {
    if (features.shouldAsk(await nowMs($))) void askFeatures($)
    const pending = asking
    if (!features.answered() && pending) await withTimeout($, pending, WAIT_MS)
  } catch { /* off this time; asked again later */ }
  return features.isOn(featureId)
}

/**
 * isOn without waiting: whether a feature is on by what this session knows now, and false until CodeWorks has answered the
 * list (an ask is started when one is due, never waited for). For a hook on a path every tool call takes (PostToolUse), where
 * isOn's wait of up to WAIT_MS while the list is unanswered would slow each call of a session whose CodeWorks is not
 * answering. The cost: before the list is answered, such a hook does nothing. Everywhere else use isOn. Never throws.
 */
export async function isOnNow($: EngineInterface, featureId: string | undefined): Promise<boolean> {
  if (!featureId) return true
  try { if (features.shouldAsk(await nowMs($))) void askFeatures($) } catch { /* off this time; asked again later */ }
  return features.isOn(featureId)
}
