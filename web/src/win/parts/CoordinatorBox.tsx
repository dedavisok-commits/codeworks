import { Checkbox, Text, tokens } from '@fluentui/react-components';
import type { Settings } from '../../lib/types';

/** The Coordinator box's label, the same in New session, New project and Interview me. */
export const COORDINATOR_LABEL = 'Coordinator: an Opus coordinator you talk to, an Opus main coder that does the coding';
/** The line under it for a session that starts on its work. */
export const COORDINATOR_HINT = 'Talk to an Opus coordinator that only answers you and hands all the work to background agents: an Opus main coder for the coding (it hires its own helpers), cheaper helpers for the rest. Ask questions any time; the coder keeps working unless what you say changes its job. Untick it for a plain session, where Claude does the work itself.';
/** The line under it for a session that starts with an interview: the coordinator asks the questions itself. */
export const COORDINATOR_INTERVIEW_HINT = 'The coordinator asks you the questions and writes the spec itself. When you say build it, an Opus main coder does the coding in the background while you keep talking to the coordinator.';
/** What the Model choice says while Coordinator is ticked. */
export const COORDINATOR_MODEL_NOTE = 'Coordinator sessions run on Opus';

/** Whether a new start's Coordinator box begins ticked: Settings › Start sessions as Coordinator sessions (on by default since 2026-11-22). */
export const coordinatorDefault = (s: Partial<Settings> | null | undefined): boolean => s?.coordinator === true;

/**
 * The Coordinator box with its line. Never greyed out: ticking it picks Opus, and the
 * dialog unticks it when another model is picked. `testId` names the box; its line is `${testId}-hint`.
 */
export function CoordinatorBox({ checked, onChange, testId, interview }: { checked: boolean; onChange: (on: boolean) => void; testId: string; interview?: boolean }) {
  return (
    <div style={{ display: 'grid', gap: 2 }}>
      <Checkbox checked={checked} data-testid={testId} label={COORDINATOR_LABEL} onChange={(_, d) => onChange(!!d.checked)} />
      <Text size={200} data-testid={`${testId}-hint`} style={{ color: tokens.colorNeutralForeground3, marginLeft: 32 }}>
        {interview ? COORDINATOR_INTERVIEW_HINT : COORDINATOR_HINT}
      </Text>
    </div>
  );
}
