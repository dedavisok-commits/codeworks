// Helper usage tracker (which model each helper ran on, and what it cost). Usage, from the repo's top folder:
//   npx tsx scripts/helper-usage.ts --workflow <wf_runId or its folder>   one row per helper of a workflow run
//   npx tsx scripts/helper-usage.ts [--session <sessionId>]              a session, its helpers and workflow runs
//                                                                        (default: the newest session of this folder)
//   --since <ISO time or HH:MM today>   only replies after that time
//   --json                              machine output
//   --meter / --meter-only              also / only the account's 5-hour and weekly meters (Claude Code's free /usage)
//   --compare <runA> <runB>             two runs side by side (workflow run ids or folders, or session ids)
//   --projects-dir <folder>             another log folder than ~/.claude/projects (the tests use it)
// Raw token counts only; the meters, read before and after a run with nothing else running, are the real cost.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  compareReports, findWorkflow, formatCompare, formatMeter, formatReport, newestSession, parseSince, projectKey, sessionReport, workflowReport,
  type Report,
} from '../server/src/lib/helperUsage.ts';
import { usageReport } from '../server/src/services/usageReport.ts';

const listDir = (d: string): string[] => { try { return fs.readdirSync(d); } catch { return []; } };
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const fail = (msg: string): never => { console.error(msg); process.exit(2); };
/** The word after a flag; a flag with no word after it (or another flag) is a usage error, never silently ignored. */
const value = (n: string): string | undefined => {
  const i = args.indexOf(n);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith('--')) return fail(`${n} needs a value: ${n} <${n === '--since' ? 'ISO time or HH:MM' : n === '--projects-dir' ? 'folder' : n === '--workflow' ? 'wf_runId or folder' : 'sessionId'}>`);
  return v;
};
for (const f of ['--workflow', '--session', '--since', '--projects-dir']) value(f);

const projectsDir = path.resolve(value('--projects-dir') ?? path.join(os.homedir(), '.claude', 'projects'));
const key = projectKey(process.cwd());
const json = flag('--json');

const sinceArg = value('--since');
const since = sinceArg == null ? null : parseSince(sinceArg);
if (sinceArg != null && since == null) fail(`--since ${sinceArg}: use an ISO time (2026-10-16T13:00) or HH:MM today`);

/** A report for what the owner typed: a workflow run (id or folder) first, then a session id. */
function resolve(arg: string): Report {
  const wf = findWorkflow(arg, projectsDir, key);
  if (wf) return workflowReport(wf, since);
  for (const k of [key, ...listDir(projectsDir).filter((x) => x !== key)]) {
    if (fs.existsSync(path.join(projectsDir, k, `${arg}.jsonl`))) return sessionReport(path.join(projectsDir, k), arg, since);
  }
  return fail(`${arg}: no workflow run or session with that id under ${projectsDir}`);
}

async function meter() {
  const r = await usageReport(true);
  return r ? r.windows : null;
}

async function main() {
  const out: Record<string, unknown> = {};
  const text: string[] = [];

  if (flag('--meter') || flag('--meter-only')) {
    const w = await meter();
    out.meter = w;
    text.push(formatMeter(w));
    if (flag('--meter-only')) { console.log(json ? JSON.stringify(out, null, 2) : text.join('\n')); return; }
  }

  if (flag('--compare')) {
    const i = args.indexOf('--compare');
    const a = args[i + 1]; const b = args[i + 2];
    if (!a || !b || a.startsWith('--') || b.startsWith('--')) fail('--compare needs two runs: --compare <runA> <runB>');
    const ra = resolve(a); const rb = resolve(b);
    const rows = compareReports(ra, rb);
    out.compare = { a: { name: a, report: ra }, b: { name: b, report: rb }, rows };
    text.push(formatCompare(a, b, rows));
    for (const w of [...ra.warnings, ...rb.warnings]) text.push(`warning: ${w}`);
  } else {
    const wf = value('--workflow');
    let report: Report;
    if (wf) {
      const dir = findWorkflow(wf, projectsDir, key);
      if (!dir) return fail(`${wf}: no workflow run with that id under ${projectsDir}`);
      report = workflowReport(dir, since);
    } else {
      const named = value('--session');
      const id = named ?? newestSession(path.join(projectsDir, key));
      if (!id) return fail(`No sessions found for this folder (${path.join(projectsDir, key)}); name one with --session <sessionId>`);
      let dir = path.join(projectsDir, key);
      if (named && !fs.existsSync(path.join(dir, `${id}.jsonl`))) {
        // A session of another folder: look in every project; a typo is an error, not an empty report.
        const k = listDir(projectsDir).find((x) => fs.existsSync(path.join(projectsDir, x, `${id}.jsonl`)));
        if (!k) return fail(`${id}: no session with that id under ${projectsDir}`);
        dir = path.join(projectsDir, k);
      }
      report = sessionReport(dir, id, since);
    }
    out.report = report;
    text.push(formatReport(report));
  }

  console.log(json ? JSON.stringify(out, null, 2) : text.join('\n\n'));
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
