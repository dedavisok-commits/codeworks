import { maskSecrets } from '../../services/control/box.js';
import { looksSecret } from '../../lib/secretish.js';
import { isClean } from '../../profile/index.js';
import { NOT_CHECKED, type Row } from './checks.js';

/**
 * The report a person can hand to whoever helps them: the rows and nothing else. It is built from a fixed allowlist of
 * fields (the check's title, state, sentence and fix, a few numbers, the disks' mount points), never from logs, prompts, session or project names, paths
 * under a project or anything in ~/.claude. The text goes through maskSecrets, then through the broad secret check; if anything
 * secret-shaped is left, the report is refused rather than sent out. CodeWorks sends it nowhere: it is a file to download.
 */
const LABEL: Record<Row['state'], string> = { ok: 'FINE', look: 'WORTH A LOOK', broken: 'BROKEN', unknown: "CAN'T TELL", na: 'NOT USED HERE' };

export class BundleRefused extends Error {}

export function buildBundle(rows: Row[], at: number): string {
  const lines = [
    'CodeWorks Box Doctor report',
    `Made: ${new Date(at).toISOString()}`,
    `Edition: ${isClean() ? 'standalone' : 'home'}`,
    '',
    ...rows.flatMap((r) => [`[${LABEL[r.state]}] ${r.title}`, `  ${r.what}`, ...(r.fix ? [`  What to do: ${r.fix}`] : []), '']),
    'Not checked by this report:',
    ...NOT_CHECKED.map((n) => `  - ${n}`),
    '',
    'This report holds no project names, session names, prompts, logs or files, and no paths other than the disks\' mount points. Nothing was sent anywhere: you choose whether to share it.',
    '',
  ];
  const masked = maskSecrets(lines.join('\n'));
  if (looksSecret(masked)) throw new BundleRefused('The report was not made: something in it looked like a key or a password.');
  return masked;
}
