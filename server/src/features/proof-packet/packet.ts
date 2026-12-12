import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from '../../lib/commandRunner.js';
import { isClean } from '../../profile/index.js';
import { changesSince, type Changes } from './changes.js';
import { MAX_PICTURES, gathered, recordingOf, resetRecording, setRecording, type Recording } from './recorder.js';
import { notVerified } from './rules.js';
import type { SessionRuns } from './runs.js';
import { PACKET_MAX, capPackets, dirBytes, newPacketId, packetDir, pendingDir, readOwn, realDir, removeDir, writeNew, type PacketFile, type PacketSummary } from './store.js';
import { makeScratch } from '../../lib/tmpSweep.js';

/**
 * Making a proof packet: the evidence first (what was not verified, then the test and build runs), then the pictures,
 * the recording, and the changes, put together as one self-contained page (no script, nothing loaded from elsewhere; pictures
 * inside it) beside its plain files, in CodeWorks' own state folder. The recording becomes one video with ffmpeg, run through
 * lib/commandRunner.ts with bubblewrap required, on a temporary copy of the frames; without ffmpeg or the sandbox (or when it
 * fails) the page shows a strip of frames instead and says so. The page runs sandboxed (it has no origin, so it can't load the
 * video with the login): it names the video file, which the Proof window's Video link opens. Everything in it was masked when it was gathered; the "what is inside" choices leave parts out.
 */

export interface Include { tests: boolean; changes: boolean; pictures: boolean; recording: boolean }
export const INCLUDE_ALL: Include = { tests: true, changes: true, pictures: true, recording: true };
/** A small server's disk: the recording is left out to start with in the clean edition. */
export const defaultInclude = (): Include => ({ ...INCLUDE_ALL, recording: !isClean() });

export interface Preview {
  runs: SessionRuns;
  changes: Changes;
  recording: Recording;
  pictures: number;
  frames: number;
  notVerified: string[];
  include: Include;
}

