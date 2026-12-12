/**
 * The install steps, read from deploy/install/.
 *
 * One step is a pair of files in deploy/install/steps/: `<NNN>-<id>.sh` (a bash fragment run as root, safe to run twice)
 * and `<NNN>-<id>.step` (lines `key=value`: label, option, edition, feature, runner, and `label-unless-<option>`). NNN is
 * the order, three digits, in tens. `runner` says which installer runs the step: `both` (the default), `rented` (the install
 * script of a rented server only) or `standalone` (the standalone installer only). deploy/install/lib.sh holds the helper
 * functions every step may use (nothing runs when it is read but the ERR trap it sets), deploy/install/init.sh the rented
 * script's opening lines (its state folder, log and server id), and deploy/install/finish.sh the lines that close a rented
 * run. A pinned download is one deploy/install/pins/<name>.json.
 *
 * Both the install script for a rented server (homeFeatures/clients/installScript.ts) and the standalone installer
 * (scripts/make-installer.ts, which writes one bash script from these files) read these same files. A step's text may hold two things a person fills in at the moment the script is made:
 *   {{NAME}}          replaced by the caller's value for NAME (an unknown name is an error, never left in the text)
 *   #@if NAME / #@else / #@end   whole lines: the lines between are kept when NAME is true (or, for #@else, false)
 * Every directive line starts with `#`, so the file is still plain bash for anyone reading it.
 *
 * In steps/, a name starting with a dot (an editor's swap file, .gitkeep) is skipped; any other file that is not a
 * `<NNN>-<id>.sh` / `.step` pair is an error, so a typo in a file name is never silently left out of the script.
 * A label goes into the progress file's JSON as it is written, so it may not hold a double quote, a backslash or a control
 * character (nor a | , which the progress list splits on).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type InstallEdition = 'both' | 'home';
/** Which installer runs a step (the `.step` file's `runner=` line). */
export type InstallRunner = 'both' | 'rented' | 'standalone';

/**
 * The Node every installed server gets: NodeSource's archive for this one major version (24, the long-term-support line),
 * and at least NODE_MIN, the oldest the rented servers' OpenClaw takes (its 2026.10.7 release asks for ">=24.22.1 <25 ||
 * >=26.12.1"). Both installers fill the steps' {{NODE_*}} words from here.
 */
export const NODE_MAJOR = 24;
export const NODE_MIN = '24.22.1';
const [, NODE_MIN_MINOR, NODE_MIN_PATCH] = NODE_MIN.split('.').map(Number) as [number, number, number];
/** The steps' {{NODE_MAJOR}}, {{NODE_MIN}}, {{NODE_MIN_MINOR}} and {{NODE_MIN_PATCH}}. */
export const NODE_VARS: Readonly<Record<string, string | number>> = { NODE_MAJOR, NODE_MIN, NODE_MIN_MINOR, NODE_MIN_PATCH };

export interface InstallStep {
  /** The step's name: what the progress file and `begin <id>` call it. */
  id: string;
  /** Its place in the run (the NNN of its file name). */
  order: number;
  /** The words shown while it runs. */
  label: string;
  /** The installer option that turns it on; absent means always. */
  option?: string;
  /** `home` steps are never in the clean source or package. */
  edition: InstallEdition;
  /** The feature that owns it, when it has one. */
  feature?: string;
  /** Which installer runs it. */
  runner: InstallRunner;
  /** The bash fragment, as the file holds it (one trailing line break dropped). */
  script: string;
  /** The label to show instead when the named option is NOT picked. */
  labelUnless?: Record<string, string>;
}

export class InstallStepsError extends Error {}

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** server/src/lib (or server/dist/lib) up to the repo root, then deploy/install. */
export const DEFAULT_INSTALL_DIR = path.resolve(HERE, '..', '..', '..', 'deploy', 'install');

const STEP_FILE = /^(\d{3})-([a-z][a-z0-9-]*)\.(sh|step)$/;
const OPTION_RE = /^[a-z][a-zA-Z0-9]*$/;
const FEATURE_RE = /^[a-z][a-z0-9-]*$/;
/** What a label may not hold: it is written into JSON without escaping, and the progress list splits on the pipe. */
const LABEL_BAD = /["\\|\u0000-\u001f\u007f]/;
const KEYS = new Set(['label', 'option', 'edition', 'feature', 'runner']);

function readFile(file: string): string {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) {
    throw new InstallStepsError(`The install file ${file} can't be read: ${(e as Error).message}`);
  }
}

