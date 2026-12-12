import type { EngineInterface, On } from 'claude-code'

import { BASE, keyInHeader } from './lib.ts'

/**
 * Artifacts window: notices each publish of the built-in Artifact tool and sends the page, its supporting files and
 * its link to CodeWorks (`POST /api/mod/artifacts/publish`), which keeps every version per project
 * The hook only looks after the tool has answered; it never changes the result,
 * never waits for CodeWorks, and a failure anywhere leaves the session as it was. Nothing is logged: page content
 * never goes anywhere but that one request.
 */

/** Give up on CodeWorks after this long (the request is never waited for by the tool call). */
export const PUBLISH_MS = 30_000
/** At most this many supporting files per publish. */
export const MAX_FILES = 100
/** At most this much decoded file data per publish (a single file is capped at 4 MiB by the engine's file read). */
export const MAX_TOTAL_BYTES = 12 * 1024 * 1024
const PAGE_EXTENSIONS = ['.html', '.htm', '.md']
const SOURCE_COPIED = 'copied from another artifact on claude.ai'
const OUTSIDE = 'outside the project folder and the scratchpad'
const NOT_WRITTEN = 'not listed as written by the Artifact tool'
const CANT_KEEP = "name CodeWorks can't keep"
/** The longest published path, and the most segments in one, that CodeWorks keeps. */
export const MAX_NAME_CHARS = 200
export const MAX_NAME_SEGMENTS = 8

export type Skip = { path: string; why: string }
/** A file to read: where it is published, where it is on disk, and its media type when the call named one. */
export type FileRead = { path: string; source: string; contentType?: string }
export type FilePlan = { reads: FileRead[]; removed: string[]; skipped: Skip[] }
export type SentFile = { path: string; base64: string; contentType?: string }

type Loose = Record<string, unknown>
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** `p` as an absolute path: absolute stays, relative joins `base`; `.` and `..` segments are folded away. */
export function resolvePath(base: string, p: string): string {
  const joined = p.startsWith('/') ? p : `${base.replace(/\/+$/, '')}/${p}`
  const out: string[] = []
  for (const seg of joined.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return `/${out.join('/')}`
}

/** Claude's folder name for a directory: every character that is not a letter or digit becomes a dash. */
export const slugOf = (p: string): string => p.replace(/[^a-zA-Z0-9]/g, '-')

/** True when the absolute, already resolved path `real` is `root` or below it. */
export const isInside = (real: string, root: string): boolean => real === root || real.startsWith(root === '/' ? '/' : `${root}/`)

/**
 * The published paths the Artifact tool says it wrote or kept (`files_written`, `unchanged_files`, `new_files`: strings, `{ path, sha256 }` entries, or a map
 * path → sha256), without a leading `./` or `/`; undefined when the result lists none, so every named file may be read.
 */
export function writtenPaths(result: unknown): Set<string> | undefined {
  if (!isObject(result)) return undefined
  const names: string[] = []
  // files_written is what this publish wrote; unchanged_files and new_files (the tool's other two lists) are files it
  // kept as they were or added, which are just as much part of this version.
  for (const fw of [result.files_written, result.unchanged_files, result.new_files]) {
    if (Array.isArray(fw)) {
      for (const f of fw) {
        const n = typeof f === 'string' ? f : isObject(f) ? str(f.path) : undefined
        if (n) names.push(n)
      }
    } else if (isObject(fw)) names.push(...Object.keys(fw))
  }
  return names.length ? new Set(names.map(n => n.replace(/^(\.?\/)+/, ''))) : undefined
}

/**
 * A published path as CodeWorks will keep it: a leading `./` (repeated too) dropped. Undefined when it can't keep the name:
 * empty, absolute, with `..`, a backslash or a control character, over 200 characters or more than 8 segments.
 */
export function cleanPublishedPath(p: string): string | undefined {
  const name = p.replace(/^(\.\/+)+/, '')
  if (name === '' || name.startsWith('/') || name.includes('\\')) return undefined
  if (/[\u0000-\u001f\u007f]/.test(name)) return undefined
  // The store's own rule: no empty, `.` or `..` segment (so `a..b.css` is fine, `a/../b` and `a//b` are not).
  const segments = name.split('/')
  if (segments.some(x => x === '' || x === '.' || x === '..')) return undefined
  if (name.length > MAX_NAME_CHARS || segments.length > MAX_NAME_SEGMENTS) return undefined
  return name
}

/** UTF-8 size of a string, in bytes. */
export function utf8Size(text: string): number {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) as number
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
  }
  return n
}

