/**
 * Course kit: every assumption made while the answers to the professor's talk and 109 (naming and
 * modifying rules) are not in, in ONE place. When an answer arrives, change the value here; nothing else holds a copy.
 * Each is also written as "Assumption: ..." in docs/pending/p4-course.md and in the Help topic course-kit.md.
 */
export const ASSUMPTIONS = {
  /**
   * "private course repositories need a credential": the most conservative reading is no credential at all, so a
   * course is a PUBLIC git repository (an https address) or a folder on this same server. CodeWorks never stores or sends a
   * login for a course. If the professor wants private repositories, this is where a credential rule would be added.
   */
  sources: ['https address of a public repository', 'a git folder on this server'] as readonly string[],
  /** "who pays for Claude" and class time: an assignment never starts the two-session coordinator by default. */
  coordinatorByDefault: false,
  /** "does the teacher expect to see student work": no. Hand in is a file the student gives to the teacher; nothing is sent. */
  teacherSeesStudentServers: false,
  /** The journal is optional in a hand-in; default off, because a journal holds the student's own thoughts. */
  journalInHandIn: false,
  /** "does the server modify Claude Code": a course adds files to a project, never settings, hooks or managed settings. */
  courseWritesSettings: false,
  /** Grades: a mark needs a re-run on the teacher's side. The words Hand in puts beside every result. */
  resultWords: 'Result as run on your server. Your teacher re-runs the work to mark it.',
  /** A new version of an assignment is shown side by side and never applied for the student. */
  updatesApplyAutomatically: false,
  /** The permission defaults an assignment may name. Bypass is never one of them. */
  permissionModes: ['default', 'acceptEdits', 'plan'] as readonly string[],
} as const;

/**
 * Course skills with evals. Scores come from `claude plugin eval` on the AUTHOR's own login; CodeWorks makes no model call.
 * One place for each number, so the professor's answers (class-time limits) can change them in one edit.
 */
export const SCORE = {
  /** A score that is lower than the last frozen one by more than this needs the author's explicit say-so to freeze (a small drop is noise: runs are not repeatable). */
  dropTolerance: 0.05,
  /** `--max-cost-usd` for one Score: list-price cost, not plan usage, and runs already started can pass it. */
  maxCostUsd: 5,
  /** Runs of each case with and without the skills (the runner's most is 3). */
  runs: 3,
  /** A skills folder adding this many tokens to every turn gets a warning (Claude Code's docs highlight 2,000). */
  fatTokens: 2000,
  /** Scores kept per course and assignment, newest first. */
  keep: 10,
} as const;

/** Skill lab. One place for the marking numbers; the professor's answers (how are marks decided) can change them. */
export const MARK = {
  /** A skill is in the pass band when it beat the no-skill run on at least this share of the teacher's cases (three of four). Marks move between runs: this is a band, never a mark. */
  passBand: 0.75,
  /** Packets kept in the teacher's inbox. */
  inbox: 100,
  /** The most a packet may be, bytes (the bundle plus the small files). */
  packetBytes: 55 * 1024 * 1024,
} as const;

/** Limits of what is read from a course repository and of what Hand in packs. */
export const COURSE_LIMITS = {
  /** Entries in the repository's tree that are looked at. */
  treeEntries: 5000,
  /** One file's text, bytes (the same as a recipe's file). */
  fileBytes: 256 * 1024,
  /** All the text read from one assignment, bytes. */
  totalBytes: 4 * 1024 * 1024,
  /** The most a course fetch may write to its scratch folder, bytes (prlimit --fsize). */
  fetchBytes: 64 * 1024 * 1024,
  /** Seconds one git fetch may take. */
  fetchSeconds: 90,
  /** Fetches running at once. */
  fetchesAtOnce: 2,
  /** The git bundle in a hand-in, bytes. */
  bundleBytes: 50 * 1024 * 1024,
  /** Hand-in files kept per project. */
  keepHandIns: 3,
  /** Files in a hand-in preview list. */
  listFiles: 2000,
} as const;
