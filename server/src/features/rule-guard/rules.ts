import crypto from 'node:crypto';
import { parseSections } from '../../services/newProject.js';

/**
 * The rules of a CLAUDE.md as the Rules & memory window lists them: each "## " section (named by its heading; the whole section is its
 * identity) and each top-level bullet outside a code block. A rule's id is a hash of its text, so a rule that is edited is a different
 * rule: a guard drafted for the old words is then shown as "rule changed since the guard was drafted".
 */
export const MAX_RULES = 300;
export const MAX_RULE_TEXT = 300;
export interface Rule { id: string; text: string; kind: 'section' | 'bullet'; line: number; required: boolean; hash: string }

export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const ruleHash = (s: string) => sha(s.replace(/\s+/g, ' ').trim());

export function rulesOf(md: string): Rule[] {
  const text = md.slice(0, 256 * 1024);
  const out: Rule[] = [];
  const seen = new Set<string>();
  const add = (r: Omit<Rule, 'id' | 'hash'>, basis: string) => {
    const hash = ruleHash(basis);
    if (seen.has(hash) || out.length >= MAX_RULES) return;
    seen.add(hash);
    out.push({ ...r, id: hash.slice(0, 12), hash });
  };
  const lines = text.split('\n');
  const lineOfHeading = (title: string, from: number) => { for (let i = from; i < lines.length; i++) if (lines[i].startsWith('## ') && lines[i].slice(3).trim() === title) return i; return -1; };
  let at = 0;
  for (const s of parseSections(text)) {
    const i = lineOfHeading(s.title, at);
    if (i >= 0) at = i + 1;
    add({ text: s.title.slice(0, MAX_RULE_TEXT), kind: 'section', line: i + 1, required: s.required }, s.text);
  }
  let fence = false;
  lines.forEach((l, i) => {
    if (l.trimStart().startsWith('```')) { fence = !fence; return; }
    if (fence) return;
    const m = /^[-*] +(\S.*)$/.exec(l.slice(0, 1200));
    if (!m || m[1].length < 12) return;
    add({ text: m[1].replace(/\s+/g, ' ').trim().slice(0, MAX_RULE_TEXT), kind: 'bullet', line: i + 1, required: false }, m[1]);
  });
  return out;
}
