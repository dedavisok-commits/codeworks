import { Checkbox, Text, tokens } from '@fluentui/react-components';

/** The guided first project in New project (slot newProject.row): a small broken page and a first message. Off to begin with. */
export function FirstProjectRow({ value, setValue }: { root: string; name: string; value: unknown; setValue(v: unknown): void }) {
  const on = !!value && (value as { first?: unknown }).first === true;
  return (
    <div data-testid="first-project-row">
      <Checkbox checked={on} onChange={(_, d) => setValue(d.checked ? { first: true } : undefined)} label="Guided first project (a small web page with one bug to fix)" />
      {on && <Text size={200} style={{ display: 'block', color: tokens.colorNeutralForeground3 }}>Adds the page's files and a first message that asks you one question, then fixes the page and shows it in Preview. Needs Python 3 on the server.</Text>}
    </div>
  );
}
