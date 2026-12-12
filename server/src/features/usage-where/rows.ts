import { CODEWORKS_SERVERS } from '../../lib/askClaudeText.js';
import type { BreakdownRow } from '../../services/contextGauge.js';
import type { ServerInfo, UseCount } from '../../services/sessionTools.js';
import type { SlotUsage } from '../../services/tokenUsage.js';

/**
 * Where a session's usage went: small checkers, each turning figures CodeWorks already keeps into rows of "what is
 * using room, how much, and what to do about it". Pure functions of their inputs (no files, no clock but `now`), so the
 * tests give them invented figures. Everything is approximate and advisory: a row never runs anything, and a fix is a command
 * to read (and copy), never one CodeWorks types. No prices and no money anywhere: figures are tokens and shares.
 */

export type RowKind = 'rules' | 'connector-tools' | 'skills' | 'agents' | 'connector-unused' | 'connector-quiet' | 'plugin-unused' | 'cache-cold' | 'self-started';

export interface WhereFix {
  /** A command to read and copy, shown first; null when the change is made somewhere else (the words say where). */
  command: string | null;
  /** What it does and what to know before doing it. */
  note: string;
}
export interface WhereRow {
  id: string;
  kind: RowKind;
  title: string;
  /** One plain sentence. */
  text: string;
  /** About how many tokens; null when the row has none to give. */
  tokens: number | null;
  /** Percent (0 to 100, one decimal) of `basis`; null when there is nothing to divide by. Shares can overlap. */
  share: number | null;
  /** What the share is a share of, in words. */
  basis: string;
  /** How far back the row looks, in words. */
  lookedBack: string;
  fix: WhereFix | null;
}

const KB = 1000;
export const DAY = 86_400_000;
export const SLOT = 300_000;
/** A gap this long between two busy 5-minute slots is a cold cache on a subscription (its cache lasts an hour). */
export const COLD_GAP_MS = 65 * 60_000;
/** Cache writes in the first slot after the gap must be at least this many tokens to count as a rebuild. */
export const REBUILD_MIN = 20 * KB;
/** A busy stretch with no stop event on record before it counts as self-started when it starts this long after the last typed prompt is a turn the session started itself. */
export const PROMPT_WINDOW_MS = 10 * 60_000;
/** Fewest self-started stretches before it is worth a row. */
export const SELF_MIN = 3;
/** A connector is "quiet" when its calls are under 1 in 20 tool calls, with at least 40 tool calls in all. */
export const QUIET_OF = 20;
export const QUIET_MIN_CALLS = 40;

/** A name that is safe to put in a command a person copies (no spaces, quotes or shell characters). */
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,79}$/;
export const safeName = (s: string): boolean => SAFE.test(s);

const round1 = (n: number) => Math.round(n * 10) / 10;
export const approx = (n: number): number => (n >= 10 * KB ? Math.round(n / KB) * KB : n >= KB ? Math.round(n / 100) * 100 : Math.round(n / 10) * 10);
export const tokensText = (n: number): string => `about ${approx(n).toLocaleString('en-US')} tokens`;

const inUse = (rows: BreakdownRow[]): number => rows.reduce((a, r) => (r.kind === 'free' || r.kind === 'buffer' || r.kind === 'deferred' || /free space|buffer/i.test(r.name) ? a : a + r.tokens), 0);

