import { useRef, useState } from 'react';
import { Badge, Button, Dropdown, Field, Option, Spinner, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { summaryLine, type ToolchainCheck } from './toolchain';

/**
 * Check a project's toolchain (slot settings.card, under the feature's switch): pick a project, press Check. It reads the
 * project's toolchain file as text and compares it with what mise has installed on this server. It installs and changes nothing.
 */
export function ToolchainCard() {
  const projects = useApp((s) => s.projects);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ToolchainCheck | null>(null);
  const [copied, setCopied] = useState(false);
  const name = projects.find((p) => p.path === path)?.name ?? '';
  // Each check, and each change of project, gets a number: an answer that arrives after another project was picked is dropped.
  const seq = useRef(0);

  const check = async () => {
    const n = ++seq.current;
    setBusy(true); setError(''); setCopied(false);
    try {
      const r = await api<ToolchainCheck>(`/api/toolchain/check?project=${encodeURIComponent(path)}`);
      if (n === seq.current) setResult(r);
    } catch (e) { if (n === seq.current) { setResult(null); setError((e as Error).message); } } finally { if (n === seq.current) setBusy(false); }
  };
  const copy = async () => {
    if (!result?.fix) return;
    try { await navigator.clipboard.writeText(result.fix); setCopied(true); } catch { setError("Couldn't copy; select the differences above instead."); }
  };

  return (
    <div style={{ display: 'grid', gap: 8 }} role="group" aria-label="Check a project's toolchain" data-testid="toolchain-card">
      <Field label="Check a project's toolchain file" hint="Reads the project's mise.toml and says what this server lacks. Nothing is installed or changed.">
        <div style={{ display: 'flex', gap: 8 }}>
          <Dropdown aria-label="Project to check" placeholder="Pick a project" value={name} selectedOptions={path ? [path] : []} style={{ minWidth: 0, flex: 1 }}
            onOptionSelect={(_, d) => { seq.current++; setPath(d.optionValue ?? ''); setResult(null); setError(''); setBusy(false); }}>
            {projects.map((p) => <Option key={p.path} value={p.path} text={p.name}>{p.name}</Option>)}
          </Dropdown>
          <Button appearance="primary" disabled={!path || busy} aria-label="Check the toolchain" onClick={() => void check()}>{busy ? 'Checking…' : 'Check'}</Button>
        </div>
      </Field>
      {busy && <Spinner size="tiny" />}
      {error && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="toolchain-error">{error}</Text>}
      {result && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="toolchain-result">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Badge appearance="tint" color={result.ok ? 'success' : 'warning'}>{result.ok ? 'Matches' : 'Differs'}</Badge>
            <Text size={200}>{summaryLine(result)}</Text>
          </div>
          {result.tools.map((t) => <Text key={t.name} size={200} style={{ color: t.state === 'missing' ? tokens.colorPaletteMarigoldForeground1 : undefined }} data-testid="toolchain-tool">{t.plain}</Text>)}
          {result.problems.filter((p) => !result.tools.some((t) => t.plain === p)).map((p) => <Text key={p} size={200} style={{ color: tokens.colorPaletteMarigoldForeground1 }} data-testid="toolchain-problem">{p}</Text>)}
          {(result.notes ?? []).map((n) => <Text key={n} size={200} data-testid="toolchain-note">{n}</Text>)}
          {result.fix && <Button size="small" style={{ justifySelf: 'start' }} aria-label="Copy a request for Claude to fix these" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy a fix request for Claude'}</Button>}
        </div>
      )}
    </div>
  );
}
