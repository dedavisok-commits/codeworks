import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { codeworksVersion } from './version.js';
import { FolderProbe, lockedSentence } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { collect, gather, itemText } from './collect.js';
import { recipeState, runChecks } from './check.js';
import { checkSandbox, runInSandbox, type SandboxStatus } from './commandRunner.js';
import { dropTrust, mismatchReason, readTrust, runProblem, runProblemCached, saveTrust } from './trust.js';
import {
  COMMAND_MAX, DESCRIPTION_MAX, NAME_MAX, RECIPE_ID, createRecipe, listMetas, newRecipeId, readMeta, readSavedTree, removeRecipe, sha256, writeMeta,
  type RecipeMeta,
} from './store.js';

const run = promisify(execFile);
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

let claudeVersion: Promise<string | null> | null = null;
/** `claude --version` once (3 s at most), or null when Claude Code isn't on the path. Shown on a recipe as what it was made with. */
export function claudeCodeVersion(): Promise<string | null> {
  claudeVersion ??= run('claude', ['--version'], { timeout: 3000 }).then((r) => r.stdout.trim().slice(0, 60) || null, () => null);
  return claudeVersion;
}

/** What the picker and the list show of one recipe. */
export function brief(ctx: Ctx, m: RecipeMeta, now: number, withOutput: boolean, sb: SandboxStatus) {
  const trust = readTrust(ctx, m.id);
  const st = recipeState(m, now, codeworksVersion(), !!trust, mismatchReason(ctx, m));
  // For showing only (cached on the files' identity and change times); Run checks afresh.
  const runWhy = m.testCommand ? (!sb.ok ? sb.why : runProblemCached(ctx, m)) : null;
  const count = (re: RegExp) => m.files.filter((f) => re.test(f.path)).length;
  return {
    id: m.id, name: m.name, description: m.description, createdAt: m.createdAt, madeWith: m.madeWith, from: m.from,
    state: st.state, reasons: st.reasons,
    tested: m.test ? { at: m.test.at, ok: m.test.ok, checks: m.test.checks } : null,
    command: m.testCommand,
    // Who wrote the command, from CodeWorks' own record (not recipe.json): 'owner' when this server's record holds this exact command.
    commandBy: m.testCommand && trust?.command === m.testCommand ? 'owner' as const : null,
    // Whether Run would work, and if not why (no sandbox, a changed recipe, not saved here). The command only ever runs sandboxed.
    sandboxed: sb.ok, canRun: !!m.testCommand && !runWhy, runWhy,
    // What a test command printed goes to the signed-in person only, never to a Claude session's call.
    // outputWithheld: the call wasn't the owner's own (fromPerson), so the window can say the output is hidden, not empty.
    commandResult: m.test?.command ? (withOutput ? m.test.command : { ...m.test.command, output: '', outputWithheld: true }) : null,
    adds: {
      files: m.files.length, claudeMd: m.files.some((f) => f.path === 'CLAUDE.md'),
      plan: count(/^\.codeworks\/plan\//), skills: count(/^\.claude\//), layout: m.layout !== null, memories: m.memories.length,
    },
    paths: m.files.map((f) => f.path),
  };
}

export async function recipeRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (p: unknown) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
    // The same folders a session may not start in (.git, login and key folders) are not a place to save a recipe from either.
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) throw bad(400, lockedSentence(locked));
    return real;
  };
  const recipe = (id: unknown) => {
    const m = typeof id === 'string' ? readMeta(id) : null;
    if (!m) throw bad(404, 'No such recipe');
    return m;
  };

  /**
   * Is this call the owner's own, from their browser (lib/personCheck.ts personRefusal: the login and its CSRF token, Apache's
   * device stamp on a connection Apache owns, or the Access pass on a clean server, and not a Claude session's programs)? The
   * login and the token are readable by a session's programs, so "signed in" is not enough for writing a test command,
   * running one, deleting a recipe or seeing what a command printed. Honest limit (as for the Done gate): a session that can
   * use sudo, or run code as www-data, can get past it.
   */
  const fromPerson = async (req: FastifyRequest) => !(await personRefusal(ctx, req));

  app.get('/api/recipes', async (req) => { const p = await fromPerson(req); const sb = await checkSandbox(); return { recipes: listMetas().map((m) => brief(ctx, m, Date.now(), p, sb)) }; });

  /** The checklist for a project: what a recipe could carry, nothing copied. */
  app.get('/api/recipes/collect', async (req) => await collect(ctx, projectDir((req.query as { project?: unknown }).project)));

  /** The text of one checklist item, for reading before saving (withheld when it looks like a key). */
  app.get('/api/recipes/collect/file', async (req) => {
    const q = req.query as { project?: unknown; id?: unknown };
    const dir = projectDir(q.project);
    if (typeof q.id !== 'string' || !q.id || q.id.length > 300) throw bad(400, 'id is required');
    const item = (await collect(ctx, dir)).items.find((i) => i.id === q.id); // only what the checklist lists
    if (!item) throw bad(404, 'No such item');
    if (item.locked) return { withheld: `It is left out: ${item.why ?? 'it can\'t be part of a recipe'}.` }; // a locked item's text is never shown
    return itemText(ctx, dir, q.id) ?? (() => { throw bad(404, 'No such item'); })();
  });

  /** Save the ticked items as a recipe, then run its checks. */
  app.post('/api/recipes', async (req) => {
    const b = (req.body ?? {}) as { project?: unknown; name?: unknown; description?: unknown; include?: unknown; testCommand?: unknown };
    const dir = projectDir(b.project);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > NAME_MAX) throw bad(400, `Give the recipe a name (up to ${NAME_MAX} characters)`);
    const description = typeof b.description === 'string' ? b.description.trim() : '';
    if (description.length > DESCRIPTION_MAX) throw bad(400, `The description is up to ${DESCRIPTION_MAX} characters`);
    if (!Array.isArray(b.include) || b.include.some((x) => typeof x !== 'string') || b.include.length > 600) throw bad(400, 'include must be a list of checklist ids');
    const command = typeof b.testCommand === 'string' ? b.testCommand.trim() : '';
    // A test command is code CodeWorks runs later. Only the signed-in person, in the app, writes one: a call from a Claude session
    // can save a recipe but never a command (and the command is recorded as the owner's, which is all that is ever run).
    if (command && !(await fromPerson(req))) throw bad(403, 'Only you can set a recipe\'s test command, from your browser (Save as recipe); a Claude session can\'t');
    const sb = command ? await checkSandbox() : null;
    if (sb && !sb.ok) throw bad(409, `${sb.why}. Save the recipe without a test command, or install the sandbox.`);
    if (command.length > COMMAND_MAX || /[\u0000-\u0008\u000b-\u001f]/.test(command)) throw bad(400, `The test command is one line of up to ${COMMAND_MAX} characters`);
    if (!b.include.length) throw bad(400, 'Tick at least one item');
    const chosen = await gather(ctx, dir, b.include as string[]);
    if (!Object.keys(chosen.files).length && !chosen.memories.length && chosen.layout === null) throw bad(400, 'Tick at least one item');
    const meta: RecipeMeta = {
      schema: 1, id: newRecipeId(name), name, description, createdAt: Date.now(),
      madeWith: { codeworks: codeworksVersion(), claudeCode: await claudeCodeVersion() },
      from: path.basename(dir),
      files: Object.entries(chosen.files).sort(([a], [c]) => (a < c ? -1 : a > c ? 1 : 0)).map(([p, t]) => ({ path: p, bytes: Buffer.byteLength(t, 'utf8'), sha256: sha256(t) })),
      memories: chosen.memories, layout: chosen.layout, testCommand: command || null, test: null,
    };
    createRecipe(meta, chosen.files);
    saveTrust(ctx, meta); // CodeWorks' own record: the command and every file's hash, as the person saved them
    meta.test = runChecks(meta, Date.now(), readTrust(ctx, meta.id)?.files);
    writeMeta(meta);
    return brief(ctx, meta, Date.now(), await fromPerson(req), await checkSandbox());
  });

  app.get('/api/recipes/:id', async (req) => brief(ctx, recipe((req.params as { id: string }).id), Date.now(), await fromPerson(req), await checkSandbox()));

  /** Deleting a recipe is the owner's only. */
  app.delete('/api/recipes/:id', async (req) => {
    if (!(await fromPerson(req))) throw bad(403, 'Only you can delete a recipe, from your browser');
    const id = (req.params as { id: string }).id;
    if (!RECIPE_ID.test(id) || !removeRecipe(id)) throw bad(404, 'No such recipe');
    dropTrust(ctx, id);
    return { ok: true };
  });

  /** Run the built-in checks again (the state may change: a skill moved, a plan format changed). */
  app.post('/api/recipes/:id/test', async (req) => {
    const id = recipe((req.params as { id: string }).id).id;
    const result = runChecks(recipe(id), Date.now(), readTrust(ctx, id)?.files);
    const m = recipe(id); // read again just before writing, so a Run that finished meanwhile isn't lost
    m.test = { ...result, ...(m.test?.command ? { command: m.test.command } : {}) };
    writeMeta(m);
    return brief(ctx, m, Date.now(), await fromPerson(req), await checkSandbox());
  });

  /**
   * Run the recipe's own test command, sandboxed. The owner's press only (fromPerson; a Claude session is refused, though that
   * check is not the only safeguard: CodeWorks' own record is). It needs that record: the recipe saved here by the
   * signed-in person with this exact command and these exact files, and the body must carry the command as stored, which the
   * dialog showed in full. With no working sandbox it is refused; nothing runs unsandboxed.
   */
  app.post('/api/recipes/:id/test-command', async (req) => {
    if (!(await fromPerson(req))) throw bad(403, 'A recipe\'s test command runs only when you press Run, in your browser');
    const m = recipe((req.params as { id: string }).id);
    const sent = (req.body as { command?: unknown } | null)?.command;
    if (!m.testCommand) throw bad(400, 'This recipe has no test command');
    if (sent !== m.testCommand) throw bad(409, 'The command shown is not the one the recipe holds. Open the recipe again.');
    const sb = await checkSandbox();
    if (!sb.ok) throw bad(503, sb.why);
    const why = runProblem(ctx, m); // afresh: every file read and hashed again
    if (why) throw bad(403, why);
    const trust = readTrust(ctx, m.id)!;
    const result = await runInSandbox(readSavedTree(m, trust.files).files, m.testCommand);
    const fresh = recipe(m.id);
    fresh.test = { ...(fresh.test ?? runChecks(fresh, Date.now(), trust.files)), command: result };
    writeMeta(fresh);
    return brief(ctx, fresh, Date.now(), true, await checkSandbox());
  });
}
