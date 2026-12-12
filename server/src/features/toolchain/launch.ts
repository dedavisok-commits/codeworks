import type { LaunchInput, LaunchPiece } from '../types.js';
import { readProjectToolchain } from './files.js';
import { findMise } from './mise.js';

/**
 * A session in a project with a toolchain file: tell Claude the versions are pinned and how to run with them, and show
 * the session mise's folder (the installed tools, outside the project, which a session's read block on the home folder would
 * hide). Nothing is run, installed or trusted here; the session decides what it runs, as for any command. Not for folder
 * sessions, and nothing when mise isn't on this server.
 */
export function toolchainLaunch(input: LaunchInput): LaunchPiece | null {
  if (!input.project || input.kind !== 'project') return null;
  const pt = readProjectToolchain(input.project);
  if (!pt.files.length) return null;
  const mise = findMise();
  if (!mise) return null;
  // The only project-derived word here is which file it is, from files.ts's fixed list (FILES), never the file's text: what made a
  // file not plain is shown to the person in the check, and reaches Claude only quoted, as data (check.ts fixPrompt).
  const name = pt.files[pt.files.length - 1].name;
  // The project's folder, quoted for a shell: mise -C runs as if started there, whatever folder the command is typed in.
  const top = `'${input.project.replace(/'/g, "'\\''")}'`;
  // mise stops on a file it was not told to trust, and `mise trust` lets the file's tasks, templates and hooks run: that choice is
  // the person's. Install advice only for a file that holds nothing but versions and settings.
  const trust = "If mise says the file isn't trusted, don't run `mise trust` yourself: tell the person, because trusting a file lets it run code.";
  const promptNote = pt.plain
    ? `This project pins its language versions in ${name} (mise). Run mise only from the project's top folder, never from a subfolder (a subfolder can hold toolchain files CodeWorks has not checked): \`mise -C ${top} exec -- <command>\` for commands that need the versions, and \`mise -C ${top} install\` when a version is missing. ${trust} The Node and Python on the PATH may be other versions.`
    : `This project has a toolchain file (${name}) that does more than name versions (tasks, environment, hooks or tool options, or lines CodeWorks can't read). Do not run mise in this project, and never \`mise trust\` it: tell the person, who should read the file first, because trusting it lets it run code.`;
  return { promptNote, dirs: [{ path: mise.dataDir, access: 'read' }] };
}
