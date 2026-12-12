import { execFile } from 'node:child_process';
import type { Ctx, Health } from '../ctx.js';
import { accountEnv, accounts, type AccountId } from './accounts.js';
import { HostUnreachable, RemoteCommandError, type BoxStatus, type SshBox } from './remote/ssh.js';

export interface AgentRecord {
  id?: string; pid?: number; cwd?: string; kind?: string; startedAt?: number; sessionId?: string; name?: string;
  state?: string; status?: string; waitingFor?: string;
}

/** null when the output is not a JSON array: callers must not treat a failed poll as "nothing is running". */
export function parseAgents(json: string): AgentRecord[] | null {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? (v as AgentRecord[]) : null;
  } catch { return null; }
}

/** What the boxes' poll needs of the Connections registry (remote/connections.ts). */
export interface AgentBoxes {
  ids(): string[];
  get(id: string): (Pick<SshBox, 'run'> & { status(): BoxStatus }) | undefined;
}

/**
 * Whether a failed `claude agents` on a box means Claude Code isn't installed there: exit 127 (the shell found no such
 * command), or the shell's own words for it.
 * Anything else that says "not found" (a file or project claude itself couldn't find) is an ordinary failure.
 */
export function claudeMissing(e: RemoteCommandError): boolean {
  return e.exitCode === 127 || /(^|: )claude: (command )?not found/m.test(e.stderr);
}

/** How long a box without Claude Code (`claude` not found there) is left alone before it is asked again. */
export const NO_CLAUDE_RECHECK_MS = 5 * 60_000;

/**
 * One round of `claude agents --json --all` on each connected box, through the box's
 * held SSH connection. A /clear in one of the box's panes is followed from the list (Sessions.followBoxClear) before its
 * records are applied. A box whose last poll is still running is skipped this round. A box without Claude Code is noted
 * once in health, then left alone for NO_CLAUDE_RECHECK_MS. Records only change sessions on the box that listed them,
 * and nothing is reaped from a box's list: a box that drops is reconcile's business (sessions there are left as they are).
 */
export function boxAgentsPoll(sessions: Pick<Ctx['sessions'], 'applyAgent'> & Partial<Pick<Ctx['sessions'], 'followBoxClear'>>, boxes: AgentBoxes, health: Health, now: () => number = Date.now): () => Promise<void> {
  const running = new Set<string>();
  /** Boxes where claude wasn't found, by the SshBox (a changed box is a new SshBox and is asked again): when. */
  const noClaude = new WeakMap<object, number>();
  const pollOne = async (id: string) => {
    const box = boxes.get(id);
    if (!box || running.has(id) || !box.status().connected) return;
    const since = noClaude.get(box);
    if (since !== undefined && now() - since < NO_CLAUDE_RECHECK_MS) return;
    running.add(id);
    try {
      const out = await box.run(['claude', 'agents', '--json', '--all'], { timeoutMs: 15_000 });
      noClaude.delete(box);
      const agents = out.trim() === '' ? [] : parseAgents(out);
      if (!agents) { health.lastError = { message: `Box ${id}: claude agents returned unreadable output`, at: now() }; return; }
      // A pane whose Claude now runs another conversation (/clear) moves to it first, so its record lands on the new one.
      if (sessions.followBoxClear) await sessions.followBoxClear(id, agents);
      for (const a of agents) sessions.applyAgent(a, id);
    } catch (e) {
      if (e instanceof HostUnreachable) return; // the box's status says so; its sessions are left as they are
      if (e instanceof RemoteCommandError && claudeMissing(e)) {
        if (since === undefined) health.lastError = { message: `Box ${id}: Claude Code isn't installed there (claude not found); its sessions' status comes only from their hooks`, at: now() };
        noClaude.set(box, now());
        return;
      }
      health.lastError = { message: `Box ${id}: claude agents: ${(e as Error).message.split('\n')[0]}`.slice(0, 300), at: now() };
    } finally {
      running.delete(id);
    }
  };
  return async () => { await Promise.all(boxes.ids().map(pollOne)); };
}

