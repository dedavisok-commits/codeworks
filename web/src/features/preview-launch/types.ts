/** What GET /api/preview-launch answers (server/src/features/preview-launch/routes.ts). */
export interface LaunchEntry {
  name: string;
  /** The program and each argument, one item each, exactly as they would be run (older servers leave it out). */
  argv?: string[];
  command: string; copy: string; cwd: string; port: number | null; url: string | null; autoPort: boolean; envNames: string[]; ignored: string[]; problem: string | null;
}
export interface LaunchList { project: string; state: 'missing' | 'ok' | 'problem'; why: string | null; version: string | null; more?: number; entries: LaunchEntry[] }