/** The file name at the end of a path. */
export const baseName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? p

/** True for a call that publishes a page (or a typed create) and got a link back: not list/read/delete/open/pin/quickstart, not an asset upload, not a deny or an error. */
export function isPublish(e: unknown, r: unknown): boolean {
  if (!isObject(e) || !isObject(r)) return false
  const action = e.action ?? 'publish'
  if (action !== 'publish' || e.asset === true) return false
  if (r.deny !== undefined || r.isError === true) return false
  return isObject(r.result) && typeof r.result.url === 'string'
}

/** True when `file_path` names a page CodeWorks can show: .html, .htm or .md. */
export const isPageName = (p: string): boolean => PAGE_EXTENSIONS.some(x => p.toLowerCase().endsWith(x))

/**
 * What the call's `files` asks for: the files to read (array form `[{ path, contentType? }]`, where each path is both
 * the published path and the source; map form `{ published: source | { from, contentType? } | { artifact, path } | null }`),
 * the paths it removes (null) and the sources it can't read (another artifact's). Sources resolve against `root`
 * (itself against `cwd`), else `cwd`.
 */
export function planFiles(files: unknown, root: unknown, cwd: string): FilePlan {
  const plan: FilePlan = { reads: [], removed: [], skipped: [] }
  const rootDir = str(root) ? resolvePath(cwd, str(root) as string) : cwd
  const add = (path: string, source: string, contentType: unknown) => {
    const name = cleanPublishedPath(path)
    if (!name) { plan.skipped.push({ path, why: CANT_KEEP }); return }
    const ct = str(contentType)
    plan.reads.push({ path: name, source: resolvePath(rootDir, source), ...(ct ? { contentType: ct } : {}) })
  }
  if (Array.isArray(files)) {
    for (const f of files) {
      const path = isObject(f) ? str(f.path) : undefined
      if (path && isObject(f)) add(path, path, f.contentType)
    }
  } else if (isObject(files)) {
    for (const [path, v] of Object.entries(files)) {
      if (v === null) { const name = cleanPublishedPath(path); if (name) plan.removed.push(name) }
      else if (typeof v === 'string' && v) add(path, v, undefined)
      else if (isObject(v) && str(v.from)) add(path, str(v.from) as string, v.contentType)
      else if (isObject(v) && v.artifact !== undefined) plan.skipped.push({ path, why: SOURCE_COPIED })
      else plan.skipped.push({ path, why: 'source not understood' })
    }
  }
  return plan
}

/** Decoded size of a base64 string, in bytes. */
export function decodedSize(base64: string): number {
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - pad)
}

/** Why a file can't join a body that holds `count` files and `bytes` decoded bytes already; null when it fits. */
export function capReason(count: number, bytes: number, size: number): string | null {
  if (count >= MAX_FILES) return `more than ${MAX_FILES} files`
  if (bytes + size > MAX_TOTAL_BYTES) return 'over 12 MiB of files in all'
  return null
}

/** The most the engine's file read takes. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024

const cut = (v: unknown, n: number): string | undefined => (typeof v === 'string' && v !== '' ? v.slice(0, n) : undefined)

export type BodyParts = {
  sessionId: string
  e: Loose
  result: Loose
  page?: { name: string; text: string }
  files: SentFile[]
  removed: string[]
  skipped: Skip[]
  /** A page was named (.html, .htm or .md) but couldn't be kept; and whether the artifact is made from a claude.ai type. */
  pageSkipped?: boolean
  typed?: boolean
}

/** The JSON body for `POST /api/mod/artifacts/publish`: only fields that hold something. */
export function buildBody(p: BodyParts): Loose {
  const { e, result } = p
  const body: Loose = { sessionId: p.sessionId, url: result.url }
  const set = (k: string, v: unknown) => { if (v !== undefined) body[k] = v }
  set('toolUseId', str(e.tool_use_id))
  set('artifactId', str(result.artifact_id))
  set('version', str(result.version))
  // The result's title is the page's own; the call's title is only the tool's fallback for a page with no <title>.
  set('title', cut(result.title, 200))
  set('inputTitle', cut(e.title, 200))
  if (result.unchanged === true) body.unchanged = true
  set('label', cut(e.label, 200))
  set('description', cut(e.description, 1000))
  set('page', p.page)
  if (p.files.length) body.files = p.files
  if (p.removed.length) body.removed = p.removed
  if (p.skipped.length) body.skipped = p.skipped
  if (p.pageSkipped) body.pageSkipped = true
  if (p.typed) body.typed = true
  if (!p.page && !p.files.length && !p.removed.length) body.linkOnly = true
  return body
}

