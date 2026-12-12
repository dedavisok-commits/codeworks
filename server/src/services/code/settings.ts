import path from 'node:path';
import { DATA_DIR, HOME, REPO_ROOT } from '../../config.js';

/**
 * Where the Code window's code-server is. The live service, codeworks-code.service, has no
 * port: it listens on a Unix socket only its own user can reach (mode 600, in a 0700 folder). With no password of its
 * own, a port on 127.0.0.1 would hand a terminal to any local process or one forged request from any site on the server.
 * So the only way in is CodeWorks' proxy at /code-server/, behind its sign-in. Tests and test copies point these at
 * their own code-server.
 */
export const CODE_PREFIX = '/code-server';

export const CODE_SOCKET = '/run/codeworks-code/code.sock';

/** How to reach code-server: its socket, or the port a test names (never a real install: those have no port). */
export function codeServerTarget(): { socketPath: string } | { host: string; port: number } {
  const n = Number(process.env.CODEWORKS_CODE_SERVER_PORT);
  if (Number.isInteger(n) && n > 0 && n < 65536) return { host: '127.0.0.1', port: n };
  return { socketPath: process.env.CODEWORKS_CODE_SERVER_SOCKET ?? CODE_SOCKET };
}

export const codeServerBin = (): string => process.env.CODEWORKS_CODE_SERVER_BIN ?? '/usr/bin/code-server';

/** code-server's --user-data-dir (the user's settings and state). */
export const codeServerDataDir = (): string => process.env.CODEWORKS_CODE_SERVER_DATA ?? path.join(HOME, '.local', 'share', 'code-server');

/** code-server's --extensions-dir: the add-ons the user has. */
export const codeExtensionsDir = (): string => path.join(codeServerDataDir(), 'extensions');

/** Where a download waits while it is checked and installed. Tests give each file its own, so they can't clear each other's job. */
export const vsixDir = (): string => process.env.CODEWORKS_CODE_VSIX_DIR ?? path.join(DATA_DIR, 'code-vsix');

/** The pins file: code-server's pinned version and CodeWorks' checked add-on list (shipped in the clean package too). */
export const pinsPath = (): string => process.env.CODEWORKS_CODE_PINS ?? path.join(REPO_ROOT, 'deploy', 'install', 'pins', 'code-server.json');
