import { useEffect, useRef, useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarBody,
  MessageBarTitle, Popover, PopoverSurface, PopoverTrigger, Text, tokens,
} from '@fluentui/react-components';
import { PeopleTeam16Regular, Warning16Filled } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { CwEvent, SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { useFeatureOn } from '../../features/state';
import {
  agoText, answerMates, mateLine, mateName, matesInFolder, useMatesConfirm, type FolderMate, type MateFile, type SessionMates,
} from './folderMates';

/** How often an open New session, or a running worksheet's note, asks again (sessions start, files age out of the hour). */
export const MATES_REFRESH_MS = 30_000;
/** The edit tools (server/src/services/folderMates.ts EDIT_TOOLS): one of these finishing changes a note's file list. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const WHY = "Two sessions in one folder can overwrite each other's changes, or sweep each other's unfinished work into a commit or a stash.";

/** The other sessions running in `folder` (box `box`; '' for this server), asked again every MATES_REFRESH_MS. */
export function useFolderMates(folder: string, box: string): FolderMate[] {
  const [mates, setMates] = useState<FolderMate[]>([]);
  useEffect(() => {
    setMates([]);
    if (!folder) return;
    let live = true;
    const load = () => { void matesInFolder(folder, box || undefined).then((m) => { if (live) setMates(m); }); };
    load();
    const h = setInterval(load, MATES_REFRESH_MS);
    return () => { live = false; clearInterval(h); };
  }, [folder, box]);
  return mates;
}

/** New session's warning: who else is running in the folder picked. Nothing when nobody is. */
export function FolderMatesNotice({ mates }: { mates: FolderMate[] }) {
  // Own-copy sessions (feature own-copies): its row in this dialog gives the new session a copy of its own instead.
  const copies = useFeatureOn('own-copies');
  if (!mates.length) return null;
  return (
    <MessageBar intent="warning" layout="multiline" data-testid="ns-mates">
      <MessageBarBody>
        <MessageBarTitle>{mates.length === 1 ? 'Another session is running in this folder' : `${mates.length} other sessions are running in this folder`}</MessageBarTitle>
        {mates.map((m) => <div key={m.id} data-testid="ns-mate">{mateLine(m)}</div>)}
        <div style={{ marginTop: 4 }}>{WHY} You can still start it: tell the sessions about each other, or pick another folder.</div>
        {copies && <div style={{ marginTop: 4 }} data-testid="ns-mates-copy">Or tick <b>Work in its own copy</b> below: the new session then works in a copy of the project on its own branch, apart from the others.</div>}
      </MessageBarBody>
    </MessageBar>
  );
}

/** Resume's question (folderMates.ts › confirmMates). Mounted once, by the main window's shell. */
export function MatesConfirmHost() {
  const ask = useMatesConfirm((s) => s.ask);
  useEffect(() => {
    useMatesConfirm.setState((s) => ({ hosts: s.hosts + 1 }));
    return () => { useMatesConfirm.setState((s) => ({ hosts: s.hosts - 1 })); answerMates(false); };
  }, []);
  if (!ask) return null;
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) answerMates(false); }}>
      <DialogSurface data-testid="mates-confirm">
        <DialogBody>
          <DialogTitle>{ask.mates.length === 1 ? 'Another session is running in that folder' : `${ask.mates.length} other sessions are running in that folder`}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 6 }}>
            {ask.mates.map((m) => <Text key={m.id} data-testid="mates-confirm-line">{mateLine(m)}</Text>)}
            <Text>{WHY}</Text>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => answerMates(false)}>Cancel</Button>
            <Button appearance="primary" onClick={() => answerMates(true)}>Resume anyway</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const running = (v: SessionView) => v.status !== 'done' && v.status !== 'failed';
const editDone = (e: CwEvent | undefined) => !!e && e.kind === 'post_tool_use' && EDIT_TOOLS.has(String((e.payload as { tool_name?: unknown } | null)?.tool_name ?? ''));

