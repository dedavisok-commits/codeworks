import type { FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { isSignInDevice } from '../app.js';
import { safeEqual } from './auth.js';
import { checkDoor } from './door.js';
import { cameViaApache } from './viaApache.js';
import { isClean } from '../profile/index.js';
import { callingPaneOf } from '../services/callerProcess.js';

/**
 * Is this call the person's own, from their browser? One shared check for every route that acts on the person's say-so (the Done
 * gate's approve, accept and turn-off; the Rewind rail's Put back). A person's own decision needs positive proof that it came from
 * the person's browser; "can't tell" is a refusal. All of these must hold:
 *  - a signed-in login (`req.cwSession`, set by app.ts's gate: a call with no login cookie never reaches here, and a route
 *    registered without that gate refuses) and its CSRF token in the request;
 *  - at home, that the connection came through Apache (lib/viaApache.ts: the other end of the connection is owned by Apache's
 *    user, www-data) and carries Apache's device stamp. The stamp and the login are things a session's own user can read from
 *    CodeWorks' data folder, and a header is anyone's to add, so the stamp alone proves nothing; Apache's ownership of the
 *    connection is what a session's programs can't have. On a clean server the door stands for it (checked again here, though app.ts
 *    checked it first): Cloudflare Access's pass, or a private door's stamp on a connection from Apache (lib/door.ts);
 *  - not from a Claude session's own programs (services/callerProcess.ts).
 * Honest limit: a session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it. Follow-up: keep only a sha256 of the proxy secret on CodeWorks' side (the secret itself only in the root-only Apache include).
 */
export async function personRefusal(ctx: Ctx, req: FastifyRequest): Promise<string | null> {
  const sess = req.cwSession;
  if (!sess) return 'There is no signed-in login on this call.';
  if (!safeEqual(String(req.headers['x-csrf-token'] ?? ''), sess.csrf)) return 'The call does not carry this login\'s CSRF token.';
  if (isClean()) {
    // The door (lib/door.ts): Cloudflare Access's pass, or a private door's stamp on a connection from Apache.
    const pass = await checkDoor(req, 'app');
    if (!pass.ok) return "The call didn't come through this server's door (no good Cloudflare Access pass or door stamp).";
  } else {
    if (!isSignInDevice(req)) return "The call did not come through the browser of one of your devices (Apache's stamp is missing).";
    if (!cameViaApache(req)) return "The call did not come through Apache (the program on the other end of the connection is not Apache's).";
  }
  if (await callingPaneOf(ctx.sessions, req)) return 'The call came from a Claude session.';
  return null;
}
