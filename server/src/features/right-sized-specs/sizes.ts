/**
 * Right-sized specs: the three depths of an interview. The parts of the interview note that depend on depth
 * are this table, keyed by size; services/interview.ts `interviewNote(specRel, size)` picks the rows. Standard is the
 * interview CodeWorks has always had, word for word. Pure data and small functions: nothing runs when this loads.
 */

export const SPEC_SIZES = ['quick', 'standard', 'full'] as const;
export type SpecSize = (typeof SPEC_SIZES)[number];
export const DEFAULT_SIZE: SpecSize = 'standard';

export const isSpecSize = (v: unknown): v is SpecSize => (SPEC_SIZES as readonly unknown[]).includes(v);

/** A size from what a request sent: nothing (or null) is standard; anything else that is not a size is an Error. */
export function parseSize(v: unknown): SpecSize {
  if (v === undefined || v === null || v === '') return DEFAULT_SIZE;
  if (isSpecSize(v)) return v;
  throw new Error('size must be quick, standard or full');
}

/** What the interview note says at the four places where depth matters (lines of the note, in order). */
export interface SizeRows {
  /** The topics to cover and how many questions to ask. */
  topics: string[];
  /** The step checklist Claude keeps (the progress meter reads it). */
  progress: string;
  /** What the spec file holds, after its title, status line and one-paragraph summary. */
  sections: string[];
}

export const SIZE_ROWS: Readonly<Record<SpecSize, SizeRows>> = {
  quick: {
    topics: [
      '- This is a QUICK interview, for a small job (a button, a small fix, one change). Cover only these two topics, in this order,',
      '  skipping what is already clear: what changes and where it shows up; how we\'ll know it\'s done. Ask two to four questions',
      '  in all, never more than four, and keep each one short.',
    ],
    progress: 'Progress: write those two topics as your step checklist, plus a last step "Write the finished spec", and tick each as it is covered.',
    sections: [
      'sections Done when (what "done" means, plainly) and Checklist (the steps to do, as "- [ ]" lines). Add Decided by Claude only if they',
      'answered "Not sure, you decide". This is a short spec for a small job: add no other sections. Write what was decided,',
      'plainly, with no filler.',
    ],
  },
  standard: {
    topics: [
      '- Cover these topics, in this order, skipping what is already clear: who uses it; which screens it needs; what data it keeps;',
      '  rules and edge cases; how it should look; how we\'ll know it\'s done. Ask only what matters, usually 8 to 15 questions in all.',
    ],
    progress: 'Progress: write those six topics as your step checklist, plus a last step "Write the finished spec", and tick each as it is covered.',
    sections: [
      'sections Users, Screens, Data, Rules and edge cases, Look, Done when, Decided by Claude, Open questions. Write what was decided,',
      'plainly, with no filler. Sections not covered yet say "Not asked yet."',
    ],
  },
  full: {
    topics: [
      '- This is a FULL interview, for a larger piece of work. Cover these topics, in this order, skipping only what is already clear:',
      '  who uses it; which screens it needs; what data it keeps; rules and edge cases; how it should look; the project principles',
      '  (the few rules this work must follow: stack, style, what to avoid); the requirements (each one a sentence that a test or a look',
      '  at the screen can prove); how we\'ll know it\'s done. Go deeper than usual: ask about the edge cases of each topic, and ask',
      '  what would make a requirement fail. Usually 15 to 25 questions in all.',
    ],
    progress: 'Progress: write those eight topics as your step checklist, plus a last step "Write the finished spec", and tick each as it is covered.',
    sections: [
      'sections Principles, Users, Screens, Data, Rules and edge cases, Look, Requirements (checkable lines, "- [ ] R1: ...", one per requirement),',
      'Done when, Decided by Claude, Open questions. Write what was decided, plainly, with no filler. Sections not covered yet say "Not asked yet."',
    ],
  },
};

/** Each size's section headings in the spec file, in order (the exporter looks for these; a heading it cannot find is named). */
export const SIZE_SECTIONS: Readonly<Record<SpecSize, readonly string[]>> = {
  quick: ['Done when', 'Checklist'],
  standard: ['Users', 'Screens', 'Data', 'Rules and edge cases', 'Look', 'Done when', 'Decided by Claude', 'Open questions'],
  full: ['Principles', 'Users', 'Screens', 'Data', 'Rules and edge cases', 'Look', 'Requirements', 'Done when', 'Decided by Claude', 'Open questions'],
};

/** The words the dialog shows for each size: a name, and one line saying what it asks and writes. */
export const SIZE_INFO: Readonly<Record<SpecSize, { label: string; line: string }>> = {
  quick: { label: 'Quick', line: 'A short spec for a small job: two to four questions, then a summary, what "done" means and a checklist.' },
  standard: { label: 'Standard', line: 'The usual interview: about 8 to 15 questions, then the full spec (users, screens, data, rules, look, done when).' },
  full: { label: 'Full', line: 'For bigger work: about 15 to 25 deeper questions, then the full spec plus project principles and checkable requirements.' },
};
