import type { WebFeature } from '../types';
import { RecipeRow } from './RecipeRow';
import { SaveRecipeButton } from './SaveRecipe';

/** Project recipes. Its title, group and switch come from the server definition (server/src/features/recipes). */
export const feature: WebFeature = {
  id: 'recipes',
  slots: [
    { slot: 'newProject.row', label: 'Start from a recipe', order: 10, render: RecipeRow },
    { slot: 'home.projectRow', label: 'Save as recipe', render: ({ project }) => <SaveRecipeButton project={project} /> },
  ],
};
