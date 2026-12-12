/** The toolchain file on the web side: the ready-made choices (the server holds their text) and the check's shape. */

export const PRESET_CHOICES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'node', label: 'Node 24' },
  { id: 'python', label: 'Python 3.13' },
  { id: 'node-python', label: 'Node 24 and Python 3.13' },
];

export interface ToolRow { name: string; label: string; wanted: string[]; installed: string[]; state: 'ok' | 'missing' | 'unknown'; plain: string }
export type MiseView = { state: 'missing'; why: string } | { state: 'cannot-run'; path: string; why: string } | { state: 'ok'; path: string; version: string; dataDir: string };
export interface ToolchainCheck {
  project: string;
  file: { name: string | null; state: 'ok' | 'missing' | 'unreadable' };
  mise: MiseView;
  tools: ToolRow[];
  lockfile: { wanted: boolean; present: boolean };
  unreadable: string[];
  problems: string[];
  /** Worth knowing, not a difference (another tool's version file mise reads only when told to). Missing from an older server. */
  notes?: string[];
  ok: boolean;
  fix: string;
}

/** The value the Toolchain row sends (POST /api/projects/new body.parts.toolchain). */
export interface ToolchainPick { preset: string }

export const summaryLine = (c: ToolchainCheck): string =>
  c.ok ? `All as ${c.file.name ?? 'the file'} says${c.mise.state === 'ok' ? ` (mise ${c.mise.version})` : ''}. A green check means the versions are there, not that the project works.`
    : `${c.problems.length} difference${c.problems.length === 1 ? '' : 's'} found.`;
