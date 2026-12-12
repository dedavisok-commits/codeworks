import type { On, ToolSpec } from 'claude-code'

import { call, isOn, withTimeout, type BridgePart } from './kit.ts'

/**
 * Gemini tools (server: server/src/features/gemini-tools/): make_image and watch_video. Claude makes no pictures and
 * watches no videos; Gemini does both. CodeWorks itself runs agy (Google's command-line tool, signed in to the owner's
 * Google subscription, never an API key): the session only sends its words, and gets back the saved picture's path or
 * Gemini's written answer.
 *
 * The tools are registered at session start only when the feature is on then (a feature turned on reaches sessions
 * started after that). The session.start matcher combines two fields every start has (`surface` and `cwd`, each with a
 * pattern matching every value): `{}`, `{ isInteractive }`, `{ cwd }`, `{ surface }` and the two `cwd`+`isInteractive`
 * pairs are taken, and the engine refuses two hooks of one mod with the same matcher; this one still matches every start.
 * Turned off later: the call says so (the loader's marked 404, or isOn) and does nothing.
 *
 * A job takes minutes (Gemini, a retry when Google is busy, a download), far past the engine's 30 s default for a fetch,
 * so the kit's call is given a longer time limit; a tool's own call has no hook budget.
 */
export const part: BridgePart = { id: 'gemini-tools', feature: 'gemini-tools', order: 400 }

export const IMAGE_TOOL = 'mcp__codeworks-bridge__make_image'
export const VIDEO_TOOL = 'mcp__codeworks-bridge__watch_video'
/** How long a call waits for CodeWorks: a little past each job's own limit on the server (tools.ts LIMITS). */
export const IMAGE_MS = 450_000
export const VIDEO_MS = 590_000

export const imageTool = (): ToolSpec => ({
  name: 'make_image',
  description: "Make a picture with Gemini (Claude can't make images). CodeWorks runs Gemini on the owner's Google subscription and saves the picture in this project's generated-images folder as a JPG, PNG or WebP file, then tells you its path: open it with Read to check it, and call again with a clearer description if it is wrong. Describe the picture fully (subject, style, colours, any text to show in it). Takes about half a minute, sometimes a few minutes. Each project may make 50 pictures a day. Never describe real private people or put keys or passwords in the description: it goes to Google.",
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The description of the picture (up to 4,000 characters).' },
      aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '4:5', '5:4', '21:9'], description: 'Its shape; 1:1 when left out.' },
      name: { type: 'string', description: 'A short name for the file, like "lighthouse-logo" (the date and time are added). Left out: the first words of the description.' },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
  isDeferred: false,
})

export const videoTool = (): ToolSpec => ({
  name: 'watch_video',
  description: "Have Gemini watch a video, picture and sound together, and answer about it in text (Claude can't watch video). Give a video file inside this project (mp4, mov, webm, avi, mpeg, wmv, flv, 3gp; up to 500 MB) or a public YouTube link (downloaded first, up to two hours). Ask a question, or leave it out for a timestamped summary of what is shown, said and heard. Takes a minute or more, up to about ten for a long video. Each project may watch 20 videos a day. The video and question go to Google on the owner's subscription. For a still of a moment Gemini names, cut the frame out with ffmpeg and open it with Read.",
  inputSchema: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'A video file in this project (a path from the project folder, or absolute), or a YouTube link.' },
      question: { type: 'string', description: 'What to find out (up to 4,000 characters). Left out: a timestamped summary of the whole video.' },
    },
    required: ['source'],
    additionalProperties: false,
  },
  isDeferred: false,
})

const FAIL = "CodeWorks couldn't reach Gemini for this, so nothing was done. Tell the owner the Gemini tools didn't answer."
const OFF = 'The Gemini tools are turned off in CodeWorks (Settings › Features), so nothing was done.'
const SLOW = "CodeWorks didn't answer in time, so the result is lost (a picture may still have been saved in the project's generated-images folder)."

/** The tool's answer from CodeWorks' reply (the kit's call): its text, its own refusal as written, or what to do instead. */
function answerOf(r: { ok: boolean; json: Record<string, unknown>; status?: number } | undefined): { result: string } | { deny: string } {
  if (r === undefined) return { deny: SLOW }
  if (r.ok && typeof r.json.text === 'string' && r.json.text) return { result: r.json.text }
  if (r.json.featureOff === part.feature) return { deny: OFF }
  // CodeWorks' own refusals (written for Claude) pass on as they are; a bad key, a CodeWorks that isn't there (the kit's
  // own words) or a fault says what to do instead.
  const error = typeof r.json.error === 'string' ? r.json.error : ''
  if (!error || error === 'unauthorized' || error === 'Not found' || error === 'CodeWorks is not running' || error.startsWith('This session has no CodeWorks key')) return { deny: FAIL }
  return { deny: error }
}

const str = (x: unknown) => (typeof x === 'string' ? x : '')

export function register(on: On): void {
  on('session.start', { surface: /.*/, cwd: /.*/ }, async ($, e, next) => {
    try {
      if (await isOn($, part.feature)) {
        await $.tool.register(imageTool())
        await $.tool.register(videoTool())
      }
    } catch { /* no tools: the session goes on without them */ }
    return next(e)
  })

  on('tool.call', { tool: IMAGE_TOOL }, async ($, e) => {
    if (!(await isOn($, part.feature))) return { deny: OFF }
    if (!str(e.prompt).trim()) return { deny: 'Describe the picture to make; nothing was made.' }
    try {
      const body: Record<string, unknown> = { sessionId: await $.session.id(), prompt: str(e.prompt) }
      if (e.aspect_ratio !== undefined) body.aspect_ratio = e.aspect_ratio
      if (e.name !== undefined) body.name = e.name
      return answerOf(await withTimeout($, call($, '/api/mod/gemini-tools/image', body, { timeoutMs: IMAGE_MS }), IMAGE_MS - 5_000))
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))

  on('tool.call', { tool: VIDEO_TOOL }, async ($, e) => {
    if (!(await isOn($, part.feature))) return { deny: OFF }
    if (!str(e.source).trim()) return { deny: 'Give the video: a file in this project or a YouTube link; nothing was watched.' }
    try {
      const body: Record<string, unknown> = { sessionId: await $.session.id(), source: str(e.source) }
      if (e.question !== undefined) body.question = e.question
      return answerOf(await withTimeout($, call($, '/api/mod/gemini-tools/video', body, { timeoutMs: VIDEO_MS }), VIDEO_MS - 5_000))
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))
}
