import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import { RECIPES, recipeById } from './recipes.js';
import { buildRecipe, RecipeError } from './build.js';

/**
 * Connector recipes' routes (behind the login, and person-only like the Control page's changes: a Claude session's programs
 * cannot read or use them). The list is the fixed one in recipes.ts. `build` only fills in the form's fields; the add itself
 * goes through the existing /api/control/claude/mcp/preview and /apply, which show the exact command and write nothing until
 * the person presses Apply. No new command is allowed by this feature.
 */
export default async function connectorRecipeRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const person = async (req: FastifyRequest) => {
    const why = await personRefusal(ctx, req);
    if (why) throw Object.assign(new Error(`Only you can use connector recipes, from your own browser: ${why}`), { statusCode: 403 });
  };
  const projects = () => {
    const snap = (ctx.snapshot.projects ?? []) as Array<{ path: string }>;
    return (snap.length ? snap : listProjectDirs(scanRootsOf(ctx.settings.get()))).map((p) => p.path);
  };

  app.get('/api/connector-recipes', async (req) => {
    await person(req);
    return { recipes: RECIPES };
  });

  app.post('/api/connector-recipes/build', async (req) => {
    await person(req);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const r = recipeById(body.id);
    if (!r) throw Object.assign(new Error('No such recipe.'), { statusCode: 404 });
    try { return { form: buildRecipe(r, body, projects()) }; } catch (e) {
      if (e instanceof RecipeError) throw Object.assign(new Error(e.message), { statusCode: e.statusCode });
      throw e;
    }
  });
}
