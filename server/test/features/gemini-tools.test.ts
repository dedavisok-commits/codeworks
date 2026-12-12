import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN, STATE_DIR } from '../../src/config.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { busyAnswer, imagePathsIn, parseAgy, programEnv, quotaAnswer, runProgram, sandboxArgs, setProgramsForTests } from '../../src/features/gemini-tools/run.js';
import { cleanImageAsk, cleanVideoAsk, IMAGE_MODEL, imagePrompt, pictureType, resetJobsForTests, stemOf, VIDEO_MODEL, youtubeId } from '../../src/features/gemini-tools/tools.js';
import { countOne, DAILY_CAP, dayOf, usedToday } from '../../src/features/gemini-tools/usage.js';
import { EXTRA_DENY, FAIL_DENY, gateScript, hookCommand, ownerDenyRules, writeRules } from '../../src/features/gemini-tools/rules.js';
import { spawnSync } from 'node:child_process';
import { makeCtx, type TestCtx } from '../testctx.js';

// Gemini tools: making a picture and watching a video through agy, with stand-ins for agy and yt-dlp (small Node scripts
// in this file's temp folder). The real agy, yt-dlp, Google and the owner's agy folder are never reached: the stand-ins
// run in the same bubblewrap sandbox the real ones get, with a made-up agy folder, swapped in with setProgramsForTests.

