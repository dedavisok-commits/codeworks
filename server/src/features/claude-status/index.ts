import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Is it me or the service? (called "Is it me or Anthropic?" until 2026-12-12.) When a turn ends in an API error, or a session sits on an "API error, retrying" line,
 * CodeWorks reads Anthropic's public status page (one plain request, only after such a failure, kept for a minute) and adds
 * one plain line: whether Anthropic reports a problem with Claude Code or the Claude API right now, with the incident's own
 * title and when it began; or, for an account matter (usage limit, billing, sign-in), that it is about the account and not
 * an outage, without asking the page at all. Folder: status.ts (the failure kinds and the page's shape), service.ts
 * (the cached read and which failures count), routes.ts. The web side draws the line (web/src/features/claude-status/).
 */
export const feature: ServerFeature = {
  id: 'claude-status',
  title: 'Is it me or the service?',
  description: "When a turn fails with an API error, reads Anthropic's public status page and says whether Anthropic reports a problem.",
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 39,
  // Nothing to set; the settings only exist so that Settings › Features can show the card that says what the switch sends.
  settings: { defaults: {}, parse: () => ({}) },
  routes,
};
