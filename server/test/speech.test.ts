import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { speechRoutes } from '../src/routes/speech.js';
import { cleanTranscript, projectWords, speak, stopSpeech, PIPER_PYTHON, PIPER_VOICE, MAX_SPEAK_CHARS } from '../src/services/speech.js';
import { makeCtx, type TestCtx } from './testctx.js';

let t: TestCtx;
let app: FastifyInstance;
let root: string;
const seen: { clip?: string; clipExisted?: boolean; prompt?: string; spoken?: string } = {};

function multipart(parts: Array<{ name: string; value?: string; filename?: string; type?: string; data?: Buffer }>) {
  const boundary = '----cwtest' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ''}\r\n`));
    if (p.filename) chunks.push(Buffer.from(`Content-Type: ${p.type ?? 'application/octet-stream'}\r\n`));
    chunks.push(Buffer.from('\r\n'), p.data ?? Buffer.from(p.value ?? ''), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
}

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwspeech-')));
  t = makeCtx([root]);
  app = await buildApp(t.ctx, [speechRoutes({
    clipPath: () => path.join(root, `clip-${Date.now()}.audio`),
    projectWords: async (dir) => `words for ${dir ?? 'none'}`,
    transcribe: async (clip, prompt) => { seen.clip = clip; seen.clipExisted = fs.existsSync(clip); seen.prompt = prompt; fs.rmSync(clip); return 'add a notes column'; },
    speak: async (text) => { seen.spoken = text; return Buffer.from('RIFF....WAVEfake'); },
    stop: () => undefined,
  })]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });

describe('dictation route', () => {
  it('requires login and the CSRF token', async () => {
    const m = multipart([{ name: 'audio', filename: 'a.webm', type: 'audio/webm', data: Buffer.from('x') }]);
    expect((await app.inject({ method: 'POST', url: '/api/dictate', payload: m.payload, headers: { 'content-type': m.type } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/dictate', payload: m.payload, headers: { 'content-type': m.type, cookie: t.cookie } })).statusCode).toBe(403);
  });

  it('turns a recording into text and removes the clip', async () => {
    const m = multipart([{ name: 'session', value: 'no-such-session' }, { name: 'audio', filename: 'a.webm', type: 'audio/webm;codecs=opus', data: Buffer.from('fake opus') }]);
    const r = await app.inject({ method: 'POST', url: '/api/dictate', payload: m.payload, headers: { 'content-type': m.type, ...auth() } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ text: 'add a notes column' });
    expect(seen.clipExisted).toBe(true);
    expect(fs.existsSync(seen.clip!)).toBe(false);
    expect(seen.prompt).toBe('words for none'); // unknown session: no project words
  });

  it('refuses anything that is not a recording, and an empty request', async () => {
    const bad = multipart([{ name: 'audio', filename: 'x.png', type: 'image/png', data: Buffer.from('png') }]);
    expect((await app.inject({ method: 'POST', url: '/api/dictate', payload: bad.payload, headers: { 'content-type': bad.type, ...auth() } })).statusCode).toBe(415);
    const none = multipart([{ name: 'session', value: 'x' }]);
    expect((await app.inject({ method: 'POST', url: '/api/dictate', payload: none.payload, headers: { 'content-type': none.type, ...auth() } })).statusCode).toBe(400);
  });
});

describe('read aloud route', () => {
  it('returns WAV audio that is never cached', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/speak', payload: { text: 'Done.\u0007 All tests pass.' }, headers: auth() });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('audio/wav');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(seen.spoken).toBe('Done.  All tests pass.'); // control characters dropped
  });

  it('refuses empty and oversized text', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/speak', payload: { text: '  ' }, headers: auth() })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/speak', payload: { text: 'a'.repeat(MAX_SPEAK_CHARS + 1) }, headers: auth() })).statusCode).toBe(413);
  });
});

describe('speech helpers', () => {
  it('cleans whisper output', () => {
    expect(cleanTranscript(' [BLANK_AUDIO]\n')).toBe('');
    expect(cleanTranscript(' you\n')).toBe('');
    expect(cleanTranscript(' Add a notes column (music) to the\n parts table. ')).toBe('Add a notes column to the parts table.');
  });

  it('builds the project word list from names, skipping hidden folders and node_modules', async () => {
    const dir = path.join(root, 'orders');
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git-not'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'inventory.php'), '');
    const w = await projectWords(dir);
    expect(w).toContain('Project orders.');
    expect(w).toContain('inventory.php');
    expect(w).not.toContain('node_modules');
    expect(w).not.toContain('.git-not');
    expect(await projectWords(null)).toBe('');
  });
});

// The real Piper worker, when it is installed on this box.
const havePiper = fs.existsSync(PIPER_PYTHON) && fs.existsSync(PIPER_VOICE);
describe.skipIf(!havePiper)('Piper worker', () => {
  afterAll(() => stopSpeech());
  it('speaks text as a WAV file, twice through one worker', async () => {
    const a = await speak('Hello the owner.');
    const b = await speak('The tests pass.');
    for (const wav of [a, b]) {
      expect(wav.subarray(0, 4).toString()).toBe('RIFF');
      expect(wav.subarray(8, 12).toString()).toBe('WAVE');
      expect(wav.length).toBeGreaterThan(10_000);
    }
  }, 60_000);
});
