import { Dropdown, Field, Option, Text, tokens } from '@fluentui/react-components';
import { PRESET_CHOICES, type ToolchainPick } from './toolchain';

const NONE = '';

/**
 * Toolchain (slot newProject.row): a ready-made mise.toml for the new project's first commit, or none. Defaults to none. The
 * choice is a preset id; the server holds the text, so what is written is exactly the preset (plain tool versions, no code).
 */
export function ToolchainRow({ value, setValue }: { root: string; name: string; value: unknown; setValue(v: unknown): void }) {
  const pick = (value ?? undefined) as ToolchainPick | undefined;
  const chosen = PRESET_CHOICES.find((p) => p.id === pick?.preset);
  return (
    <div data-testid="toolchain-row">
      <Field label="Toolchain" hint="A mise.toml in the project says which language versions it uses, so every server gets the same ones. None writes nothing.">
        <Dropdown aria-label="Toolchain" value={chosen?.label ?? 'None'} selectedOptions={[chosen?.id ?? NONE]} style={{ minWidth: 0, width: '100%' }}
          onOptionSelect={(_, d) => setValue(d.optionValue ? { preset: d.optionValue } satisfies ToolchainPick : undefined)}>
          <Option value={NONE}>None</Option>
          {PRESET_CHOICES.map((p) => <Option key={p.id} value={p.id}>{p.label}</Option>)}
        </Dropdown>
      </Field>
      {chosen && <Text size={200} style={{ display: 'block', color: tokens.colorNeutralForeground3, marginTop: 4 }} data-testid="toolchain-note">
        Writes mise.toml (with a lock file setting) in the first commit and a line about it in the project's CLAUDE.md. mise installs the versions when you run <code>mise install</code> in the project.
      </Text>}
    </div>
  );
}
