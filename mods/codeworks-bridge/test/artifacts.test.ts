import { expect, mock, test } from 'claude-code/testing'

import { buildBody, capReason, cleanPublishedPath, decodedSize, isInside, isPageName, isPublish, planFiles, resolvePath, slugOf, utf8Size, writtenPaths } from '../hooks/artifacts.ts'

const SID = 'sess1234-aaaa'
const CWD = '/srv/www/test'
const PATH = '/api/mod/artifacts/publish'
const LINK = 'https://claude.ai/artifact/abc123'
const MIB = 1024 * 1024
/** This session's scratchpad: /tmp/claude-<uid>/<cwd slug>/<session id>/. */
const SCRATCH = `/tmp/claude-1000/${slugOf(CWD)}/${SID}`

const b64 = (s: string) => btoa(s)
/** Base64 of `n` zero bytes. */
const zeros = (n: number) => 'A'.repeat(4 * Math.floor(n / 3)) + (n % 3 === 1 ? 'AA==' : n % 3 === 2 ? 'AAA=' : '')

type Req = { path: string; headers: Record<string, string>; body: Record<string, unknown> }
type Fetch = 'ok' | 'down' | 'hang'
/** What the pretend disk holds: path → text (bytes are its UTF-8) or a size in bytes for a big file of zeros. */
type Disk = Record<string, string | number>

/**
 * CodeWorks, the disk and the Artifact tool beneath the plugin. `tool` is what the Artifact tool answers; `disk` the
 * files; `fetch` how CodeWorks reacts. Requests land in `reqs`.
 */
function world(on: unknown, opts: { tool?: Record<string, unknown>; disk?: Disk; fetch?: Fetch; links?: Record<string, string>; tmp?: string[]; cwd?: string; root?: string; dirs?: string[]; noRoot?: boolean } = {}) {
  const w = {
    reqs: [] as Req[],
    fetch: opts.fetch ?? 'ok',
    disk: opts.disk ?? {},
    held: [] as Array<() => void>,
    release: () => { for (const go of w.held.splice(0)) go() },
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = on as any
  // Links: path → where it leads (one hop, any path below it follows). Folders: the working folder and the scratchpad.
  const cwd = opts.cwd ?? CWD
  const root = opts.root ?? CWD
  const dirs = [CWD, SCRATCH, cwd, root, ...(opts.dirs ?? [])]
  const realOf = (p: string): string | undefined => {
    let lex = resolvePath('/', p)
    for (const [from, to] of Object.entries(opts.links ?? {})) {
      if (lex === from || lex.startsWith(`${from}/`)) { lex = resolvePath('/', to + lex.slice(from.length)); break }
    }
    const here = w.disk[lex] !== undefined || dirs.includes(lex) || Object.keys(w.disk).some(k => k.startsWith(`${lex}/`))
    return here ? lex : undefined
  }
  o('fs.list', async (_$: unknown, e: { path?: string }) => {
    if (e.path !== '/tmp') throw new Error(`ENOENT: ${e.path}`)
    return { value: (opts.tmp ?? ['claude-1000', 'other-thing']).map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })) }
  })
  o('fs.read', async (_$: unknown, e: { path: string; as?: string; options?: { as?: string } }) => {
    if (e.path === '/.codeworks/owner.json') throw new Error(`ENOENT: ${e.path}`)
    const f = w.disk[e.path]
    if (f === undefined) throw new Error(`ENOENT: ${e.path}`)
    if (typeof f === 'number' && f > 4 * MIB) throw new Error('file is over 4 MiB')
    if ((e.as ?? e.options?.as) !== 'bytes') return { value: String(f) }
    return { value: { base64: typeof f === 'number' ? zeros(f) : b64(f) } }
  })
  o('fs.stat', async (_$: unknown, e: { path: string; resolve?: boolean; options?: { resolve?: boolean } }) => {
    const real = realOf(e.path)
    if (real === undefined) throw new Error(`ENOENT: ${e.path}`)
    const f = w.disk[real]
    const isDir = f === undefined
    const realPath = (e.options?.resolve ?? e.resolve) === true ? { realPath: real } : {}
    return { value: { kind: isDir ? 'dir' : 'file', size: typeof f === 'number' ? f : (f ?? '').length, mtimeMs: 0, isLink: real !== resolvePath('/', e.path), ...realPath } }
  })
  o('session.id', async () => ({ value: SID }))
  o('session.cwd', async () => ({ value: cwd }))
  o('session.root', async () => (opts.noRoot ? Promise.reject(new Error('no root')) : { value: root }))
  o('tool.call', async () => (opts.tool && 'deny' in opts.tool ? { deny: opts.tool.deny } : ({ result: { url: LINK, path: 'x', artifact_id: 'abc123', version: '3', title: 'Made title' }, ref: 'r', text: 'ok', isReadOnly: false, ...opts.tool })))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string; headers?: Record<string, string> } }) => {
    w.reqs.push({ path: new globalThis.URL(e.url).pathname, headers: e.init?.headers ?? {}, body: e.init?.body ? JSON.parse(e.init.body) : {} })
    if (w.fetch === 'down') throw new Error('ECONNREFUSED')
    const done = { value: { status: 200, ok: true, headers: {}, text: '{"ok":true}' } }
    if (w.fetch === 'hang') return new Promise(resolve => w.held.push(() => resolve(done)))
    return done
  })
  return w
}

