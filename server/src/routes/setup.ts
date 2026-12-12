import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { loginCookie, SESSION_TTL_MS, safeEqual } from '../lib/auth.js';
import type { Ctx } from '../ctx.js';
import { REPO_ROOT } from '../config.js';
import { edition, isClean } from '../profile/index.js';
import { owner } from '../lib/owner.js';
import { doorSites, isStandalone } from '../lib/door.js';
import { checkWelcome, claudeDone, cleanName, nameDone, passwordDone, readSetup, setupView, welcomeDone, type SetupStage } from '../lib/setup.js';
import { MIN_PASSWORD_LENGTH } from './auth.js';
import { claudeLogin } from '../services/claudeLogin.js';
import { featureOn } from '../features/loader.js';
import { signInModeFor } from '../features/school-signin/mode.js';
import { mintToken } from '../services/previewPass.js';
import { safePreviewTo, validatePort } from '../services/previewProxy.js';

/** The version this CodeWorks runs: the VERSION file a built copy carries, else package.json's. */
let versionCache: string | null = null;
export function codeworksVersion(root = REPO_ROOT): string {
  if (versionCache !== null && root === REPO_ROOT) return versionCache;
  let v = '';
  try { v = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim().slice(0, 64); } catch { /* none: package.json's */ }
  if (!v) { try { v = String((JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: unknown }).version ?? ''); } catch { v = ''; } }
  if (root === REPO_ROOT) versionCache = v || 'unknown';
  return v || 'unknown';
}

/** The preview door's address on a clean server (lib/door.ts: door.json, or access.json), else null (home:
 *  https://<host>:7444, as before). */
export function previewOrigin(): string | null {
  if (!isClean()) return null;
  return doorSites()?.preview.origin ?? null;
}

/** How the first account is made, for the Welcome page's words: `firstAccount: 'server'` on a standalone install (lib/door.ts:
 *  the password is set on the server's command line); a rented server's answer is as before (its temporary login). */
function withFirstAccount(v: ReturnType<typeof setupView>): (NonNullable<ReturnType<typeof setupView>> & { firstAccount?: 'server' }) | null {
  return v && isStandalone() ? { ...v, firstAccount: 'server' } : v;
}

/**
 * The edition, setup mode and the Welcome page's steps (lib/setup.ts), the Sign in to Claude routes, and the preview
 * door's pass (services/previewPass.ts). Everything but /api/edition is the clean edition's only: at home it answers 404.
 */