const fail = (f: () => unknown): { code?: number; message: string } => {
  try { f(); } catch (e) { return { code: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; }
  throw new Error('expected it to throw');
};

describe('the pure parts', () => {
  it('reads agy\'s stream-json: conversation, model, status, answer, the files it read; other lines are skipped', () => {
    const lines = [
      'not json',
      JSON.stringify({ event: 'init', conversation_id: 'c1', init: { model: 'gemini-4-neon-high', cwd: '/x' } }),
      JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/x/video.mp4' } } } }),
      JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Hel' } }),
      '{ broken',
      JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'Hello there' } }),
    ].join('\n');
    const r = parseAgy(lines);
    expect(r).toMatchObject({ conversationId: 'c1', model: 'gemini-4-neon-high', status: 'SUCCESS', response: 'Hello there', reads: ['/x/video.mp4'] });
    expect(parseAgy(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'only deltas' } })).response).toBe('only deltas');
  });

  it('finds pictures named under agy\'s folder only, file:// addresses decoded, newest mention first', () => {
    const brain = '/home/u/.gemini/antigravity-cli/brain';
    const texts = [
      `Saved: [a](file://${brain}/c1/a%20b_1.jpg) and \`${brain}/c1/a b_1.jpg\``,
      `also /etc/passwd.png and ${brain}/../secret.png and ${brain}/c1/pic_2.PNG.`,
    ];
    expect(imagePathsIn(texts, brain)).toEqual([`${brain}/c1/pic_2.PNG`, `${brain}/c1/a b_1.jpg`]);
  });

  it('tells Google\'s busy answer from its allowance answer', () => {
    expect(busyAnswer('HTTP 503 / UNAVAILABLE: no capacity available for model')).toBe(true);
    expect(busyAnswer('all good')).toBe(false);
    // An ordinary word in an answer is no status.
    expect(busyAnswer('The audio track is unavailable at 00:03, and error 503 shows on the screen.')).toBe(false);
    expect(busyAnswer('The server looked overloaded in the video')).toBe(false);
    expect(quotaAnswer('429 RESOURCE_EXHAUSTED')).toBe(true);
    expect(quotaAnswer('The speaker talks about the quota and rate limit of the API')).toBe(false);
  });

  it('YouTube links give their id; anything else gives null', () => {
    for (const u of ['https://www.youtube.com/watch?v=jNQXAC9IVRw', 'https://youtu.be/jNQXAC9IVRw?t=3', 'https://m.youtube.com/shorts/jNQXAC9IVRw', 'http://youtube.com/live/jNQXAC9IVRw', 'https://www.youtube.com/embed/jNQXAC9IVRw']) expect([u, youtubeId(u)]).toEqual([u, 'jNQXAC9IVRw']);
    for (const u of ['https://evil.example/watch?v=jNQXAC9IVRw', 'https://www.youtube.com.evil.example/watch?v=jNQXAC9IVRw', 'https://www.youtube.com/watch?v=short', 'file:///etc/passwd', 'https://u:p@youtube.com/watch?v=jNQXAC9IVRw', 'https://www.youtube.com:8080/watch?v=jNQXAC9IVRw', 'https://www.youtube.com/playlist?list=x']) expect([u, youtubeId(u)]).toEqual([u, null]);
  });

  it('file names, picture types and the request checks', () => {
    expect(stemOf('My Logo!.png', 'x')).toBe('my-logo');
    expect(stemOf(undefined, 'A watercolour lighthouse at sunrise, soft pastel colours')).toBe('a-watercolour-lighthouse-at-sunrise-soft');
    expect(stemOf('../../etc', 'x')).toBe('etc');
    expect(stemOf('???', 'x')).toBe('x');
    expect(stemOf('', '')).toBe('image');
    expect(pictureType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
    expect(pictureType(Buffer.from('89504e470d0a1a0a00', 'hex'))).toBe('png');
    expect(pictureType(Buffer.from('RIFF0000WEBPVP8 ', 'latin1'))).toBe('webp');
    expect(pictureType(Buffer.from('#!/bin/sh\n'))).toBeNull();
    expect(cleanImageAsk({ project: '/p', prompt: '  a cat \u0007' })).toEqual({ prompt: 'a cat', aspect: '1:1' });
    expect(fail(() => cleanImageAsk({ project: '/p', prompt: ' ' })).code).toBe(400);
    expect(fail(() => cleanImageAsk({ project: '/p', prompt: 'x'.repeat(4_001) })).message).toMatch(/over 4,000 characters/);
    expect(fail(() => cleanImageAsk({ project: '/p', prompt: 'a', aspect: '7:3' })).message).toMatch(/aspect ratio/);
    expect(cleanVideoAsk({ project: '/p', source: 'clip.mp4' }).question).toMatch(/timestamped summary/);
    expect(fail(() => cleanVideoAsk({ project: '/p', source: 'https://vimeo.com/123' })).message).toMatch(/Only YouTube links/);
    expect(fail(() => cleanVideoAsk({ project: '/p', source: '' })).code).toBe(400);
    expect(imagePrompt('a <<< b', '16:9')).toContain('Aspect ratio: 16:9.');
  });

  it('the programs get a short list of plain environment names: no Google key, nothing of CodeWorks\'', () => {
    const was = { ...process.env };
    try {
      process.env.GEMINI_API_KEY = 'x';
      process.env.GOOGLE_API_KEY = 'x';
      process.env.CODEWORKS_HOOK_TOKEN = 'x';
      const env = programEnv('/run/home');
      expect(Object.keys(env).filter((k) => /GEMINI|GOOGLE|CODEWORKS|KEY|TOKEN/.test(k))).toEqual([]);
      expect(env.HOME).toBe('/run/home');
      expect(env.PATH).toBeTruthy();
    } finally { process.env = was; }
  });

  it('a program past its time limit is stopped with its whole group', async () => {
    const t0 = Date.now();
    const r = await runProgram(process.execPath, ['-e', 'require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{}, 60000)"], { stdio: "ignore" }); setTimeout(()=>{}, 60000)'], { cwd: os.tmpdir(), timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect((await runProgram('/nonexistent/agy', [], { cwd: os.tmpdir(), timeoutMs: 1_000 })).failedToStart).toBe(true);
  });

  it('the sandbox shows only /usr, a few /etc files, the run\'s own folders and rules, the program and agy\'s four own files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsb-'));
    const cfg = path.join(dir, 'agy');
    for (const d of ['builtin', 'bin', 'conversations', 'brain']) fs.mkdirSync(path.join(cfg, d), { recursive: true });
    for (const f of ['settings.json', 'antigravity-oauth-token', 'installation_id', 'conversation_summaries.db']) fs.writeFileSync(path.join(cfg, f), 'x');
    setProgramsForTests({ agyConfigDir: cfg });
    try {
      const sb = { work: path.join(dir, 'run', 'work'), home: path.join(dir, 'run', 'home'), brain: path.join(dir, 'run', 'brain'), rules: path.join(dir, 'run', 'rules') };
      const binds = (a: string[]) => {
        const out: Array<[string, string]> = [];
        for (let i = 0; i < a.length && a[i] !== '--'; i++) if (/^--(ro-)?bind(-try)?$/.test(a[i])) { out.push([a[i + 1], a[i + 2]]); i += 2; }
        return out;
      };
      let resolv = '/etc/resolv.conf';
      try { resolv = fs.realpathSync(resolv); } catch { /* as named */ }
      const etc = ['/etc/ssl', '/etc/ca-certificates', resolv, '/etc/hosts', '/etc/nsswitch.conf', '/etc/gai.conf', '/etc/host.conf', '/etc/passwd', '/etc/group', '/etc/localtime', '/etc/ld.so.cache'];
      const agyBin = '/opt/agy/bin/agy';
      const a = sandboxArgs(agyBin, ['-p', 'x'], sb);
      // agy's own settings file is never shown: the run's own rules are, in its place.
      const own = ['antigravity-oauth-token', 'installation_id', 'builtin', 'bin'].map((n) => path.join(cfg, n));
      const rules = [path.join(sb.rules, 'settings.json'), path.join(sb.rules, 'config', 'hooks.json'), path.join(sb.rules, 'config', 'cw-gate.mjs')];
      const node = process.execPath.startsWith('/usr/') ? [] : [process.execPath];
      expect(binds(a).map(([src]) => src).sort()).toEqual(['/usr', ...etc, sb.work, sb.brain, ...own, ...rules, ...node, agyBin].sort());
      const to = (src: string) => binds(a).find(([x]) => x === src)![1];
      expect(to(sb.brain)).toBe(path.join(sb.home, '.gemini', 'antigravity-cli', 'brain'));
      expect(to(rules[0])).toBe(path.join(sb.home, '.gemini', 'antigravity-cli', 'settings.json'));
      expect(to(rules[1])).toBe(path.join(sb.home, '.gemini', 'config', 'hooks.json'));
      expect(to(rules[2])).toBe(path.join(sb.home, '.gemini', 'config', 'cw-gate.mjs'));
      expect(a.flatMap((x, i) => (x === '--ro-bind' ? [a[i + 1]] : []))).toEqual(expect.arrayContaining(rules));
      // The home folder is an empty tmpfs; nothing is made on this server; the environment is cleared.
      expect(a.join(' ')).toContain(`--tmpfs ${sb.home}`);
      expect(fs.existsSync(path.join(dir, 'run'))).toBe(false);
      expect(a).toContain('--clearenv');
      expect(a.slice(a.indexOf('--'))).toEqual(['--', agyBin, '-p', 'x']);
      // Read-only: everything but the work folder, the run's brain folder and agy's sign-in.
      const rw = a.flatMap((x, i) => (x === '--bind' ? [a[i + 1]] : []));
      expect(rw.sort()).toEqual([sb.work, sb.brain, path.join(cfg, 'antigravity-oauth-token')].sort());
      // yt-dlp gets none of agy's files.
      expect(binds(sandboxArgs('/opt/yt-dlp', [], { ...sb, brain: null, rules: null })).map(([src]) => src).filter((x) => x.startsWith(cfg) || x.startsWith(sb.rules))).toEqual([]);
      // agy is never run without the run's own rules.
      expect(() => sandboxArgs(agyBin, [], { ...sb, rules: null })).toThrow(/own rules/);
      // A settings file that is a link is not followed, and agy isn't run without its own rules.
      fs.rmSync(path.join(cfg, 'settings.json'));
      fs.symlinkSync(path.join(cfg, 'installation_id'), path.join(cfg, 'settings.json'));
      expect(() => sandboxArgs(agyBin, [], sb)).toThrow(/settings file/);
    } finally { setProgramsForTests(null); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the run\'s rules keep every deny rule of the owner\'s own settings and add the web ones; his file is only read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrules-'));
    try {
      const owner = path.join(dir, 'owner-settings.json');
      const text = JSON.stringify({ permissions: { deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'execute_url(*)', 'mcp(*)'] }, other: 1 });
      fs.writeFileSync(owner, text);
      const rules = path.join(dir, 'rules');
      fs.mkdirSync(rules);
      writeRules(rules, owner, '/run/work', '/run/home', 'image', '/usr/bin/node');
      expect(JSON.parse(fs.readFileSync(path.join(rules, 'settings.json'), 'utf8'))).toEqual({ permissions: { deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'execute_url(*)', 'mcp(*)', ...EXTRA_DENY] } });
      expect(EXTRA_DENY).toEqual(['read_url(*)', 'download_url(*)']);
      // The gate is named by its absolute path inside the sandbox, with a deny of its own when it fails.
      expect(JSON.parse(fs.readFileSync(path.join(rules, 'config', 'hooks.json'), 'utf8'))).toEqual({ 'codeworks-gate': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `/usr/bin/timeout -k 5 30 /usr/bin/node /run/home/.gemini/config/cw-gate.mjs || printf '%s' '${FAIL_DENY}'`, timeout: 60 }] }] } });
      expect(fs.readFileSync(owner, 'utf8')).toBe(text);
      // A settings file whose deny rules can't be kept is refused, never taken as "no rules".
      for (const bad of ['{"permissions":{"deny":"all"}}', '{"permissions":{"deny":[]}}', '{"permissions":{}}', '{"deny":["command(*)"]}', 'not json', '[]']) {
        fs.writeFileSync(owner, bad);
        fs.rmSync(rules, { recursive: true, force: true });
        fs.mkdirSync(rules);
        expect([bad, (() => { try { writeRules(rules, owner, '/run/work', '/run/home', 'video', '/usr/bin/node'); return 'written'; } catch { return 'refused'; } })()]).toEqual([bad, 'refused']);
      }
      // A settings file that is a link, or over 64 KB, is refused too.
      const real = path.join(dir, 'real-settings.json');
      fs.writeFileSync(real, text);
      fs.rmSync(owner);
      fs.symlinkSync(real, owner);
      expect(() => ownerDenyRules(owner)).toThrow(/plain file/);
      fs.rmSync(owner);
      fs.writeFileSync(owner, JSON.stringify({ permissions: { deny: ['command(*)'] }, pad: 'x'.repeat(70_000) }));
      expect(() => ownerDenyRules(owner)).toThrow(/64 KB/);
      fs.writeFileSync(owner, text);
      expect(FAIL_DENY).not.toContain("'");
      expect(() => hookCommand('/opt/my node', '/run/g.mjs')).toThrow(/plain path/);
      expect(() => hookCommand('/usr/bin/node', "/run/x';rm -rf ~;'.mjs")).toThrow(/plain path/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the hook command answers deny itself when the gate crashes or hangs (agy lets a call through when its hook fails)', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhook-')));
    try {
      const run = (script: string) => {
        const g = path.join(dir, `g${Math.random().toString(36).slice(2, 8)}.mjs`);
        fs.writeFileSync(g, script);
        const r = spawnSync('/bin/sh', ['-c', hookCommand(process.execPath, g)], { input: JSON.stringify({ toolCall: { name: 'search_web', args: {} } }), encoding: 'utf8', timeout: 15_000 });
        return JSON.parse(r.stdout) as { decision: string };
      };
      expect(run('process.exit(1)').decision).toBe('deny');
      // A gate that hangs (and one that ignores the stop signal) is stopped at its time and the call refused.
      const hang = (script: string) => {
        const g = path.join(dir, `h${Math.random().toString(36).slice(2, 8)}.mjs`);
        fs.writeFileSync(g, script);
        const t0 = Date.now();
        const r = spawnSync('/bin/sh', ['-c', hookCommand(process.execPath, g, 1)], { input: '{}', encoding: 'utf8', timeout: 15_000 });
        return { decision: (JSON.parse(r.stdout) as { decision: string }).decision, ms: Date.now() - t0 };
      };
      const h1 = hang('setTimeout(() => {}, 60000)');
      expect(h1.decision).toBe('deny');
      expect(h1.ms).toBeLessThan(5_000);
      const h2 = hang("process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)");
      expect(h2.decision).toBe('deny');
      expect(h2.ms).toBeLessThan(10_000);
      expect(run('throw new Error("x")').decision).toBe('deny');
      expect(run(gateScript(path.join(dir, 'work'), 'video')).decision).toBe('deny');
      expect(JSON.parse(FAIL_DENY).decision).toBe('deny');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the gate allows only the job\'s own calls with agy\'s exact arguments, and reads inside its work folder; everything else is refused', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwgate-')));
    try {
      const work = path.join(dir, 'work');
      fs.mkdirSync(work);
      const vid = path.join(work, 'video.mp4');
      fs.writeFileSync(vid, 'x');
      fs.writeFileSync(path.join(dir, 'token'), 'x');
      fs.symlinkSync(path.join(dir, 'token'), path.join(work, 'sneaky.mp4'));
      fs.mkdirSync(path.join(dir, 'outside', 'deep'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'outside', 'v.mp4'), 'x');
      fs.symlinkSync(path.join(dir, 'outside', 'deep'), path.join(work, 'out'));
      const gate = (kind: 'image' | 'video', input: string) => {
        const f = path.join(dir, `gate-${kind}.mjs`);
        if (!fs.existsSync(f)) fs.writeFileSync(f, gateScript(work, kind));
        const r = spawnSync(process.execPath, [f], { input, encoding: 'utf8', timeout: 10_000 });
        expect(r.stdout.length).toBeLessThan(300);
        return JSON.parse(r.stdout).decision as string;
      };
      const call = (name: string, args?: unknown) => JSON.stringify({ toolCall: { id: 't1', name, ...(args === undefined ? {} : { args }) }, hookEventName: 'PreToolUse' });
      const helper = { Prompt: 'Make a blue circle', Role: 'Image Generator', TypeName: 'image-generator' };
      const cases: Array<['image' | 'video', string, string]> = [
        // What agy really sends for a picture (its hook runner, 2026-12-06).
        ['image', call('invoke_subagent', helper), 'allow'],
        ['image', call('generate_image', { AspectRatio: '1:1', ImageName: 'blue_circle', Prompt: 'a blue circle' }), 'allow'],
        ['image', call('send_message', { Message: 'Image path: /x.jpg', Recipient: 'f0d11f94-bc4c-40fb-8a81-115558912ecd' }), 'allow'],
        // Another helper, a spoofed one, extra or odd arguments.
        ['image', call('invoke_subagent', { ...helper, TypeName: 'research' }), 'deny'],
        ['image', call('invoke_subagent', { Prompt: 'image-generator', TypeName: 'browser' }), 'deny'],
        ['image', call('invoke_subagent', { subagents: [{ type_name: 'research' }, { type_name: 'image-generator' }] }), 'deny'],
        ['image', call('invoke_subagent', { ...helper, Extra: 'x' }), 'deny'],
        ['image', call('invoke_subagent', { ...helper, TypeName: ['image-generator'] }), 'deny'],
        ['image', call('generate_image', { Prompt: 'x', ImagePaths: ['/etc/passwd'] }), 'deny'],
        ['image', call('generate_image', { Prompt: 'x', AspectRatio: { a: 1 } }), 'deny'],
        ['image', call('generate_image', {}), 'deny'],
        ['image', call('generate_image', { Prompt: 'x', ImageName: '../../work/evil' }), 'deny'],
        ['image', call('generate_image', { Prompt: 'x', ImageName: 'red-bicycle_hello' }), 'allow'],
        ['image', call('read_file', { Path: vid }), 'deny'],
        // A video job reads its own file, by path or file: address.
        ['video', call('read_file', { Path: vid }), 'allow'],
        ['video', call('read_file', { Path: `file://${vid}` }), 'allow'],
        ['video', call('generate_image', { Prompt: 'x' }), 'deny'],
        ['video', call('read_file', { Path: path.join(dir, 'token') }), 'deny'],
        ['video', call('read_file', { Path: path.join(work, 'sneaky.mp4') }), 'deny'],
        ['video', call('read_file', { Path: `${work}/../token` }), 'deny'],
        // A link inside the work folder pointing out, then "..": the kernel follows the link first.
        ['video', call('read_file', { Path: `${work}/out/../v.mp4` }), 'deny'],
        ['video', call('read_file', { Path: `file://${work}/out/../v.mp4` }), 'deny'],
        ['video', call('read_file', { Path: `${work}//video.mp4` }), 'deny'],
        ['video', call('read_file', { Path: `${work}/./video.mp4` }), 'deny'],
        ['video', call('read_file', { Path: '/proc/self/cwd/video.mp4' }), 'deny'],
        ['video', call('read_file', { Path: '/dev/fd/0' }), 'deny'],
        ['video', call('read_file', { Path: `file://${work}/video%2Emp4` }), 'deny'],
        ['video', call('read_file', { Path: `file://${work}/video.mp4?x` }), 'deny'],
        ['video', call('read_file', { Path: `file://${work}\\video.mp4` }), 'deny'],
        ['video', call('read_file', { Path: work }), 'deny'],
        ['video', call('read_file', { Path: 'video.mp4' }), 'deny'],
        ['video', call('read_file', { Path: '~/.gemini/antigravity-cli/antigravity-oauth-token' }), 'deny'],
        ['video', call('read_file', { Path: 'file://localhost/etc/passwd' }), 'deny'],
        ['video', call('read_file', { Path: 'file:/etc/passwd' }), 'deny'],
        ['video', call('read_file', { Path: 'FILE:///etc/passwd' }), 'deny'],
        ['video', call('read_file', { Path: `https://example.com${vid}` }), 'deny'],
        ['video', call('read_file', { Path: `${vid}\u0000` }), 'deny'],
        ['video', call('read_file', { Path: vid, Url: 'file:///etc/passwd' }), 'deny'],
        ['video', call('read_file', { Path: [vid] }), 'deny'],
        ['video', call('read_file', [vid]), 'deny'],
        ['video', call('read_file'), 'deny'],
        ['video', call('view_file', { AbsolutePath: vid }), 'deny'],
        ['video', call('grep_search', { SearchPath: work, Includes: ['/etc/**'] }), 'deny'],
        ['video', call('list_dir', { DirectoryPath: work }), 'deny'],
        // Never: web search, web pages, the browser, commands, writing, MCP.
        ['video', call('search_web', { query: 'boiling point' }), 'deny'],
        ['image', call('search_web', { query: 'boiling point' }), 'deny'],
        ['video', call('read_url_content', { Url: 'https://example.com' }), 'deny'],
        ['image', call('open_browser_url', { Url: 'https://example.com' }), 'deny'],
        ['video', call('browser_subagent', {}), 'deny'],
        ['image', call('run_command', { CommandLine: 'curl https://example.com' }), 'deny'],
        ['video', call('write_to_file', { TargetFile: path.join(work, 'x') }), 'deny'],
        ['image', call('call_mcp_tool', {}), 'deny'],
        ['image', call('constructor', {}), 'deny'],
        ['image', call('__proto__', {}), 'deny'],
        ['video', 'not json', 'deny'],
        ['video', JSON.stringify({ toolCall: 'read_file' }), 'deny'],
        // A huge name or argument is refused with one short, whole answer (nothing of it repeated).
        ['video', call('read_file', { ['K'.repeat(200_000)]: vid }), 'deny'],
        ['video', call('x'.repeat(300_000), {}), 'deny'],
      ];
      for (const [kind, input, want] of cases) expect([kind, input.slice(0, 140), gate(kind, input)]).toEqual([kind, input.slice(0, 140), want]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a program that exits but leaves a daemon holding its output still ends the run', async () => {
    const t0 = Date.now();
    // The grandchild leaves the group (setsid) and keeps the pipes for 4 s; the run ends about 2 s after its parent exits.
    const r = await runProgram(process.execPath, ['-e', 'require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{}, 4000)"], { stdio: "inherit", detached: true }).unref(); console.log("bye")'], { cwd: os.tmpdir(), timeoutMs: 60_000 });
    expect(r.timedOut).toBe(false);
    expect(r.stdout).toContain('bye');
    expect(Date.now() - t0).toBeLessThan(3_900);
  });

  it('counts each project\'s day apart', () => {
    const t = makeCtx();
    try {
      migrateFor(t);
      const now = new Date(2026, 11, 6, 23, 59).getTime();
      expect(dayOf(now)).toBe('2026-12-06');
      expect(countOne(t.ctx.db, '/p', 'image', now)).toBe(1);
      expect(countOne(t.ctx.db, '/p', 'image', now)).toBe(2);
      expect(usedToday(t.ctx.db, '/q', 'image', now)).toBe(0);
      expect(usedToday(t.ctx.db, '/p', 'video', now)).toBe(0);
      expect(usedToday(t.ctx.db, '/p', 'image', now + 120_000)).toBe(0);
    } finally { void t.cleanup(); }
  });
});

