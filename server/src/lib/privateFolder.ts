import fs from 'node:fs';
import path from 'node:path';
import { profile } from '../profile/index.js';

/**
 * A project's .codeworks folder (notes, uploads, screenshots, handoffs, the Ask AI list, history copies) is made
 * readable only by the owner's own account: mode 0700, so no other account on the box (Apache's included) can open
 * anything in it, whatever each file's own permissions say.
 *
 * It is done lazily: whenever CodeWorks makes the folder or writes into it (a note, an upload, the Future ideas list,
 * a board's history, the Ask AI list), that .codeworks folder and the folder inside it being written are tightened.
 * CodeWorks never walks every project to do it.
 *
 * Projects listed in LEAVE_AS_IS keep their .codeworks folder exactly as it is: nothing there is tightened.
 *
 * Folders and files CodeWorks makes are already private (config.ts sets the server's umask to 077); this is for the
 * ones made before, or by something else (a Claude session, a shell), which are open to every account.
 */
export const LEAVE_AS_IS: readonly string[] = [profile().assistantDir].filter(Boolean);

const PRIVATE_DIR = 0o700;
const within = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** Is this folder (a project, or any folder in one) one CodeWorks leaves exactly as it is? Its path as given and its real path are both checked. */
export function leftAsIs(dir: string, leaveAsIs: readonly string[] = LEAVE_AS_IS): boolean {
  const typed = path.resolve(dir);
  const real = realOr(dir);
  return leaveAsIs.some((l) => {
    const lr = realOr(l);
    return [typed, real].some((p) => within(p, path.resolve(l)) || within(p, lr));
  });
}

/**
 * Take every other account's access off one folder: opened without following a link, and changed only when it is a
 * real folder owned by this account. False when it isn't one (missing, a link, someone else's): the caller stops there.
 * The owner's own permissions are kept as they are.
 */
function tighten(dir: string): boolean {
  let fd: number;
  try { fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); } catch { return false; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isDirectory() || st.uid !== process.getuid?.()) return false;
    if ((st.mode & 0o7077) !== 0) fs.fchmodSync(fd, st.mode & PRIVATE_DIR);
    return true;
  } catch { return false; } finally { fs.closeSync(fd); }
}

/**
 * Make `<project>/.codeworks` private, and each folder named in `inside` under it, in order (for example 'notes', or
 * 'board-history', '<board>'). Only a folder named .codeworks is touched; a project in LEAVE_AS_IS is left alone.
 * Never throws: a folder it can't change (another account's, a link) is simply left as it is, and the write that
 * called it goes on as before.
 */
export function keepCodeworksPrivate(codeworks: string, inside: string[] = [], leaveAsIs: readonly string[] = LEAVE_AS_IS): void {
  try {
    if (path.basename(codeworks) !== '.codeworks' || leftAsIs(path.dirname(codeworks), leaveAsIs)) return;
    let cur = codeworks;
    if (!tighten(cur)) return;
    for (const seg of inside) {
      cur = path.join(cur, seg);
      if (!tighten(cur)) return;
    }
  } catch { /* best effort: never stops the write */ }
}
