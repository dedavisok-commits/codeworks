/** What GET /api/rule-guard answers (server/src/features/rule-guard/routes.ts). */
export type Kind = 'command-words' | 'path-glob' | 'ask';
export type Mode = 'off' | 'dry' | 'enforce';
export type Mark = 'advice' | 'dry' | 'enforced' | 'not-running' | 'off-here';
export type Tool = 'Bash' | 'Monitor' | 'Edit' | 'Write' | 'MultiEdit' | 'NotebookEdit' | 'Read';
export interface Guard {
  id: string; project: string; ruleText: string; kind: Kind; askOn?: 'command' | 'path'; tools: Tool[]; patterns: string[];
  examples: { block: string[]; pass: string[] }; mode: Mode; testedHash: string; createdAt: number; changedAt: number;
  tested: boolean; fired: number; blocked: number; lastFired: number | null; tripped?: number; problem: string;
}
export interface Rule { id: string; text: string; kind: 'section' | 'bullet'; line: number; required: boolean; mark: Mark; guard: Guard | null }
export interface GuardList { project: string; installed: boolean; current: boolean; entryPresent: boolean; missingOn?: string[]; everywhere?: Guard[]; offHere: boolean; namesOnly: string; rules: Rule[]; orphans: Guard[]; max: number }
export interface TestReport { ok: boolean; results: Array<{ example: string; expected: 'refuse' | 'pass'; got: string; ok: boolean }>; around: Array<{ label: string; gotThrough: boolean }>; namesOnly: string }
export interface DraftBody { kind: Kind; askOn?: 'command' | 'path'; tools: Tool[]; patterns: string[]; examples: { block: string[]; pass: string[] } }
