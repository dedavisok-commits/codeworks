/** What the Mobile flows routes send (mirrors server/src/features/android-flows/routes.ts). */
export type Outcome = 'passed' | 'failed' | 'could-not-run';
export interface FlowBrief {
  name: string; file: string; bytes: number; valid: boolean; problems: string[]; title: string; app: string | null; steps: string[];
  usesSecrets: string[]; running: boolean;
  last: { outcome: Outcome; endedAt: number; failedStep: number | null; message: string | null } | null;
}
export interface FlowList { project: string; flows: FlowBrief[]; suffix: string; secretsWarning?: string | null }
export interface StepResult { n: number; text: string; status: 'passed' | 'failed' | 'could-not-run' | 'skipped'; message?: string; ms?: number }
export interface RunResult {
  flow: string; app: string; serial: string; startedAt: number; endedAt: number; outcome: Outcome; steps: StepResult[];
  message?: string; failedStep?: number; screenshots: string[];
}

export const OUTCOME_TEXT: Readonly<Record<Outcome, string>> = {
  passed: 'Passed',
  failed: 'Failed',
  'could-not-run': 'Could not run',
};
/** One line under a result: a pass is not a proof, and could-not-run says nothing about the app. */
export function outcomeNote(o: Outcome): string {
  if (o === 'passed') return 'Every step did what the flow said. That is not proof the app is right: a screen that loads slowly can pass or fail by timing.';
  if (o === 'failed') return 'The app did not show what the flow expected. This is in the Error inbox.';
  return 'The phone, adb or the screen could not be used, so there is no verdict on the app. This is not in the Error inbox.';
}
export const STEP_MARK: Readonly<Record<StepResult['status'], string>> = { passed: 'Passed', failed: 'Failed', 'could-not-run': 'Could not run', skipped: 'Not run' };
