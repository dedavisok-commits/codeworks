/** The three sizes as the dialog shows them (the server's table of the same sizes is server/src/features/right-sized-specs/sizes.ts). */
export type SpecSize = 'quick' | 'standard' | 'full';
export const SIZES: ReadonlyArray<{ id: SpecSize; label: string; line: string }> = [
  { id: 'quick', label: 'Quick', line: 'A short spec for a small job: two to four questions, then a summary, what "done" means and a checklist.' },
  { id: 'standard', label: 'Standard', line: 'The usual interview: about 8 to 15 questions, then the full spec (users, screens, data, rules, look, done when).' },
  { id: 'full', label: 'Full', line: 'For bigger work: about 15 to 25 deeper questions, then the full spec plus project principles and checkable requirements.' },
];
export const isSize = (v: unknown): v is SpecSize => SIZES.some((s) => s.id === v);
/** The size a row's value holds; standard until one is picked. */
export const sizeOf = (value: unknown): SpecSize => (value && typeof value === 'object' && isSize((value as { size?: unknown }).size) ? (value as { size: SpecSize }).size : 'standard');
