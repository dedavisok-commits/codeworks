import type { ServerFeature } from '../types.js';

/**
 * Triage Run. One key, or one button in the top bar, walks through everything waiting on the person, the longest
 * wait first, and each stop is one card with its real answer buttons. Permission cards look different from question cards
 * and their buttons wait a few seconds, so nobody approves in a rush. It is all in the browser, built from the lists Home
 * already shows and answered through the same routes the Needs you card uses, so this side is the definition only: no
 * routes, no service, no tables. The web side is web/src/features/triage-run/.
 */
export const feature: ServerFeature = {
  id: 'triage-run',
  title: 'Triage Run',
  description: 'One key walks through everything waiting on you, longest wait first, and you answer each in place.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 29,
};
