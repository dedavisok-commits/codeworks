/**
 * The four starter roles, shipped as data. They show as read-only in the New session dialog's Role box; "Copy to my
 * roles" writes one as a plain file the person can then edit. The wording is a first version: it has not been tuned with real
 * runs (the pending note says so). None of them uses Bypass, and none names a skill.
 */
export interface StarterRole { name: string; description: string; model: string; mode: string; effort: string; message: string }

export const STARTERS: readonly StarterRole[] = [
  {
    name: 'explainer', description: 'Explain this folder to a beginner; changes nothing.', model: 'sonnet', mode: 'plan', effort: 'medium',
    message: 'Explain what is in this folder to someone who is new to it. Say what the project does, how the folders are laid out, and where to start reading. Use plain words, define any term a beginner would not know, and do not change any file.',
  },
  {
    name: 'reviewer', description: 'Read the current changes and report; does not edit.', model: 'opus', mode: 'plan', effort: 'high',
    message: 'Read the changes made in this project that are not committed yet (git status and git diff). Report what could be wrong: mistakes, missing tests, anything unclear. Say what you did not check. Do not edit any file.',
  },
  {
    name: 'security', description: 'Look for the usual web mistakes; asks before anything.', model: 'opus', mode: 'manual', effort: 'high',
    message: 'Check this project for the usual web mistakes: user input put into pages or queries without care, secrets in files, missing sign-in checks on routes, and unsafe file paths. List each finding with the file and line, why it matters, and a fix. Ask before changing anything.',
  },
  {
    name: 'tester', description: 'Run the tests and write the ones that are missing.', model: 'sonnet', mode: 'acceptEdits', effort: 'high',
    message: 'Find how this project runs its tests and run them. Report what fails. Then look for code that has no test and write tests for the most important parts. Run them again and say what passed and what did not.',
  },
];
