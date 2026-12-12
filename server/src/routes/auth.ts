import type { FastifyInstance } from 'fastify';
import { clientIp, isSignInDevice } from '../app.js';
import { loginCookie, SESSION_TTL_MS } from '../lib/auth.js';
import type { Ctx } from '../ctx.js';
import { isClean, profile } from '../profile/index.js';
import { resumable, resumeSetupLogin, setupPending } from '../lib/setup.js';

/** Shortest password Settings may set: 12, as before. Who may try one at
 *  all: only the devices Apache stamps (isSignInDevice), 5 tries per IP and 20 from all addresses together per
 *  15 min (lib/auth.ts), and nothing on the box itself. */
export const MIN_PASSWORD_LENGTH = 12;
/** What a locked sign-in or password change answers (429). */
const LOCKED = 'Too many failed attempts. Try again in 15 minutes.';

export default async function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const cookieOpts = { path: '/', httpOnly: true, secure: true, sameSite: 'strict' as const, maxAge: SESSION_TTL_MS / 1000 };
  /** Clearing the login cookie: on a clean server it is __Host-cw_sid, which a browser only takes (and so only clears)
   *  with Secure. At home, as before. */
  const clearOpts = () => (isClean() ? { path: '/', secure: true } : { path: '/' });

  app.post('/api/login', async (req, reply) => {
    // A clean server whose setup is at the Sign in to Claude or first-name step: the owner's own password makes the setup
    // login again (one lost to a sign-out, another browser or a day away), and this new login becomes the setup login.
    let resume = false;
    if (isClean()) {
      // A clean server: the visit already carries a good Cloudflare Access pass (app.ts), and there is no device stamp.
      // Before the owner has picked a password there is none to try (the Welcome page signs in instead).
      if (setupPending(() => ctx.auth.hasPassword())) {
        if (!resumable() || !ctx.auth.hasPassword()) return reply.code(403).send({ error: 'Setup not finished' });
        resume = true;
      }
    } else if (!isSignInDevice(req)) {
      // Only the devices the owner picked may sign in. Refused before the lockout and the password check, so programs on
      // the box (openclaw, www-data) can neither guess the password nor use up a device's tries.
      req.log.warn({ ip: req.ip }, 'login refused: not a sign-in device');
      return reply.code(403).send({ error: "This device can't sign in to CodeWorks." });
    }
    const ip = clientIp(req);
    if (ctx.auth.isLocked(ip)) {
      // Every device locked at once is what a guesser giving each try a new X-Forwarded-For address runs into
      // worth a line in the log, where one device's lock isn't.
      if (ctx.auth.lockedForAll()) req.log.warn({ ip }, 'login refused: too many failed sign-ins from all devices together');
      return reply.code(429).send({ error: LOCKED });
    }
    const { password } = (req.body ?? {}) as { password?: string };
    if (!(await ctx.auth.verify(ip, String(password ?? '')))) {
      req.log.warn({ ip }, 'failed login');
      return reply.code(401).send({ error: 'Wrong password' });
    }
    const s = ctx.auth.createSession();
    if (resume) {
      const old = resumeSetupLogin(s.id);
      if (old === false) { ctx.auth.destroySession(s.id); return reply.code(403).send({ error: 'Setup not finished' }); }
      if (old && old !== s.id) { ctx.auth.destroySession(old); ctx.auth.loginsChanged(); }
    }
    reply.setCookie(loginCookie(), s.id, cookieOpts);
    return { ok: true, csrf: s.csrf, user: profile().loginUser };
  });

  app.post('/api/logout', async (req, reply) => {
    if (req.cwSession) {
      ctx.auth.destroySession(req.cwSession.id);
      ctx.auth.loginsChanged(); // ws.ts closes this login's open sockets now, not at its next 30 s check
    }
    reply.clearCookie(loginCookie(), clearOpts());
    return { ok: true };
  });

  app.get('/api/me', async (req) => ({ user: profile().loginUser, csrf: req.cwSession!.csrf }));

  app.post('/api/password', async (req, reply) => {
    const { current, next } = (req.body ?? {}) as { current?: string; next?: string };
    // Signed in already (a login and its CSRF token), so only this address's own limit applies: the cap for all addresses
    // is the sign-in's, and a guesser holding the stamp must not keep the owner from changing the password (lib/auth.ts). A
    // lock is said as a lock, never as a wrong password.
    if (ctx.auth.isLocked(clientIp(req), Date.now(), { forAll: false })) return reply.code(429).send({ error: LOCKED });
    if (!(await ctx.auth.verify(clientIp(req), String(current ?? ''), Date.now(), { forAll: false }))) return reply.code(401).send({ error: 'Current password is wrong' });
    if (typeof next !== 'string' || next.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    await ctx.auth.changePassword(next);
    ctx.auth.loginsChanged(); // every login just ended: ws.ts closes every open socket now
    reply.clearCookie(loginCookie(), clearOpts());
    return { ok: true };
  });
}