const posts = (w: { reqs: Req[] }) => w.reqs.filter(r => r.path === PATH)

test('a publish posts the page, the link and the tool call, and the result comes back unchanged', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${CWD}/out/page.html`]: '<h1>Hi</h1>' } })
  const r = await $.tool.call({ tool: 'Artifact', file_path: 'out/page.html', title: 'My page', label: 'First draft', description: 'A page.', tool_use_id: 'tu1' })
  expect(r.result).toEqual({ url: LINK, path: 'x', artifact_id: 'abc123', version: '3', title: 'Made title' })
  expect(r.text).toBe('ok')
  await clock.settle()
  expect(posts(w)).toEqual([{
    path: PATH,
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: { sessionId: SID, toolUseId: 'tu1', url: LINK, artifactId: 'abc123', version: '3', title: 'Made title', inputTitle: 'My page', label: 'First draft', description: 'A page.', page: { name: 'page.html', text: '<h1>Hi</h1>' } },
  }])
})

test('the result title and the call title go separately, strings are cut, an absolute page path and .md pages work', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${SCRATCH}/notes.md`]: '# Notes' } })
  await $.tool.call({ tool: 'Artifact', file_path: `${SCRATCH}/notes.md`, label: 'l'.repeat(300), description: 'd'.repeat(2000), url: LINK })
  await clock.settle()
  const b = posts(w)[0]?.body as Record<string, string>
  expect(b.title).toBe('Made title')
  expect(b.inputTitle).toBeUndefined()
  expect(b.label).toHaveLength(200)
  expect(b.description).toHaveLength(1000)
  expect(b.page).toEqual({ name: 'notes.md', text: '# Notes' })
  expect(typeof b.toolUseId).toBe('string') // the engine stamps one on every call
})

test('files in the array form are read from the working folder or from root, with their media types', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${CWD}/page.html`]: '<p/>', [`${CWD}/style.css`]: 'a{}', [`${CWD}/dist/app.js`]: 'x()', [`${CWD}/dist/img/a.png`]: 'PNG' } })
  await $.tool.call({ tool: 'Artifact', file_path: 'page.html', files: [{ path: 'style.css', contentType: 'text/css' }] })
  await $.tool.call({ tool: 'Artifact', file_path: 'page.html', root: 'dist', files: [{ path: 'app.js' }, { path: 'img/a.png', contentType: 'image/png' }] })
  await clock.settle()
  const [first, second] = posts(w).map(r => r.body)
  expect(first?.files).toEqual([{ path: 'style.css', base64: b64('a{}'), contentType: 'text/css' }])
  expect(second?.files).toEqual([{ path: 'app.js', base64: b64('x()') }, { path: 'img/a.png', base64: b64('PNG'), contentType: 'image/png' }])
  expect(first?.skipped).toBeUndefined()
})

test('files in the map form: string and {from} sources, root, null removes, another artifact is skipped', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${CWD}/page.html`]: '<p/>', [`${CWD}/build/a.css`]: 'A', [`${SCRATCH}/scratchpad/b.js`]: 'B', [`${CWD}/build/c.svg`]: '<svg/>' } })
  await $.tool.call({
    tool: 'Artifact',
    file_path: 'page.html',
    root: 'build',
    files: {
      'css/a.css': 'a.css',
      'js/b.js': { from: `${SCRATCH}/scratchpad/b.js` },
      'img/c.svg': { from: 'c.svg', contentType: 'image/svg+xml' },
      'old.txt': null,
      'shared/font.woff2': { artifact: 'https://claude.ai/artifact/other', path: 'font.woff2' },
      'gone.css': 'missing.css',
    },
  })
  await clock.settle()
  const b = posts(w)[0]?.body
  expect(b?.files).toEqual([
    { path: 'css/a.css', base64: b64('A') },
    { path: 'js/b.js', base64: b64('B') },
    { path: 'img/c.svg', base64: b64('<svg/>'), contentType: 'image/svg+xml' },
  ])
  expect(b?.removed).toEqual(['old.txt'])
  expect(b?.skipped).toEqual([{ path: 'shared/font.woff2', why: 'copied from another artifact on claude.ai' }, { path: 'gone.css', why: 'could not be read' }])
})