/** `p`'s value, or undefined when it fails or `ms` pass first (on the engine's clock; the timer goes when `p` settles).
 *  askClaude.ts's own, again: the engine follows `$` only into functions declared in the same file. */
function withTimeout<T>($: EngineInterface, p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    let timer: { cancel: () => void } | undefined
    try { timer = $.clock.after(ms, () => resolve(undefined)) } catch { /* no clock: wait for p alone */ }
    p.then(v => { timer?.cancel(); resolve(v) }, () => { timer?.cancel(); resolve(undefined) })
  })
}

/** Where `p` really lands (every link followed), or undefined when it leads nowhere. */
async function realPathOf($: EngineInterface, p: string): Promise<string | undefined> {
  try {
    const st = await $.fs.stat(p, { resolve: true })
    return typeof st.realPath === 'string' && st.kind !== 'other' ? st.realPath : undefined
  } catch {
    return undefined
  }
}

/** What a hook reads of the session, inside the hook: its id, the folder the tool resolves paths against, and where it started. */
export type SessionCtx = { sessionId: string; cwd: string; root: string }

/**
 * The real folders a source may be read from, the Artifact tool's own rule: the session's working directory and the
 * folder it started in (a shell `cd` moves the first, not the second), and Claude's scratchpad for this session,
 * `/tmp/claude-<uid>/<slug of the start folder>/<session id>/`, also the one named for the working directory when that exists. The uid is read off
 * /tmp (the one `claude-<number>` folder that holds this session's id folder under a slug); if it is not exactly one, no scratchpad.
 */
async function readableRoots($: EngineInterface, ctx: SessionCtx): Promise<string[]> {
  const roots: string[] = []
  for (const dir of [ctx.root, ctx.cwd]) {
    const real = await realPathOf($, dir)
    if (real && !roots.includes(real)) roots.push(real)
  }
  try {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(ctx.sessionId) || ctx.sessionId === '.' || ctx.sessionId === '..') return roots
    const uids = (await $.fs.list('/tmp')).map(en => en.name).filter(n => /^claude-\d+$/.test(n))
    for (const dir of new Set([ctx.root, ctx.cwd])) {
      const found: string[] = []
      for (const uid of uids) {
        const spelled = `/tmp/${uid}/${slugOf(dir)}/${ctx.sessionId}`
        // The folder must be itself, not a link to somewhere else.
        if ((await realPathOf($, spelled)) === spelled) found.push(spelled)
      }
      if (found.length === 1 && !roots.includes(found[0] as string)) roots.push(found[0] as string)
    }
  } catch { /* only the working folders found so far */ }
  return roots
}

/** Where to read `source` (its real path), or why not: it leads nowhere, or really lies outside `roots`. */
async function readablePath($: EngineInterface, source: string, roots: string[]): Promise<{ real: string } | { why: string }> {
  const real = await realPathOf($, source)
  if (!real) return { why: 'could not be read' }
  return roots.some(r => isInside(real, r)) ? { real } : { why: OUTSIDE }
}

/** A plain reason a file could not be read: over the engine's 4 MiB limit, else unreadable. */
async function whyUnread($: EngineInterface, source: string): Promise<string> {
  try {
    const st = await $.fs.stat(source)
    return st.size > MAX_FILE_BYTES ? 'over 4 MiB' : 'could not be read'
  } catch {
    return 'could not be read'
  }
}

/** Read one file as base64 bytes, or say why not. */
async function readBytes($: EngineInterface, source: string): Promise<{ base64: string } | { why: string }> {
  try {
    const got = await $.fs.read(source, { as: 'bytes' })
    const base64 = isObject(got) ? got.base64 : undefined
    return typeof base64 === 'string' ? { base64 } : { why: 'could not be read' }
  } catch {
    return { why: await whyUnread($, source) }
  }
}

/**
 * This session's CodeWorks key: the key file of the pane CodeWorks started it in
 * (CODEWORKS_KEY_FILE), else the shared key (CODEWORKS_HOOK_TOKEN). '' when there is neither. Declared here, not in
 * lib.ts: the engine lets a hooks file hand `$` only to functions declared at its own top. Never throws.
 */