function FileList({ files, total, both, testId }: { files: MateFile[]; total: number; both: Set<string>; testId: string }) {
  if (!files.length) return <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>No file changes in the last hour.</Text>;
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }} data-testid={testId}>
      {files.map((f) => (
        <li key={f.path} data-both={both.has(f.path) || undefined} title={f.path}>
          <span style={{ fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' }}>{f.shown}</span>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginLeft: 6 }}>{agoText(f.at)}</Text>
          {both.has(f.path) && <Badge size="small" color="warning" appearance="filled" style={{ marginLeft: 6 }}>both</Badge>}
        </li>
      ))}
      {total > files.length && <li style={{ listStyle: 'none', color: tokens.colorNeutralForeground3 }}>…and {total - files.length} more</li>}
    </ul>
  );
}

/**
 * A running worksheet's "Also here" note (at the right of the worksheet tabs): the other sessions running in this
 * session's folder. Clicking it lists the files each of them, and this session, changed in the last hour, marking
 * "both" on any file this session and another one changed. Nothing shows while the session is alone in its folder.
 */
export function AlsoHere({ session, label }: { session: SessionView; label: string }) {
  const [data, setData] = useState<SessionMates | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = session.id;
  const last = useApp((s) => s.events.at(-1));
  // Which sessions are running where: a session starting, ending or moving asks again.
  const where = useApp((s) => s.sessions.filter(running).map((x) => `${x.id}@${x.host ?? ''}:${x.cwd}`).sort().join('|'));
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    api<SessionMates>(`/api/sessions/${encodeURIComponent(id)}/mates`)
      .then((r) => { if (live) setData(r && Array.isArray(r.mates) ? r : null); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [id, where, tick]);
  useEffect(() => { const h = setInterval(() => setTick((n) => n + 1), MATES_REFRESH_MS); return () => clearInterval(h); }, []);
  // A file change (in any session: it may be one of the others) asks again, a moment later so a burst asks once.
  useEffect(() => {
    if (!editDone(last)) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setTick((n) => n + 1), 1500);
  }, [last]);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!data || !data.mates.length) return null;
  const both = new Set(data.both);
  const names = data.mates.map(mateName);
  return (
    <Popover positioning="above-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Button size="small" appearance="subtle" data-testid="also-here" icon={both.size ? <Warning16Filled style={{ color: tokens.colorPaletteDarkOrangeForeground1 }} /> : <PeopleTeam16Regular />}
          style={{ alignSelf: 'center', marginLeft: 'auto', flexShrink: 0, whiteSpace: 'nowrap', fontWeight: 400 }}
          title={`Other sessions running in this folder: ${names.join(', ')}`}>
          {`Also here: ${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ''}${both.size ? ` · ${both.size} ${both.size === 1 ? 'file' : 'files'} both changed` : ''}`}
        </Button>
      </PopoverTrigger>
      <PopoverSurface style={{ width: 560, maxWidth: 'calc(90vw / var(--cw-scale, 1))', maxHeight: 'calc(60dvh / var(--cw-scale, 1))', overflowY: 'auto' }} data-testid="also-here-details">
        <div style={{ display: 'grid', gap: 10 }}>
          <Text weight="semibold">Also in this folder</Text>
          <Text size={200}>{WHY} The files each one changed in the last hour{both.size ? '; "both" marks a file this session changed too' : ''}:</Text>
          {data.mates.map((m) => (
            <div key={m.id} style={{ display: 'grid', gap: 4 }} data-testid="also-here-mate">
              <Text weight="semibold">{mateLine(m)}</Text>
              <FileList files={m.files} total={m.fileCount} both={both} testId="also-here-files" />
            </div>
          ))}
          <div style={{ display: 'grid', gap: 4, borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: 8 }}>
            <Text weight="semibold">This session ({label})</Text>
            <FileList files={data.mine} total={data.mineCount} both={both} testId="also-here-mine" />
          </div>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Only changes Claude made with its edit tools count; a file changed by a command it ran isn't seen.</Text>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