/** A file's text without the one line break that ends it. */
const unended = (text: string): string => (text.endsWith('\n') ? text.slice(0, -1) : text);

function parseStep(file: string): Pick<InstallStep, 'label' | 'option' | 'edition' | 'feature' | 'runner' | 'labelUnless'> {
  const bad = (why: string): never => { throw new InstallStepsError(`${file}: ${why}`); };
  const seen = new Map<string, string>();
  const labelUnless: Record<string, string> = {};
  for (const [i, raw] of readFile(file).split('\n').entries()) {
    if (raw.trim() === '' || raw.startsWith('#')) continue;
    const eq = raw.indexOf('=');
    if (eq < 1) bad(`line ${i + 1} must be key=value.`);
    const key = raw.slice(0, eq);
    const value = raw.slice(eq + 1);
    const unless = /^label-unless-(.+)$/.exec(key);
    if (unless) {
      if (!OPTION_RE.test(unless[1]!)) bad(`line ${i + 1}: "${unless[1]}" is not an option name.`);
      if (value.trim() === '') bad(`line ${i + 1}: ${key} needs some words.`);
      if (LABEL_BAD.test(value)) bad(`line ${i + 1}: ${key} may not hold a double quote, a backslash, a | or a control character.`);
      labelUnless[unless[1]!] = value;
      continue;
    }
    if (!KEYS.has(key)) bad(`line ${i + 1}: I don't know "${key}" (label, option, edition, feature, runner, label-unless-<option>).`);
    if (seen.has(key)) bad(`line ${i + 1}: "${key}" is given twice.`);
    seen.set(key, value);
  }
  const label = seen.get('label') ?? '';
  if (label.trim() === '') bad(`a step needs a label= line with the words shown while it runs.`);
  if (LABEL_BAD.test(label)) bad('the label may not hold a double quote, a backslash, a | or a control character (the progress file carries it as plain JSON text).');
  const option = seen.get('option') ?? '';
  if (option !== '' && !OPTION_RE.test(option)) bad(`option "${option}" is not an option name (or leave it empty for always).`);
  const editionText = seen.get('edition') ?? 'both';
  if (editionText !== 'both' && editionText !== 'home') bad(`edition must be both or home, not "${editionText}".`);
  const edition = editionText as InstallEdition;
  const feature = seen.get('feature') ?? '';
  if (feature !== '' && !FEATURE_RE.test(feature)) bad(`feature "${feature}" is not a feature id (or leave it empty).`);
  const runnerText = seen.get('runner') ?? 'both';
  if (runnerText !== 'both' && runnerText !== 'rented' && runnerText !== 'standalone') bad(`runner must be both, rented or standalone, not "${runnerText}".`);
  const runner = runnerText as InstallRunner;
  return {
    label, edition, runner, ...(option ? { option } : {}), ...(feature ? { feature } : {}),
    ...(Object.keys(labelUnless).length ? { labelUnless } : {}),
  };
}

/**
 * Every step of an edition, in run order. `clean` leaves out the `edition=home` steps; `runner`, when given, keeps only the
 * steps that installer runs (`runner=both` and its own). Refuses a folder where a .sh has no .step (or the other way
 * round), two steps share an id or an order, or a file is named wrongly.
 */
