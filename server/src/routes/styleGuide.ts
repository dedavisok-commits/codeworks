import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { hashBytes, readRegularFile } from '../services/boardWatcher.js';
import { renderMarkdown, renderRules, validateGuide, type StyleGuide } from '../lib/styleGuide.js';
import { checkProject, scanProject } from '../services/styleScan.js';

/**
 * The Style guide window. The values live in <project>/docs/style-guide.json; docs/STYLE.md (what
 * Claude reads) and .claude/rules/style-guide.md (for sessions started outside CodeWorks) are made from it on every
 * Save. Saves carry the hash of the json they were based on, like Notepad: a change made meanwhile is never
 * overwritten silently (409 with what is on disk now). docs/, .claude/ and .claude/rules/ must be real folders in the
 * project and the three files plain files: a link anywhere there is refused.
 */

export const STYLE_FILES = { json: 'docs/style-guide.json', md: 'docs/STYLE.md', rules: '.claude/rules/style-guide.md' } as const;
const MAX_GUIDE_BYTES = 256 * 1024;

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function styleGuideRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  const pathsOf = (project: string) => ({
    json: path.join(project, STYLE_FILES.json), md: path.join(project, STYLE_FILES.md), rules: path.join(project, STYLE_FILES.rules),
  });
  /**
   * <project>/<rel> as a folder: every part must be a real folder (not a link) and the whole must resolve to itself
   * inside the project. Missing parts: null, or made one at a time with create (so nothing is ever made through a link).
   */
  const safeDir = (project: string, rel: string, create: boolean): string | null => {
    let cur = project;
    for (const part of rel.split('/')) {
      cur = path.join(cur, part);
      let st: fs.Stats;
      try { st = fs.lstatSync(cur); } catch {
        if (!create) return null;
        try { fs.mkdirSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
        st = fs.lstatSync(cur);
      }
      if (!st.isDirectory()) throw bad(400, `${path.relative(project, cur)} is a link or a file, not a folder in the project`);
    }
    if (fs.realpathSync(cur) !== cur) throw bad(400, `${rel} resolves outside the project`);
    return cur;
  };
  /** A target must be a plain file or not there yet. */
  const plainOrNone = (project: string, file: string) => {
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { return; }
    if (!st.isFile()) throw bad(400, `${path.relative(project, file)} is a link or a folder, not a plain file`);
  };
  /** The saved json's bytes (never through a link), or null when there is none. */
  const readJson = (project: string): Buffer | null => {
    if (!safeDir(project, 'docs', false)) return null;
    const file = pathsOf(project).json;
    try { fs.lstatSync(file); } catch { return null; }
    plainOrNone(project, file);
    const buf = readRegularFile(file, MAX_GUIDE_BYTES);
    if (!buf) throw bad(400, `${STYLE_FILES.json} is not readable here (over 256 KB, or a linked file)`);
    return buf;
  };
  const parse = (buf: Buffer): { guide: StyleGuide } | { error: string } => {
    let raw: unknown;
    try { raw = JSON.parse(buf.toString('utf8')); } catch (e) { return { error: `${STYLE_FILES.json} is not valid JSON (${(e as Error).message})` }; }
    const v = validateGuide(raw);
    return 'error' in v ? { error: `${STYLE_FILES.json}: ${v.error}` } : v;
  };
  const writeAtomic = (file: string, data: string) => {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  };

  /** GET ?project -> { project, guide, hash, error?, paths }. A file that isn't a valid guide: guide null, its hash and the problem. */
  app.get('/api/style', async (req) => {
    const project = projectDir((req.query as { project?: string }).project);
    const paths = pathsOf(project);
    const buf = readJson(project);
    if (!buf) return { project, guide: null, hash: null, paths };
    const hash = hashBytes(buf);
    const p = parse(buf);
    return 'error' in p ? { project, guide: null, hash, error: p.error, paths } : { project, guide: p.guide, hash, paths };
  });

  /**
   * PUT { project, guide, baseHash: string | null } — null: there was no guide file. Writes STYLE.md and the rules
   * file first and style-guide.json LAST: the json (and its hash) only changes once the other two are written, so a
   * Save that fails partway leaves the old hash in place and simply saving again works (both are remade every Save).
   */
  app.put('/api/style', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: unknown; guide?: unknown; baseHash?: unknown };
    const project = projectDir(b.project);
    // Not in a projects root itself (~/projects, ~/projects): the bridge mod looks up from a session's folder, so a
    // guide there would apply to every project under it.
    const roots = ctx.settings.get().projectRoots.flatMap((r) => { try { return [fs.realpathSync(r)]; } catch { return []; } });
    if (roots.includes(project)) throw bad(400, `${project} holds all your projects; open a session in one project folder to give it a style guide`);
    if (b.baseHash !== null && typeof b.baseHash !== 'string') throw bad(400, 'baseHash must be the hash the guide was loaded with, or null when there was none');
    const v = validateGuide(b.guide);
    if ('error' in v) throw bad(400, v.error);
    const paths = pathsOf(project);
    // Check everything before anything is made or written (no awaits from here on, so two Saves can't interleave).
    safeDir(project, 'docs', false);
    safeDir(project, '.claude/rules', false);
    for (const f of Object.values(paths)) plainOrNone(project, f);
    const cur = readJson(project);
    const curHash = cur ? hashBytes(cur) : null;
    if (curHash !== b.baseHash) {
      const p = cur ? parse(cur) : null;
      return reply.code(409).send({ error: cur ? 'The style guide changed on disk since you opened it' : 'The style guide was deleted on disk', hash: curHash, guide: p && 'guide' in p ? p.guide : null });
    }
    safeDir(project, 'docs', true);
    safeDir(project, '.claude/rules', true);
    const json = JSON.stringify(v.guide, null, 2) + '\n';
    writeAtomic(paths.md, renderMarkdown(v.guide));
    writeAtomic(paths.rules, renderRules());
    writeAtomic(paths.json, json);
    return { hash: hashBytes(json), paths };
  });

  /** POST { project } -> a suggested guide from what the project's styles already use. Nothing is written. */
  app.post('/api/style/scan', async (req) => {
    const project = projectDir(((req.body ?? {}) as { project?: unknown }).project);
    return scanProject(project);
  });

  /** POST { project } -> the places in the project's UI files that use values the saved guide doesn't have. */
  app.post('/api/style/check', async (req) => {
    const project = projectDir(((req.body ?? {}) as { project?: unknown }).project);
    const buf = readJson(project);
    if (!buf) throw bad(404, 'Save a style guide first');
    const p = parse(buf);
    if ('error' in p) throw bad(400, p.error);
    return checkProject(project, p.guide);
  });
}
