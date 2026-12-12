import { useState } from 'react';
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Text, tokens } from '@fluentui/react-components';
import { ArrowExportLtr16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

/**
 * Right-sized specs, on the finished Interview card (slot interview.finished): Export as… writes the spec as a GitHub Spec Kit
 * or Kiro folder in the project. The CodeWorks spec stays the one copy; the export is made once and not kept in sync.
 */
export default function ExportBlock({ session }: SlotProps['interview.finished']) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const run = async (layout: 'speckit' | 'kiro') => {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ label: string; dir: string; written: string[]; missing: string[]; notes: string[] }>('/api/right-sized-specs/export', { body: { sessionId: session.id, layout } });
      const lack = r.missing.length ? ` The spec had nothing for: ${r.missing.join(', ')}.` : '';
      setMsg({ text: `Written to ${r.dir}/ (${r.written.length} file${r.written.length === 1 ? '' : 's'}) for ${r.label}.${lack}${r.notes.length ? ` ${r.notes.join(' ')}` : ''} It is a starting point, so check it. Your spec here stays the main copy; changes are not copied across.` });
    } catch (e) { setMsg({ text: `Not exported: ${(e as Error).message}`, bad: true }); } finally { setBusy(false); }
  };
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="iv-export">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button icon={<ArrowExportLtr16Regular />} disabled={busy} title="Writes this spec out in the layout another spec tool uses, in a new folder of the project.">Export as…</Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => void run('speckit')}>GitHub Spec Kit (specs/NNN-name)</MenuItem>
              <MenuItem onClick={() => void run('kiro')}>Kiro (.kiro/specs/name)</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <Text size={200} style={{ opacity: 0.75 }}>Makes a new folder; nothing is overwritten.</Text>
      </div>
      {msg && <Text size={200} style={msg.bad ? { color: tokens.colorPaletteRedForeground1 } : undefined} role={msg.bad ? 'alert' : 'status'}>{msg.text}</Text>}
    </div>
  );
}
