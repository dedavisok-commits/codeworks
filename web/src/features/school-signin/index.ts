import type { WebFeature } from '../types';

/**
 * School sign-in path: no slots of its own. Its one part, the account-kind choice (AccountKind.tsx), is
 * drawn by Settings › Sign in to Claude (web/src/panels/Settings/ClaudeSignIn.tsx) while the feature is on. The server
 * side and the definition: server/src/features/school-signin/. Help: web/src/help/topics/school-signin.md.
 */
export const feature: WebFeature = { id: 'school-signin' };
