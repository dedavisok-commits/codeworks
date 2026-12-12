import fs from 'node:fs';
import path from 'node:path';
export const SAMPLES = path.resolve(__dirname, '..', '..', 'docs', 'samples');
/** The captured hook payloads and transcripts: the clean source leaves them out (they are the owner's own captures), so the
 *  tests that read them skip there with skipIf(!SAMPLES_HERE). */
export const SAMPLES_HERE = fs.existsSync(path.join(SAMPLES, 'hooks'));
export function hook(name: string) { return JSON.parse(fs.readFileSync(path.join(SAMPLES, 'hooks', `${name}.json`), 'utf8')); }
export function allHooks(): Array<Record<string, unknown>> {
  return fs.readFileSync(path.join(SAMPLES, 'hooks', 'all-events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).body);
}
