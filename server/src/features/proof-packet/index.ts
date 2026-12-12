import fs from 'node:fs';
import path from 'node:path';
import { startScratchSweep } from '../../lib/tmpSweep.js';
import type { ServerFeature } from '../types.js';
import { startRecorder, stopRecordings } from './recorder.js';
import proofRoutes from './routes.js';
import { startNoting } from './starts.js';
import { capPackets, listPackets, packetDir, pendingFolders, prunePending, readOwn, removeDir } from './store.js';

/**
 * Proof packet: the evidence of a session's work in one place: what was not verified (by rules), its test
 * and build runs, pictures and a recording of its Browser windows, and what changed, saved as a self-contained page in
 * CodeWorks' own state folder. Help: web/src/help/topics/proof.md. The web side: web/src/features/proof-packet/.
 */
export const feature: ServerFeature = {
  id: 'proof-packet',
  title: 'Proof packet',
  description: "Adds a Proof window that gathers a session's evidence (what wasn't verified, test runs, pictures, a recording of its Browser window, the changes) into a packet.",
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 45,
  routes: (app, ctx) => proofRoutes(app, ctx),
  service: (ctx) => {
    // startScratchSweep: video frames left in the temp folder when CodeWorks stopped while it joined them (packet.ts joinFrames).
    const stops = [startRecorder(ctx), startNoting(ctx), startScratchSweep(['cw-proof-'])];
    return () => { for (const s of stops) s(); };
  },
  stores: [{
    name: 'Proof packets',
    where: 'files',
    perProject: true,
    // Gathered pictures and recordings that never became a packet go after 48 hours untouched (their session not running).
    prune: (ctx, now) => { const n = prunePending(now, (s) => { const v = ctx.sessions.get(s); return !!v && v.status !== 'done' && v.status !== 'failed'; }); capPackets(); return n; },
    eraseProject: (_ctx, projectPath) => {
      for (const p of listPackets()) if (p.project === projectPath) removeDir(packetDir(p.id));
      const gatheredHere = pendingFolders().filter((p) => p.project === projectPath);
      stopRecordings(gatheredHere.map((p) => p.session));
      for (const p of gatheredHere) removeDir(p.dir);
    },
    exportProject: (_ctx, projectPath) => listPackets().filter((p) => p.project === projectPath).flatMap((p) => p.files.flatMap((f) => {
      const data = readOwn(path.join(packetDir(p.id), f), 200 * 1024 * 1024);
      return data && fs.existsSync(packetDir(p.id)) ? [{ path: `${p.id}/${f}`, data }] : [];
    })),
  }],
};
