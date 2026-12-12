import type { NewProjectInput, NewProjectPiece } from '../types.js';
import { CLAUDE_NOTE, presetById, presetText } from './presets.js';

/** The New project dialog's Toolchain row sends `{ preset: 'node' | 'python' | 'node-python' }`; none sends nothing. */
export function newProjectToolchain(input: NewProjectInput): NewProjectPiece | null {
  const v = input.value;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('pick a toolchain from the list');
  const p = presetById((v as { preset?: unknown }).preset);
  if (!p) throw new Error('pick a toolchain from the list');
  return { tree: { 'mise.toml': presetText(p) }, notes: CLAUDE_NOTE };
}
