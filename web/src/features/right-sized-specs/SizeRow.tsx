import { useState } from 'react';
import { Button, Field, Input, MessageBar, MessageBarBody, Radio, RadioGroup, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { SIZES, isSize, sizeOf } from './sizes';

/**
 * Right-sized specs, in the Interview me dialog (slot interview.row): Quick, Standard or Full with one line under each, and
 * "Start from a spec folder…", which fills the idea box from a Spec Kit or Kiro folder in the project.
 */
export default function SizeRow({ project, idea, setIdea, value, setValue }: SlotProps['interview.row']) {
  const size = sizeOf(value);
  const [folderOpen, setFolderOpen] = useState(false);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const current = SIZES.find((s) => s.id === size)!;

  const load = async () => {
    if (!folder.trim()) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ idea: string; layout: string; files: string[]; truncated: boolean }>('/api/right-sized-specs/read-folder', { body: { project, folder: folder.trim(), room: Math.max(0, 4000 - (idea.trim() ? idea.trimEnd().length + 2 : 0)) } });
      // What was typed stays: the folder's text goes after it.
      setIdea(idea.trim() ? `${idea.trimEnd()}\n\n${r.idea}` : r.idea);
      setMsg({ text: `Read ${r.files.length} file${r.files.length === 1 ? '' : 's'} (${r.files.join(', ')}) ${idea.trim() ? 'after your idea' : 'into your idea'}.${r.truncated ? ' It was longer than the idea box holds, so the end was cut off; Claude reads the whole folder itself.' : ''}` });
      setFolderOpen(false);
    } catch (e) { setMsg({ text: (e as Error).message, bad: true }); } finally { setBusy(false); }
  };

  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="iv-size">
      <Field label="Size" hint={<span data-testid="iv-size-line">{current.line}</span>}>
        <RadioGroup layout="horizontal" value={size} onChange={(_, d) => { if (isSize(d.value)) setValue({ size: d.value }); }} aria-label="Spec size">
          {SIZES.map((s) => <Radio key={s.id} value={s.id} label={s.label} />)}
        </RadioGroup>
      </Field>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="small" appearance="subtle" onClick={() => setFolderOpen((x) => !x)} aria-expanded={folderOpen}>Start from a spec folder…</Button>
        {folderOpen && (
          <>
            <Input size="small" style={{ minWidth: 240 }} value={folder} placeholder="specs/001-contacts or .kiro/specs/contacts" aria-label="Spec folder inside the project"
              onChange={(_, d) => setFolder(d.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void load(); } }} />
            <Button size="small" appearance="primary" disabled={busy || !folder.trim()} onClick={() => void load()}>{busy ? 'Reading…' : 'Use this folder'}</Button>
          </>
        )}
      </div>
      {msg && (msg.bad ? <MessageBar intent="error"><MessageBarBody>{msg.text}</MessageBarBody></MessageBar> : <Text size={200}>{msg.text}</Text>)}
    </div>
  );
}