test('a page that is not html or markdown, or can not be read, is skipped with a plain reason', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${CWD}/data.json`]: '{}' } })
  await $.tool.call({ tool: 'Artifact', file_path: 'data.json' })
  await $.tool.call({ tool: 'Artifact', file_path: 'missing.html' })
  await clock.settle()
  const [a, b] = posts(w).map(r => r.body)
  expect(a?.page).toBeUndefined()
  expect(a?.skipped).toEqual([{ path: 'data.json', why: 'not a page (.html, .htm or .md)' }])
  expect(a?.linkOnly).toBe(true)
  expect(b?.skipped).toEqual([{ path: 'missing.html', why: 'could not be read' }])
  expect(b?.pageSkipped).toBe(true)
})

test('caps: 100 files, 4 MiB a file, 12 MiB in all; the rest are skipped with why', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const disk: Disk = { [`${CWD}/big.bin`]: 5 * MIB }
  const many = Array.from({ length: 102 }, (_, i) => `f${i}.txt`)
  for (const f of many) disk[`${CWD}/${f}`] = 'x'
  const w = world(on, { disk })
  await $.tool.call({ tool: 'Artifact', files: [{ path: 'big.bin' }, ...many.map(path => ({ path }))] })
  await clock.settle()
  // Three 4 MiB files fit exactly in 12 MiB; the fourth does not.
  const four: Disk = {}
  for (const n of ['a', 'b', 'c', 'd']) four[`${CWD}/${n}.bin`] = 4 * MIB
  Object.assign(w.disk, four)
  await $.tool.call({ tool: 'Artifact', files: ['a', 'b', 'c', 'd'].map(n => ({ path: `${n}.bin` })) })
  await clock.settle()
  const [hundred, twelve] = posts(w).map(r => r.body)
  expect((hundred?.files as unknown[]).length).toBe(100)
  expect(hundred?.skipped).toEqual([{ path: 'big.bin', why: 'over 4 MiB' }, { path: 'f100.txt', why: 'more than 100 files' }, { path: 'f101.txt', why: 'more than 100 files' }])
  expect((twelve?.files as Array<{ path: string }>).map(f => f.path)).toEqual(['a.bin', 'b.bin', 'c.bin'])
  expect(twelve?.skipped).toEqual([{ path: 'd.bin', why: 'over 12 MiB of files in all' }])
})

test('a typed create with no files is link only; its data file is noted, not posted as a page', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { tool: { result: { created_from_type: true, url: LINK, version: '1', title: 'Deck' } }, disk: { [`${CWD}/slides.json`]: '{}' } })
  await $.tool.call({ tool: 'Artifact', type_url: 'https://claude.ai/type/slides', title: 'Deck' })
  await $.tool.call({ tool: 'Artifact', url: LINK, file_path: 'slides.json' })
  await clock.settle()
  const [a, b] = posts(w).map(r => r.body)
  expect(a).toEqual({ sessionId: SID, toolUseId: a?.toolUseId, url: LINK, version: '1', title: 'Deck', inputTitle: 'Deck', linkOnly: true, typed: true })
  expect(b?.page).toBeUndefined()
  expect(b?.skipped).toEqual([{ path: 'slides.json', why: 'data file of a typed artifact' }])
})

test('list, read, delete, open, pin, quickstart and asset calls post nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${CWD}/logo.png`]: 'PNG' } })
  for (const action of ['list', 'read', 'delete', 'open', 'pin', 'unpin', 'quickstart']) await $.tool.call({ tool: 'Artifact', action, url: LINK, intent: 'other' })
  await $.tool.call({ tool: 'Artifact', url: LINK, asset: true, file_path: 'logo.png' })
  await $.tool.call({ tool: 'Artifact', url: LINK, asset: true, file_paths: ['logo.png'] })
  await clock.settle()
  expect(w.reqs).toEqual([])
})

