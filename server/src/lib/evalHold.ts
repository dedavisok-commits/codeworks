/**
 * The one hold on behaviour tests (`claude plugin eval`), shared by everything that starts a real eval run: the Mods window's
 * "Run" (routes/mods.ts) and a course author's Score (features/course-kit). Held until the owner decides (security review of
 * 2026-11-09): a tested plugin's code runs in the sandbox with the account's Claude login readable and the network open. While
 * held, nothing starts a run; estimates, results and everything that doesn't run Claude Code still work. Fail closed: one flag, one
 * sentence, and a new caller has to import them to run anything.
 *
 * Decided before the hold may lift (2026-11-10, Skill lab review): a mark run executes a STUDENT's skill on the TEACHER's login,
 * so every eval runs with no user MCP server and no claude.ai connector. Enforced in three places, all of which must stay:
 *  - `--disallow-tools ... mcp__*` on every command line (lib/evalRunner.ts DISALLOWED_TOOLS): no MCP tool of any server;
 *  - the run's Claude Code settings folder is a memory folder holding only a read-only copy of the login file
 *    (services/mods/evalSandbox.ts), so no user MCP server, setting or plugin of the person's is configured;
 *  - `ENABLE_CLAUDEAI_MCP_SERVERS=false` in the run's environment (evalSandbox.ts SANDBOX_ENV), so Claude Code fetches no
 *    claude.ai connectors for the login.
 * `claude plugin eval --help` (2.1.322) lists no `--strict-mcp-config`, so it is not on the line. Lifting the hold without all
 * three is not allowed; their tests are in test/evalRunner.test.ts and test/evalSandbox.test.ts.
 */
export const EVAL_HELD = true;
export const EVAL_HELD_WHY = "Behaviour tests are held: a tested mod could read this account's Claude login. Waiting on a decision.";

let override: boolean | null = null;
/** Is a real eval run held now? */
export const evalHeld = (): boolean => override ?? EVAL_HELD;
/** Tests only: pretend the hold is (true) or is not (false) there; null puts the real answer back. */
export function setEvalHeldForTests(v: boolean | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setEvalHeldForTests is for tests only');
  override = v;
}

/**
 * One real eval at a time on this server, whoever asks (the Mods window's Run, a course author's Score, a later Skill lab): each is
 * dozens of model calls on one login. `takeEvalLock` returns the function that gives the lock back, or null when another holds it.
 */
let holder: string | null = null;
export function takeEvalLock(who: string): (() => void) | null {
  if (holder !== null) return null;
  holder = who;
  let given = false;
  return () => { if (!given) { given = true; holder = null; } };
}
export const evalLockHolder = (): string | null => holder;
