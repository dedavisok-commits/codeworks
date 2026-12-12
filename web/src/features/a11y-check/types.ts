/** What POST /api/a11y-check answers (server/src/features/a11y-check/axe.ts and run.ts). */
export type Impact = 'critical' | 'serious' | 'moderate' | 'minor';
export interface A11yNode { target: string; html: string; message: string }
export interface A11yIssue {
  rule: string; impact: Impact | null; help: string; description: string; helpUrl: string; tags: string[]; count: number; nodes: A11yNode[];
}
export interface A11yReport {
  project: string; url: string; finalUrl: string; title: string; checkedAt: string; axeVersion: string;
  violations: A11yIssue[]; needsReview: A11yIssue[]; truncated: boolean; notes: string[];
}
/** A web server Preview's Detected ports lists (GET /api/preview/ports), the part used here. */
export interface PortChoice { port: number; title: string; own?: boolean; projectPath?: string }
