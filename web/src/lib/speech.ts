import { useSyncExternalStore } from 'react';
import { api } from './api';

/* ---------------- dictation ---------------- */

export interface Recording { stop(): Promise<Blob>; cancel(): void }

/** Start recording from the microphone. The browser asks for permission the first time. */
export async function startRecording(): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new Error("This browser can't use the microphone here (it needs CodeWorks' secure https address).");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (e) {
    const name = (e as DOMException).name;
    throw new Error(name === 'NotAllowedError' ? "Microphone permission was refused. Allow it in the browser's site settings (the icon left of the address)."
      : name === 'NotFoundError' ? 'No microphone found.' : `Couldn't start the microphone (${name || 'error'}).`, { cause: e });
  }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const release = () => stream.getTracks().forEach((t) => t.stop());
  rec.start(1000);
  return {
    stop: () => new Promise<Blob>((resolve) => {
      rec.onstop = () => { release(); resolve(new Blob(parts, { type: rec.mimeType || 'audio/webm' })); };
      if (rec.state === 'inactive') rec.onstop(new Event('stop')); else rec.stop();
    }),
    cancel: () => { rec.onstop = release; if (rec.state === 'inactive') release(); else rec.stop(); },
  };
}

/** Send a recording to this server's Whisper; returns the words (never sent to Claude). */
export async function transcribe(clip: Blob, sessionId?: string): Promise<string> {
  const fd = new FormData();
  if (sessionId) fd.append('session', sessionId); // the project's names help Whisper spell them
  fd.append('audio', clip, 'dictation.webm');
  return (await api<{ text: string }>('/api/dictate', { body: fd })).text;
}

/** Put dictated words into `value` between `start` and `end`, with a space either side where needed. */
export function spliceWords(value: string, start: number, end: number, words: string): { text: string; caret: number } {
  const before = value.slice(0, start), after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  return { text: before + lead + words + trail + after, caret: (before + lead + words).length };
}

/* ---------------- read aloud ---------------- */

/** Turn a Claude message (markdown) into what should be spoken: code blocks and markup are not read out. */
export function speakable(md: string): string {
  const text = md
    .replace(/```[\s\S]*?(?:```|$)/g, '\nCode block.\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/gm, '$1$2')
    .replace(/\s*(?:->|→|=>)\s*/g, ' to ');
  const lines: string[] = [];
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line || /^(?:[-*_]\s*){3,}$/.test(line) || /^\|?[\s:|-]+\|[\s:|-]*$/.test(line)) continue; // rules, table borders
    line = line.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '').replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, '');
    if (line.includes('|')) line = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).filter(Boolean).join(', ');
    if (!line) continue;
    lines.push(/[.!?:;,]$/.test(line) ? line : line + '.'); // a pause after headings and list items
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

/** Split text into pieces to speak one after another; the first is short so reading starts quickly. */
export function speechChunks(text: string, max = 400, first = 160): string[] {
  const sentences = text.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [];
  const out: string[] = [];
  let cur = '';
  const limit = () => (out.length ? max : first);
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (let s of sentences) {
    while (s.length > max) { // one very long sentence: break at a comma or space
      const cut = Math.max(s.lastIndexOf(', ', max), s.lastIndexOf(' ', max));
      const at = cut > max / 2 ? cut + 1 : max;
      push(); out.push(s.slice(0, at).trim()); s = s.slice(at);
    }
    if (cur && cur.length + s.length > limit()) push();
    cur += s;
  }
  push();
  return out;
}

type Phase = 'loading' | 'playing';
let reading: { key: string; phase: Phase } | null = null;
let job: { key: string; cancelled: boolean; audio: HTMLAudioElement | null; wake: (() => void) | null } | null = null;
const listeners = new Set<() => void>();
const setReading = (r: typeof reading) => { reading = r; listeners.forEach((l) => l()); };

/** The message being read right now, if any. */
export function readingKey(): string | null { return reading?.key ?? null; }

/** Stop whatever is being read. */
export function stopReading(): void {
  const j = job;
  job = null;
  if (j) { j.cancelled = true; j.audio?.pause(); j.wake?.(); }
  setReading(null);
}

/** Read `text` aloud (one thing at a time: starting another stops this). `key` identifies the message. */
export async function readAloud(key: string, text: string): Promise<void> {
  stopReading();
  const me: NonNullable<typeof job> = { key, cancelled: false, audio: null, wake: null };
  job = me;
  setReading({ key, phase: 'loading' });
  const pieces = speechChunks(speakable(text));
  const fetchPiece = (t: string) => api<Response>('/api/speak', { body: { text: t }, raw: true }).then((r) => r.blob());
  try {
    let next: Promise<Blob> | null = pieces.length ? fetchPiece(pieces[0]) : null;
    for (let i = 0; i < pieces.length && next; i++) {
      const wav = await next;
      if (me.cancelled) return;
      next = i + 1 < pieces.length ? fetchPiece(pieces[i + 1]) : null; // fetch the next piece while this one plays
      next?.catch(() => undefined);
      const url = URL.createObjectURL(wav);
      try {
        const audio = new Audio(url);
        me.audio = audio;
        setReading({ key, phase: 'playing' });
        await new Promise<void>((resolve, reject) => {
          me.wake = resolve;
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error("Couldn't play the audio"));
          audio.play().catch(reject);
        });
      } finally { URL.revokeObjectURL(url); }
      if (me.cancelled) return;
    }
  } finally {
    if (job === me) { job = null; setReading(null); }
  }
}

/** 'loading' | 'playing' while message `key` is being read, else null. */
export function useReading(key: string): Phase | null {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => (reading?.key === key ? reading.phase : null),
  );
}