async function keyOf($: EngineInterface): Promise<string> {
  try {
    const file = await $.env.get('CODEWORKS_KEY_FILE')
    if (file) return keyInHeader(await $.fs.read(file)) ?? ''
    return (await $.env.get('CODEWORKS_HOOK_TOKEN')) || ''
  } catch { return '' }
}

/** Gather what a publish sent and post it to CodeWorks. Never throws; the tool call does not wait for it. */
async function capture($: EngineInterface, e: Loose, result: Loose, ctx: SessionCtx): Promise<void> {
  const token = await keyOf($)
  if (!token) return
  const { sessionId, cwd } = ctx
  // A later publish to a typed artifact has no created_from_type, but names the type as an object.
  const typed = result.created_from_type === true || isObject(result.type)
  const skipped: Skip[] = []

  let roots: string[] | undefined
  const rootsOnce = async () => (roots ??= await readableRoots($, ctx))

  let page: { name: string; text: string } | undefined
  const filePath = str(e.file_path)
  if (filePath && typed) {
    skipped.push({ path: baseName(filePath), why: 'data file of a typed artifact' })
  } else if (filePath) {
    if (!isPageName(filePath)) {
      skipped.push({ path: baseName(filePath), why: 'not a page (.html, .htm or .md)' })
    } else {
      const ok = await readablePath($, resolvePath(cwd, filePath), await rootsOnce())
      if ('why' in ok) skipped.push({ path: baseName(filePath), why: ok.why })
      else {
        try { page = { name: baseName(filePath), text: await $.fs.read(ok.real) } } catch {
          skipped.push({ path: baseName(filePath), why: await whyUnread($, ok.real) })
        }
      }
    }
  }

  const plan = planFiles(e.files, e.root, cwd)
  skipped.push(...plan.skipped)
  const files: SentFile[] = []
  // The server counts the page and the files together against the 12 MiB.
  let bytes = page ? utf8Size(page.text) : 0
  const written = writtenPaths(result)
  for (const f of plan.reads) {
    if (written && !written.has(f.path)) { skipped.push({ path: f.path, why: NOT_WRITTEN }); continue }
    const ok = await readablePath($, f.source, await rootsOnce())
    if ('why' in ok) { skipped.push({ path: f.path, why: ok.why }); continue }
    const got = await readBytes($, ok.real)
    if ('why' in got) { skipped.push({ path: f.path, why: got.why }); continue }
    const size = decodedSize(got.base64)
    const why = capReason(files.length, bytes, size)
    if (why) { skipped.push({ path: f.path, why }); continue }
    bytes += size
    files.push({ path: f.path, base64: got.base64, ...(f.contentType ? { contentType: f.contentType } : {}) })
  }

  const pageSkipped = !typed && !!filePath && isPageName(filePath) && !page
  const body = buildBody({ sessionId, e, result, page, files, removed: plan.removed, skipped, pageSkipped, typed })
  await $.http.fetch(`${BASE}/api/mod/artifacts/publish`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Runs capture without ever throwing and gives up after PUBLISH_MS. */
async function observe($: EngineInterface, e: Loose, result: Loose, ctx: SessionCtx): Promise<void> {
  try { await withTimeout($, capture($, e, result, ctx), PUBLISH_MS) } catch { /* never disturb the session */ }
}

/**
 * The session's id, working folder and start folder, read now: the unawaited work after the hook returns would read a
 * later folder. A subagent's call keeps the main session's id (its scratchpad is under it) and its own working folder.
 * Undefined when the id or both folders can't be read.
 */
async function sessionCtx($: EngineInterface): Promise<SessionCtx | undefined> {
  try {
    const sessionId = await $.session.id()
    let cwd: string | undefined
    let root: string | undefined
    try { cwd = await $.session.cwd() } catch { /* root below */ }
    try { root = await $.session.root() } catch { /* cwd above */ }
    const dir = cwd ?? root
    if (!sessionId || !dir) return undefined
    return { sessionId, cwd: dir, root: root ?? dir }
  } catch {
    return undefined
  }
}

export function registerArtifacts(on: On): void {
  on('tool.call', { tool: 'Artifact' }, async ($, e, next) => {
    const r = await next(e)
    try {
      if (isPublish(e, r)) {
        const ctx = await sessionCtx($)
        if (ctx) void observe($, e as unknown as Loose, (r as unknown as Loose).result as Loose, ctx)
      }
    } catch { /* never disturb */ }
    return r
  }).catch(($, e, next) => next(e))
}