/** One account's `claude agents --json --all` on this box: its records tagged with the account, or null when it failed. */
export type AccountAgents = (account: AccountId) => Promise<{ agents: Array<AgentRecord & { account: AccountId }> } | { error: string }>;
export const runAccountAgents: AccountAgents = (account) => new Promise((resolve) => {
  execFile('claude', ['agents', '--json', '--all'], { env: accountEnv(account), timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
    if (err) return resolve({ error: `claude agents${account === '2' ? ' (claude2)' : ''}: ${err.message.split('\n')[0]}` });
    const agents = stdout.trim() === '' ? [] : parseAgents(stdout);
    if (!agents) return resolve({ error: `claude agents${account === '2' ? ' (claude2)' : ''} returned unreadable output` });
    resolve({ agents: agents.map((a) => ({ ...a, account })) });
  });
});

/**
 * Poll `claude agents --json --all` every 5s. Emits `agents` broadcasts and folds state into sessions. With ctx.boxes,
 * each connected box is polled on the same timer (boxAgentsPoll); with no boxes, only this box, as before. Each Claude
 * account on this box (services/accounts.ts) keeps its own list of running sessions, so both are asked every round and
 * their records carry the account. Sessions are only reaped from a round where every list came back: a failed list
 * must never make its sessions look ended.
 */
export function startAgentsPoller(ctx: Ctx, intervalMs = 5000, run: AccountAgents = runAccountAgents, ids: () => AccountId[] = () => accounts().map((a) => a.id)): () => void {
  let prev = '';
  let busy = false;
  /** Each account's last list that came back: an account whose list fails this round shows that one, not nothing. */
  const last = new Map<AccountId, Array<AgentRecord & { account: AccountId }>>();
  const boxTick = ctx.boxes ? boxAgentsPoll(ctx.sessions, ctx.boxes, ctx.health) : null;
  const tick = async () => {
    if (boxTick) void boxTick().catch(() => undefined);
    if (busy) return;
    busy = true;
    try {
      const asked = ids();
      const results = await Promise.all(asked.map((id) => run(id)));
      const failed = results.find((r): r is { error: string } => 'error' in r);
      if (failed) ctx.health.lastError = { message: failed.error, at: Date.now() };
      results.forEach((r, i) => { if ('agents' in r) last.set(asked[i], r.agents); });
      if (failed && !results.some((r) => 'agents' in r)) return;
      const agents = asked.flatMap((id) => last.get(id) ?? []);
      ctx.snapshot.agents = agents;
      for (const a of agents) ctx.sessions.applyAgent(a, undefined, a.account);
      if (!failed) ctx.sessions.reapMissing(new Set(agents.filter((a) => a.kind === 'interactive' || ['working', 'blocked'].includes(a.state ?? '')).map((a) => a.sessionId ?? '')));
      const sig = JSON.stringify(agents.map((a) => [a.sessionId, a.state ?? a.status, a.waitingFor, a.account]));
      if (sig !== prev) {
        // Record state transitions of background sessions on the timeline.
        const before = new Map((JSON.parse(prev || '[]') as Array<[string, string]>).map(([s, st]) => [s, st]));
        for (const a of agents) {
          const st = a.state ?? a.status ?? '';
          if (a.kind === 'background' && before.size && before.get(a.sessionId ?? '') !== st) {
            ctx.sessions.ingest({ ts: Date.now(), session_id: a.sessionId ?? '', project: '', agent: 'main', kind: 'agents_state', summary: `Background session "${a.name ?? a.id}" is ${st}${a.waitingFor ? ` (waiting for ${a.waitingFor})` : ''}`, payload: a });
          }
        }
        prev = sig;
        ctx.bus.broadcast({ t: 'agents', agents });
      }
    } finally {
      busy = false;
    }
  };
  void tick();
  const h = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(h);
}
