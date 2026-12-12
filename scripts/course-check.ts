// Course kit's checker for teachers. Usage, from the repo's top folder:
//   npx tsx scripts/course-check.ts <course folder> [assignment]
// Reads course.json and the assignment folders in the folder (a plain working copy: links and files that are not text are
// skipped and named), runs the same check a student's CodeWorks runs, and prints every problem and warning. Exit 1 on a problem.
import fs from 'node:fs';
import path from 'node:path';
import { COURSE_LIMITS } from '../server/src/features/course-kit/assumptions.ts';
import { COURSE_FILE, checkCourse, wanted } from '../server/src/features/course-kit/format.ts';

const [dirArg, only] = process.argv.slice(2);
if (!dirArg) { console.error('Usage: npx tsx scripts/course-check.ts <course folder> [assignment]'); process.exit(2); }
const dir = path.resolve(dirArg);
const files: Record<string, string> = {};
const skipped: string[] = [];

function read(rel: string) {
  const full = path.join(dir, rel);
  const st = fs.lstatSync(full);
  if (!st.isFile()) { skipped.push(`${rel} (a link or not a plain file)`); return; }
  if (st.size > COURSE_LIMITS.fileBytes) { skipped.push(`${rel} (over ${COURSE_LIMITS.fileBytes / 1024} KB)`); return; }
  try { files[rel] = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(full)); } catch { skipped.push(`${rel} (not text)`); }
}
function walk(rel: string, top: string) {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = `${rel}/${e.name}`;
    if (e.name === '.git') continue;
    if (e.isDirectory()) walk(r, top);
    else if (wanted(r.slice(top.length + 1))) read(r);
  }
}
if (fs.existsSync(path.join(dir, COURSE_FILE))) read(COURSE_FILE);
for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
  if (e.isDirectory() && !e.name.startsWith('.') && (!only || e.name === only)) walk(e.name, e.name);
}
const c = checkCourse(files, only);
for (const s of skipped) console.log(`left out: ${s}`);
for (const w of c.warnings) console.log(`warning: ${w}`);
for (const p of c.problems) console.log(`PROBLEM: ${p}`);
for (const p of c.plans) console.log(`${p.id}: "${p.assignment.title}", ${Object.keys(p.tree).length} files, ${Object.keys(p.skills).length} skill files, test: ${p.doneTest ?? 'none'}${p.digest ? `, fingerprint ${p.digest.slice(0, 12)}` : ''}`);
console.log(c.ok ? 'The course passes.' : `The course has ${c.problems.length} problem${c.problems.length === 1 ? '' : 's'}.`);
process.exit(c.ok ? 0 : 1);