export default async function setupRoutes(app: FastifyInstance, ctx: Ctx) {
  const cookieOpts = { path: '/', httpOnly: true, secure: true, sameSite: 'strict' as const, maxAge: SESSION_TTL_MS / 1000 };
  const hasPassword = () => ctx.auth.hasPassword();
  const notHere = (reply: FastifyReply) => reply.code(404).send({ error: 'Not found' });
  /** The Welcome page's own login, at `stage`; otherwise an answer has been sent and false comes back. */
  const atStage = (req: FastifyRequest, reply: FastifyReply, stage: SetupStage): boolean => {
    const s = readSetup();
    if (!s || s === 'broken') { void reply.code(409).send({ error: 'Setup is already finished.' }); return false; }
    const sid = req.cwSession?.id;
    if (!s.sessionId || !sid || !safeEqual(sid, s.sessionId)) { void reply.code(403).send({ error: 'Setup not finished' }); return false; }
    if (s.stage !== stage) {
      const why = s.stage === 'consent' ? 'Agree to the notice first. Reload the page.' : 'That step is already done. Reload the page.';
      void reply.code(409).send({ error: why }); return false;
    }
    return true;
  };

  app.get('/api/edition', async () => ({
    edition: edition(),
    owner: owner(),
    version: codeworksVersion(),
    setup: withFirstAccount(setupView(hasPassword)),
    previewOrigin: previewOrigin(),
  }));

  // Step 1: the temporary user name and password, once (lib/setup.ts checkWelcome says why one is refused).
  app.post('/api/setup/welcome', async (req, reply) => {
    // A standalone install (lib/door.ts) has no temporary web login: its first account is made on the command line.
    if (!isClean() || isStandalone()) return notHere(reply);
    const { user, password } = (req.body ?? {}) as { user?: unknown; password?: unknown };
    const r = await checkWelcome(user, password);
    if (!r.ok) {
      req.log.warn({ code: r.code }, 'setup: temporary login refused');
      return reply.code(r.code).send({ error: r.error });
    }
    const s = ctx.auth.createSession();
    welcomeDone(s.id);
    reply.setCookie(loginCookie(), s.id, cookieOpts);
    return { ok: true, csrf: s.csrf };
  });

  // Step 2: the owner's own password; the temporary one stops working at this moment.
  app.post('/api/setup/password', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    if (!atStage(req, reply, 'password')) return reply;
    const { next } = (req.body ?? {}) as { next?: unknown };
    if (typeof next !== 'string' || next.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: `Your password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
    if (next.length > 1024) return reply.code(400).send({ error: 'That password is too long (1024 characters at most).' });
    await ctx.auth.changePassword(next, { keep: req.cwSession!.id });
    passwordDone();
    ctx.auth.loginsChanged(); // any other login (there should be none) is closed now
    return { ok: true };
  });

  // Step 3 ends: signed in to Claude, or "Do this later".
  app.post('/api/setup/claude-done', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    if (!atStage(req, reply, 'claude')) return reply;
    claudeLogin().stop();
    claudeDone();
    return { ok: true };
  });

  // Step 4: the owner's first name. Setup is then done and the Welcome page gone for good.
  app.post('/api/setup/name', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    if (!atStage(req, reply, 'name')) return reply;
    const name = cleanName((req.body as { name?: unknown } | undefined)?.name);
    if (!name) return reply.code(400).send({ error: 'Type your first name: 1 to 40 letters (spaces, hyphens, apostrophes and dots are fine too).' });
    nameDone(name);
    return { ok: true, owner: owner() };
  });

  // Sign in to Claude (services/claudeLogin.ts): the Welcome page's third step and Settings › Sign in to Claude.
  app.post('/api/claude-login/start', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    // Which sign-in (features/school-signin/mode.ts): none named is the Claude account, as before; the Console one only
    // while the School sign-in path is on; anything else is refused before anything runs.
    const m = signInModeFor((req.body as { mode?: unknown } | undefined)?.mode, featureOn('school-signin'));
    if ('error' in m) return reply.code(m.status).send({ error: m.error });
    try { return await claudeLogin().start(m.mode); } catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
  });
  app.post('/api/claude-login/code', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    return claudeLogin().code((req.body as { code?: unknown } | undefined)?.code);
  });
  app.get('/api/claude-login/status', async (_req, reply) => {
    if (!isClean()) return notHere(reply);
    return claudeLogin().status();
  });
  app.post('/api/claude-login/logout', async (_req, reply) => {
    if (!isClean()) return notHere(reply);
    await claudeLogin().logout();
    return { ok: true };
  });

  // The preview door's pass (services/previewPass.ts, step 2): a one-time token for this login, handed to the door.
  app.get('/api/preview-pass', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    const origin = previewOrigin();
    if (!origin) return reply.code(503).send({ error: 'The preview address is not set up.' });
    const to = safePreviewTo((req.query as { to?: unknown } | undefined)?.to);
    const t = mintToken(req.cwSession!.id);
    reply.header('Cache-Control', 'no-store');
    return reply.redirect(`${origin}/__cw/pass?t=${encodeURIComponent(t)}&to=${encodeURIComponent(to)}`, 302);
  });

  /**
   * How CodeWorks' own page opens a page in the preview on a clean server (web/src/lib/links.ts rewriteLocalUrl): a
   * one-time token that is both the door's pass and the port to show. Only a request the app's own page started
   * (Sec-Fetch-Site same-origin: its Preview window's frame, its links and pop-ups) or an address typed in the browser
   * ('none') gets one: the previewed site lives on the door's address, which is same-site, so it can't use this to
   * re-point the door at another local service.
   */
  app.get('/api/preview-open', async (req, reply) => {
    if (!isClean()) return notHere(reply);
    const site = req.headers['sec-fetch-site'];
    if (site !== 'same-origin' && site !== 'none') return reply.code(403).send({ error: 'Open the preview from CodeWorks.' });
    const origin = previewOrigin();
    if (!origin) return reply.code(503).send({ error: 'The preview address is not set up.' });
    const q = (req.query ?? {}) as { port?: unknown; to?: unknown };
    const port = validatePort(q.port);
    if (!port) return reply.code(400).send({ error: 'The port must be from 1024 to 65535 and not one CodeWorks refuses.' });
    const to = safePreviewTo(q.to ?? '/');
    const t = mintToken(req.cwSession!.id, Date.now(), port);
    reply.header('Cache-Control', 'no-store');
    return reply.redirect(`${origin}/__cw/pass?t=${encodeURIComponent(t)}&to=${encodeURIComponent(to)}`, 302);
  });
}
