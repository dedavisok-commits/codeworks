import { maskSecrets } from '../services/control/box.js';
import { holdsSecret } from '../services/control/openclaw.js';

/** A lone value that reads like a password: one word, mixed character kinds, not a path, file name or plain id. */
function passwordLike(t: string): boolean {
  if (/\s/.test(t) || t.length < 8 || t.length > 64) return false;
  if (/^(https?|ftp):|[/\\]/.test(t)) return false; // URLs and paths
  if (/^[\w.-]+\.[a-z][a-z0-9]{0,5}(:\d+(:\d+)?)?$/.test(t)) return false; // file.ext, file.ext:12 (lower-case extension)
  if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(t)) return false; // e-mail address
  if (/^#?[0-9a-f]+$/i.test(t) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return false; // hex, colours, UUIDs
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(t)).length;
  if (/[!@#$%^&*()+=?~{}[\]<>|;,'"`]/.test(t) && kinds >= 3) return true; // Hunter2!xq
  const mixed = /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t);
  if (mixed && /[._-]/.test(t)) return true; // kidxeh-6bowJo-cybrad, Crane-Plaza-Rumor7, Summer.2024.Pass, Hunter2_x9
  return kinds >= 3 && mixed && t.length >= 10 && !/[._:-]/.test(t); // XyZ9kq2LmP
}

/**
 * Does this text look like it holds a password or key? Reuses the Control tab's maskers (key formats, NAME=value,
 * bearer tokens, URL logins, long random strings) plus a check for a bare password. Over-hiding is fine; leaking isn't.
 * Long text is checked in pieces so the regexes stay cheap.
 */
/** A password given in a command: MySQL IDENTIFIED BY '…' / PASSWORD('…'), sshpass -p, echo … | sudo -S, passwd --stdin. */
const PASSWORD_IN_COMMAND = /IDENTIFIED\s+(?:VIA\s+\w+\s+(?:USING|AS)|BY)\s+(?:PASSWORD\s+)?['"]|\bPASSWORD\s*\(\s*['"]|\bsshpass\s+-p\s*\S|\|\s*sudo\s+(?:-\w+\s+)*-S\b|\bpasswd\s+--stdin\b|\bchpasswd\b/i;

/** Is there a run of `n` or more characters with no whitespace (JavaScript's \s)? One pass; the regex /\S{1025}/ it replaces
 *  backtracked about a thousand steps from every position of a text made of runs just under that length (0.5 s on 256 KB). */
function longRun(text: string, n: number): boolean {
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const ws = (c >= 9 && c <= 13) || c === 32 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
    if (ws) run = 0; else if (++run >= n) return true;
  }
  return false;
}

/**
 * Does any whitespace-separated word of this text look like a bare password (passwordLike), as written inside a sentence
 * ("my password is Hunter2!xq")? Each word is tried as it is and without the quotes, brackets and sentence marks around it.
 * Over-hiding is fine; leaking isn't. Only words of 8 to 64 characters are read, and the text is read only up to `max`
 * characters (default 16,000), so the cost stays linear and small.
 */
export function looksSecretWords(text: string, max = 16_000): boolean {
  const words = text.slice(0, max).split(/\s+/);
  for (const w of words) {
    if (w.length < 8 || w.length > 70) continue;
    if (passwordLike(w)) return true;
    const bare = w.replace(/^[("'`[{<]+|[)"'`\]}>.,;:?]+$/g, '');
    if (bare !== w && passwordLike(bare)) return true;
  }
  return false;
}

export function looksSecret(text: string): boolean {
  const t = text.trim();
  if (PASSWORD_IN_COMMAND.test(text)) return true;
  // One unbroken run of over 1 KB (minified code, base64, a blob): hidden. This also keeps the regexes below cheap,
  // since their cost grows with the longest run, not the whole text.
  if (longRun(text, 1025)) return true;
  // A git commit hash, a sha256 or a UUID on its own: ids, not secrets.
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return false;
  if (passwordLike(t)) return true;
  for (let i = 0; i < text.length; i += 4000) {
    const part = text.slice(i, i + 4096); // overlap so a key split across pieces is still seen
    if (holdsSecret(part) || maskSecrets(part) !== part) return true;
  }
  return false;
}
