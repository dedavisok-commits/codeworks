import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Gives the test file that imports this (first, before anything from ../src) a data folder of its own. vitest.config.ts makes
 * one folder for the whole run, and the invisible screen keeps its key file and pid file there (xvfb.auth, xvfb.pid): two test
 * files that each start a screen in parallel then overwrite each other's key, and Chrome is refused ("Authorization required").
 */
export const ownDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwtest-own-'));
process.env.CODEWORKS_DATA_DIR = ownDataDir;

/** Removes the folder and the state folder config.ts keeps beside it. */
export function removeOwnDataDir() {
  fs.rmSync(ownDataDir, { recursive: true, force: true });
  fs.rmSync(`${ownDataDir}-state`, { recursive: true, force: true });
}
