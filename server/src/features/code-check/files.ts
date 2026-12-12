import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SENSITIVE_SEGMENT } from '../../routes/projects.js';
import { langOf, skipFile } from '../security-lane/patterns.js';

/**
 * Free-licence code check: which files of a project are handed to the scanner. A bounded walk that never follows a link,
 * skips other people's and generated code (the Security lane's list, against the path inside the project), config-like and
 * secret-bearing files (the scanner never sees a .env or a config with passwords, so a finding can never carry one), and
 * files that are too big. The scanner is told the files by name, so it reads nothing else, whatever its own rules for
 * git-ignored files are.
 */
export const MAX_FILES = 1500;
export const MAX_DEPTH = 12;
export const MAX_ENTRIES = 20_000;
export const MAX_FILE_BYTES = 1024 * 1024;
const CONFIG_LIKE = /^(\.env|config|settings|secrets?|credentials?|wp-config)\b/i;
/** Folders never entered (besides skipFile's): version control, tool state, caches. */
const NEVER_ENTER = new Set(['.git', '.claude', '.codeworks', '.svn', '.hg', '.idea', '.vscode', '__pycache__', '.cache']);

/** `deep`: a folder the walk would have entered was more than MAX_DEPTH levels down, so its files were not read. */
export interface Walk { files: string[]; seen: number; cut: boolean; deep: boolean }

/**
 * The most the quoted file names may add to the command line. Linux caps one argument (the whole `bash -c` text) at 131,072
 * bytes, and a longer one fails to start (E2BIG); the walk stops adding files well under that and the scan says it is partial.
 */
export const MAX_NAME_BYTES = 100_000;

/** Project-relative paths (with `/`) of the files to scan, sorted, and whether the walk stopped at a limit. Reads with fs.promises, so a big project never blocks the server. */
export async function walkProject(root: string, signal?: AbortSignal): Promise<Walk> {
  const files: string[] = [];
  let seen = 0;
  let bytes = 0;
  let cut = false;
  let deep = false;
  const visit = async (rel: string, depth: number): Promise<void> => {
    if (cut || signal?.aborted) return;
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) { cut = true; return; }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (/[\u0000-\u001f\u007f]/.test(e.name)) continue; // a name with a control character is never handed on
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (NEVER_ENTER.has(e.name) || skipFile(`${r}/`) || SENSITIVE_SEGMENT.test(`/${r}`)) continue;
        if (depth >= MAX_DEPTH) { deep = true; continue; }
        await visit(r, depth + 1);
        if (cut || signal?.aborted) return;
      } else if (e.isFile()) {
        if (!langOf(r) || skipFile(r) || CONFIG_LIKE.test(e.name) || SENSITIVE_SEGMENT.test(`/${r}`)) continue;
        try { if ((await fsp.lstat(path.join(root, r))).size > MAX_FILE_BYTES) continue; } catch { continue; }
        const add = Buffer.byteLength(shellQuote(`./${r}`)) + 1;
        if (files.length >= MAX_FILES || bytes + add > MAX_NAME_BYTES) { cut = true; return; }
        bytes += add;
        files.push(r);
      }
    }
  };
  await visit('', 0);
  return { files, seen, cut, deep };
}

/** One argument for `bash -c`: single-quoted, with any single quote inside closed, escaped and reopened. */
export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
