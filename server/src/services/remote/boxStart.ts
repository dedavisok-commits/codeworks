import { mayBeProject } from '../../lib/normalize.js';
import { SENSITIVE_SEGMENT } from '../../routes/projects.js';
import type { Box } from './boxes.js';
import { FIND_SCRIPT, safeFolderName } from './logs.js';
import { HostUnreachable, RemoteCommandError, type SshBox } from './ssh.js';

/**
 * Starting a session on a box: the checks of the folder made on the box itself, the
 * list of the box's projects for New session, and the way a starting message reaches Claude there. Every command is a
 * fixed program with quoted arguments, run through the box's held connection (SshBox.run); free text (the starting
 * message) only ever goes on stdin. Nothing here opens a path back from the box.
 */

/** What these checks need of a box's connection. */
export type BoxRun = Pick<SshBox, 'run'>;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Tabs, new lines and other control characters (and NUL): never part of a folder CodeWorks sends to a box. */
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Why a folder path sent for a box can't be used (null: it can, as text; the box then says whether it is there). */
export function boxPathProblem(dir: unknown): string | null {
  if (typeof dir !== 'string' || !dir) return 'Pick a folder on the box';
  if (!dir.startsWith('/')) return 'The folder must be a full path (starting with /)';
  if (dir.length > 4096) return 'That path is too long';
  if (CONTROL.test(dir)) return 'That path has a tab, new line or other control character in it';
  return null;
}

/** The paths a `-z` command printed (NUL after each), each checked to be a plain absolute path. */
function nulPaths(out: string): string[] {
  const parts = out.split('\0');
  if (parts.at(-1) === '') parts.pop();
  for (const p of parts) if (boxPathProblem(p)) throw new Error('The box answered with a path CodeWorks could not read');
  return parts;
}

/** A failure of a check on the box, in plain words: the box didn't answer (503), or something else went wrong (502). */
function boxFailed(box: Box, e: unknown, what: string): Error {
  if ((e as { statusCode?: number }).statusCode) return e as Error;
  if (e instanceof HostUnreachable) return httpError(503, `${box.label} (${box.id}) can't be reached right now, so ${what}. CodeWorks tries again every 30 seconds; Settings › Other boxes shows its state.`);
  return httpError(502, `${box.label} (${box.id}): ${what} (${(e as Error).message})`);
}

export interface BoxFolder {
  /** The folder's real path on the box (links followed), where Claude starts. */
  cwd: string;
  /** The project holding it: its name (the folder directly in a project folder) and that folder's real path. */
  project: { name: string; path: string };
}

/**
 * The folder a session on this box may start in, checked on the box: it exists (realpath -e there), its real path is
 * inside one of the box's project folders (each also resolved on the box, so a link can't lead out of them), it is in a
 * project there (not a project folder itself, not a hidden or dependency folder of one), it isn't a folder holding logins
 * or keys (the same rule as this server's, SENSITIVE_SEGMENT, plus git's internals), and it is a folder. Throws in plain
 * words: 400, 404 for a folder that isn't there, 503 when the box doesn't answer.
 */
export async function checkBoxFolder(ssh: BoxRun, box: Box, dir: unknown): Promise<BoxFolder> {
  const bad = boxPathProblem(dir);
  if (bad) throw httpError(400, bad);
  let real: string;
  try {
    const out = nulPaths(await ssh.run(['realpath', '-e', '-z', '--', dir as string]));
    if (out.length !== 1) throw new Error('unexpected answer');
    real = out[0]!;
  } catch (e) {
    if (e instanceof RemoteCommandError) throw httpError(404, `That folder doesn't exist on ${box.label} (${box.id})`);
    throw boxFailed(box, e, "its folder couldn't be checked");
  }
  // -m: a project folder that isn't there yet still resolves (it then holds nothing), and one missing folder doesn't fail
  // the others.
  let roots: string[];
  try {
    roots = nulPaths(await ssh.run(['realpath', '-m', '-z', '--', ...box.projectRoots]));
  } catch (e) { throw boxFailed(box, e, "its project folders couldn't be checked"); }
  if (SENSITIVE_SEGMENT.test(real) || real.split('/').includes('.git')) throw httpError(400, 'That folder holds credentials or configuration and is not available here');
  // The deepest project folder holding it names the project, as on this server (lib/normalize.ts projectOf).
  let project: BoxFolder['project'] | null = null;
  for (const r of [...new Set(roots)].sort((a, b) => b.length - a.length)) {
    if (r === '/' || !real.startsWith(r + '/')) continue;
    const name = real.slice(r.length + 1).split('/')[0]!;
    if (mayBeProject(name)) { project = { name, path: `${r}/${name}` }; break; }
  }
  if (!project) throw httpError(400, `That folder isn't inside a project on ${box.label} (${box.id}): sessions on other boxes start in a project, in one of the project folders set for it in Settings › Other boxes.`);
  try {
    await ssh.run(['test', '-d', real]);
  } catch (e) {
    if (e instanceof RemoteCommandError) throw httpError(400, 'That is a file, not a folder');
    throw boxFailed(box, e, "its folder couldn't be checked");
  }
  return { cwd: real, project };
}

