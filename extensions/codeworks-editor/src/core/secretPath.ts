// The secret-path check (contract section 2.6). A file whose real path is a secret never has its text sent: the
// selection text and the top frame's variable values are left out. The server makes the same check (the one that
// counts); this one keeps such text inside the editor in the first place.
import fs from 'node:fs';
import path from 'node:path';

export interface SecretPathOptions {
  /** The user's home folder (for ~/.ssh and the other key folders). */
  home: string;
  /** CodeWorks' data folder (it holds CodeWorks' keys), when known. */
  dataDir?: string;
  /** Turns a path into its real path; defaults to fs.realpathSync, falling back to the path itself. */
  realpath?: (p: string) => string;
}

/**
 * Key, key-store and login file names (any case): private keys and key stores, SSH and PuTTY keys, .env files, and the
 * usual login files of package managers, databases and cloud tools.
 */
const SECRET_NAME_RE = /^(?:.*\.(?:pem|key|p12|pfx|jks|keystore|ppk)|id_(?:rsa|dsa|ed25519|ecdsa).*|\.env|\.env\..*|\.npmrc|\.pgpass|\.my\.cnf|\.netrc|\.git-credentials|\.?credentials.*)$/i;

/**
 * Folders under the home folder whose files are all secret. The generic ones only: the folders that are secret on one
 * particular server (the profile's key folders) are the server's check, which is the one that counts.
 */
const HOME_SECRET_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', path.join('.docker', 'config.json'), path.join('.config', 'rclone'), path.join('.config', 'gh')];

function defaultRealpath(p: string): string {
  try { return fs.realpathSync(p); } catch { return p; }
}

/** True when `p` is `dir` or inside it. */
export function isInside(p: string, dir: string): boolean {
  if (!dir) return false;
  const d = dir.length > 1 && dir.endsWith(path.sep) ? dir.slice(0, -1) : dir;
  return p === d || p.startsWith(d === path.sep ? d : d + path.sep);
}

/** True when the file at `p` (checked both as given and as its real path) must never have its text sent. */
export function isSecretPath(p: string, opts: SecretPathOptions): boolean {
  if (!p || !path.isAbsolute(p)) return false;
  const real = (opts.realpath ?? defaultRealpath)(p);
  const dirs = [
    ...HOME_SECRET_DIRS.map((d) => path.join(opts.home, d)),
    ...(opts.dataDir ? [opts.dataDir] : []),
  ];
  const realDirs = dirs.map((d) => (opts.realpath ?? defaultRealpath)(d));
  for (const candidate of new Set([path.normalize(p), real])) {
    if (SECRET_NAME_RE.test(path.basename(candidate))) return true;
    if (dirs.some((d) => isInside(candidate, d)) || realDirs.some((d) => isInside(candidate, d))) return true;
  }
  return false;
}
