import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { isAllowedRoot } from './projects.js';
import { isAccountId } from '../services/accounts.js';
import { androidRootStatus, projectNamed, scanProjects, scanRootsOf } from '../services/projects.js';
import { callingPaneOf } from '../services/callerProcess.js';
import { buildNewProject, newProjectPartsOf } from '../features/newProject.js';
import { featureOn } from '../features/loader.js';
import {
  androidBlock, appNameProblem, buildAppClaudeMd, APP_GITIGNORE, interviewIdea, packageInUse, packageProblem, readAndroidTemplate, rootClaudeMdState,
  setupPrompt, updateAndroidRoot, type AndroidApp,
} from '../services/androidProject.js';
import {
  addMemories, createProject, MAIN_CLAUDE_MD, memoryDirFor, parseSections, projectNameProblem, readClaudeMd, readMemories, saveClaudeMd, validateEntry,
  type MemoryEntry,
} from '../services/newProject.js';
import { pointerOf, rulesIndex } from '../services/rulesIndex.js';
import { isTestRun } from '../lib/testRuns.js';

/** New project and the Rules & memory window (services/newProject.ts). */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function newProjectRoutes(app: FastifyInstance, ctx: Ctx) {
  const roots = () => ctx.settings.get().projectRoots.filter((r) => isAllowedRoot(r) && fs.existsSync(r)).map((r) => fs.realpathSync(r));
  const sections = () => { try { return parseSections(fs.readFileSync(MAIN_CLAUDE_MD(), 'utf8')); } catch { return []; } };
  const projectDir = (p: unknown) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
  };
  const entriesOf = (x: unknown): MemoryEntry[] => {
    if (x === undefined) return [];
    if (!Array.isArray(x) || x.length > 50) throw bad(400, 'memories must be a list (at most 50)');
    return x.map((e) => { const v = validateEntry(e); if (typeof v === 'string') throw bad(400, v); return v; });
  };

  /**
   * Android apps (services/androidProject.ts): the usable Android apps folder (or why not), the instructions block its
   * CLAUDE.md gets, and the state of that CLAUDE.md now.
   */
  const android = () => {
    const st = androidRootStatus(ctx.settings.get());
    const t = readAndroidTemplate();
    const template = 'text' in t ? androidBlock(t.text) : '';
    const why = st.why ?? ('why' in t ? t.why : undefined);
    const root = why ? null : st.root;
    return { root, ...(why ? { why } : {}), template, rootClaudeMd: root ? rootClaudeMdState(root, template) : 'unusable' as const };
  };

  /** What a new project's CLAUDE.md can get: the sections of the main CLAUDE.md, where projects can go, and Android apps. */
  // pointer: the rules index's block a new CLAUDE.md gets near its top now (the dialog's preview shows it), or null.
  // indexRefresh: whether a project this caller makes now starts the index's refresh. Never for the e2e run
  // (lib/testRuns.ts isTestRun), which checks it is false before it makes anything; never without an index.
  const pointerNow = () => { const p = pointerOf(); return p && 'block' in p ? p.block : null; };
  const indexRefreshFor = (req: FastifyRequest) => !isTestRun(req) && !!rulesIndex()?.refresh.length;
  app.get('/api/projects/template', async (req) => ({
    main: MAIN_CLAUDE_MD(), sections: sections(), roots: roots(), android: android(), pointer: pointerNow(), indexRefresh: indexRefreshFor(req),
  }));

  /**
   * Make the project (folder, CLAUDE.md, memory, git), then start a session in it. The answer has commit (null when git
   * failed, with the reason in gitError) and, when the session didn't start, sessionError: the project is made, and a
   * session is started in it with POST /api/sessions { project: dir }, never by making it again.
   */
  app.post('/api/projects/new', async (req) => {
    const b = (req.body ?? {}) as {
      kind?: unknown; root?: unknown; name?: unknown; optional?: unknown; notes?: unknown; memories?: unknown; session?: Record<string, unknown>;
      appName?: unknown; package?: unknown; interview?: unknown; parts?: unknown;
    };
    if (b.kind !== undefined && b.kind !== 'plain' && b.kind !== 'android') throw bad(400, 'kind must be plain or android');
    const kind = b.kind === 'android' ? 'android' : 'plain';
    if (kind === 'android' && !featureOn('android-tools')) throw bad(404, 'Android apps need Android tools, which is turned off (Settings › Features).');
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const nameProblem = projectNameProblem(name);
    if (nameProblem) throw bad(400, nameProblem);
    const optional = Array.isArray(b.optional) ? b.optional.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
    const notes = typeof b.notes === 'string' ? b.notes.slice(0, 64 * 1024) : '';
    const memories = entriesOf(b.memories);
    const s = b.session ?? {};
    const prompt = typeof s.prompt === 'string' && s.prompt.trim() ? s.prompt : undefined;
    // The Claude account the first session runs on ('1' Main, '2' claude2); a new project never starts on a box.
    if (s.account !== undefined && s.account !== null && !isAccountId(s.account)) throw bad(400, 'account must be 1 or 2');
    const account = isAccountId(s.account) ? s.account : undefined;
    // CodeWorks tells projects apart by folder name (sessions, events, Home): a new project or app never shares one.
    const refuseTwin = (dir: string) => {
      const twin = projectNamed(ctx.settings.get(), name, dir);
      if (twin) throw bad(409, `There is already a project named ${name} (${twin.path}); CodeWorks tells projects apart by folder name, so pick another name.`);
    };
    const startIn = async (dir: string, how: { prompt?: string; interview?: { idea: string } }) => {
      try {
        const starter = await callingPaneOf(ctx.sessions, req); // a Claude session opening it makes it a helper (services/helperEnd.ts)
        return await ctx.sessions.start({
          ...(starter ? { starter } : {}), project: dir, model: typeof s.model === 'string' ? s.model : undefined, permissionMode: typeof s.permissionMode === 'string' ? s.permissionMode : undefined,
          effort: typeof s.effort === 'string' ? s.effort : undefined, ...how, ...(account ? { account } : {}),
          snapshot: s.snapshot !== false, remoteControl: s.remoteControl === true, allowBypass: s.allowBypass === true,
          ...(s.coordinator === true ? { coordinator: true } : {}), // a coordinator session (services/coordinator.ts)
        });
      } catch (e) {
        return { sessionError: `The project was made, but the session didn't start: ${(e as Error).message}` };
      }
    };

    if (kind === 'plain') {
      const root = roots().find((r) => r === b.root);
      if (!root) throw bad(400, 'Pick one of the project folders from Settings');
      refuseTwin(path.join(root, name));
      // What features add (the dialog's feature rows): asked before anything is made, so a refusal leaves nothing behind.
      const extra = await buildNewProject(ctx, { root, name, parts: newProjectPartsOf(b.parts) });
      const made = await createProject({
        root, name, optional, memories: [...memories, ...extra.memories],
        notes: [notes.trim(), extra.notes].filter(Boolean).join('\n\n'),
        ...(extra.claudeMd ? { claudeMd: extra.claudeMd } : {}), ...(Object.keys(extra.tree).length ? { tree: extra.tree } : {}),
        ...(extra.commitMessage ? { commitMessage: extra.commitMessage } : {}), testRun: isTestRun(req),
      }, sections());
      const warnings: string[] = extra.conflicts.map((c) => `Two options both added ${c}; the first was kept.`);
      for (const after of extra.after) { try { await after(made.dir); } catch (e) { warnings.push(`A part of the new project didn't finish: ${(e as Error).message}`); } }
      ctx.snapshot.projects = await scanProjects(scanRootsOf(ctx.settings.get()));
      return { ...made, ...(extra.used.length ? { fromParts: extra.used } : {}), ...(warnings.length ? { warnings } : {}), ...(await startIn(made.dir, { prompt: prompt ?? extra.prompt })) };
    }

    // Android app: in the Android apps folder (b.root is ignored), with its own facts and the shared instructions.
    if (Object.keys(newProjectPartsOf(b.parts)).length) throw bad(400, 'Options from features apply to plain projects, not Android apps; nothing was made');
    const appNameBad = appNameProblem(b.appName);
    if (appNameBad) throw bad(400, appNameBad);
    const pkgBad = packageProblem(b.package);
    if (pkgBad) throw bad(400, pkgBad);
    if (b.interview !== undefined && typeof b.interview !== 'boolean') throw bad(400, 'interview must be true or false');
    const appName = (b.appName as string).trim();
    const pkg = (b.package as string).trim();
    const a = android();
    if (!a.root) throw bad(400, `Android apps can't be made right now: ${a.why}`);
    const root = a.root;
    const dir = path.join(root, name);
    refuseTwin(dir);
    const taken = packageInUse(pkg, root);
    if (taken) throw bad(409, taken);
    const app: AndroidApp = { appName, package: pkg, dir, androidRoot: root };
    const made = await createProject({
      root, name, optional, notes, memories,
      claudeMd: (n, chosen, nt) => buildAppClaudeMd(n, chosen, nt, app),
      files: { '.gitignore': APP_GITIGNORE },
      commitMessage: `New Android app ${appName}: CLAUDE.md and .gitignore`, testRun: isTestRun(req),
    }, sections());
    let parent: { commit: string | null; warning?: string };
    try { parent = await updateAndroidRoot(root, name, a.template, sections().filter((x) => x.required)); }
    catch (e) { parent = { commit: null, warning: `The app was made, but ${root} wasn't updated: ${(e as Error).message}` }; }
    ctx.snapshot.projects = await scanProjects(scanRootsOf(ctx.settings.get()));
    const how = b.interview === false ? { prompt: prompt ?? setupPrompt(root) } : { interview: { idea: interviewIdea(app) } };
    return {
      ...made, kind, package: pkg, parentCommit: parent.commit, ...(parent.warning ? { parentWarning: parent.warning } : {}),
      ...(await startIn(made.dir, how)),
    };
  });

  /** Rules & memory: a project's CLAUDE.md (claudeMd.state says missing, ok, or why it can't be shown) and its memory. */
  app.get('/api/projects/rules', async (req) => {
    const dir = projectDir((req.query as { project?: string }).project);
    const mem = memoryDirFor(dir);
    return { project: dir, claudeMd: readClaudeMd(dir), memoryDir: mem, memory: readMemories(mem) };
  });

  app.put('/api/projects/rules/claude-md', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: unknown; text?: unknown; baseHash?: unknown };
    const dir = projectDir(b.project);
    if (typeof b.text !== 'string') throw bad(400, 'text is required');
    const r = saveClaudeMd(dir, b.text, typeof b.baseHash === 'string' ? b.baseHash : null);
    if ('conflict' in r) {
      const c = r.conflict;
      // A file that is there but can't be shown is never replaced: say why. Otherwise it changed (or appeared) meanwhile.
      const error = c.error ? `${c.error} Nothing was saved.` : 'CLAUDE.md changed on disk since you opened it. Your text is kept; look at the current one before saving again.';
      return reply.code(c.state === 'too-large' ? 413 : 409).send({ error, current: c });
    }
    return r;
  });

  app.post('/api/projects/rules/memory', async (req) => {
    const b = (req.body ?? {}) as { project?: unknown; entries?: unknown };
    const dir = projectDir(b.project);
    const entries = entriesOf(b.entries);
    if (!entries.length) throw bad(400, 'Nothing to add');
    return { files: addMemories(memoryDirFor(dir), entries) };
  });
}