export interface BoxProject { name: string; path: string }

/**
 * The folders directly inside the box's project folders, as New session offers them: [{ name, path }] by name, where
 * path is the project folder as Settings has it plus the name (the start checks it again on the box). One fixed find
 * command: links among them aren't listed (-type d doesn't follow them), a project folder that is a link itself is
 * followed (-H); names that are hidden, dependency folders or anything but one plain line are left out. A project folder
 * missing on the box only drops its part of the list.
 */
export async function listBoxProjects(ssh: BoxRun, box: Box): Promise<BoxProject[]> {
  let out: string;
  try {
    out = await ssh.run(['find', '-H', ...box.projectRoots, '-mindepth', '1', '-maxdepth', '1', '-type', 'd', '-print0'], { timeoutMs: 20_000 });
  } catch (e) {
    // find exits 1 when one of the folders isn't there (or can't be read), and still lists the others.
    if (e instanceof RemoteCommandError && e.exitCode === 1) out = e.stdout;
    else throw boxFailed(box, e, "its projects couldn't be listed");
  }
  const roots = [...box.projectRoots].sort((a, b) => b.length - a.length);
  const seen = new Set<string>();
  const list: BoxProject[] = [];
  for (const p of out.split('\0')) {
    if (!p || seen.has(p)) continue;
    const root = roots.find((r) => p.startsWith(r + '/') && !p.slice(r.length + 1).includes('/'));
    if (!root) continue;
    const name = p.slice(root.length + 1);
    if (!name || name.length > 255 || CONTROL.test(name) || !mayBeProject(name) || SENSITIVE_SEGMENT.test(`/${name}`)) continue;
    seen.add(p);
    list.push({ name, path: p });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

/**
 * Whether the box has a saved conversation with this id, so `claude --resume` can open it there: its log file in the box
 * user's ~/.claude/projects (the log copy's own search, remote/logs.ts FIND_SCRIPT, which never names a link).
 */
export async function boxHasConversation(ssh: BoxRun, box: Box, sessionId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return false;
  try {
    const out = await ssh.run(['sh', '-c', FIND_SCRIPT, 'sh', sessionId], { timeoutMs: 15_000 });
    return out.split('\n').some(safeFolderName);
  } catch (e) { throw boxFailed(box, e, "its saved conversations couldn't be checked"); }
}

/**
 * The starting message goes to the box on stdin, never on a command line: this script saves stdin in a new private file
 * (mode 0600, in the box user's ~/.codeworks, made 0700 if missing) and prints its path.
 */
export const SAVE_PROMPT_SCRIPT = 'umask 077 && mkdir -p "$HOME/.codeworks" && f=$(mktemp "$HOME/.codeworks/start-prompt.XXXXXXXX") && cat > "$f" && printf %s "$f"';
/** The saved message's path, as SAVE_PROMPT_SCRIPT prints it. */
const PROMPT_FILE = /^\/[^\u0000-\u001f\u007f]*\/\.codeworks\/start-prompt\.[A-Za-z0-9]{8}$/;
/**
 * What the session's pane runs when there is a starting message: sh reads the saved message ($0), removes the file, then
 * becomes Claude ("$@") with the message as its last argument. The message is only ever expanded inside double quotes, so
 * the shell never reads it as anything but text.
 */
export const LAUNCH_WITH_PROMPT = 'p=$(cat -- "$0") || exit 1; rm -f -- "$0"; exec "$@" -- "$p"';

/** Save the starting message on the box (stdin) and return its file's path there. */
export async function saveStartPrompt(ssh: BoxRun, box: Box, prompt: string): Promise<string> {
  let out: string;
  try {
    out = await ssh.run(['sh', '-c', SAVE_PROMPT_SCRIPT], { input: prompt.replace(/\0/g, '') });
  } catch (e) { throw boxFailed(box, e, "the starting message couldn't be saved there"); }
  const file = out.trim();
  if (!PROMPT_FILE.test(file)) throw httpError(502, `${box.label} (${box.id}): the starting message couldn't be saved there`);
  return file;
}

/** Remove a saved message that no session will read (the start failed). Best effort. */
export async function dropStartPrompt(ssh: BoxRun, file: string): Promise<void> {
  if (!PROMPT_FILE.test(file)) return;
  await ssh.run(['rm', '-f', '--', file]).catch(() => undefined);
}
