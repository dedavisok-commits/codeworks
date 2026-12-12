process.env.LOG_LEVEL ??= 'silent';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, EventStore, KV } from '../src/lib/db.js';
import { Auth } from '../src/lib/auth.js';
import { Bus } from '../src/lib/bus.js';
import { Tmux } from '../src/services/tmux.js';
import { SettingsStore } from '../src/services/settings.js';
import { Sessions } from '../src/services/sessions.js';
import type { Ctx } from '../src/ctx.js';
import { SAMPLES } from './fixtures.js';

export const SAMPLE_SESSION = path.join(SAMPLES, 'transcripts', 'session-sample.jsonl');
export const SAMPLE_ID = '52cdf5ee-aa1e-4298-b2f7-156041230896';

export interface TestCtx { ctx: Ctx; dir: string; transcripts: string; cookie: string; csrf: string; cleanup(): Promise<void> }

/** A Ctx on a throwaway data dir and a throwaway transcripts dir (never ~/.codeworks or ~/.claude). */
export function makeCtx(projectRoots: string[] = []): TestCtx {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwctx-'));
  const transcripts = path.join(dir, 'projects');
  fs.mkdirSync(transcripts);
  const db = openDb(path.join(dir, 'test.db'));
  const kv = new KV(db);
  const bus = new Bus();
  const events = new EventStore(db);
  const settings = new SettingsStore(kv);
  if (projectRoots.length) settings.update({ projectRoots });
  const tmux = new Tmux();
  const auth = new Auth(db);
  const sessions = new Sessions(events, kv, bus, tmux, settings);
  const ctx: Ctx = {
    db, events, kv, bus, auth, tmux, sessions, settings, transcriptsDir: transcripts,
    health: { startedAt: Date.now(), hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null },
    snapshot: {},
  };
  const s = auth.createSession();
  return { ctx, dir, transcripts, cookie: `cw_sid=${s.id}`, csrf: s.csrf, cleanup: async () => { await new Promise((r) => setTimeout(r, 250)); /* let Sessions' push timer fire */ db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

/** Write a transcript at <transcripts>/<projDir>/<id>.jsonl. */
export function putTranscript(t: TestCtx, projDir: string, id: string, content: string): string {
  fs.mkdirSync(path.join(t.transcripts, projDir), { recursive: true });
  const f = path.join(t.transcripts, projDir, `${id}.jsonl`);
  fs.writeFileSync(f, content);
  return f;
}

export function line(o: unknown): string { return JSON.stringify(o) + '\n'; }
export function userLine(text: string, extra: Record<string, unknown> = {}, ts = '2026-10-10T01:00:00.000Z') {
  return line({ type: 'user', message: { role: 'user', content: text }, timestamp: ts, cwd: '/srv/www/demo', sessionId: 'x', ...extra });
}
export function asstLine(id: string, blocks: unknown[], usage?: Record<string, number>, ts = '2026-10-10T01:00:05.000Z', model = 'claude-test-1') {
  return line({ type: 'assistant', message: { id, model, role: 'assistant', content: blocks, usage }, timestamp: ts, cwd: '/srv/www/demo' });
}
