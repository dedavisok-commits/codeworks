import { EDU_DEFAULT, type ServerFeature } from '../types.js';

/**
 * Projector layout (Education). A Present button in the top bar turns the worksheet into something safe to
 * put on a classroom projector: one session's Conversation, Changes and Preview, a slim bar with that session's own name,
 * an Exit button and one small pause mark, and nothing else of CodeWorks' own chrome. It is all in the browser (the layout,
 * the flag, the allow-list), so this side is the definition only: no routes, no service, no tables. The web side is
 * web/src/features/projector/. Help: web/src/help/topics/projector.md.
 */
export const feature: ServerFeature = {
  id: 'projector',
  title: 'Projector layout',
  description: 'A Present button that shows one session in a layout safe for a classroom projector: no usage numbers, account name, other sessions or clipboard history, and a small pause mark.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 104,
};