/** One publish whose tool answer is `tool`: what CodeWorks was sent, and the result the call returned. */
async function answered($: Parameters<Parameters<typeof test>[1]>[0], on: unknown, tool: Record<string, unknown>) {
  mock.env(on as never, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on as never)
  const w = world(on, { tool, disk: { [`${CWD}/page.html`]: '<p/>' } })
  const r = await $.tool.call({ tool: 'Artifact', file_path: 'page.html' })
  await clock.settle()
  return { r, reqs: w.reqs }
}

test('a result with no link posts nothing and comes back as it was', async ($, on) => {
  const { r, reqs } = await answered($, on, { result: { path: 'x' } })
  expect(r.result).toEqual({ path: 'x' })
  expect(reqs).toEqual([])
})

test('an error result posts nothing and comes back as it was', async ($, on) => {
  const { r, reqs } = await answered($, on, { result: { url: LINK }, isError: true })
  expect(r.isError).toBe(true)
  expect(reqs).toEqual([])
})

test('a deny posts nothing and comes back as it was', async ($, on) => {
  const { r, reqs } = await answered($, on, { deny: 'not allowed' })
  expect(r.deny).toBe('not allowed')
  expect(reqs).toEqual([])
})

test('no hook token: nothing is sent and nothing is read', async ($, on) => {
  mock.env(on, {})
  const clock = mock.clock(on)
  const w = world(on, { disk: { [`${CWD}/page.html`]: '<p/>' } })
  const r = await $.tool.call({ tool: 'Artifact', file_path: 'page.html' })
  expect(r.result).toMatchObject({ url: LINK })
  await clock.settle()
  expect(w.reqs).toEqual([])
})

test('CodeWorks down leaves the result as it was', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { fetch: 'down', disk: { [`${CWD}/page.html`]: '<p/>' } })
  const r = await $.tool.call({ tool: 'Artifact', file_path: 'page.html' })
  expect(r.result).toMatchObject({ url: LINK, version: '3' })
  await clock.settle()
  expect(posts(w)).toHaveLength(1)
})

test('a CodeWorks that never answers does not hold the tool call, and the request is given up after 30 s', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on)
  const w = world(on, { fetch: 'hang', disk: { [`${CWD}/page.html`]: '<p/>' } })
  const start = clock.now()
  const r = await $.tool.call({ tool: 'Artifact', file_path: 'page.html' })
  expect(r.result).toMatchObject({ url: LINK })
  expect(clock.now() - start).toBe(0) // not one tick of the clock was spent waiting
  await clock.settle()
  expect(posts(w)).toHaveLength(1)
  await clock.advance(30_000)
  w.release()
})

