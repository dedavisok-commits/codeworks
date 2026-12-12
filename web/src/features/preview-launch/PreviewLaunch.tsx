import { useCallback, useEffect, useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text, makeStyles, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import type { LaunchEntry, LaunchList } from './types';

/**
 * The Dev servers popover of the Preview toolbar, read only. It lists the servers in the project's .claude/launch.json, each
 * with the exact command, the folder, the port and the NAMES of its environment variables (never their values), and a Copy command
 * button. It starts nothing: the person runs the command in a terminal (the Terminal window). Nothing is sent to any port, and the
 * button stays out of sight for a project with no launch file.
 */

const useStyles = makeStyles({
  surface: { display: 'grid', gap: '8px', maxWidth: 'min(520px, 90%)', maxHeight: '70%', overflowY: 'auto', padding: '10px' },
  entry: { display: 'grid', gap: '3px', padding: '6px 8px', background: tokens.colorNeutralBackground2, borderRadius: '6px', fontSize: tokens.fontSizeBase200 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  argv: { margin: 0, paddingLeft: '22px', display: 'grid', gap: '1px' },
});

function Entry({ e }: { e: LaunchEntry }) {
  const s = useStyles();
  const [note, setNote] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(e.copy || e.command); setNote('Copied.'); } catch { setNote("Couldn't copy: select the command above and copy it."); }
  };
  return (
    <div className={s.entry} role="group" aria-label={`Dev server ${e.name}`}>
      <Text weight="semibold" size={200}>{e.name}</Text>
      {e.command && <><Text size={100} className={s.muted}>Command</Text><code className={s.code}>{e.command}</code></>}
      {Array.isArray(e.argv) && e.argv.length > 0 && (
        <>
          <Text size={100} className={s.muted}>The program and its arguments, one per line, exactly as run</Text>
          <ol className={s.argv} aria-label={`What ${e.name} runs, one item per line`}>
            {e.argv.map((a, i) => <li key={i}><code className={s.code}>{typeof a === 'string' ? a : ''}</code></li>)}
          </ol>
        </>
      )}
      <Text size={100} className={s.muted}>
        Runs in {e.cwd === '.' ? 'the project folder' : e.cwd}{e.port ? `, port ${e.port}` : ''}{e.envNames.length ? `, with environment ${e.envNames.join(', ')} (their values are in the file; set them yourself before running)` : ''}.{e.ignored.length ? ` Not read: ${e.ignored.join(', ')}.` : ''}
      </Text>
      {e.problem && <Text size={100}>Can't be used: {e.problem}</Text>}
      {!e.problem && e.command && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button size="small" onClick={() => void copy()}>Copy command</Button>
          {note && <Text size={100} role="status">{note}</Text>}
        </div>
      )}
    </div>
  );
}

export function PreviewLaunch({ session }: SlotProps['preview.button']) {
  const s = useStyles();
  const project = session.cwd;
  const [list, setList] = useState<LaunchList | null>(null);
  const [open, setOpen] = useState(false);
  const read = useCallback(async () => {
    try {
      const r = await api<LaunchList>(`/api/preview-launch?project=${encodeURIComponent(project)}`);
      setList(r && typeof r === 'object' && Array.isArray(r.entries) ? r : null);
    } catch { setList(null); }
  }, [project]);
  useEffect(() => { setList(null); if (project) void read(); }, [project, read]);
  useEffect(() => { if (open) void read(); }, [open, read]);
  if (!list || list.state === 'missing') return null;
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)}>
      <PopoverTrigger disableButtonEnhancement>
        <button type="button" data-testid="preview-launch" title="Dev servers from .claude/launch.json">Dev servers</button>
      </PopoverTrigger>
      <PopoverSurface className={s.surface} aria-label="Dev servers">
        <Text weight="semibold">Dev servers from .claude/launch.json</Text>
        <Text size={100} className={s.muted}>CodeWorks does not start these. Copy a command and paste it in a terminal (the Terminal window); the copy starts with `cd` to the right folder. Nothing is sent to any port.</Text>
        {list.state === 'problem' && <Text size={200} role="alert">{list.why}</Text>}
        {list.entries.length === 0 && list.state === 'ok' && <Text size={200} className={s.muted}>The file lists no servers.</Text>}
        {list.entries.map((e, i) => <Entry key={`${i}:${e.name}`} e={e} />)}
        {list.more ? <Text size={100} className={s.muted}>{list.more} more {list.more === 1 ? 'entry is' : 'entries are'} in the file and not shown.</Text> : null}
      </PopoverSurface>
    </Popover>
  );
}
