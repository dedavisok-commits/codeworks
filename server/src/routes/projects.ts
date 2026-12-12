import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { scanProjects, scanRootsOf } from '../services/projects.js';
import { DEFAULT_SETTINGS, type Settings } from '../services/settings.js';
import { lockedWhy, type SafetyOptions } from '../lib/folderSafety.js';
import { profile } from '../profile/index.js';

export default async function projectRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/projects', async () => {
    const projects = await scanProjects(scanRootsOf(ctx.settings.get()));
    ctx.snapshot.projects = projects;
    return { projects };
  });

  app.get('/api/settings', async () => ctx.settings.get());

  app.put('/api/settings', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<Settings>;
    // The box list has its own route: it checks every box (the off-limits server among them), forgets a removed box
    // and connects prepared ones. Saving it here would skip all of that.
    if ('boxes' in body) return reply.code(400).send({ error: 'Boxes are saved with Settings › Other boxes (PUT /api/boxes), not here' });
    const patch: Partial<Settings> = {};
    const keys = Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>;
    for (const k of keys) {
      if (!(k in body)) continue;
      const v = body[k];
      const def = DEFAULT_SETTINGS[k];
      if (Array.isArray(def) ? !Array.isArray(v) : typeof v !== typeof def) return reply.code(400).send({ error: `Bad value for ${k}` });
      (patch as Record<string, unknown>)[k] = v;
    }
    if (patch.theme && !['dark', 'light'].includes(patch.theme)) return reply.code(400).send({ error: 'Bad theme' });
    if (patch.linkTarget && !['window', 'tab'].includes(patch.linkTarget)) return reply.code(400).send({ error: 'Bad linkTarget' });
    if (patch.terminalCtrlV !== undefined && !['paste', 'key'].includes(patch.terminalCtrlV)) return reply.code(400).send({ error: "Ctrl+V in the Terminal must be 'paste' or 'key'" });
    if (patch.projectRoots && !patch.projectRoots.every((r) => isAllowedRoot(r))) return reply.code(400).send({ error: `Project roots must be folders under ${profile().allowedRootAreas.map((a) => '/' + a).join(' or ')}, or a folder inside your home directory (not the home directory itself, / or system folders)` });
    // Only the shape here: whether it is usable (a real folder inside a project root) is checked where it is used, and
    // New project says why when it isn't.
    if (patch.androidRoot !== undefined && (!path.isAbsolute(patch.androidRoot) || patch.androidRoot.includes('\0') || /(^|\/)\.\.(\/|$)/.test(patch.androidRoot))) return reply.code(400).send({ error: `The Android apps folder must be an absolute path, like ${profile().androidRoot}` });
    if (patch.uiScale !== undefined && patch.uiScale !== 0 && (patch.uiScale < 0.8 || patch.uiScale > 2)) return reply.code(400).send({ error: 'Text size must be 80%-200% (or 0 for automatic)' });
    if (patch.fontSize !== undefined && (patch.fontSize < 8 || patch.fontSize > 32)) return reply.code(400).send({ error: 'Font size must be 8-32' });
    const next = ctx.settings.update(patch);
    ctx.bus.broadcast({ t: 'settings' });
    return next;
  });
}

/** Dot-directories that hold credentials or Claude/CodeWorks config: never part of a project path. */
export const SENSITIVE_SEGMENT = /(^|\/)\.(ssh|gnupg|codeworks|claude|aws|kube|docker|password-store|config\/gcloud)(\/|$)/;

/**
 * Project roots widen every file route, so they are limited to user data areas: ~/..., /srv/..., or a folder
 * *below* a home directory (never the home directory itself), checked again on the real path so a symlink can't widen it.
 * A root is never a folder the folder browser locks either (logins and keys, other users' folders, backups, CodeWorks'
 * and Claude Code's own data: lib/folderSafety.ts). `o`: the folder rules' settings (tests give the home folder they
 * mean; by default the service's own).
 */
export function isAllowedRoot(r: unknown, o: SafetyOptions = {}): boolean {
  if (typeof r !== 'string' || !r.startsWith('/') || r.includes('\0') || /(^|\/)\.\.(\/|$)/.test(r)) return false;
  const check = (p: string) => {
    const norm = p.replace(/\/+$/, '');
    // Unit tests build throwaway roots under the temp dir; only the test harness sets this flag.
    const testTmp = process.env.CODEWORKS_TEST_ALLOW_TMP_ROOTS === '1' && /^\/tmp\/.+/.test(norm);
    // Never a hidden settings folder in a home (~/.config, ~/.local…) or anything inside one: those hold logins and keys
    // (rclone.conf, keyrings) that every file route would then serve.
    return (testTmp || new RegExp('^\\/(' + profile().allowedRootAreas.join('|') + ')(\\/.+)?$').test(norm) || /^\/home\/[^/]+\/.+$/.test(norm)) && !SENSITIVE_SEGMENT.test(norm)
      && !/^\/home\/[^/]+\/\./.test(norm);
  };
  if (!check(r) || lockedWhy(r, o)) return false;
  try { return check(fs.realpathSync(r)); } catch { return true; } // a root that doesn't exist yet is skipped by the scanner
}