export async function preview(session: string, project: string, startedAt: number, runs: SessionRuns, startHead?: string): Promise<Preview> {
  const changes = await changesSince(project, startedAt, startHead);
  const g = gathered(session);
  return {
    runs, changes, recording: recordingOf(session), pictures: g.pictures.length, frames: g.frames.length,
    notVerified: notVerified({ runs, pictures: g.pictures.length, frames: g.frames.length, changed: changes.files.length, uncommitted: changes.uncommitted }),
    include: defaultInclude(),
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const when = (ts: number) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const RESULT: Record<string, string> = { passed: 'passed', failed: 'failed', unknown: 'finished; result not understood' };
/** The most pictures and strip frames put inside the page. Every picture gathered fits (they are deleted once the packet is made). */
const PAGE_PICTURES = MAX_PICTURES;
const STRIP_FRAMES = 12;

/** Join the frames into one video (H.264, 2 frames a second) in a temporary folder, through the command runner. */
async function joinFrames(files: string[]): Promise<Buffer | null> {
  if (files.length < 2 || !['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].some((p) => fs.existsSync(p))) return null;
  const work = makeScratch('cw-proof-');
  try {
    files.forEach((f, i) => { const b = readOwn(f, 5 * 1024 * 1024); if (b) fs.writeFileSync(path.join(work, `${String(i + 1).padStart(6, '0')}.jpg`), b, { mode: 0o600 }); });
    const r = await runCommand({
      command: "ffmpeg -nostdin -loglevel error -y -framerate 2 -i %06d.jpg -vf 'scale=trunc(iw/2)*2:trunc(ih/2)*2' -c:v libx264 -pix_fmt yuv420p -movflags +faststart out.mp4",
      cwd: work, timeoutMs: 180_000, writable: true, sandbox: 'require', maxOutputBytes: 4096,
    });
    if (r.exitCode !== 0) return null;
    return readOwn(path.join(work, 'out.mp4'), 100 * 1024 * 1024);
  } catch { return null; } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

const dataUri = (file: string) => { const b = readOwn(file, 5 * 1024 * 1024); return b ? `data:image/jpeg;base64,${b.toString('base64')}` : null; };

export function packetHtml(s: PacketSummary, p: Preview, inc: Include, pics: Array<{ src: string; url: string; at: number }>, strip: Array<{ src: string; url: string; at: number }>, video: boolean, projectName: string): string {
  const parts: string[] = [
    '<!DOCTYPE html>', '<html lang="en"><head><meta charset="utf-8">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\">",
    `<title>Proof packet: ${esc(projectName)}</title>`,
    '<style>body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}h2{margin-top:2rem;border-bottom:1px solid #ccc}'
      + 'pre{white-space:pre-wrap;background:#f6f8f8;padding:.5rem;font-size:12px;overflow-wrap:anywhere}.warn li{color:#7a3b00}img,video{max-width:100%;border:1px solid #ccc}'
      + '.strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:.5rem}.p{color:#126b12}.f{color:#a40000}.u{color:#7a3b00}</style>',
    '</head><body>',
    `<h1>Proof packet: ${esc(projectName)}</h1>`,
    `<p>Made ${esc(when(s.at))} by CodeWorks from what it saw in one session. It shows evidence, not a grade: read what was not verified first. Text that looked like a key or password was hidden; pictures can't be masked, so look before you share them.</p>`,
    '<h2>What was not verified</h2>',
    p.notVerified.length ? `<ul class="warn">${p.notVerified.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p>CodeWorks\'s rules found nothing missing. That is not proof the work is right.</p>',
  ];
  if (inc.tests) {
    parts.push('<h2>Tests and builds</h2>');
    if (!p.runs.runs.length) parts.push('<p>No tests or builds were run in this session.</p>');
    for (const r of p.runs.runs) {
      const stale = p.runs.lastEditAt !== null && r.at < p.runs.lastEditAt ? ' (before the last edit)' : '';
      const cls = r.result === 'passed' ? 'p' : r.result === 'failed' ? 'f' : 'u';
      parts.push(`<h3>${esc(r.kind === 'test' ? 'Test' : 'Build')}: <code>${esc(r.label)}</code></h3>`, `<p class="${cls}">Last run ${esc(when(r.at))}${esc(stale)}: ${esc(RESULT[r.result])}${r.times > 1 ? ` (ran ${r.times} times)` : ''}</p>`);
      if (r.tail) parts.push(`<pre>${esc(r.tail)}</pre>`);
    }
  }
  if (inc.pictures && pics.length) {
    parts.push('<h2>Pictures</h2>');
    for (const x of pics) parts.push(`<figure><img alt="${esc(`The Browser window at ${x.url}`)}" src="${x.src}"><figcaption>${esc(when(x.at))} · ${esc(x.url)}</figcaption></figure>`);
  }
  if (inc.recording && (video || strip.length)) {
    parts.push('<h2>Recording of the Browser window</h2>', '<p>A recording of pages working proves little on its own: read it beside the tests above. It shows only the Browser window on this server (never your own browser), and nothing while a page had a password field.</p>');
    if (video) parts.push('<p>The video is the file <code>video.mp4</code> beside this page: open it with the Video link in the Proof window, or from the packet\'s folder.</p>', `<div class="strip">${strip.map((x) => `<figure><img alt="${esc(`A frame at ${x.url}`)}" src="${x.src}"><figcaption>${esc(when(x.at))}</figcaption></figure>`).join('')}</div>`);
    else parts.push('<p>No video could be made (ffmpeg is not on this server, or it failed): some of its frames instead.</p>', `<div class="strip">${strip.map((x) => `<figure><img alt="${esc(`A frame at ${x.url}`)}" src="${x.src}"><figcaption>${esc(when(x.at))}</figcaption></figure>`).join('')}</div>`);
  }
  if (inc.changes) {
    parts.push('<h2>What changed since the session began</h2>');
    if (p.changes.none) parts.push(`<p>${esc(p.changes.none)}</p>`);
    else {
      parts.push(`<p>${p.changes.files.length} file${p.changes.files.length === 1 ? '' : 's'} changed; ${p.changes.uncommitted} not committed yet.</p>`, '<ul>', ...p.changes.files.map((f) => `<li><code>${esc(f.path)}</code> ${f.untracked ? '(new, not added to git)' : f.add === null ? '(binary)' : `+${f.add} −${f.del}`}</li>`), '</ul>');
      if (p.changes.commits.length) parts.push('<h3>Commits</h3><ul>', ...p.changes.commits.map((c) => `<li><code>${esc(c.hash.slice(0, 10))}</code> ${esc(c.subject)}</li>`), '</ul>');
      if (p.changes.patchNote) parts.push(`<p>${esc(p.changes.patchNote)}</p>`);
      if (p.changes.patch) parts.push(`<h3>The patch${p.changes.patchCut ? ' (cut short)' : ''}</h3>`, `<pre>${esc(p.changes.patch)}</pre>`);
    }
  }
  parts.push('</body></html>', '');
  return parts.join('\n');
}

/** The sessions a packet is being made for now: recording and pictures wait (routes.ts), since the end throws the gathered folder away. */
const beingMade = new Set<string>();
export const packetBeingMade = (session: string): boolean => beingMade.has(session);

/** Make and save a packet for one session; the gathered pictures and recording are used up. */
export async function makePacket(o: { session: string; project: string; startedAt: number; runs: SessionRuns; include: Include; startHead?: string }): Promise<PacketSummary & { recordingStopped?: true }> {
  beingMade.add(o.session);
  try { return await makeOne(o); } finally { beingMade.delete(o.session); }
}

async function makeOne(o: { session: string; project: string; startedAt: number; runs: SessionRuns; include: Include; startHead?: string }): Promise<PacketSummary & { recordingStopped?: true }> {
  // A recording still running stops first, so the packet holds all of it (the window says so).
  const wasOn = recordingOf(o.session).on;
  if (wasOn) setRecording(o.session, false);
  const p = await preview(o.session, o.project, o.startedAt, o.runs, o.startHead);
  const g = gathered(o.session);
  const id = newPacketId();
  const dir = realDir(packetDir(id));
  const files: PacketFile[] = [];
  try {
    const video = o.include.recording ? await joinFrames(g.frames.map((f) => f.file)) : null;
    if (video) { writeNew(path.join(dir, 'video.mp4'), video); files.push('video.mp4'); }
    const pics = o.include.pictures ? g.pictures.slice(-PAGE_PICTURES).flatMap((x) => { const src = dataUri(x.file); return src ? [{ src, url: x.url, at: x.at }] : []; }) : [];
    const pick = o.include.recording && g.frames.length ? Array.from({ length: Math.min(STRIP_FRAMES, g.frames.length) }, (_, i) => g.frames[Math.floor((i * g.frames.length) / Math.min(STRIP_FRAMES, g.frames.length))]) : [];
    const strip = pick.flatMap((x) => { const src = dataUri(x.file); return src ? [{ src, url: x.url, at: x.at }] : []; });
    const summary: PacketSummary = {
      id, session: o.session, project: o.project, at: Date.now(), notVerified: p.notVerified,
      runs: o.include.tests ? p.runs.runs.map((r) => ({ label: r.label, kind: r.kind, result: r.result, at: r.at, times: r.times })) : [],
      changed: p.changes.files.length, uncommitted: p.changes.uncommitted, pictures: pics.length, frames: o.include.recording ? g.frames.length : 0,
      video: !!video, files: [], bytes: 0,
    };
    writeNew(path.join(dir, 'index.html'), packetHtml(summary, p, o.include, pics, strip, !!video, path.basename(o.project)));
    files.push('index.html');
    if (o.include.changes && p.changes.patch) { writeNew(path.join(dir, 'diff.patch'), p.changes.patch); files.push('diff.patch'); }
    if (o.include.tests && p.runs.runs.length) {
      writeNew(path.join(dir, 'tests.txt'), p.runs.runs.map((r) => `${r.kind} · ${RESULT[r.result]} · ${new Date(r.at).toISOString()} · ${r.label}\n${r.tail}\n`).join('\n'));
      files.push('tests.txt');
    }
    files.push('summary.json');
    summary.files = files;
    summary.bytes = dirBytes(dir) + 4096;
    if (summary.bytes > PACKET_MAX) throw new Error('The packet came out bigger than a packet may be; leave the recording out and try again.');
    writeNew(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
    // The gathered pictures and recording are used up; the next packet starts from nothing.
    removeDir(pendingDir(o.session));
    resetRecording(o.session);
    capPackets();
    return wasOn ? { ...summary, recordingStopped: true } : summary;
  } catch (e) { removeDir(dir); throw e; }
}
