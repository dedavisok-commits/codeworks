import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { MAX_IDEA, readSpec } from '../../services/interview.js';
import { boxOfView, notOnBoxes } from '../../services/remote/sessionBox.js';
import { redact } from '../../services/stepDetail.js';
import { FolderProbe } from '../../lib/folderSafety.js';
import { LAYOUTS, LAYOUT_LABEL, existsNoFollow, listNoFollow, parseSpec, planKiro, planSpecKit, readSpecFolder, writePlan, type SpecLayout } from './layouts.js';
import { DEFAULT_SIZE } from './sizes.js';
import { quoteForPrompt } from '../../lib/promptData.js';
import { dayOf } from '../../lib/ideasFile.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Right-sized specs: the export of a finished spec as a Spec Kit or Kiro folder, and the reader that turns a spec folder
 * into the first words of an interview. Both answer 404 while the feature is off (the loader does that).
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** Export: the interview session's spec, split into the other tool's files in a NEW folder of the project (never overwriting). */
  app.post('/api/right-sized-specs/export', async (req) => {
    const b = (req.body ?? {}) as { sessionId?: unknown; layout?: unknown };
    if (typeof b.sessionId !== 'string') throw bad(400, 'sessionId is required');
    if (!(LAYOUTS as readonly unknown[]).includes(b.layout)) throw bad(400, 'layout must be speckit or kiro');
    const layout = b.layout as SpecLayout;
    const v = ctx.sessions.get(b.sessionId);
    const r = v ? ctx.sessions.interviewOf(v.id) ?? (v.interview && { ...v.interview, at: 0 }) : undefined;
    if (!v || !r) throw bad(404, 'That session is not an interview');
    if ('mode' in r && r.mode === 'explain') throw bad(400, 'An Explain my work report is not a spec, so it cannot be exported.');
    const box = boxOfView(v);
    if (box) throw notOnBoxes(box);
    // The session's folder must still be one a session may start in (locked folders are refused, as everywhere).
    const here = ctx.sessions.folderOf(v.cwd);
    const why = here.kind === 'project' ? ctx.sessions.startWhy(here) : 'Interviews start in a project folder.';
    if (why) throw bad(403, why);
    const root = here.real;
    const spec = readSpec(v.cwd, r.spec);
    if (!spec) throw bad(404, 'The spec file is not there yet');
    const rel = path.relative(v.cwd, r.spec);
    const input = {
      spec: parseSpec(spec.text), size: ('size' in r && r.size) || DEFAULT_SIZE, from: rel, today: dayOf(new Date()),
      exists: (p: string) => existsNoFollow(root, p),
      listDir: (p: string) => listNoFollow(root, p),
    };
    const plan = layout === 'kiro' ? planKiro(input) : planSpecKit(input);
    const { dir, written } = writePlan(root, plan, new FolderProbe());
    return { layout, label: LAYOUT_LABEL[layout], dir, written, missing: plan.missing, notes: plan.notes };
  });

  /**
   * Start from a spec folder: its text (secrets masked), cut so that the first line plus the text fit the idea box. `room`
   * (optional): how many characters the box has left, when the person already typed something.
   */
  app.post('/api/right-sized-specs/read-folder', async (req) => {
    const b = (req.body ?? {}) as { project?: unknown; folder?: unknown; room?: unknown };
    if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) throw bad(400, 'project must be an absolute folder path');
    if (typeof b.folder !== 'string' || !b.folder.trim() || path.isAbsolute(b.folder) || b.folder.length > 300) throw bad(400, 'folder is the spec folder inside the project, e.g. specs/001-contacts');
    const room = typeof b.room === 'number' && Number.isFinite(b.room) ? Math.min(MAX_IDEA, Math.max(0, Math.floor(b.room))) : MAX_IDEA;
    // The same gates as starting an interview there (Sessions.folderOf, then startWhy = projectStartDir's locks): a locked
    // folder (a project's .git, logins and keys, CodeWorks' and Claude Code's data) is refused, not read.
    const at = ctx.sessions.folderOf(b.project);
    if (at.kind !== 'project') throw bad(400, 'Interviews start in a project folder.');
    const probe = new FolderProbe();
    const startWhy = ctx.sessions.startWhy(at, probe);
    if (startWhy) throw bad(403, startWhy);
    const folder = b.folder.trim();
    const read = readSpecFolder(at.real, folder, MAX_IDEA, probe); // read once
    if (!read) throw bad(404, 'No spec folder with Markdown files there (it has to be inside the project)');
    // The first line is capped (the folder name and the file list), so the idea never goes over `room`. The file names are the
    // project's: quoted as data (lib/promptData.ts). The folder is what the person typed; the spec text below is what they brought
    // into their own idea box to be interviewed on, shown and editable before anything starts.
    const names = read.files.join(', ');
    const head = `Start from the existing ${read.layout === 'speckit' ? 'GitHub Spec Kit' : read.layout === 'kiro' ? 'Kiro' : 'Markdown'} spec in ${folder}/ (files: ${quoteForPrompt(names, 300)}). Read the whole folder first, then interview me about what is missing or should change. Its text so far:\n\n`;
    const left = room - head.length;
    if (left < 200) throw bad(400, 'There is not enough room left in the idea box for the folder. Shorten your idea first.');
    const text = redact(read.text);
    return { layout: read.layout, files: read.files, idea: head + text.slice(0, left), truncated: read.truncated || text.length > left };
  });
}