export function readInstallSteps(edition: 'home' | 'clean', dir: string = DEFAULT_INSTALL_DIR, runner?: 'rented' | 'standalone'): InstallStep[] {
  const stepsDir = path.join(dir, 'steps');
  let names: string[];
  try { names = fs.readdirSync(stepsDir); } catch (e) {
    throw new InstallStepsError(`The install steps folder ${stepsDir} can't be read: ${(e as Error).message}`);
  }
  const found = new Map<string, { order: number; sh: boolean; step: boolean }>();
  for (const name of names.sort()) {
    if (name.startsWith('.')) continue;
    const m = STEP_FILE.exec(name);
    if (!m) throw new InstallStepsError(`${path.join(stepsDir, name)}: a step file is named <NNN>-<id>.sh or <NNN>-<id>.step (three digits, then a lowercase id).`);
    const id = m[2]!;
    const entry = found.get(id) ?? { order: Number(m[1]), sh: false, step: false };
    if (entry.order !== Number(m[1])) throw new InstallStepsError(`${name}: the step "${id}" has two different orders.`);
    entry[m[3] === 'sh' ? 'sh' : 'step'] = true;
    found.set(id, entry);
  }
  const orders = new Map<number, string>();
  const out: InstallStep[] = [];
  for (const [id, e] of found) {
    const base = `${String(e.order).padStart(3, '0')}-${id}`;
    if (!e.sh) throw new InstallStepsError(`${path.join(stepsDir, `${base}.step`)} has no ${base}.sh beside it.`);
    if (!e.step) throw new InstallStepsError(`${path.join(stepsDir, `${base}.sh`)} has no ${base}.step beside it.`);
    const other = orders.get(e.order);
    if (other) throw new InstallStepsError(`The steps "${other}" and "${id}" have the same order (${e.order}).`);
    orders.set(e.order, id);
    const meta = parseStep(path.join(stepsDir, `${base}.step`));
    if (edition === 'clean' && meta.edition === 'home') continue;
    if (runner && meta.runner !== 'both' && meta.runner !== runner) continue;
    out.push({ id, order: e.order, script: unended(readFile(path.join(stepsDir, `${base}.sh`))), ...meta });
  }
  return out.sort((a, b) => a.order - b.order);
}

/**
 * The rented script's opening block: deploy/install/init.sh (its state folder, log and server id, made when it runs) and
 * then lib.sh (the helper functions), joined with nothing between, so the rented script is what it was before lib.sh was
 * split in two (the frozen comparison in the Client servers feature's tests proves it).
 */
export function readInstallLib(dir: string = DEFAULT_INSTALL_DIR): string {
  return unended(readFile(path.join(dir, 'init.sh')) + readFile(path.join(dir, 'lib.sh')));
}

/** The helper functions alone (deploy/install/lib.sh): the standalone installer has an opening block of its own. */
export function readInstallFunctions(dir: string = DEFAULT_INSTALL_DIR): string {
  return unended(readFile(path.join(dir, 'lib.sh')));
}

/** The lines that close a run (deploy/install/finish.sh). */
export function readInstallFinish(dir: string = DEFAULT_INSTALL_DIR): string {
  return unended(readFile(path.join(dir, 'finish.sh')));
}

/** The label to show for a step, given which options are picked. */
export function stepLabel(step: InstallStep, picked: (option: string) => boolean): string {
  for (const [option, words] of Object.entries(step.labelUnless ?? {})) if (!picked(option)) return words;
  return step.label;
}

/**
 * A step's text with its `#@if` blocks decided and its `{{NAME}}` words filled in. `vars` holds true/false for the names an
 * `#@if` reads and text (or a number) for the names a `{{NAME}}` reads. Anything unknown is an error, so a typo in a step
 * never reaches a server as a literal "{{...}}".
 */
export function renderStep(text: string, vars: Record<string, string | number | boolean>, where = 'a step'): string {
  const lines: string[] = [];
  const stack: Array<{ keep: boolean; elsed: boolean }> = [];
  const live = (): boolean => stack.every((s) => s.keep);
  for (const line of text.split('\n')) {
    const cond = /^#@if (!?)([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(line);
    if (cond) {
      const v = vars[cond[2]!];
      if (typeof v !== 'boolean') throw new InstallStepsError(`${where}: "#@if ${cond[2]}" needs a true/false value for ${cond[2]}.`);
      stack.push({ keep: cond[1] ? !v : v, elsed: false });
      continue;
    }
    if (/^#@else\s*$/.test(line)) {
      const top = stack[stack.length - 1];
      if (!top || top.elsed) throw new InstallStepsError(`${where}: "#@else" without an open "#@if".`);
      top.keep = !top.keep;
      top.elsed = true;
      continue;
    }
    if (/^#@end\s*$/.test(line)) {
      if (!stack.pop()) throw new InstallStepsError(`${where}: "#@end" without an open "#@if".`);
      continue;
    }
    if (line.startsWith('#@')) throw new InstallStepsError(`${where}: I don't know the directive "${line}".`);
    if (live()) lines.push(line);
  }
  if (stack.length) throw new InstallStepsError(`${where}: an "#@if" is never closed with "#@end".`);
  return lines.join('\n').replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_m, name: string) => {
    const v = vars[name];
    if (v === undefined || typeof v === 'boolean') throw new InstallStepsError(`${where}: "{{${name}}}" has no value.`);
    return String(v);
  });
}
