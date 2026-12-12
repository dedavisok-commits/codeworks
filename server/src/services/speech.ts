import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { DATA_DIR, REPO_ROOT } from '../config.js';
import { gitStr } from './gitops.js';

/**
 * Speech on this server: dictation (whisper.cpp, the owner picked the medium.en model already in /opt/whisper.cpp) and
 * Read aloud (Piper, one voice in /opt/piper). Audio and text never leave the box.
 */
export const WHISPER_BIN = process.env.CODEWORKS_WHISPER_BIN ?? '/opt/whisper.cpp/build/bin/whisper-cli';
export const WHISPER_MODEL = process.env.CODEWORKS_WHISPER_MODEL ?? '/opt/whisper.cpp/models/ggml-medium.en.bin';
export const PIPER_PYTHON = process.env.CODEWORKS_PIPER_PYTHON ?? '/opt/piper/venv/bin/python';
export const PIPER_VOICE = process.env.CODEWORKS_PIPER_VOICE ?? '/opt/piper/voices/en_US-lessac-medium.onnx';
const PIPER_WORKER = path.join(REPO_ROOT, 'server', 'speech', 'piper_worker.py');
const TMP = path.join(DATA_DIR, 'speech-tmp');

/** Longest clip we transcribe; longer recordings are cut here. */
export const MAX_CLIP_SECONDS = 300;
/** Longest text one Read aloud request speaks; the browser sends a long message in pieces. */
export const MAX_SPEAK_CHARS = 2000;

function run(bin: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      // The error message holds the whole command line (the word prompt, temp paths): never pass it on.
      if (err) reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? `${path.basename(bin)} is not installed` : 'Transcribing failed'));
      else resolve(stdout);
    });
  });
}

/** Whisper's own markers for non-speech ("[BLANK_AUDIO]", "(music)") and its usual output on silence. */
const NON_SPEECH = /\[[^\]]*\]|\((?:silence|music|applause|laughter|inaudible|blank[_ ]audio)[^)]*\)/gi;
const SILENCE_JUNK = /^(?:you|thank you\.?|thanks for watching!?|\.+)$/i;

/** Clean whisper-cli's text output into what goes in the message box. */
export function cleanTranscript(raw: string): string {
  const t = raw.replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  return SILENCE_JUNK.test(t) ? '' : t;
}

/** Names that are never spoken: pictures, media, archives, lock files. */
const NOT_WORDS = /\.(png|jpe?g|gif|webp|svg|ico|bmp|pdf|mp[34]|webm|wav|zip|gz|tgz|lock|log|map)$|^package-lock\.json$/i;

/**
 * Words Whisper should spell the project's way: the project name, its top-level entries and recently changed files.
 * Passed as Whisper's initial prompt, which nudges spelling (it holds about 220 tokens, so this is kept short).
 */
export async function projectWords(dir: string | null): Promise<string> {
  if (!dir) return '';
  const words: string[] = [path.basename(dir)];
  try {
    for (const e of fs.readdirSync(dir)) if (!e.startsWith('.') && e !== 'node_modules') words.push(e);
  } catch { /* unreadable: name only */ }
  try {
    const log = await gitStr(dir, ['log', '-n', '30', '--name-only', '--pretty=format:']);
    for (const f of log.split('\n')) if (f.trim()) words.push(path.basename(f.trim()));
  } catch { /* not a git repo */ }
  const seen = new Set<string>();
  const out: string[] = [];
  let len = 0;
  for (const w of words) {
    if (NOT_WORDS.test(w)) continue;
    const clean = w.replace(/[^\w.@+-]+/g, ' ').trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    if (len + clean.length > 600) break;
    out.push(clean); len += clean.length + 2;
  }
  return `Project ${out[0]}. Names used here: ${out.slice(1).join(', ')}.`;
}

function tmpDir(): string {
  fs.mkdirSync(TMP, { recursive: true, mode: 0o700 });
  return TMP;
}
function tmpFile(ext: string): string {
  return path.join(tmpDir(), `${crypto.randomBytes(8).toString('hex')}${ext}`);
}

