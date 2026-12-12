import { useState } from 'react';
import { Field, Input } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { parseCeiling } from './text';

/**
 * A row of the New session dialog (slot newSession.row): "Stop this session after it uses N points of the 5-hour window".
 * Blank adds no ceiling of its own (the account's still applies). Its value goes to the start as parts['fuel-stop'] =
 * { rise }; the server checks it (features/fuel-stop/launch.ts). The box keeps what is typed (a half-typed or wrong
 * number stays visible with its message) and the dialog is handed a value only while the number is good.
 */
export default function SessionRow({ value, setValue }: SlotProps['newSession.row']) {
  const rise = value && typeof value === 'object' ? (value as { rise?: unknown }).rise : undefined;
  const [text, setText] = useState(typeof rise === 'number' ? String(rise) : '');
  const bad = text.trim() !== '' && parseCeiling(text) === null;
  return (
    <Field label="Stop this session after it uses (percentage points of the 5-hour limit)" hint="Optional. Measured as how far your account's percent rises from now, so other sessions on the same account count too and it may stop early. Blank: only the account's ceiling applies." validationState={bad ? 'error' : 'none'} validationMessage={bad ? 'A whole number from 1 to 100.' : undefined}>
      <Input
        type="number" min={1} max={100} value={text} data-testid="fuel-session-rise"
        onChange={(_, d) => { setText(d.value); const n = parseCeiling(d.value); setValue(n === null ? undefined : { rise: n }); }}
      />
    </Field>
  );
}