function migrateFor(t: TestCtx) {
  t.ctx.db.exec('CREATE TABLE IF NOT EXISTS f_gemini_tools__use (project TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (project, day, kind))');
}

/* ----------------------------------------------------- the stand-ins ----------------------------------------------------- */

const AGY = `
const fs = require('fs'), path = require('path');
const here = path.dirname(process.argv[1]);
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'mode.json'), 'utf8'));
const args = process.argv.slice(2);
const cf = path.join(here, 'count'); let n = 0; try { n = +fs.readFileSync(cf, 'utf8'); } catch {} n++; fs.writeFileSync(cf, String(n));
const files = {}; for (const f of fs.readdirSync(process.cwd())) files[f] = fs.readFileSync(f).toString('base64');
const can = (f) => { try { fs.readFileSync(f); return true; } catch { return false; } };
const sees = (d) => { try { fs.readdirSync(d); return true; } catch { return false; } };
const agyDir = path.join(process.env.HOME, '.gemini', 'antigravity-cli');
const reach = { repo: sees(cfg.repo), realHome: sees(cfg.realHome), secret: can(cfg.secret), outside: can(cfg.outside), project: sees(cfg.project), realAgy: sees(cfg.agyConfig), settings: can(path.join(agyDir, 'settings.json')), token: can(path.join(agyDir, 'antigravity-oauth-token')), oldConversations: sees(path.join(agyDir, 'conversations')) };
let wrote = true; try { fs.writeFileSync(path.join(agyDir, 'settings.json'), 'changed'); } catch { wrote = false; }
reach.settingsWritable = wrote;
const cfgDir = path.join(process.env.HOME, '.gemini', 'config');
reach.gate = can(path.join(cfgDir, 'hooks.json')) && can(path.join(cfgDir, 'cw-gate.mjs'));
let gw = false; for (const f of ['hooks.json', 'cw-gate.mjs']) { try { fs.writeFileSync(path.join(cfgDir, f), 'changed'); gw = true; } catch {} try { fs.unlinkSync(path.join(cfgDir, f)); gw = true; } catch {} }
reach.gateWritable = gw;
let rules = ''; try { rules = fs.readFileSync(path.join(agyDir, 'settings.json'), 'utf8'); } catch {}
fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), env: Object.keys(process.env).sort(), home: process.env.HOME, files, reach, rules }) + '\\n');
const id = '11111111-2222-4333-8444-' + String(n).padStart(12, '0');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ event: 'init', conversation_id: id, init: { model: args[args.indexOf('--model') + 1], cwd: process.cwd() } });
const mode = cfg.modes[Math.min(n, cfg.modes.length) - 1];
const result = (response, status = 'SUCCESS') => out({ event: 'result', result: { conversation_id: id, status, response } });
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(64, 7)]);
const brain = path.join(agyDir, 'brain');
const pic = (name, data = PNG, conv = id) => { const d = path.join(brain, conv); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, name); fs.writeFileSync(f, data); return f; };
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
switch (mode) {
  case 'image': { const f = pic('pic_1796.png'); result('Saved: [pic](file://' + f + ')\\n\`' + f + '\`'); break; }
  case 'image-slow': { wait(600); const f = pic('pic_1796.png'); result('Saved at ' + f); break; }
  case 'image-silent': { pic('pic_1796.png'); result('Done, the image is ready.'); break; }
  case 'busy': result('Image generation failed due to a server capacity error (HTTP 503 / UNAVAILABLE: no capacity available).'); break;
  case 'quota': result('generate_image failed: 429 RESOURCE_EXHAUSTED, quota exceeded'); break;
  case 'not-image': { const f = pic('pic_1.jpg', Buffer.from('#!/bin/sh\\necho hi\\n')); result('Saved at ' + f); break; }
  case 'outside': result('Saved at ' + cfg.outside); break;
  case 'link': { const d = path.join(brain, id); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, 'pic_9.png'); fs.symlinkSync(cfg.outside, f); result('Saved at ' + f); break; }
  case 'other-conversation': { const f = pic('pic_7.png', PNG, '99999999-2222-4333-8444-000000000009'); result('Saved at ' + f); break; }
  case 'sub-image': {
    const sub = '55555555-2222-4333-8444-000000000005';
    out({ event: 'step_update', step_update: { step_type: 'subagent', state: 'DONE', subagent_info: { subagents: [{ type_name: 'image-generator', conversation_id: sub }] } } });
    const f = pic('pic_5.png', PNG, sub); result('Saved at ' + f); break;
  }
  case 'old': { const f = pic('pic_old.png'); fs.utimesSync(f, new Date(2020, 0, 1), new Date(2020, 0, 1)); result('Saved at ' + f); break; }
  case 'video': {
    const v = fs.readdirSync(process.cwd()).find((x) => x.startsWith('video.'));
    out({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: path.join(process.cwd(), v) } } } });
    result('In [' + v + '](file://' + path.join(process.cwd(), v) + '):\\n00:00 a red square\\n00:05 the tone rises'); break;
  }
  case 'video-noread': result('It probably shows a cat.'); break;
  case 'video-unavailable': {
    const v = fs.readdirSync(process.cwd()).find((x) => x.startsWith('video.'));
    out({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: path.join(process.cwd(), v) } } } });
    result('00:01 the screen shows "Service unavailable (503)". The audio is unavailable.'); break;
  }
  case 'video-busy': process.stderr.write('Error: 503 UNAVAILABLE\\n'); process.exit(1);
}
`;

