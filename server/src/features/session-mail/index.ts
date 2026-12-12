import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import { INBOUND, launch, type Inbound } from './launch.js';
import { eraseProject, migrate, prune, recordEvent, rowsOfProject } from './mail.js';
import sessionMailRoutes from './routes.js';
import type { CwEvent } from '../../lib/events.js';

/**
 * Session mail: what Claude sessions send each other with Claude Code's own cross-session messaging,
 * shown as a strip in the Conversation window and a list in Status & helpers (mail.ts records it from the sending
 * session's SendMessage calls), and a per-session choice of what happens to notes sent to a session: Claude Code's
 * default or refuse them all (launch.ts, a launch part that only ever tightens). Settings holds the
 * default for new sessions. Help: web/src/help/topics/session-mail.md. The web side: web/src/features/session-mail/.
 */
export interface MailSettings { inbound: Inbound }

export const feature: ServerFeature<MailSettings> = {
  id: 'session-mail',
  title: 'Session mail',
  description: 'Shows the notes Claude sessions send each other, and lets you have a session refuse notes from other sessions.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 35,
  migrate,
  settings: {
    defaults: { inbound: 'default' },
    parse(input) {
      const raw = input && typeof input === 'object' ? (input as { inbound?: unknown }).inbound : undefined;
      // An old `hold` (saved before it was taken out) reads as refuse, the stricter of the two left.
      const v = raw === 'hold' ? 'refuse' : raw;
      if (typeof v !== 'string' || !(INBOUND as readonly string[]).includes(v)) throw new Error('Pick one of: Claude Code\'s default, refuse them all.');
      return { inbound: v as Inbound };
    },
  },
  routes: (app, ctx) => sessionMailRoutes(app, ctx),
  service(ctx) {
    const onEvent = (e: CwEvent) => { recordEvent(ctx, e); };
    ctx.bus.on('event', onEvent);
    return () => { ctx.bus.off('event', onEvent); };
  },
  launch: (input, _ctx, f) => launch(input, f.settings().inbound),
  stores: [{
    name: 'Session mail: who sent a note to which session, and its first line (masked). A row with no project path (kept from before 2026-12-05) is never found by Delete project or the export; it goes only by age (30 days)',
    where: 'db',
    perProject: true,
    prune: (ctx, now) => prune(ctx, now),
    eraseProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      eraseProject(ctx, real);
      if (real !== projectPath) eraseProject(ctx, projectPath);
    },
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const rows = rowsOfProject(ctx, real);
      return rows.length ? [{ path: 'mail.json', data: `${JSON.stringify({ project: real, messages: rows }, null, 2)}\n` }] : [];
    },
  }],
};