/** Rules, connector tools, skills and agents, from the /context rows the bridge mod reported. */
export function contextRows(rows: BreakdownRow[] | null): WhereRow[] {
  if (!rows?.length) return [];
  const used = inUse(rows);
  const share = (n: number) => (used > 0 ? round1((n / used) * 100) : null);
  const sum = (test: (n: string) => boolean) => rows.filter((r) => r.kind !== 'free' && r.kind !== 'buffer' && r.kind !== 'deferred' && test(r.name.toLowerCase())).reduce((a, r) => a + r.tokens, 0);
  const basis = 'what is in the context window now';
  const lookedBack = "this session's last /context reading";
  const out: WhereRow[] = [];
  const memory = sum((n) => n.includes('memory'));
  if (memory > 0) out.push({
    id: 'rules', kind: 'rules', title: 'Rules and memory files',
    text: `Your rules and memory files take ${tokensText(memory)} on every request.`,
    tokens: memory, share: share(memory), basis, lookedBack,
    fix: { command: '/memory', note: 'Opens the files Claude loads. Long rules cost room on every request; moving what is rarely needed into a file Claude reads only when asked saves it. The Rules & memory window shows the same files.' },
  });
  const mcp = sum((n) => n.includes('mcp'));
  if (mcp > 0) out.push({
    id: 'connector-tools', kind: 'connector-tools', title: 'Connector tools',
    text: `Connectors (MCP servers) put ${tokensText(mcp)} of tool descriptions in every request.`,
    tokens: mcp, share: share(mcp), basis, lookedBack,
    fix: { command: '/mcp', note: 'Lists the connectors this session has. The rows below name the ones that were never or rarely used here.' },
  });
  const skills = sum((n) => n.includes('skill'));
  if (skills > 0) out.push({
    id: 'skills', kind: 'skills', title: 'Skills',
    text: `The skills list takes ${tokensText(skills)} in every request.`,
    tokens: skills, share: share(skills), basis, lookedBack,
    fix: { command: '/skill-doctor', note: 'Reports skills that are never used, so they can be removed.' },
  });
  const agents = sum((n) => n.includes('agent'));
  if (agents > 0) out.push({
    id: 'agents', kind: 'agents', title: 'Custom agents',
    text: `The custom agents list takes ${tokensText(agents)} in every request.`,
    tokens: agents, share: share(agents), basis, lookedBack,
    fix: { command: '/agents', note: 'Lists the agents, where unused ones can be removed.' },
  });
  return out;
}

/** The plugin an `mcp__plugin_<plugin>_<server>__` connector belongs to, matched against the plugins Claude Code lists. */
function pluginOfServer(serverName: string, plugins: string[]): string | null {
  const m = /^plugin_(.+)$/.exec(serverName);
  if (!m) return null;
  const norm = (s: string) => s.replace(/[^A-Za-z0-9]/g, '_');
  for (const p of plugins) if (m[1] === norm(p) || m[1].startsWith(`${norm(p)}_`)) return p;
  return null;
}

export interface UseInputs {
  servers: ServerInfo[];
  skillsUsed: UseCount[];
  agentsUsed: UseCount[];
  builtinUsed: UseCount[];
  inventory: { plugins: Array<{ name: string }> } | null;
  /** Tokens each connector's tools take, when the /context rows name it (matched on its label). */
  contextRows: BreakdownRow[] | null;
}

function serverTokens(s: ServerInfo, rows: BreakdownRow[] | null): number | null {
  if (!rows) return null;
  const label = s.label.toLowerCase();
  const hit = rows.filter((r) => r.name.toLowerCase().includes(label) || r.name.toLowerCase().includes(s.name.toLowerCase()));
  return hit.length ? hit.reduce((a, r) => a + r.tokens, 0) : null;
}

