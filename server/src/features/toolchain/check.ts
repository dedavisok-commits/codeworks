import { readTreeFile } from '../../lib/safeTree.js';
import { projectDataLines } from '../../lib/promptData.js';
import { readProjectToolchain } from './files.js';
import { installDirName, installedVersions, miseStateCached, type MiseState } from './mise.js';
import { isMoving, versionMatches } from './toml.js';

/**
 * Check a project's toolchain file against what this server has. Reads the file as text, asks nothing of mise about it
 * (see mise.ts), and says the differences in plain words: "wants Node 24, mise has installed no Node", "mise itself is not
 * installed", "the file is missing". A green result means the versions are there, not that the project works.
 */

export interface ToolRow {
  name: string;
  /** A name for people: Node, Python, or the tool's own name. */
  label: string;
  wanted: string[];
  installed: string[];
  state: 'ok' | 'missing' | 'unknown';
  /** One plain sentence. */
  plain: string;
}
export interface ToolchainCheck {
  project: string;
  file: { name: string | null; state: 'ok' | 'missing' | 'unreadable' };
  mise: MiseState;
  tools: ToolRow[];
  lockfile: { wanted: boolean; present: boolean };
  /** Lines of the file this reader could not read (never guessed at). */
  unreadable: string[];
  /** The differences, one sentence each; empty when all is as the file says. */
  problems: string[];
  /** Things worth knowing that are not differences (other tools' version files mise reads only when told to). */
  notes: string[];
  ok: boolean;
}

const LABELS: Record<string, string> = { node: 'Node', python: 'Python', ruby: 'Ruby', go: 'Go', java: 'Java', rust: 'Rust', php: 'PHP', deno: 'Deno', bun: 'Bun' };
const labelOf = (n: string) => (Object.hasOwn(LABELS, n) ? LABELS[n] : n); // own keys only ("constructor" is a name)

export async function checkToolchain(project: string, opts: { mise?: () => Promise<MiseState> } = {}): Promise<ToolchainCheck> {
  const problems: string[] = [];
  const pt = readProjectToolchain(project);
  const okFiles = pt.files.filter((f) => f.state === 'ok');
  // The file shown is the one that decides most: the most specific one that was read.
  let file: ToolchainCheck['file'] = okFiles.length ? { name: okFiles[okFiles.length - 1].name, state: 'ok' } : { name: null, state: 'missing' };
  for (const f of pt.files) if (f.state === 'unreadable') { if (!okFiles.length) file = { name: f.name, state: 'unreadable' }; problems.push(`${f.name} can't be read (${f.why}).`); }
  if (!pt.files.length) problems.push('There is no toolchain file (mise.toml) in this project.');
  const read = { tools: pt.tools, lockfile: pt.lockfile, unreadable: pt.unreadable };
  const mise = await (opts.mise ?? miseStateCached)();
  if (mise.state === 'missing') problems.push('mise, the tool that installs the versions, is not installed on this server.');
  else if (mise.state === 'cannot-run') problems.push(`mise is installed (${mise.path}) but can't run here: ${mise.why}.`);
  const have = mise.state === 'ok' ? installedVersions(mise.dataDir) : Object.create(null) as Record<string, string[]>;
  const tools: ToolRow[] = read.tools.map((t) => {
    const dir = installDirName(t.name);
    const installed = Object.hasOwn(have, dir) ? have[dir] : [];
    const label = labelOf(t.name);
    const wantedText = t.versions.join(' or ');
    if (!t.versions.length) return { name: t.name, label, wanted: [], installed, state: 'unknown' as const, plain: `${label} has no version in the file, so mise would use its newest.` };
    if (t.versions.some(isMoving)) return { name: t.name, label, wanted: t.versions, installed, state: 'unknown' as const, plain: `${label} is set to "${wantedText}", a moving name, so CodeWorks can't say whether what is installed is right.` };
    if (mise.state !== 'ok') return { name: t.name, label, wanted: t.versions, installed, state: 'missing' as const, plain: `Wants ${label} ${wantedText}; mise isn't available to install it.` };
    const found = t.versions.some((w) => installed.some((i) => versionMatches(w, i)));
    return found
      ? { name: t.name, label, wanted: t.versions, installed, state: 'ok' as const, plain: `${label} ${wantedText} is installed (${installed.filter((i) => t.versions.some((w) => versionMatches(w, i))).join(', ')}).` }
      : { name: t.name, label, wanted: t.versions, installed, state: 'missing' as const, plain: installed.length ? `Wants ${label} ${wantedText}; mise has installed ${installed.join(', ')} but not that. Run mise install in the project.` : `Wants ${label} ${wantedText}; mise has installed no ${label}. Run mise install in the project.` };
  });
  for (const t of tools) if (t.state === 'missing' && mise.state === 'ok') problems.push(t.plain);
  const lockWanted = read.lockfile === true;
  const lock = readTreeFile(project, 'mise.lock');
  const lockPresent = !!lock && 'text' in lock; // a link, a folder or a file that can't be read as text is not a lock file
  if (lockWanted && !lockPresent) problems.push('The file asks for a lock file (lockfile = true) but there is no mise.lock yet. Run mise install, then commit mise.lock.');
  if (file.state === 'ok' && read.unreadable.length) problems.push(`CodeWorks could not read ${read.unreadable.length === 1 ? 'a line' : 'some lines'} of ${file.name} (${read.unreadable[0]}); mise may.`);
  if (file.state === 'ok' && !tools.length && !read.unreadable.length) problems.push(`${file.name} names no tools.`);
  if (file.state === 'ok' && !pt.plain) problems.push(`The toolchain file does more than name versions (or has lines this reader can't read). Read it before running mise install or mise trust: a trusted file can run code.${pt.why.length ? ` What CodeWorks saw: ${pt.why.slice(0, 3).join('; ')}.` : ''}`);
  const notes = pt.idiomatic.length
    ? [`This project also has ${pt.idiomatic.join(', ')}. mise reads ${pt.idiomatic.length === 1 ? 'such a file' : 'such files'} only when told to (the idiomatic_version_file_enable_tools setting, which a project can't set), and CodeWorks doesn't check ${pt.idiomatic.length === 1 ? 'it' : 'them'}.`]
    : [];
  return { project, file, mise, tools, lockfile: { wanted: lockWanted, present: lockPresent }, unreadable: read.unreadable, problems, notes, ok: problems.length === 0 };
}

/** A request Claude can act on, for the Settings card's "Copy a fix request". */
export function fixPrompt(c: ToolchainCheck): string {
  if (c.ok) return '';
  // The problems carry text from the project's files (tool names, versions, what made a file not plain): quoted, as data.
  return `The toolchain check for this project found differences. ${projectDataLines(c.problems, 400)}\n\nPlease fix what can be fixed in the project (the toolchain file ${c.file.name ?? 'mise.toml'}, mise.lock) and tell me which of these needs me (installing mise itself is done from Client servers or by me).`;
}
