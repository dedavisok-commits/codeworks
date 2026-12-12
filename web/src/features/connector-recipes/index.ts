import type { WebFeature } from '../types';
import RecipePicker from './RecipePicker';

/**
 * Connector recipes: "Start from a recipe" at the top of the Control page's Add connector dialog. The server
 * side and the definition: server/src/features/connector-recipes/. Help: web/src/help/topics/connector-recipes.md.
 */
export const feature: WebFeature = {
  id: 'connector-recipes',
  slots: [{ slot: 'connectors.start', label: 'Start from a recipe', render: RecipePicker }],
};