/** Connectors never or rarely used here, and plugins that did nothing here. "In this session" only: another session may use them. */
export function useRows(u: UseInputs): WhereRow[] {
  const out: WhereRow[] = [];
  const pluginNames = (u.inventory?.plugins ?? []).map((p) => p.name).filter((n) => typeof n === 'string');
  const totalCalls = u.builtinUsed.reduce((a, x) => a + x.calls, 0) + u.servers.reduce((a, s) => a + s.calls, 0);
  const used = inUse(u.contextRows ?? []);
  const share = (n: number | null) => (n !== null && used > 0 ? round1((n / used) * 100) : null);
  const lookedBack = "this session's transcript (Claude Code deletes old ones after 30 days by default)";
  const basis = 'what is in the context window now';
  const fixFor = (s: ServerInfo): WhereFix | null => {
    if (s.kind === 'claude.ai') return { command: null, note: 'Connectors from claude.ai are switched off at claude.ai/settings/connectors. That changes them for every session on the account.' };
    if (s.kind === 'plugin') {
      const p = pluginOfServer(s.name, pluginNames);
      if (!p || !safeName(p)) return { command: null, note: "This connector comes from a plugin; switching the plugin off in Claude Code's /plugin list removes it. A plugin that carries a connector makes the session read the whole conversation again when it changes, so do it between tasks." };
      return { command: `claude plugin disable ${p}`, note: `Switches the plugin ${p} off. A plugin that carries a connector makes the session read the whole conversation again when it changes, so do it between tasks. Look at the project's other sessions first: one of them may use it.` };
    }
    if (!safeName(s.name)) return { command: null, note: "Remove it from Claude Code's /mcp list." };
    return { command: `claude mcp remove ${s.name}`, note: 'Removes the connector from the settings it was added to. A connector changed mid-conversation makes the session read the whole conversation again, so do it between tasks. Another session may use it. If its tools are loaded on demand it costs little room, and removing it saves little.' };
  };
  for (const s of u.servers) {
    if (CODEWORKS_SERVERS.includes(s.name)) continue; // CodeWorks' own bridge: its tools are used by the hooks, not by Claude's calls
    if (s.status === 'failed' || s.status === 'configured' || s.tools.length === 0) continue; // not loaded here: it takes no room
    const tokens = serverTokens(s, u.contextRows);
    if (s.calls === 0) {
      out.push({
        id: `connector-unused:${s.name}`, kind: 'connector-unused', title: `Connector ${s.label}`,
        text: `${s.label} is loaded with ${s.tools.length} tool${s.tools.length === 1 ? '' : 's'} and has not been called in this session.${tokens ? ` Its tools take ${tokensText(tokens)} in every request.` : ''}`,
        tokens, share: share(tokens), basis, lookedBack, fix: fixFor(s),
      });
    } else if (totalCalls >= QUIET_MIN_CALLS && s.calls * QUIET_OF < totalCalls) {
      out.push({
        id: `connector-quiet:${s.name}`, kind: 'connector-quiet', title: `Connector ${s.label}`,
        text: `${s.label} was called ${s.calls} time${s.calls === 1 ? '' : 's'} in ${totalCalls} tool calls.${tokens ? ` Its tools take ${tokensText(tokens)} in every request.` : ''}`,
        tokens, share: share(tokens), basis, lookedBack, fix: fixFor(s),
      });
    }
  }
  const usedPrefixes = new Set<string>();
  for (const x of [...u.skillsUsed, ...u.agentsUsed]) { const i = x.name.indexOf(':'); if (i > 0) usedPrefixes.add(x.name.slice(0, i)); }
  const norm = (s: string) => s.replace(/[^A-Za-z0-9]/g, '_');
  for (const name of pluginNames) {
    if (usedPrefixes.has(name) || CODEWORKS_SERVERS.includes(name)) continue;
    const mine = u.servers.filter((s) => pluginOfServer(s.name, [name]) === name);
    if (mine.some((s) => s.calls > 0)) continue;
    const hasConnector = mine.length > 0 || u.servers.some((s) => s.name.startsWith(`plugin_${norm(name)}_`));
    out.push({
      id: `plugin-unused:${name}`, kind: 'plugin-unused', title: `Plugin ${name}`,
      text: `The plugin ${name} is loaded and none of its skills, agents or connectors were used in this session. It may still serve commands or hooks.`,
      tokens: null, share: null, basis, lookedBack,
      fix: safeName(name)
        ? { command: `claude plugin disable ${name}`, note: hasConnector ? `Switches ${name} off. It carries a connector, so the session reads the whole conversation again when it changes: do it between tasks. Another session of the project may use it.` : `Switches ${name} off. It carries only skills, so this does not force a re-read of the conversation. Another session of the project may use it.` }
        : { command: null, note: "Switch it off in Claude Code's /plugin list." },
    });
  }
  return out;
}

const fresh = (v: SlotUsage) => v.input + v.cacheWrite + v.output;

