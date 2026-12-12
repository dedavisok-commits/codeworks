// CLI for the Claude Code hook entries. Usage: npx tsx scripts/hooks.ts install|uninstall|status [--settings <path>]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { defaultSettingsPath, install, status, uninstall } from '../server/src/services/hookInstaller.ts';

const [cmd, ...rest] = process.argv.slice(2);
const i = rest.indexOf('--settings');
const settingsPath = i >= 0 && rest[i + 1] ? path.resolve(rest[i + 1]) : defaultSettingsPath();

function readToken(): string {
  const f = process.env.CODEWORKS_HOOK_TOKEN_FILE ?? path.join(process.env.CODEWORKS_DATA_DIR ?? path.join(os.homedir(), '.codeworks'), 'hook-token');
  if (!fs.existsSync(f)) throw new Error(`No hook token at ${f}. Start CodeWorks once so it creates it.`);
  return fs.readFileSync(f, 'utf8').trim();
}

try {
  const result = cmd === 'install' ? install(settingsPath, readToken())
    : cmd === 'uninstall' ? uninstall(settingsPath)
    : cmd === 'status' ? status(settingsPath)
    : null;
  if (!result) { console.error('Usage: npx tsx scripts/hooks.ts install|uninstall|status [--settings <path>]'); process.exit(2); }
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
