/** What GET /api/rules-compat answers (server/src/features/rules-compat/service.ts, CompatReport). */
export interface CompatReport {
  project: string;
  agents: { state: string; text: string | null; bytes: number; error?: string };
  claudeMd: { state: string };
  imports: boolean;
  claudeFiles: string[];
  loads: { reads: 'AGENTS.md' | 'CLAUDE.md' | 'both' | 'neither'; line: string };
  trap: boolean;
  settingPresent: boolean;
}