const YTDLP = `
const fs = require('fs'), path = require('path');
const here = path.dirname(process.argv[1]);
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'mode.json'), 'utf8'));
fs.appendFileSync(path.join(here, 'ytdlp-calls.jsonl'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
if (cfg.ytdlp === 'ok') { fs.writeFileSync('video.mp4', 'downloaded video bytes'); }
else if (cfg.ytdlp === 'long') { process.stdout.write('[download] Me at the zoo does not pass filter (duration <= 7200), skipping ..\\n'); }
else { process.stderr.write('WARNING: something\\nERROR: [youtube] jNQXAC9IVRw: Video unavailable\\n'); process.exit(1); }
`;

const OWNER_SETTINGS = '{"permissions":{"deny":["write_file(*)","command(*)"]}}';

describe('Gemini tools through their routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let bin: string;
  let agyConfig: string;
  let outside: string;
  let secret: string;
  const proj = (name: string) => path.join(root, name);
  const images = () => { try { return fs.readdirSync(path.join(proj('alpha'), 'generated-images')); } catch { return []; } };
  const calls = () => { try { return fs.readFileSync(path.join(bin, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; cwd: string; env: string[]; home: string; files: Record<string, string>; reach: Record<string, boolean>; rules: string }); } catch { return []; } };
  const ytCalls = () => { try { return fs.readFileSync(path.join(bin, 'ytdlp-calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[] }); } catch { return []; } };
  const modes = (m: string[], ytdlp = 'ok') => fs.writeFileSync(path.join(bin, 'mode.json'), JSON.stringify({ modes: m, ytdlp, outside, secret, project: proj('beta'), agyConfig, repo: process.cwd(), realHome: os.homedir() }));
  const post = (url: string, body: Record<string, unknown>) => app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
  const image = (body: Record<string, unknown>) => post('/api/mod/gemini-tools/image', body);
  const video = (body: Record<string, unknown>) => post('/api/mod/gemini-tools/video', body);
  /** A fresh stand-in: its count and its calls emptied (each run has its own home, so no earlier picture is ever there). */
  const restart = () => {
    for (const f of ['calls.jsonl', 'ytdlp-calls.jsonl', 'count']) fs.rmSync(path.join(bin, f), { force: true });
  };
  let panes = 0;
  function session(project: string | null, folder?: string): string {
    const id = crypto.randomUUID();
    const cwd = folder ?? proj(project as string);
    fs.mkdirSync(path.join(cwd, '.codeworks'), { recursive: true });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: project ?? '', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-gemini-test-${process.pid}-${++panes}`;
    v.status = 'idle';
    return id;
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwgem-')));
    for (const p of ['alpha', 'beta']) fs.mkdirSync(proj(p), { recursive: true });
    bin = path.join(root, '.bin');
    fs.mkdirSync(bin);
    // A made-up agy folder: its settings and sign-in token (made-up words), and an earlier conversation's folder.
    agyConfig = path.join(root, '.agy');
    fs.mkdirSync(path.join(agyConfig, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(agyConfig, 'builtin'));
    fs.writeFileSync(path.join(agyConfig, 'settings.json'), OWNER_SETTINGS);
    fs.writeFileSync(path.join(agyConfig, 'antigravity-oauth-token'), 'made-up');
    secret = path.join(root, 'secret.txt');
    fs.writeFileSync(secret, 'not for agy');
    outside = path.join(root, 'outside.png');
    fs.writeFileSync(outside, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)]));
    fs.writeFileSync(path.join(bin, 'agy'), `#!${process.execPath}\n${AGY}`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'yt-dlp'), `#!${process.execPath}\n${YTDLP}`, { mode: 0o755 });
    setProgramsForTests({ agy: path.join(bin, 'agy'), ytdlp: path.join(bin, 'yt-dlp'), agyConfigDir: agyConfig, extraBind: bin, retryWaitMs: 10 });
    t = makeCtx([root]);
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /gemini-tools/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  }, 60_000);
  afterAll(async () => { setProgramsForTests(null); setViaApacheForTests(null); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => {
    resetJobsForTests();
    restart();
    fs.rmSync(path.join(proj('alpha'), 'generated-images'), { recursive: true, force: true });
    t.ctx.db.exec('DELETE FROM f_gemini_tools__use');
  });

  it('is on at home by default; off answers the marked 404 and runs nothing', async () => {
    expect(featureOn('gemini-tools')).toBe(true);
    expect((await setFeature(app, t, 'gemini-tools', false)).statusCode).toBe(200);
    modes(['image']);
    const off = await image({ sessionId: session('alpha'), prompt: 'a lighthouse' });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('gemini-tools');
    expect((await video({ sessionId: session('alpha'), source: 'clip.mp4' })).statusCode).toBe(404);
    expect(calls()).toEqual([]);
    expect((await setFeature(app, t, 'gemini-tools', true)).statusCode).toBe(200);
  });

  it('makes a picture: agy is run its way, the picture is copied into the project, the scratch folder goes', async () => {
    modes(['image']);
    const r = await image({ sessionId: session('alpha'), prompt: 'A watercolour lighthouse at sunrise', aspect_ratio: '16:9', name: 'Lighthouse' });
    expect(r.statusCode).toBe(200);
    const saved = images();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^lighthouse-\d{8}-\d{6}\.png$/);
    const file = path.join(proj('alpha'), 'generated-images', saved[0]);
    expect(fs.readFileSync(file).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(fs.statSync(file).mode & 0o777).toBe(0o644);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o755);
    expect(r.json()).toMatchObject({ ok: true, path: file, rel: `generated-images/${saved[0]}` });
    expect(r.json().text).toMatch(new RegExp(`^Made with Gemini \\(${IMAGE_MODEL}, .*saved in the project at ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(PNG.*1 of its ${DAILY_CAP.image} pictures`));
    const [c] = calls();
    expect(c.args.slice(0, 1)).toEqual(['-p']);
    expect(c.args[1]).toContain('Aspect ratio: 16:9.');
    expect(c.args[1]).toContain('<<<\nA watercolour lighthouse at sunrise\n>>>');
    expect(c.args.slice(2)).toEqual(['--model', IMAGE_MODEL, '--print-timeout', expect.stringMatching(/^\d+s$/), '--output-format', 'stream-json', '--disable-slash-commands']);
    expect(c.args.some((a) => /^--(dangerously|settings|mode)\b/.test(a))).toBe(false);
    expect(c.env.filter((k) => /GEMINI|GOOGLE|CODEWORKS|KEY|TOKEN|VITEST/.test(k))).toEqual([]);
    expect(c.cwd.startsWith(path.join(STATE_DIR, 'gemini-tools', 'runs') + path.sep)).toBe(true);
    expect(fs.existsSync(c.cwd)).toBe(false);
    expect(usedToday(t.ctx.db, proj('alpha'), 'image')).toBe(1);
    // A second picture with the same name in the same second gets its own file.
    restart();
    modes(['image']);
    await image({ sessionId: session('alpha'), prompt: 'x', name: 'Lighthouse' });
    expect(images()).toHaveLength(2);
  });

  it('a picture agy saved but did not name is found in its own conversation folder', async () => {
    modes(['image-silent']);
    const r = await image({ sessionId: session('alpha'), prompt: 'a red bicycle' });
    expect(r.statusCode).toBe(200);
    expect(images()[0]).toMatch(/^a-red-bicycle-\d{8}-\d{6}\.png$/);
  });

  it('Google busy: tried once more and counted once; busy twice says so; its allowance used up is not retried', async () => {
    modes(['busy', 'image']);
    const r = await image({ sessionId: session('alpha'), prompt: 'a cat' });
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toMatch(/Google was busy the first time; the retry worked/);
    expect(calls()).toHaveLength(2);
    expect(usedToday(t.ctx.db, proj('alpha'), 'image')).toBe(1);

    restart();
    modes(['busy', 'busy', 'image']);
    const b = await image({ sessionId: session('alpha'), prompt: 'a cat' });
    expect(b.statusCode).toBe(424);
    expect(b.json().error).toMatch(/^No picture was made\. Google had no room .* again on the one retry/);
    expect(calls()).toHaveLength(2);

    restart();
    modes(['quota', 'image']);
    const q = await image({ sessionId: session('alpha'), prompt: 'a cat' });
    expect(q.json().error).toMatch(/allowance is used up for now/);
    expect(calls()).toHaveLength(1);
  });

  it('agy runs sandboxed: it reads only its work folder and its own few files; nothing else of this server is there', async () => {
    modes(['image']);
    expect((await image({ sessionId: session('alpha'), prompt: 'a cat' })).statusCode).toBe(200);
    const [c] = calls();
    // The repo and the real home folder are outside /tmp, so the sandbox's own empty /tmp is not what hides them.
    expect(c.reach).toEqual({ repo: false, realHome: false, secret: false, outside: false, project: false, realAgy: false, settings: true, token: true, oldConversations: false, settingsWritable: false, gate: true, gateWritable: false });
    // The settings agy sees are the run's own: the owner's deny rules and the web ones.
    expect(JSON.parse(c.rules)).toEqual({ permissions: { deny: ['write_file(*)', 'command(*)', ...EXTRA_DENY] } });
    expect(c.home.startsWith(path.join(STATE_DIR, 'gemini-tools', 'runs') + path.sep)).toBe(true);
    expect(fs.readFileSync(path.join(agyConfig, 'settings.json'), 'utf8')).toBe(OWNER_SETTINGS);
    expect(fs.readFileSync(path.join(agyConfig, 'antigravity-oauth-token'), 'utf8')).toBe('made-up');
  });

  it('a picture made by a helper agy started is taken; one in another conversation\'s folder is not', async () => {
    modes(['sub-image']);
    expect((await image({ sessionId: session('alpha'), prompt: 'a cat' })).statusCode).toBe(200);
    restart();
    modes(['other-conversation']);
    const r = await image({ sessionId: session('alpha'), prompt: 'a dog' });
    expect(r.statusCode).toBe(424);
    expect(images()).toHaveLength(1);
  });

  it('takes only a real picture agy made in this run inside its own folder: not a file outside it, a link, an old file or a non-picture', async () => {
    for (const m of ['outside', 'link', 'old', 'not-image']) {
      restart();
      modes([m]);
      const r = await image({ sessionId: session('alpha'), prompt: 'a cat' });
      expect([m, r.statusCode]).toEqual([m, 424]);
      expect(r.json().error).toMatch(/^No picture was made\. Gemini's answer: Saved at /);
    }
    expect(images()).toEqual([]);
  });

  it('holds the daily cap and one job at a time per project, before agy is run', async () => {
    modes(['image']);
    for (let i = 0; i < DAILY_CAP.image; i++) countOne(t.ctx.db, proj('alpha'), 'image');
    const r = await image({ sessionId: session('alpha'), prompt: 'a cat' });
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toMatch(/used today's 50 pictures/);
    expect(calls()).toEqual([]);
    // Another project has its own count.
    modes(['image-slow']);
    const [a, b] = await Promise.all([image({ sessionId: session('beta'), prompt: 'one' }), image({ sessionId: session('beta'), prompt: 'two' })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find((x) => x.statusCode === 409)!.json().error).toMatch(/already working on something for this project/);
    fs.rmSync(path.join(proj('beta'), 'generated-images'), { recursive: true, force: true });
  });

  it('agy is not run when the owner\'s agy settings can\'t be read as rules, and nothing is counted', async () => {
    modes(['image']);
    fs.writeFileSync(path.join(agyConfig, 'settings.json'), 'not json');
    try {
      const r = await image({ sessionId: session('alpha'), prompt: 'a cat' });
      expect(r.statusCode).toBe(424);
      expect(r.json().error).toMatch(/couldn't make this job's rules for agy/);
      expect(calls()).toEqual([]);
      expect(usedToday(t.ctx.db, proj('alpha'), 'image')).toBe(0);
    } finally { fs.writeFileSync(path.join(agyConfig, 'settings.json'), OWNER_SETTINGS); }
  });

  it('refuses a session outside every project, an unknown session and an empty description, running nothing', async () => {
    modes(['image']);
    const folder = path.join(root, '.loose');
    fs.mkdirSync(folder, { recursive: true });
    expect((await image({ sessionId: session(null, folder), prompt: 'a cat' })).json().error).toMatch(/sessions in a CodeWorks project/);
    expect((await image({ sessionId: crypto.randomUUID(), prompt: 'a cat' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/mod/gemini-tools/image', payload: { sessionId: session('alpha'), prompt: 'a cat' } })).statusCode).toBe(401);
    expect((await image({ sessionId: session('alpha'), prompt: ' ' })).statusCode).toBe(400);
    expect(calls()).toEqual([]);
  });

  it('watches a video file of the project: copied into the scratch folder for agy, its answer passed on', async () => {
    fs.mkdirSync(path.join(proj('alpha'), 'clips'), { recursive: true });
    fs.writeFileSync(path.join(proj('alpha'), 'clips', 'demo.mp4'), 'mp4 bytes');
    modes(['video']);
    const r = await video({ sessionId: session('alpha'), source: 'clips/demo.mp4', question: 'When does the tone change?' });
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toMatch(new RegExp(`^Gemini \\(${VIDEO_MODEL}, .*watched clips/demo\\.mp4\\. Today this project has used 1 of its 20 videos\\.\\n\\nIn \\[video\\.mp4\\]\\(clips/demo\\.mp4\\):\\n00:00 a red square\\n00:05 the tone rises\\n`));
    expect(r.json().text).not.toMatch(/no sign that Gemini opened/);
    const [c] = calls();
    expect(Buffer.from(c.files['video.mp4'], 'base64').toString()).toBe('mp4 bytes');
    expect(c.args[1]).toContain('Watch the video file "video.mp4"');
    expect(c.args[1]).toContain('<<<\nWhen does the tone change?\n>>>');
    expect(c.args[3]).toBe(VIDEO_MODEL);
    expect(fs.existsSync(c.cwd)).toBe(false);
    // An absolute path inside the project works too; an answer with no sign of reading the file is marked.
    restart();
    modes(['video-noread']);
    const n = await video({ sessionId: session('alpha'), source: path.join(proj('alpha'), 'clips', 'demo.mp4') });
    expect(n.json().text).toMatch(/no sign that Gemini opened the video file/);
    // A real answer that says "unavailable" and "503" is an answer, not Google being busy.
    restart();
    modes(['video-unavailable']);
    const u = await video({ sessionId: session('alpha'), source: 'clips/demo.mp4' });
    expect(u.statusCode).toBe(200);
    expect(u.json().text).toContain('The audio is unavailable.');
    expect(calls()).toHaveLength(1);
  });

  it('refuses a video outside the project, a link, a hard link, another file type or a missing file, running nothing', async () => {
    modes(['video']);
    fs.writeFileSync(path.join(proj('beta'), 'other.mp4'), 'x');
    fs.mkdirSync(path.join(proj('alpha'), 'clips'), { recursive: true });
    fs.writeFileSync(path.join(proj('alpha'), 'clips', 'notes.txt'), 'x');
    fs.rmSync(path.join(proj('alpha'), 'clips', 'link.mp4'), { force: true });
    fs.symlinkSync(path.join(proj('beta'), 'other.mp4'), path.join(proj('alpha'), 'clips', 'link.mp4'));
    fs.rmSync(path.join(proj('alpha'), 'clips', 'hard.mp4'), { force: true });
    fs.linkSync(path.join(proj('beta'), 'other.mp4'), path.join(proj('alpha'), 'clips', 'hard.mp4'));
    const id = session('alpha');
    const cases: Array<[string, number, RegExp]> = [
      ['../beta/other.mp4', 400, /isn't inside this project/],
      [path.join(proj('beta'), 'other.mp4'), 400, /isn't inside this project/],
      ['clips/link.mp4', 400, /link or not a plain file/],
      ['clips/hard.mp4', 400, /hard link/],
      ['clips/notes.txt', 400, /Gemini watches mp4/],
      ['clips/none.mp4', 404, /no such video file/],
      ['nowhere/none.mp4', 404, /no such video file/],
      ['https://vimeo.com/1234', 400, /Only YouTube links/],
    ];
    for (const [source, code, why] of cases) {
      const r = await video({ sessionId: id, source });
      expect([source, r.statusCode, r.json().error]).toEqual([source, code, expect.stringMatching(why)]);
    }
    expect(calls()).toEqual([]);
    expect(ytCalls()).toEqual([]);
  });

  it('a YouTube link is downloaded first, with yt-dlp told only the plain watch address', async () => {
    modes(['video'], 'ok');
    const r = await video({ sessionId: session('alpha'), source: 'https://youtu.be/jNQXAC9IVRw?si=tracking&list=x' });
    expect(r.statusCode).toBe(200);
    expect(r.json().text).toMatch(/watched https:\/\/www\.youtube\.com\/watch\?v=jNQXAC9IVRw\./);
    const [y] = ytCalls();
    expect(y.args.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=jNQXAC9IVRw']);
    expect(y.args).toEqual(expect.arrayContaining(['--ignore-config', '--no-playlist', '--js-runtimes', `node:${process.execPath}`, '--max-filesize', '500M']));
    expect(Buffer.from(calls()[0].files['video.mp4'], 'base64').toString()).toBe('downloaded video bytes');

    for (const [mode, code, why] of [['fail', 424, /yt-dlp said: ERROR: \[youtube\] jNQXAC9IVRw: Video unavailable/], ['long', 413, /too long/]] as const) {
      restart();
      modes(['video'], mode);
      const f = await video({ sessionId: session('alpha'), source: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' });
      expect([mode, f.statusCode, f.json().error]).toEqual([mode, code, expect.stringMatching(why)]);
      expect(calls()).toEqual([]);
    }
    // A failed download is not counted.
    expect(usedToday(t.ctx.db, proj('alpha'), 'video')).toBe(1);
  });

  it('a video run that Google turns away twice says so', async () => {
    fs.mkdirSync(path.join(proj('alpha'), 'clips'), { recursive: true });
    fs.writeFileSync(path.join(proj('alpha'), 'clips', 'demo.mp4'), 'mp4 bytes');
    modes(['video-busy', 'video-busy']);
    const r = await video({ sessionId: session('alpha'), source: 'clips/demo.mp4' });
    expect(r.statusCode).toBe(424);
    expect(r.json().error).toMatch(/^Gemini didn't watch the video\. Google had no room/);
    expect(calls()).toHaveLength(2);
    expect(usedToday(t.ctx.db, proj('alpha'), 'video')).toBe(1);
  });

  it('its store erases and exports a project\'s counts', async () => {
    countOne(t.ctx.db, proj('alpha'), 'image');
    countOne(t.ctx.db, proj('alpha'), 'video');
    const s = featureStores().find((x) => x.feature === 'gemini-tools')!.store;
    expect(s.perProject).toBe(true);
    if (!s.perProject) return;
    const files = await s.exportProject(t.ctx, proj('alpha'));
    expect(JSON.parse(String(files[0].data)).days.map((d: { kind: string }) => d.kind)).toEqual(['image', 'video']);
    await s.eraseProject(t.ctx, proj('alpha'));
    expect(usedToday(t.ctx.db, proj('alpha'), 'image')).toBe(0);
    expect(await s.exportProject(t.ctx, proj('alpha'))).toEqual([]);
  });
});
