import { describe, expect, test } from 'claude-code/testing'
import { STYLE_CAP, bandText, owner, ownerFromJson, ownerPossessive, setOwner, stopDirsFromJson, contextBody, parseBoardName, styleGuideBlock, setStyleStops, styleGuideCandidates, usageBody } from '../hooks/lib.ts'

describe('lib', () => {
  test('usageBody maps a turn and the context window', async () => {
    const b = usageBody('s1', { input_tokens: 3, output_tokens: 450, cache_read_input_tokens: 40000, cache_creation_input_tokens: 2000, model: 'claude-opus-5-5' }, { tokens: 42003, window: 200000 }, 0.12)
    expect(b).toEqual({ sessionId: 's1', model: 'claude-opus-5-5', inputTokens: 3, outputTokens: 450, cacheRead: 40000, cacheCreate: 2000, contextTokens: 42003, contextWindow: 200000, contextPercent: 21, costUsd: 0.12, rateLimits: [] })
    expect(usageBody('s3', undefined, undefined, 0, [{ kind: 'five_hour', percentUsed: 34.5, resetsAt: 'x' }]).rateLimits).toEqual([{ kind: 'five_hour', percentUsed: 34.5, resetsAt: 'x' }])
    expect(usageBody('s2', undefined, undefined).contextPercent).toBe(0)
  })
  test('contextBody keeps the breakdown rows and the auto-compact point, clipped', async () => {
    const b = contextBody({
      categories: [{ name: 'System prompt', kind: 'used', tokens: 3100.4 }, { name: 'Messages', kind: 'used', tokens: 512000 }, { name: 'Autocompact buffer', kind: 'buffer', tokens: 33000 }, { name: 'x'.repeat(80), kind: 'free', tokens: -5 }],
      autoCompactThreshold: 967000, isAutoCompactEnabled: true, rawMaxTokens: 1000000,
    })
    expect(b.compactThreshold).toBe(967000)
    expect(b.autoCompact).toBe(true)
    expect(b.compactWindow).toBe(1000000)
    expect(b.breakdown?.[0]).toEqual({ name: 'System prompt', kind: 'used', tokens: 3100 })
    expect(b.breakdown?.[3]).toEqual({ name: 'x'.repeat(40), kind: 'free', tokens: 0 })
    expect(contextBody(undefined)).toEqual({})
    expect(contextBody({ isAutoCompactEnabled: false }).autoCompact).toBe(false)
  })
  test('bandText', async () => {
    expect(bandText(null)).toBe('CodeWorks: checking…')
    expect(bandText({ connected: true, events: 1234, error: '' })).toBe('CodeWorks: connected · 1,234 events')
    expect(bandText({ connected: false, events: 0, error: 'CodeWorks is not running' })).toBe('CodeWorks: disconnected (CodeWorks is not running)')
  })
  test('parseBoardName', async () => {
    expect(parseBoardName(' login-flow ')).toEqual({ name: 'login-flow' })
    expect(parseBoardName('erd.excalidraw')).toEqual({ name: 'erd' })
    expect('error' in parseBoardName('')).toBe(true)
    expect('error' in parseBoardName('../etc/passwd')).toBe(true)
  })
  test('styleGuideBlock: a follow-this lead, then the file', async () => {
    const b = styleGuideBlock('# Style guide\r\n\n- Body font: Inter\n\n', '/srv/www/x/docs/STYLE.md')
    expect(b.split('\n')[0]).toBe('This project has a style guide (/srv/www/x/docs/STYLE.md, made in CodeWorks). Follow it when building or changing any screen: use only its colours, fonts, sizes, spacing and corner radii; ask before adding a new value.')
    expect(b.endsWith('\n\n# Style guide\n\n- Body font: Inter')).toBe(true)
    expect(b).not.toContain('Cut at')
  })
  test('styleGuideBlock caps the file at 8 KB on a line boundary', async () => {
    const line = (i: number) => `| row ${String(i).padStart(4, '0')} | ${'é'.repeat(30)} |`
    const text = Array.from({ length: 400 }, (_, i) => line(i)).join('\n')
    const b = styleGuideBlock(text, 'docs/STYLE.md')
    const body = b.slice(b.indexOf('\n\n') + 2)
    const [kept, note] = body.split('\n\n[Cut at')
    expect(note).toBe(' 8 KB: the rest of the style guide is in docs/STYLE.md; read it there.]')
    const bytes = [...(kept ?? '')].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0)
    expect(bytes).toBeLessThanOrEqual(STYLE_CAP)
    expect(bytes).toBeGreaterThan(STYLE_CAP - 100)
    const lines = (kept ?? '').split('\n')
    lines.forEach((l, i) => expect(l).toBe(line(i))) // whole lines only, in order
    // One huge line still gets cut, mid-line.
    const one = styleGuideBlock('x'.repeat(20000), 'S.md')
    expect(one).toContain(`${'x'.repeat(STYLE_CAP)}\n\n[Cut at 8 KB`)
    expect(one).not.toContain('x'.repeat(STYLE_CAP + 1))
  })
  test('styleGuideCandidates: nearest first, 5 folders at most, never /srv/www or above', async () => {
    setStyleStops(['/srv', '/srv/www'])
    expect(styleGuideCandidates('/srv/www/webapp')).toEqual(['/srv/www/webapp/docs/STYLE.md'])
    expect(styleGuideCandidates('/srv/www/webapp/web/src/')).toEqual(['/srv/www/webapp/web/src/docs/STYLE.md', '/srv/www/webapp/web/docs/STYLE.md', '/srv/www/webapp/docs/STYLE.md'])
    expect(styleGuideCandidates('/srv/www/a/b/c/d/e/f')).toEqual(['/srv/www/a/b/c/d/e/f/docs/STYLE.md', '/srv/www/a/b/c/d/e/docs/STYLE.md', '/srv/www/a/b/c/d/docs/STYLE.md', '/srv/www/a/b/c/docs/STYLE.md', '/srv/www/a/b/docs/STYLE.md'])
    expect(styleGuideCandidates('/home/owner//proj/./x/..')).toEqual(['/home/owner/proj/docs/STYLE.md', '/home/owner/docs/STYLE.md', '/home/docs/STYLE.md'])
    expect(styleGuideCandidates('/srv/www')).toEqual([])
    expect(styleGuideCandidates('/')).toEqual([])
    expect(styleGuideCandidates('relative/dir')).toEqual([])
  })
  test('styleGuideCandidates never reaches the home folder, which holds projects too', async () => {
    setStyleStops(['/srv', '/srv/www'])
    expect(styleGuideCandidates('/home/owner/projects/foo/web', '/home/owner')).toEqual(['/home/owner/projects/foo/web/docs/STYLE.md', '/home/owner/projects/foo/docs/STYLE.md', '/home/owner/projects/docs/STYLE.md'])
    expect(styleGuideCandidates('/home/owner//proj/./x/..', '/home/owner/')).toEqual(['/home/owner/proj/docs/STYLE.md'])
    expect(styleGuideCandidates('/home/owner', '/home/owner')).toEqual([])
    expect(styleGuideCandidates('/srv/www/webapp', '/home/sam')).toEqual(['/srv/www/webapp/docs/STYLE.md'])
    expect(styleGuideCandidates('/home/owner/proj', 'relative')).toEqual(['/home/owner/proj/docs/STYLE.md', '/home/owner/docs/STYLE.md', '/home/docs/STYLE.md'])
  })
  test('the owner comes from owner.json, else the home edition\'s name (a clean install always has the file)', async () => {
    expect(ownerFromJson('{"name":" Sam "}')).toBe('Sam')
    expect(ownerFromJson('{"name":""}')).toBeNull()
    expect(ownerFromJson('nonsense')).toBeNull()
    expect(stopDirsFromJson('{"name":"x","stopDirs":["/data","/srv/www",5]}')).toEqual(['/data', '/srv/www'])
    expect(stopDirsFromJson('{}')).toEqual([])
    setOwner(null)
    expect([owner(), ownerPossessive()]).toEqual(['the owner', "the owner's"])
    setOwner('Sam')
    expect(ownerPossessive()).toBe("Sam's")
    setOwner('James')
    expect(ownerPossessive()).toBe("James'")
    setOwner(null)
  })
})
