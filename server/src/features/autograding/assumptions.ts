/**
 * Autograding: every assumption made while the answers to the professor's talk are not in, in ONE place.
 * When an answer arrives, change the value here; nothing else holds a copy. Each is also written as "Assumption: ..." in
 * docs/pending/p4-grading.md and in the Help topic autograding.md.
 */
export const GRADING_ASSUMPTIONS = {
  /** "does the teacher expect a mark from the student's server": no. A score here is a practice score, never a grade. */
  words: 'As run on your server. This is a practice score, not a grade: your teacher re-runs the work to mark it.',
  /** The words in the "as run on" column of the CSV. */
  asRunOn: "student's own server (not a grade)",
  /** Class time and load: the timer is off until a person turns it on for a project. */
  timerDefaultOn: false,
  /** The shortest gap the timer may be given, in minutes (a 4 GB server also runs sessions and a browser). */
  timerMinMinutes: 5,
  timerDefaultMinutes: 15,
  timerMaxMinutes: 24 * 60,
  /** Grades: points only. No letters, no percentages, no late rules, no curve; the teacher decides those. */
  gradeScale: 'points',
  /** Privacy: the name in the score file is whatever the student types (or nothing). No roster, no account. */
  nameIsTyped: true,
  /** Hidden tests need the teacher's side; the student's server never holds a test the student cannot read. */
  hiddenTestsOnStudentServer: false,
  /** The timer and runs pause while the box has less free memory than this (megabytes). */
  minFreeMemoryMb: 400,
  /** A teacher's clean run is not built here. The score file says it is needed for a mark. */
  cleanRunBuilt: false,
} as const;

/** Limits of a grading file, of a run and of what is kept. */
export const GRADING_LIMITS = {
  fileBytes: 64 * 1024,
  tests: 40,
  titleChars: 80,
  commandWords: 24,
  wordChars: 300,
  timeoutSeconds: { min: 1, def: 30, max: 120 },
  /** All the tests of one file together, in seconds (the sum of their time limits). */
  totalSeconds: 20 * 60,
  points: { max: 100, total: 1000 },
  expectChars: 2000,
  regexChars: 200,
  /** Output looked at by a compare test, characters. */
  compareChars: 16 * 1024,
  /** Output kept for one test (the runner caps it; this is what the feedback shows). */
  keptOutput: 64 * 1024,
  detailChars: 1500,
  /** Recent runs kept per project (not a history). */
  keepRuns: 5,
  nameChars: 60,
  /** Paths looked at when the timer decides whether files changed. */
  fingerprintFiles: 500,
  /** The list of covered files and folders in grading.json, and what hashing them may touch. */
  coveredEntries: 50,
  coveredFiles: 500,
  coveredBytes: 5 * 1024 * 1024,
  /** The snapshot a run is made from: files and bytes (more is refused with a reason). */
  snapshotFiles: 3000,
  snapshotBytes: 30 * 1024 * 1024,
  viewBytes: 64 * 1024,
} as const;
