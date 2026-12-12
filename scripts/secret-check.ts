// The secret-shape check: text shaped like a key, a token or a password, in a built package. Usage, from the repo's top folder:
//   npx tsx scripts/secret-check.ts --package <folder>
// Exit 0: nothing found. Exit 1: something found (each hit printed as file:line: what, the match masked) or a thing a
// package may not hold (a link, a node_modules or .git folder, anything that is not a plain file or folder). Exit 2: it
// could not run.
//
// scripts/pack-clean.sh runs it on the package when the full cleanliness check (which also looks for
// a private list of words on the box that made the source) is not in this copy of the source, as in a released source tree.
// The patterns are the full check's own: the full cleanliness check reads them from here.
// What it looks for: private key blocks, Anthropic / GitHub / AWS / DigitalOcean / Tailscale / Slack keys, long JWTs, and
// `password = "..."` with a value of 6 or more characters and no space. A binary file (a picture, a font, anything with a
// zero byte) is read for its printable runs (4 or more characters, as plain bytes and as UTF-16LE), the way `strings`
// reads them; a hit there says at which byte. Compressed data is not unpacked.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SECRETS: readonly { name: string; re: RegExp; whole?: boolean }[] = [
  { name: 'a private key block', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, whole: true },
  { name: 'an Anthropic key', re: /sk-ant-[A-Za-z0-9_-]{10,}/ },
  { name: 'a GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { name: 'an AWS key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'a DigitalOcean token', re: /\bdo[por]_v1_[A-Za-z0-9]{16,}/ },
  { name: 'a Tailscale key', re: /\btskey-[A-Za-z0-9-]{10,}/ },
  { name: 'a Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'a JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/ },
  // A password written into code. A value with a space is a sentence for a person ("Password: enter it here"), not a password.
  { name: 'a password written in code', re: /\bpassword\s*[:=]\s*(['"])[^'"\s]{6,}\1/i },
];

/** The match with all but its first 4 characters hidden (a whole block like a private key shows nothing of its body). */
export function maskSecret(kind: string, matched: string, whole = false): string {
  return whole ? `${kind} (masked)` : `${kind}: ${matched.slice(0, 4)}[masked, ${matched.length} characters]`;
}

/** Each secret shape found in one line, masked. */
export function secretsInLine(line: string): string[] {
  const out: string[] = [];
  for (const s of SECRETS) {
    const m = s.re.exec(line);
    if (m) out.push(maskSecret(s.name, m[0], s.whole));
  }
  return out;
}

/* ---------------------------------- binary files ---------------------------------- */

export const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|node|gz|tgz|zip|mp[34]|wav|ogg|pdf|wasm|bin|so|dll|exe|icns|bmp|avif)$/i;
/** Printable runs shorter than this are not read (as `strings` does by default). */
export const RUN_MIN = 4;

export function looksBinary(buf: Buffer, file: string): boolean {
  if (BINARY_EXT.test(file)) return true;
  return buf.subarray(0, 8000).includes(0);
}

const printable = (b: number) => (b >= 0x20 && b < 0x7f) || b === 0x09;

/** The printable runs of a binary file (RUN_MIN or more characters), as plain bytes and as UTF-16LE, each with the byte it starts at. */
export function printableRuns(buf: Buffer): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let start = -1;
  for (let i = 0; i <= buf.length; i++) {
    if (i < buf.length && printable(buf[i])) { if (start < 0) start = i; continue; }
    if (start >= 0 && i - start >= RUN_MIN) out.push({ text: buf.toString('latin1', start, i), at: start });
    start = -1;
  }
  // UTF-16LE: a printable byte then a zero byte, character after character, at either byte alignment.
  for (const align of [0, 1]) {
    let s = -1;
    let chars: string[] = [];
    for (let i = align; ; i += 2) {
      const ok = i + 1 < buf.length && printable(buf[i]) && buf[i + 1] === 0;
      if (ok) { if (s < 0) s = i; chars.push(String.fromCharCode(buf[i])); continue; }
      if (s >= 0 && chars.length >= RUN_MIN) out.push({ text: chars.join(''), at: s });
      s = -1; chars = [];
      if (i + 1 >= buf.length) break;
    }
  }
  return out;
}

/* ---------------------------------- a package folder ---------------------------------- */

/** One file's hits, as printed lines ("file:line: what", or "file (byte N): what" in binary data). */
export function secretHitsIn(file: string, buf: Buffer): string[] {
  const out: string[] = [];
  if (looksBinary(buf, file)) {
    for (const r of printableRuns(buf)) for (const what of secretsInLine(r.text)) out.push(`${file} (byte ${r.at}): ${what}`);
    return out;
  }
  buf.toString('utf8').split('\n').forEach((l, i) => { for (const what of secretsInLine(l)) out.push(`${file}:${i + 1}: ${what}`); });
  return out;
}

/** Every plain file under `dir`, and a refusal line for each thing a package may not hold. */
export function walkPackage(dir: string, rel = '', files: string[] = [], refused: string[] = []): { files: string[]; refused: string[] } {
  let ents: fs.Dirent[];
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { refused.push(`${rel || '.'}: refused: a folder that could not be read`); return { files, refused }; }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) refused.push(`${r}: refused: a link (a package holds plain files only)`);
    else if (e.name === 'node_modules') refused.push(`${r}: refused: a node_modules folder (installed packages never ship)`);
    else if (e.name === '.git') refused.push(`${r}: refused: a .git folder or file (history never ships)`);
    else if (e.isDirectory()) walkPackage(dir, r, files, refused);
    else if (e.isFile()) files.push(r);
    else refused.push(`${r}: refused: not a plain file or folder`);
  }
  return { files, refused };
}

/** The whole check of a package folder: the lines to print, and how many files were read. */
export function checkPackageSecrets(dir: string): { lines: string[]; files: number } {
  const { files, refused } = walkPackage(dir);
  const lines = [...refused];
  for (const f of files) {
    let buf: Buffer;
    try { buf = fs.readFileSync(path.join(dir, f)); } catch { lines.push(`${f}: refused: a file that could not be read`); continue; }
    lines.push(...secretHitsIn(f, buf));
  }
  return { lines, files: files.length };
}

export function main(argv: string[]): number {
  if (argv.length !== 2 || argv[0] !== '--package') { console.error('Usage: secret-check.ts --package <folder>'); return 2; }
  const dir = path.resolve(argv[1]);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { console.error(`secret check: ${dir} is not a folder.`); return 2; }
  const r = checkPackageSecrets(dir);
  for (const l of r.lines.slice(0, 400)) console.log(l.replace(/[\x00-\x1f\x7f-\x9f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`));
  if (r.lines.length > 400) console.log(`... and ${r.lines.length - 400} more`);
  console.log(r.lines.length ? `secret check: ${r.lines.length} found in ${r.files} files` : `secret check: nothing shaped like a secret in ${r.files} files`);
  return r.lines.length ? 1 : 0;
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(here).href) process.exit(main(process.argv.slice(2)));
