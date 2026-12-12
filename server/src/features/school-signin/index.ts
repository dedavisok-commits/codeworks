import { EDU_DEFAULT, type ServerFeature } from '../types.js';

/**
 * School sign-in path (Education): a guide for signing in to Claude with an account a school gives, and
 * an Anthropic Console account as a second choice on Settings › Sign in to Claude. CodeWorks still never holds the login:
 * the person signs in on Anthropic's own page and pastes the code, which goes straight to Claude Code.
 *
 * It has no routes of its own: the core sign-in route (routes/setup.ts) asks mode.ts which sign-in it may start, and that
 * answer depends on this feature being on. What it takes for granted, while the school's and Anthropic's answers are not
 * in, is in assumptions.ts. The door in front of a server is not changed. Help: web/src/help/topics/school-signin.md;
 * the web side: web/src/features/school-signin/.
 */
export const feature: ServerFeature = {
  id: 'school-signin',
  title: 'School sign-in path',
  description: 'Help explains signing in with a Claude account your school gives you, and on an installed CodeWorks the Sign in to Claude card in Settings also offers an Anthropic Console account.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 113,
  stores: [],
};
