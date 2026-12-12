/**
 * The ready-made toolchain files New project offers. Fixed text, plain tool versions only: no [env], no tasks, no
 * hooks, no templates, nothing mise would have to be told to trust (a mise.toml that does more than name versions is code, and
 * is read like any file from a course repository). `lockfile = true` makes `mise install` write mise.lock, which pins the exact
 * versions a request like "24" resolved to; the file says to commit it after the first install.
 */

export interface Preset { id: PresetId; label: string; tools: Array<[string, string]> }
export const PRESET_IDS = ['node', 'python', 'node-python'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export const PRESETS: readonly Preset[] = [
  { id: 'node', label: 'Node 24', tools: [['node', '24']] },
  { id: 'python', label: 'Python 3.13', tools: [['python', '3.13']] },
  { id: 'node-python', label: 'Node 24 and Python 3.13', tools: [['node', '24'], ['python', '3.13']] },
];

/** The exact text of a preset's mise.toml. */
export function presetText(p: Preset): string {
  return [
    '# The language versions this project uses. mise (https://mise.jdx.dev) reads this file.',
    '# Trusting this file is safe while it holds only [tools] and [settings]: run `mise trust` once, then `mise install`, and commit mise.lock so every server gets the same exact versions.',
    '[tools]',
    ...p.tools.map(([n, v]) => `${n} = "${v}"`),
    '',
    '[settings]',
    'lockfile = true',
    '',
  ].join('\n');
}

export const presetById = (id: unknown): Preset | undefined => PRESETS.find((p) => p.id === id);

/** The line a project's CLAUDE.md gets under Project notes, so Claude knows where the versions are. */
export const CLAUDE_NOTE = "Language versions are in `mise.toml` (versions and a lock setting only, written by CodeWorks). The person runs `mise trust` once, then `mise install`, and commits `mise.lock`. If mise says the file isn't trusted, don't run `mise trust` yourself: tell the person (trusting a file lets it run code; it is safe while it holds only [tools] and [settings]; someone else's file is one to read first).";
