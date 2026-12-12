import { redact } from '../../services/stepDetail.js';

/**
 * What the Accessibility check keeps of axe-core's answer. The page ran axe and cut its own answer (run.ts RUNNER), but
 * that answer came from the page's side, so it is read here as data: shapes checked, every string cut to a length first, then
 * masked (whole lines), rows capped. Nothing here runs a regex over text longer than the caps below.
 */

/** The rule sets axe runs: WCAG 2.0 and 2.1 level A and AA, and 2.2 level AA. */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] as const;

export const MAX_RULES = 60;
export const MAX_NODES = 10;
export const HTML_MAX = 200;
export const TARGET_MAX = 200;
export const MESSAGE_MAX = 300;
/** The most characters of the page's answer that are read at all. */
export const RAW_MAX = 1_500_000;

export const IMPACTS = ['critical', 'serious', 'moderate', 'minor'] as const;
export type Impact = (typeof IMPACTS)[number];

export interface A11yNode { target: string; html: string; message: string }
export interface A11yIssue {
  rule: string;
  impact: Impact | null;
  help: string;
  description: string;
  helpUrl: string;
  /** WCAG / best-practice tags, e.g. wcag143. */
  tags: string[];
  /** How many elements break it (nodes shows at most MAX_NODES). */
  count: number;
  nodes: A11yNode[];
}
export interface A11yResult {
  axeVersion: string;
  /** Broken rules: a problem axe is sure of. */
  violations: A11yIssue[];
  /** axe could not decide: a person must look. */
  needsReview: A11yIssue[];
  /** True when rules or elements were left out to stay under the caps. */
  truncated: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
/** Cut first, then mask: whole lines, so half a secret can't survive the cut. */
const safe = (v: unknown, max: number): string => redact(str(v, max)).replace(/\s+/g, ' ').trim();

const IMPACT_ORDER: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const orderOf = (i: Impact | null) => (i ? IMPACT_ORDER[i] : 4);

function issues(list: unknown, state: { truncated: boolean }): A11yIssue[] {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_RULES) state.truncated = true;
  const out: A11yIssue[] = [];
  for (const v of list.slice(0, MAX_RULES)) {
    if (!isObj(v)) continue;
    const rule = str(v.id, 80).replace(/[^\w-]/g, '');
    if (!rule) continue;
    const impact = (IMPACTS as readonly unknown[]).includes(v.impact) ? (v.impact as Impact) : null;
    const nodesIn = Array.isArray(v.nodes) ? v.nodes : [];
    const count = typeof v.count === 'number' && Number.isFinite(v.count) ? Math.max(0, Math.min(1_000_000, Math.floor(v.count))) : nodesIn.length;
    if (count > MAX_NODES) state.truncated = true;
    const nodes: A11yNode[] = [];
    for (const n of nodesIn.slice(0, MAX_NODES)) {
      if (!isObj(n)) continue;
      nodes.push({ target: safe(n.target, TARGET_MAX), html: safe(n.html, HTML_MAX), message: safe(n.message, MESSAGE_MAX) });
    }
    const helpUrl = str(v.helpUrl, 300);
    out.push({
      rule, impact, help: safe(v.help, 200), description: safe(v.description, 300),
      helpUrl: /^https:\/\/dequeuniversity\.com\//.test(helpUrl) ? helpUrl : '',
      tags: (Array.isArray(v.tags) ? v.tags : []).slice(0, 8).map((t) => str(t, 30).replace(/[^\w-]/g, '')).filter(Boolean),
      count, nodes,
    });
  }
  return out.sort((a, b) => orderOf(a.impact) - orderOf(b.impact) || b.count - a.count || (a.rule < b.rule ? -1 : 1));
}

/** The page's answer (a JSON string, or the parsed value) turned into the trimmed result. Throws an Error with a plain message when it is not axe's answer. */
export function trimAxe(raw: unknown): A11yResult {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > RAW_MAX) throw new Error("The page's answer was too large to read.");
    try { v = JSON.parse(raw); } catch { throw new Error("The page's answer could not be read."); }
  }
  if (!isObj(v)) throw new Error("The page's answer could not be read.");
  const state = { truncated: false };
  return {
    axeVersion: str(v.version, 20).replace(/[^\w.-]/g, ''),
    violations: issues(v.violations, state),
    needsReview: issues(v.incomplete, state),
    truncated: state.truncated,
  };
}