/** Cache rebuilds after a gap of an hour or more, from the 5-minute slots. Reliable only for the hour-long case. */
export function cacheRow(slots: Map<number, SlotUsage>, now: number): WhereRow | null {
  const busy = [...slots].filter(([, v]) => fresh(v) + v.cacheRead > 0).sort((a, b) => a[0] - b[0]);
  if (busy.length < 2) return null;
  let rebuilds = 0, written = 0, total = 0;
  for (const [, v] of busy) total += fresh(v);
  for (let i = 1; i < busy.length; i++) {
    const gap = busy[i][0] - busy[i - 1][0] - SLOT;
    if (gap >= COLD_GAP_MS && busy[i][1].cacheWrite >= REBUILD_MIN) { rebuilds++; written += busy[i][1].cacheWrite; }
  }
  if (!rebuilds) return null;
  const days = Math.max(1, Math.round((now - busy[0][0]) / DAY));
  return {
    id: 'cache-cold', kind: 'cache-cold', title: 'Cache gone cold after breaks',
    text: `The session's saved context went cold ${rebuilds} time${rebuilds === 1 ? '' : 's'} after a break of an hour or more: ${tokensText(written)} written again.`,
    tokens: written, share: total > 0 ? round1((written / total) * 100) : null,
    basis: "this session's new tokens (input, cache writes and output) in the days looked at",
    lookedBack: `the last ${Math.min(8, days)} day${days === 1 ? '' : 's'} of 5-minute readings (8 days at most); a break shorter than an hour cannot be told from normal work, so only hour-long breaks count`,
    fix: { command: null, note: 'A cache that has gone cold is rebuilt at the first message after a break, which costs room. Coming back sooner, or ending a long task with a handoff and starting fresh, avoids rebuilding a long conversation.' },
  };
}

/** Busy stretches that began with no typed prompt just before them: loops, check-ins, messages from other sessions. */
export function selfStartedRow(slots: Map<number, SlotUsage>, prompts: number[], stops: number[], now: number): WhereRow | null {
  if (!prompts.length) return null; // no prompt record to compare with: say nothing rather than call everything self-started
  const firstPrompt = Math.min(...prompts);
  const busy = [...slots].filter(([slot, v]) => slot + SLOT >= firstPrompt && fresh(v) > 0).sort((a, b) => a[0] - b[0]);
  if (!busy.length) return null;
  const sorted = [...prompts].sort((a, b) => a - b);
  const stopped = [...stops].sort((a, b) => a - b);
  // Typed when a prompt came after the last stop before the stretch (the turn it began); with no stop on record before it, within the 10 minutes before.
  const typedBefore = (t: number) => {
    const lastStop = stopped.filter((x) => x <= t).at(-1);
    const from = lastStop !== undefined ? lastStop : t - PROMPT_WINDOW_MS;
    return sorted.some((p) => p > from && p <= t + SLOT);
  };
  let stretches = 0, selfStarted = 0, tokens = 0, total = 0, startedAt = 0, startTokens = 0, lastSlot = 0;
  const close = () => { if (startedAt && !typedBefore(startedAt)) { selfStarted++; tokens += startTokens; } };
  for (const [slot, v] of busy) {
    const n = fresh(v);
    total += n;
    if (!startedAt || slot - lastSlot > SLOT) { close(); stretches++; startedAt = slot; startTokens = 0; }
    startTokens += n;
    lastSlot = slot;
  }
  close();
  if (selfStarted < SELF_MIN) return null;
  const days = Math.max(1, Math.round((now - busy[0][0]) / DAY));
  return {
    id: 'self-started', kind: 'self-started', title: 'Woke by itself',
    text: `The session got to work ${selfStarted} time${selfStarted === 1 ? '' : 's'} with no prompt typed since the session last stopped (out of ${stretches} busy stretches): ${tokensText(tokens)} of new tokens.`,
    tokens, share: total > 0 ? round1((tokens / total) * 100) : null,
    basis: "this session's new tokens (input, cache writes and output) in the days looked at",
    lookedBack: `from the first prompt CodeWorks recorded, at most ${Math.min(8, days)} day${days === 1 ? '' : 's'}; a loop's firing may itself be recorded as a prompt and then does not show here`,
    fix: { command: null, note: 'Asking Claude "what loops or scheduled tasks are running in this session?" shows them. Stopping a loop is done in the session.' },
  };
}

const order = (a: WhereRow, b: WhereRow) => (b.share ?? -1) - (a.share ?? -1) || (b.tokens ?? -1) - (a.tokens ?? -1) || a.id.localeCompare(b.id);
export const ranked = (rows: WhereRow[]): WhereRow[] => [...rows].sort(order);
