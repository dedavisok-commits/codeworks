import { Field, Select } from '@fluentui/react-components';
import { COST_WORDS, INBOUND_WORDS, asInbound, type Inbound } from './mail';

/** The choice of what happens to notes other sessions send: shared by the New session row and the Settings card. `only` limits the choices offered. */
export default function InboundChoice({ value, onChange, label, testId, only }: { value: Inbound; onChange(v: Inbound): void; label: string; testId: string; only?: readonly Inbound[] }) {
  return (
    <Field label={label} hint={`${COST_WORDS} It applies when the session starts. Sessions on another server don't get it.`}>
      <Select root={{ style: { minWidth: 0 } }} value={value} data-testid={testId} onChange={(_, d) => onChange(asInbound(d.value))}>
        {(Object.keys(INBOUND_WORDS) as Inbound[]).filter((k) => !only || only.includes(k)).map((k) => <option key={k} value={k}>{INBOUND_WORDS[k]}</option>)}
      </Select>
    </Field>
  );
}
