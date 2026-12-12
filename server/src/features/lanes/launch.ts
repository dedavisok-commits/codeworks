import type { Ctx } from '../../ctx.js';
import type { LaunchInput, LaunchPiece } from '../types.js';
import { ownCopyAt } from '../own-copies/record.js';
import { laneAt } from './lanes.js';

/**
 * A session started in an own copy that has its own site: `PORT` set to the copy's port (a dev server that reads PORT, such
 * as most Node and Python ones, listens there by itself) and a note saying what the copy's site and database are, so
 * Claude starts servers there and points the copy's code at its own database, never the live one. Nothing for any other
 * session, and nothing secret: the port and the database's name only.
 */
export function laneLaunch(input: LaunchInput, ctx: Ctx): LaunchPiece | null {
  const c = ownCopyAt(input.cwd);
  if (!c) return null;
  const l = laneAt(ctx.kv, c.path);
  if (!l) return null;
  const db = l.database;
  const lines = [
    `This session works in an own copy (${c.name}) that has its own site: port ${l.port}, set in the PORT environment variable. Start this copy's web or dev server on 127.0.0.1:${l.port} only (for PHP: php -S 127.0.0.1:${l.port} -t <the folder the site serves>), never on the project's usual port, so the live site and other copies are not disturbed. The owner opens it from the Copy site tab or Preview.`,
  ];
  if (db?.state === 'ready') {
    lines.push(`It also has its own copy of the database ${db.source}: ${db.name}${db.structureOnly ? ' (structure only, no rows)' : ''}. Point this copy's code at ${db.name}, never at ${db.source}. Files of the .env family that CodeWorks copied in already name it; for any other settings file (config.php, wp-config.php, a framework's own), change the database name in this copy only, and tell the owner which file you changed. The app's own database login needs rights on ${db.name}: if it is refused, tell the owner (Help: Own site per copy has the grant to run).`);
  } else if (db?.state === 'making') {
    lines.push(`Its own copy of the database ${db.source} (${db.name}) is still being made. Don't change data until the Copy site tab says it is ready, and never point this copy at ${db.source}.`);
  }
  return { env: { PORT: String(l.port) }, promptNote: lines.join(' ') };
}
