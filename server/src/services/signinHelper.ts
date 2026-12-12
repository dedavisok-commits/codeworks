/**
 * The sign-in helper: while a CodeWorks sign-in session (Settings › Claude accounts › Sign in,
 * Sessions.startSignin) shows Claude Code's login screen waiting for a code ("Paste code here if prompted >"), its
 * Terminal window shows an Open sign-in page button and a Login code box (web/src/panels/Terminal/SigninHelper.tsx).
 *
 * Claude Code draws the sign-in address as one long word that Ink breaks over several screen lines, at its box's width,
 * with the box's padding before each piece:
 *
 *    Browser didn't open? Use the url below to sign in (c to copy)
 *
 *    https://claude.com/cai/oauth/authorize?code=true&client_id=…&redirect_uri=https%3A%2F%2Fplatform.claude.com%2F…
 *    …&scope=…&code_challenge=…&state=…
 *
 *    Paste code here if prompted >
 *
 * This file reads the screen as text (tmux capture-pane: what the pane shows now, no escape codes) and only reads it.
 * The code itself never comes here: it is pasted by Sessions.sendSigninCode, which logs nothing of it.
 */

/** Claude Code's login prompt waiting for the code (both wordings it has). */
const PROMPT = /Paste code here(?: if prompted)?\s*>/;
/** Characters a URL is made of (RFC 3986), the only ones a piece of the address can hold. */
const URL_CHARS = "A-Za-z0-9\\-._~:/?#\\[\\]@!$&'()*+,;=%";
const URL_PIECE = new RegExp(`^[${URL_CHARS}]+$`);
const URL_START = new RegExp(`https://[${URL_CHARS}]*`, 'g');
/** Box edges and padding a piece may sit between. */
const EDGES = /^[\s│┃║╎╏┆┇┊┋|]+|[\s│┃║╎╏┆┇┊┋|]+$/g;
/** The hosts Claude Code's own sign-in addresses use: nothing else is ever offered as the sign-in page. */
export const SIGNIN_HOSTS: ReadonlySet<string> = new Set(['claude.com', 'claude.ai', 'platform.claude.com']);

const clean = (screen: string) => screen.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\r/g, '');

/** The prompt's line on the screen, or -1 when Claude Code isn't waiting for a code. The last one counts. */
function promptLine(lines: string[]): number {
  for (let i = lines.length - 1; i >= 0; i--) if (PROMPT.test(lines[i])) return i;
  return -1;
}

export interface LoginScreen {
  /** Claude Code's login prompt is on the screen, waiting for the code. */
  waiting: boolean;
  /** Something is typed at the prompt already (it shows as stars). */
  typed: boolean;
  /** The sign-in address, joined from its screen lines; only an https address on Claude's own sign-in hosts. */
  url: string | null;
}

/** What the sign-in session's screen says: whether the login prompt waits, and the sign-in address above it. */
export function readLoginScreen(screen: string): LoginScreen {
  const lines = clean(screen).split('\n');
  const at = promptLine(lines);
  if (at < 0) return { waiting: false, typed: false, url: null };
  const after = lines[at].slice(lines[at].search(PROMPT)).replace(PROMPT, '');
  return { waiting: true, typed: /\*/.test(after), url: signinUrlFrom(lines.slice(0, at)) };
}

/**
 * The last sign-in address in these screen lines, its pieces joined: a piece that runs to the end of its line goes on
 * on the next line when that line is nothing but URL characters, and stops after a piece shorter than the first line
 * (the last one) or at a blank line or words. Only https on claude.com, claude.ai or platform.claude.com, with no user,
 * password or port; anything else is null.
 */
export function signinUrlFrom(input: string | string[]): string | null {
  const lines = (typeof input === 'string' ? clean(input).split('\n') : input).map((l) => l.replace(EDGES, ''));
  let found: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const m of line.matchAll(URL_START)) {
      let url = m[0];
      let j = i;
      // It runs to the end of its line: the address may go on below.
      if ((m.index ?? 0) + url.length === line.length) {
        const width = line.length;
        while (j + 1 < lines.length) {
          const next = lines[j + 1];
          if (!next || !URL_PIECE.test(next) || next.startsWith('https://')) break;
          url += next;
          j++;
          if (next.length < width) break; // a short piece is the last one
        }
      }
      const ok = allowed(url);
      if (ok) found = ok;
    }
  }
  return found;
}

/** The address when it is one of Claude's own sign-in pages, else null. Trailing punctuation a sentence put there goes. */
export function allowed(raw: string): string | null {
  const s = raw.replace(/[.,;:'")\]]+$/, '');
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' || !SIGNIN_HOSTS.has(u.hostname) || u.username || u.password || u.port) return null;
  return u.href;
}