/** One transcription at a time: medium.en uses every core for a few seconds, and Claude sessions share the CPU. */
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Transcribe one recorded clip (any format ffmpeg reads, e.g. the browser's webm/opus). The clip file is deleted. */
export async function transcribe(clip: string, prompt: string): Promise<string> {
  if (waiting >= 3) { fs.rmSync(clip, { force: true }); throw Object.assign(new Error('Dictation is busy; try again in a moment'), { statusCode: 429 }); }
  waiting++;
  const job = queue.then(async () => {
    const wav = tmpFile('.wav');
    try {
      await run('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-i', clip, '-t', String(MAX_CLIP_SECONDS), '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], 60_000)
        .catch(() => { throw new Error("Couldn't read the recording"); });
      const args = ['-m', WHISPER_MODEL, '-f', wav, '-l', 'en', '-nt', '-np', '-sns', '-t', '6'];
      if (prompt) args.push('--prompt', prompt);
      return cleanTranscript(await run(WHISPER_BIN, args, 180_000));
    } finally {
      fs.rmSync(wav, { force: true });
      fs.rmSync(clip, { force: true });
    }
  });
  queue = job.catch(() => undefined).finally(() => { waiting--; });
  return job;
}

/** Save an uploaded clip to a private temp file (the caller streams into it). */
export function clipPath(): string { return tmpFile('.audio'); }

/* ---------------- Read aloud (Piper) ---------------- */

interface Pending { resolve: (wav: Buffer) => void; reject: (e: Error) => void }
let worker: { proc: ChildProcessWithoutNullStreams; ready: Promise<void>; pending: Map<number, Pending> } | null = null;
let nextId = 1;
let idleTimer: NodeJS.Timeout | null = null;
/** The worker holds the voice in memory; it is stopped after this long unused and started again on the next request. */
const IDLE_MS = 10 * 60_000;

function startWorker() {
  const proc = spawn(PIPER_PYTHON, ['-I', PIPER_WORKER, PIPER_VOICE], { stdio: ['pipe', 'pipe', 'pipe'], cwd: tmpDir() });
  const pending = new Map<number, Pending>();
  let buf = '';
  let markReady: () => void = () => undefined;
  let failReady: (e: Error) => void = () => undefined;
  const ready = new Promise<void>((res, rej) => { markReady = res; failReady = rej; });
  const fail = (msg: string) => {
    const err = new Error(msg);
    failReady(err);
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    if (worker?.proc === proc) worker = null;
  };
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      let msg: { ready?: boolean; id?: number; wav?: string; error?: string };
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.ready) { markReady(); continue; }
      const p = typeof msg.id === 'number' ? pending.get(msg.id) : undefined;
      if (!p) continue;
      pending.delete(msg.id!);
      if (msg.wav) p.resolve(Buffer.from(msg.wav, 'base64')); else p.reject(new Error('Reading aloud failed'));
    }
  });
  proc.stderr.resume(); // Piper's warnings are not ours to show
  proc.on('error', (e) => fail((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'Piper is not installed' : 'Reading aloud failed'));
  proc.on('exit', () => fail('The reading voice stopped'));
  return { proc, ready, pending };
}

/** Speak `text` with Piper; resolves to a WAV file's bytes. */
export async function speak(text: string): Promise<Buffer> {
  if (!worker) worker = startWorker();
  const w = worker;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { stopSpeech(); }, IDLE_MS);
  idleTimer.unref();
  await Promise.race([w.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('The reading voice did not start')), 30_000).unref())]);
  const id = nextId++;
  return new Promise<Buffer>((resolve, reject) => {
    const timer = setTimeout(() => { w.pending.delete(id); reject(new Error('Reading aloud timed out')); }, 60_000);
    timer.unref();
    w.pending.set(id, { resolve: (b) => { clearTimeout(timer); resolve(b); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    w.proc.stdin.write(JSON.stringify({ id, text }) + '\n');
  });
}

/** Stop the Piper worker (idle, or the server shutting down). */
export function stopSpeech(): void {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const w = worker;
  worker = null;
  if (w) { w.proc.stdin.end(); setTimeout(() => w.proc.kill(), 2000).unref(); }
}