/** One publish with `sources` named in the array of files (and the page `page.html`); what CodeWorks was sent. */
async function reading($: Parameters<Parameters<typeof test>[1]>[0], on: unknown, opts: Parameters<typeof world>[1], call: Record<string, unknown>) {
  mock.env(on as never, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const clock = mock.clock(on as never)
  const w = world(on, opts)
  await $.tool.call({ tool: 'Artifact', ...call })
  await clock.settle()
  return posts(w)[0]?.body as { page?: unknown; files?: Array<{ path: string; base64: string }>; skipped?: Array<{ path: string; why: string }> }
}

const OUT = 'outside the project folder and the scratchpad'

test('a file reached through a link that leads out of the working folder is refused, not read', async ($, on) => {
  const b = await reading($, on, {
    disk: { [`${CWD}/page.html`]: '<p/>', '/etc/passwd': 'root:x:0:0', [`${CWD}/ok.css`]: 'a{}', [`${CWD}/real/inner.txt`]: 'in' },
    links: { [`${CWD}/shadow.txt`]: '/etc/passwd', [`${CWD}/up`]: '/etc', [`${CWD}/fine.css`]: `${CWD}/ok.css`, [`${CWD}/dirlink`]: `${CWD}/real` },
  }, { file_path: 'page.html', files: [{ path: 'shadow.txt' }, { path: 'up/passwd' }, { path: 'fine.css' }, { path: 'dirlink/inner.txt' }] })
  expect(b.skipped).toEqual([{ path: 'shadow.txt', why: OUT }, { path: 'up/passwd', why: OUT }])
  expect(b.files?.map(f => f.path)).toEqual(['fine.css', 'dirlink/inner.txt'])
  expect(JSON.stringify(b)).not.toContain(b64('root:x:0:0'))
})

test('a page that is a link out of the working folder is refused', async ($, on) => {
  const b = await reading($, on, { disk: { '/etc/page.html': '<secret/>' }, links: { [`${CWD}/page.html`]: '/etc/page.html' } }, { file_path: 'page.html' })
  expect(b.page).toBeUndefined()
  expect(b.skipped).toEqual([{ path: 'page.html', why: OUT }])
})

test('a source with .. that climbs out of the working folder is refused (the page and files)', async ($, on) => {
  const b = await reading($, on, {
    disk: { '/srv/www/secret.txt': 'S', '/srv/www/page.html': '<top/>', [`${CWD}/keep.txt`]: 'K' },
  }, { file_path: '../page.html', files: { 's1.txt': '../secret.txt', 's2.txt': 'x/../../secret.txt', 'k.txt': 'x/../keep.txt' } })
  expect(b.page).toBeUndefined()
  expect(b.skipped).toEqual([{ path: 'page.html', why: OUT }, { path: 's1.txt', why: OUT }, { path: 's2.txt', why: OUT }])
  expect(b.files?.map(f => f.path)).toEqual(['k.txt'])
})

test('an absolute path elsewhere, a root that climbs out, and another /tmp folder are refused', async ($, on) => {
  const b = await reading($, on, {
    disk: { '/home/other/a.js': 'A', '/srv/www/r/b.js': 'B', '/tmp/claude-1000/-srv-www-else/zzz/scratchpad/c.js': 'C', [`/tmp/claude-1000/${slugOf(CWD)}/other-session/c.js`]: 'D', '/tmp/loose.js': 'E', [`${CWD}/page.html`]: '<p/>' },
  }, {
    file_path: 'page.html',
    root: '../r',
    files: { 'a.js': { from: '/home/other/a.js' }, 'b.js': 'b.js', 'c.js': { from: '/tmp/claude-1000/-srv-www-else/zzz/scratchpad/c.js' }, 'd.js': { from: `/tmp/claude-1000/${slugOf(CWD)}/other-session/c.js` }, 'e.js': { from: '/tmp/loose.js' } },
  })
  expect(b.files).toBeUndefined()
  expect(b.skipped?.map(s => [s.path, s.why])).toEqual(['a.js', 'b.js', 'c.js', 'd.js', 'e.js'].map(p => [p, OUT]))
})

test("this session's scratchpad is read, a link inside it too, and a link out of it is not", async ($, on) => {
  const b = await reading($, on, {
    disk: { [`${SCRATCH}/scratchpad/page.html`]: '<s/>', [`${SCRATCH}/scratchpad/a.css`]: 'A', [`${SCRATCH}/real.css`]: 'R', '/etc/hosts': 'H' },
    links: { [`${SCRATCH}/scratchpad/same.css`]: `${SCRATCH}/real.css`, [`${SCRATCH}/scratchpad/out.css`]: '/etc/hosts' },
  }, { file_path: `${SCRATCH}/scratchpad/page.html`, files: { 'a.css': { from: `${SCRATCH}/scratchpad/a.css` }, 'same.css': { from: `${SCRATCH}/scratchpad/same.css` }, 'out.css': { from: `${SCRATCH}/scratchpad/out.css` } } })
  expect(b.page).toEqual({ name: 'page.html', text: '<s/>' })
  expect(b.files?.map(f => f.path)).toEqual(['a.css', 'same.css'])
  expect(b.skipped).toEqual([{ path: 'out.css', why: OUT }])
})

test('with no /tmp/claude-<uid> folder for this session only the working folder is read', async ($, on) => {
  const disk = { [`${CWD}/page.html`]: '<p/>', [`${SCRATCH}/s.css`]: 'S' }
  const b = await reading($, on, { disk, tmp: [] }, { file_path: 'page.html', files: { 's.css': { from: `${SCRATCH}/s.css` } } })
  expect(b.page).toEqual({ name: 'page.html', text: '<p/>' })
  expect(b.skipped).toEqual([{ path: 's.css', why: OUT }])
})

test('two /tmp/claude-<uid> folders holding this session is ambiguous, so only the working folder is read', async ($, on) => {
  const disk = { [`${CWD}/page.html`]: '<p/>', [`${SCRATCH}/s.css`]: 'S', [`/tmp/claude-1001/${slugOf(CWD)}/${SID}/s.css`]: 'T' }
  const b = await reading($, on, { disk, tmp: ['claude-1000', 'claude-1001'] }, { file_path: 'page.html', files: { 's.css': { from: `${SCRATCH}/s.css` } } })
  expect(b.skipped).toEqual([{ path: 's.css', why: OUT }])
})

test('the working folder is read, root inside it works, and the result stays as it was', async ($, on) => {
  const b = await reading($, on, { disk: { [`${CWD}/page.html`]: '<p/>', [`${CWD}/dist/a.js`]: 'a' } }, { file_path: `${CWD}/page.html`, root: 'dist', files: [{ path: 'a.js' }] })
  expect(b.page).toEqual({ name: 'page.html', text: '<p/>' })
  expect(b.files).toEqual([{ path: 'a.js', base64: b64('a') }])
  expect(b.skipped).toBeUndefined()
})

const WRITTEN_DISK = { [`${CWD}/page.html`]: '<p/>', [`${CWD}/a.css`]: 'A', [`${CWD}/b.css`]: 'B', [`${CWD}/c.css`]: 'C' }
const THREE = { file_path: 'page.html', files: [{ path: 'a.css' }, { path: 'b.css' }, { path: 'c.css' }] }

test('when the result lists files_written only those published paths are read', async ($, on) => {
  const tool = { result: { url: LINK, files_written: [{ path: 'a.css', sha256: 'x' }, './c.css', { path: 'index.html', sha256: 'y' }] } }
  const b = await reading($, on, { disk: WRITTEN_DISK, tool }, THREE)
  expect(b.files?.map(f => f.path)).toEqual(['a.css', 'c.css'])
  expect(b.skipped).toEqual([{ path: 'b.css', why: 'not listed as written by the Artifact tool' }])
})

test('an empty files_written changes nothing: every named file is read', async ($, on) => {
  const b = await reading($, on, { disk: WRITTEN_DISK, tool: { result: { url: LINK, files_written: [] } } }, THREE)
  expect(b.files?.map(f => f.path)).toEqual(['a.css', 'b.css', 'c.css'])
})

const SUB = `${CWD}/sub`
const ROOT_SCRATCH = `/tmp/claude-1000/${slugOf(CWD)}/${SID}`
const CWD_SCRATCH = `/tmp/claude-1000/${slugOf(SUB)}/${SID}`

test('a session that has cd-ed still reads its scratchpad and its start folder; relative paths follow the working folder', async ($, on) => {
  const b = await reading($, on, {
    cwd: SUB,
    root: CWD,
    disk: { [`${ROOT_SCRATCH}/scratchpad/page.html`]: '<s/>', [`${SUB}/a.css`]: 'A', [`${CWD}/top.css`]: 'T', [`${CWD}/sub/rel.html`]: '<r/>', '/etc/hosts': 'H' },
  }, { file_path: `${ROOT_SCRATCH}/scratchpad/page.html`, files: { 'a.css': 'a.css', 'top.css': '../top.css', 'hosts': '/etc/hosts' } })
  expect(b.page).toEqual({ name: 'page.html', text: '<s/>' })
  expect(b.files?.map(f => f.path)).toEqual(['a.css', 'top.css'])
  expect(b.skipped).toEqual([{ path: 'hosts', why: OUT }])
})

test('a relative page path resolves against the working folder, as the tool does', async ($, on) => {
  const rel = await reading($, on, { cwd: SUB, root: CWD, disk: { [`${CWD}/sub/rel.html`]: '<r/>', [`${CWD}/rel.html`]: '<wrong/>' } }, { file_path: 'rel.html' })
  expect(rel.page).toEqual({ name: 'rel.html', text: '<r/>' })
})

test('the scratchpad named for the working folder is also read when it exists', async ($, on) => {
  const withDir = await reading($, on, { cwd: SUB, root: CWD, dirs: [CWD_SCRATCH], disk: { [`${CWD_SCRATCH}/p.html`]: '<c/>' } }, { file_path: `${CWD_SCRATCH}/p.html` })
  expect(withDir.page).toEqual({ name: 'p.html', text: '<c/>' })
})

test('when the start folder can not be read the working folder alone is used', async ($, on) => {
  const b = await reading($, on, { noRoot: true, disk: { [`${CWD}/page.html`]: '<p/>' } }, { file_path: 'page.html' })
  expect(b.page).toEqual({ name: 'page.html', text: '<p/>' })
})

test('the 12 MiB counts the page too', async ($, on) => {
  const big = 'é'.repeat(MIB) // 2 MiB of UTF-8
  const disk: Disk = { [`${CWD}/page.html`]: big }
  for (const n of ['a', 'b', 'c']) disk[`${CWD}/${n}.bin`] = 4 * MIB
  const b = await reading($, on, { disk }, { file_path: 'page.html', files: ['a', 'b', 'c'].map(n => ({ path: `${n}.bin` })) })
  expect(b.files?.map(f => f.path)).toEqual(['a.bin', 'b.bin'])
  expect(b.skipped).toEqual([{ path: 'c.bin', why: 'over 12 MiB of files in all' }])
})

test('published paths lose a leading ./; names CodeWorks can not keep are skipped, not sent', async ($, on) => {
  const names = ['./././a.css', 'x/../b.css', '/abs.css', 'back\\slash.css', 'ctl\u0001.css', 'n/1/2/3/4/5/6/7/8.css', `${'l'.repeat(201)}.css`, 'ok/deep/c.css']
  const disk: Disk = { [`${CWD}/page.html`]: '<p/>', [`${CWD}/a.css`]: 'A', [`${CWD}/c.css`]: 'C' }
  const files: Record<string, string> = {}
  for (const n of names) files[n] = n === './././a.css' ? 'a.css' : n === 'ok/deep/c.css' ? 'c.css' : 'a.css'
  const b = await reading($, on, { disk }, { file_path: 'page.html', files: { ...files, './gone.css': null } })
  expect(b.files?.map(f => f.path)).toEqual(['a.css', 'ok/deep/c.css'])
  expect(b.skipped?.map(s => s.why)).toEqual(Array(6).fill("name CodeWorks can't keep"))
  const posted = b as { removed?: string[] }
  expect(posted.removed).toEqual(['gone.css'])
})

test('a later publish to a typed artifact (result.type is an object) posts no data file as a page', async ($, on) => {
  const b = await reading($, on, { tool: { result: { url: LINK, type: { url: 'https://claude.ai/type/slides', release: '1' } } }, disk: { [`${CWD}/slides.json`]: '{}' } }, { url: LINK, file_path: 'slides.json' })
  expect(b.page).toBeUndefined()
  expect(b.skipped).toEqual([{ path: 'slides.json', why: 'data file of a typed artifact' }])
  expect(b.typed).toBe(true)
  expect(b.pageSkipped).toBeUndefined()
})

test('unchanged: true in the result goes on to CodeWorks', async ($, on) => {
  const b = await reading($, on, { tool: { result: { url: LINK, unchanged: true } }, disk: { [`${CWD}/page.html`]: '<p/>' } }, { file_path: 'page.html' })
  expect(b).toMatchObject({ unchanged: true })
})

test('without unchanged in the result nothing about it is sent', async ($, on) => {
  const c = await reading($, on, { disk: { [`${CWD}/page.html`]: '<p/>' } }, { file_path: 'page.html' })
  expect(c).not.toHaveProperty('unchanged')
})

test('pure helpers: slug, inside, files_written', () => {
  expect(slugOf('/srv/www/webapp')).toBe('-srv-www-webapp')
  expect(isInside('/a/b', '/a/b')).toBe(true)
  expect(isInside('/a/b/c', '/a/b')).toBe(true)
  expect(isInside('/a/bc', '/a/b')).toBe(false)
  expect(isInside('/x', '/')).toBe(true)
  expect(writtenPaths({ files_written: [{ path: 'a', sha256: 'z' }, 'b', './c', { nope: 1 }] })).toEqual(new Set(['a', 'b', 'c']))
  expect(writtenPaths({ files_written: { 'x.css': 'sha' } })).toEqual(new Set(['x.css']))
  expect(writtenPaths({ files_written: [] })).toBeUndefined()
  expect(writtenPaths({ files_written: ['a'], unchanged_files: ['b'], new_files: ['./c'] })).toEqual(new Set(['a', 'b', 'c']))
  expect(cleanPublishedPath('./a/b.css')).toBe('a/b.css')
  expect(cleanPublishedPath('a/../b')).toBeUndefined()
  expect(cleanPublishedPath('.')).toBeUndefined()
  expect(cleanPublishedPath('a..b.css')).toBe('a..b.css')
  expect(cleanPublishedPath('a//b.css')).toBeUndefined()
  expect(cleanPublishedPath('a/b/c/d/e/f/g/h/i.css')).toBeUndefined()
  expect(utf8Size('aé€😀')).toBe(1 + 2 + 3 + 4)
  expect(planFiles({ './x.css': 'x.css', '../y.css': 'y.css' }, undefined, '/w')).toEqual({ reads: [{ path: 'x.css', source: '/w/x.css' }], removed: [], skipped: [{ path: '../y.css', why: "name CodeWorks can't keep" }] })
  expect(writtenPaths({})).toBeUndefined()
  expect(writtenPaths(undefined)).toBeUndefined()
})

test('pure helpers: paths, publish check, page names, plan, caps, body', () => {
  expect(resolvePath('/a/b', 'c/../d.txt')).toBe('/a/b/d.txt')
  expect(resolvePath('/a/b/', './c')).toBe('/a/b/c')
  expect(resolvePath('/a/b', '/x/y')).toBe('/x/y')
  expect(resolvePath('/a/b', '../c')).toBe('/a/c')
  expect(isPublish({}, { result: { url: 'u' } })).toBe(true)
  expect(isPublish({ action: 'publish' }, { result: { url: 'u' } })).toBe(true)
  expect(isPublish({ action: 'list' }, { result: { url: 'u' } })).toBe(false)
  expect(isPublish({ asset: true }, { result: { url: 'u' } })).toBe(false)
  expect(isPublish({}, { deny: 'no' })).toBe(false)
  expect(isPublish({}, { result: { url: 'u' }, isError: true })).toBe(false)
  expect(isPublish({}, { result: { url: 5 } })).toBe(false)
  expect(isPublish(undefined, undefined)).toBe(false)
  expect(['a.html', 'A.HTM', 'n.md', 'x.json', 'html'].map(isPageName)).toEqual([true, true, true, false, false])
  expect(planFiles(undefined, undefined, '/w')).toEqual({ reads: [], removed: [], skipped: [] })
  expect(planFiles([{ path: 'a.css' }, { nope: 1 }, 'x'], '/r', '/w').reads).toEqual([{ path: 'a.css', source: '/r/a.css' }])
  expect(planFiles({ 'a.css': 'src/a.css', 'z': 5 }, undefined, '/w')).toEqual({ reads: [{ path: 'a.css', source: '/w/src/a.css' }], removed: [], skipped: [{ path: 'z', why: 'source not understood' }] })
  expect(decodedSize(b64('abc'))).toBe(3)
  expect(decodedSize(b64('ab'))).toBe(2)
  expect(decodedSize(b64('a'))).toBe(1)
  expect(capReason(99, 0, 1)).toBeNull()
  expect(capReason(100, 0, 1)).toBe('more than 100 files')
  expect(capReason(0, 12 * MIB, 1)).toBe('over 12 MiB of files in all')
  expect(buildBody({ sessionId: 's', e: {}, result: { url: 'u' }, files: [], removed: [], skipped: [] })).toEqual({ sessionId: 's', url: 'u', linkOnly: true })
  expect(buildBody({ sessionId: 's', e: { title: 'In' }, result: { url: 'u', title: 'Out', unchanged: true }, files: [], removed: [], skipped: [] })).toEqual({ sessionId: 's', url: 'u', title: 'Out', inputTitle: 'In', unchanged: true, linkOnly: true })
})
