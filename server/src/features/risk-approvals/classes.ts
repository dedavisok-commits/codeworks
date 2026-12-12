/**
 * Risk-tiered approvals' classes, as people see them: the word typed on the card to let a command of that class
 * run, and what the class is. The bridge mod reads commands into these classes (mods/codeworks-bridge/hooks/risk.ts,
 * RISK_CLASSES: the same ids in the same order; server/test/features/risk-approvals.test.ts checks they agree).
 */
export const RISK_CLASSES = ['delete', 'force-push', 'database', 'deploy', 'skip-checks', 'unreadable'] as const;
export type RiskClass = typeof RISK_CLASSES[number];
/**
 * Every class a hold can name: the bridge classifier's, and the ones another feature's hold uses through this store (the
 * New-package check's 'new-package', features/package-check/). Only RISK_CLASSES come from the bridge's risk reading.
 */
export const HOLD_CLASSES = [...RISK_CLASSES, 'new-package'] as const;
export type HoldClass = typeof HOLD_CLASSES[number];
/** The classes the owner can switch off. 'unreadable' (a command the bridge couldn't read in full) is always held. */
export const SWITCHABLE = ['delete', 'force-push', 'database', 'deploy', 'skip-checks'] as const;
export type SwitchableClass = typeof SWITCHABLE[number];
export const isSwitchable = (x: unknown): x is SwitchableClass => typeof x === 'string' && (SWITCHABLE as readonly string[]).includes(x);

export interface ClassInfo { id: HoldClass; word: string; label: string; examples: string }

export const CLASS_INFO: Record<HoldClass, ClassInfo> = {
  delete: { id: 'delete', word: 'delete', label: 'Deleting files in bulk or throwing away changes', examples: 'rm -r, rm *, find -delete, git clean -f, git reset --hard, git checkout -- .' },
  'force-push': { id: 'force-push', word: 'force-push', label: 'Force-pushing (rewriting or deleting what is on the remote)', examples: 'git push -f, --force-with-lease, git push origin +main, git push --delete' },
  database: { id: 'database', word: 'database', label: 'Changing a database', examples: 'a migration, SQL that drops, alters, deletes or updates (mariadb, mysql, psql), dropdb, redis-cli flushall' },
  deploy: { id: 'deploy', word: 'deploy', label: 'Deploying or publishing', examples: 'deploy.sh, npm run deploy, npm publish, firebase deploy, kubectl apply, terraform apply, docker push' },
  'skip-checks': { id: 'skip-checks', word: 'skip-checks', label: 'Skipping checks', examples: 'git commit --no-verify (or -n), git push --no-verify, HUSKY=0, core.hooksPath' },
  'new-package': { id: 'new-package', word: 'new-package', label: "Adding a package the registry check couldn't vouch for", examples: 'a name the registry does not have, a package first published days ago, one with a known advisory, or one that could not be checked' },
  unreadable: { id: 'unreadable', word: 'unreadable', label: "A command CodeWorks couldn't read in full", examples: 'over 64 KB, nested too deep, or shell text the reader cannot follow (always held; read it yourself)' },
};

export const isRiskClass = (x: unknown): x is RiskClass => typeof x === 'string' && (RISK_CLASSES as readonly string[]).includes(x);

/** Whether a class is held under these settings ('unreadable' always is). */
export const isHeld = (c: RiskClass, s: RiskSettings): boolean => c === 'unreadable' || s.classes[c];

/** The feature's settings: which classes are held, and how long a held command waits for the person before it is refused. */
export interface RiskSettings { classes: Record<SwitchableClass, boolean>; waitMinutes: number }

export const WAIT_MIN = 1;
export const WAIT_MAX = 120;
export const DEFAULT_SETTINGS: RiskSettings = {
  classes: { delete: true, 'force-push': true, database: true, deploy: true, 'skip-checks': true },
  waitMinutes: 20,
};

/** The settings from what was sent or saved; a field left out keeps its default. Throws with a plain message on bad input. */
export function parseSettings(input: unknown): RiskSettings {
  if (input === undefined || input === null) return structuredClone(DEFAULT_SETTINGS);
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('Risk-tiered approvals: the settings must be an object.');
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'classes' && k !== 'waitMinutes') throw new Error(`Risk-tiered approvals has no setting called "${k}".`);
  const classes = { ...DEFAULT_SETTINGS.classes };
  if (o.classes !== undefined) {
    if (!o.classes || typeof o.classes !== 'object' || Array.isArray(o.classes)) throw new Error('Risk-tiered approvals: "classes" must say on or off for each class.');
    for (const [k, v] of Object.entries(o.classes as Record<string, unknown>)) {
      if (k === 'unreadable') throw new Error('Risk-tiered approvals always holds a command it could not read in full; that class has no switch.');
      if (!isSwitchable(k)) throw new Error(`Risk-tiered approvals has no class called "${k}".`);
      if (typeof v !== 'boolean') throw new Error(`Risk-tiered approvals: the class "${k}" must be on (true) or off (false).`);
      classes[k] = v;
    }
  }
  let waitMinutes = DEFAULT_SETTINGS.waitMinutes;
  if (o.waitMinutes !== undefined) {
    if (typeof o.waitMinutes !== 'number' || !Number.isInteger(o.waitMinutes) || o.waitMinutes < WAIT_MIN || o.waitMinutes > WAIT_MAX) {
      throw new Error(`Risk-tiered approvals: the wait must be a whole number of minutes from ${WAIT_MIN} to ${WAIT_MAX}.`);
    }
    waitMinutes = o.waitMinutes;
  }
  return { classes, waitMinutes };
}
