// The help check. Usage, from the repo's top folder:
//   npm run help:check                      check coverage and freshness (exit 1 when either fails)
//   npm run help:stamp -- <id> [<id> ...]   after checking a topic against its code: write its fresh stamp
//   npm run help:stamp -- all               the same for every topic
// --root <folder> checks another copy of the repo (the tests use it). ./scripts/check.sh runs the check as a step that
// fails the check; scripts/deploy.sh runs it first and warns loudly, but still deploys, when it fails.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHelp, formatReport, stampTopics } from '../web/src/help/helpCheck.ts';

const args = process.argv.slice(2);
const at = args.indexOf('--root');
const root = at >= 0 && args[at + 1] ? path.resolve(args[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rest = at < 0 ? args : args.filter((_, i) => i !== at && i !== at + 1);

if (rest[0] === '--stamp') {
  const ids = rest.slice(1);
  if (!ids.length) {
    console.error('Name the topic to stamp: npm run help:stamp -- <id>   (or: npm run help:stamp -- all)');
    process.exit(2);
  }
  const r = stampTopics(root, ids.includes('all') ? 'all' : ids);
  for (const s of r.stamped) console.log(s.stamp === s.was ? `${s.id}: already current (${s.stamp})` : `${s.id}: stamped ${s.stamp}${s.was ? ` (was ${s.was})` : ''}`);
  for (const p of r.problems) console.error(`not stamped: ${p}`);
  if (!r.stamped.length && !r.problems.length) console.log('Nothing to stamp: there are no topics in web/src/help/topics yet.');
  process.exit(r.problems.length ? 1 : 0);
}

if (rest.length) {
  console.error(`Unknown arguments: ${rest.join(' ')}\nUsage: npm run help:check | npm run help:stamp -- <id>|all`);
  process.exit(2);
}
const report = checkHelp(root);
console.log(formatReport(report));
process.exit(report.ok ? 0 : 1);
