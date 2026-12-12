import { useEffect, useRef, useState } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarActions, MessageBarBody, MessageBarTitle,
  Spinner, Text, Textarea,
} from '@fluentui/react-components';
import { Save20Regular } from '@fluentui/react-icons';
import { api, ApiError } from '../../lib/api';
import { API, type FileResp } from './types';
import { sha256Hex } from './lib';
import { MONO, errText, useUi } from './ui';

/**
 * Edit one skill or agent file (only ~/.claude/{skills,agents} or a project's .claude/{skills,agents}; the server
 * checks). Save sends the version the text was loaded at (baseHash); if the file changed on disk in the meantime the
 * server refuses, and the owner chooses: load the disk version, or save his text over it. The server keeps a .bak.
 */
export default function FileEditor({ kind, path, name, onClose }: { kind: 'skill' | 'agent'; path: string; name: string; onClose: (saved: boolean) => void }) {
  const s = useUi();
  const [text, setText] = useState('');
  const [orig, setOrig] = useState('');
  const [base, setBase] = useState('');
  const [realPath, setRealPath] = useState(path);
  const [state, setState] = useState<'loading' | 'ready' | 'load-error' | 'saving' | 'conflict'>('loading');
  const [error, setError] = useState('');
  const [savedAt, setSavedAt] = useState(0);
  const [saved, setSaved] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const fileUrl = `${API.claude}/file?kind=${kind}&path=${encodeURIComponent(path)}`;
  const load = async (keepText: boolean) => {
    const r = await api<FileResp>(fileUrl);
    if (!r || typeof r !== 'object' || typeof r.content !== 'string') throw new Error('The server sent no file content.');
    const hash = typeof r.hash === 'string' && r.hash ? r.hash : await sha256Hex(r.content);
    if (!live.current) return r;
    setBase(hash); setOrig(r.content); setRealPath(r.path || path);
    if (!keepText) setText(r.content);
    return r;
  };
  useEffect(() => {
    load(false).then(() => live.current && setState('ready')).catch((e) => { if (live.current) { setError(errText(e)); setState('load-error'); } });
  }, [fileUrl]);

  const save = async (baseHash: string) => {
    setState('saving'); setError('');
    try {
      const r = await api<{ ok: boolean; hash?: string; error?: string }>(`${API.claude}/file`, { method: 'PUT', body: { kind, path: realPath, content: text, baseHash } });
      if (!live.current) return;
      if (r && typeof r === 'object' && r.ok === false) throw new Error(r.error ?? 'Not saved');
      setBase(typeof r?.hash === 'string' && r.hash ? r.hash : await sha256Hex(text));
      setOrig(text); setSavedAt(Date.now()); setSaved(true); setState('ready');
    } catch (e) {
      if (!live.current) return;
      if ((e instanceof ApiError && e.status === 409) || /changed/i.test((e as Error).message)) { setState('conflict'); return; }
      setError(errText(e)); setState('ready');
    }
  };
  /** The owner chose to keep his text: take the disk version's hash and save over it (the server still keeps a .bak). */
  const overwrite = async () => {
    try { const r = await load(true); const hash = r.hash || await sha256Hex(r.content); await save(hash); } catch (e) { setError(errText(e)); setState('ready'); }
  };
  const reloadDisk = async () => {
    try { await load(false); setState('ready'); } catch (e) { setError(errText(e)); setState('ready'); }
  };

  const dirty = text !== orig;
  const busy = state === 'saving' || state === 'loading';
  const close = () => {
    if (busy) return;
    if (dirty && !window.confirm('Close without saving your changes?')) return;
    onClose(saved);
  };

  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => { if (!d.open) close(); }}>
      <DialogSurface style={{ maxWidth: 'min(1200px, calc(94vw / var(--cw-scale, 1)))', width: 'min(1200px, calc(94vw / var(--cw-scale, 1)))' }} data-testid="file-editor">
        <DialogBody>
          <DialogTitle>{kind === 'skill' ? 'Skill' : 'Agent'}: {name}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }}>
            <Text size={200} className={s.muted} font="monospace" title={realPath} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{realPath}</Text>
            {state === 'loading' && <Spinner size="small" label="Opening…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />}
            {state === 'load-error' && <MessageBar intent="error" layout="multiline"><MessageBarBody><MessageBarTitle>Couldn't open it</MessageBarTitle>{error}</MessageBarBody></MessageBar>}
            {state === 'conflict' && (
              <MessageBar intent="warning" layout="multiline" data-testid="file-conflict">
                <MessageBarBody><MessageBarTitle>Changed on disk</MessageBarTitle>Someone (or Claude) changed this file after you opened it. Your text is still here, unsaved.</MessageBarBody>
                <MessageBarActions>
                  <Button size="small" onClick={() => void reloadDisk()}>Load the disk version (drop mine)</Button>
                  <Button size="small" appearance="primary" onClick={() => void overwrite()}>Save mine over it</Button>
                </MessageBarActions>
              </MessageBar>
            )}
            {error && state !== 'load-error' && <MessageBar intent="error" layout="multiline"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
            {state !== 'loading' && state !== 'load-error' && (
              <Textarea value={text} onChange={(_, d) => setText(d.value)} resize="vertical" spellCheck={false} aria-label="File content"
                textarea={{ style: { fontFamily: MONO, fontSize: 13, lineHeight: 1.5, minHeight: 'calc(56dvh / var(--cw-scale, 1))' } }} />
            )}
          </DialogContent>
          <DialogActions>
            {savedAt > 0 && !dirty && <Text size={200} className={s.muted} style={{ marginRight: 'auto' }}>Saved. The previous version was kept as a .bak file.</Text>}
            <Button onClick={close} disabled={busy}>{dirty ? 'Cancel' : 'Close'}</Button>
            <Button appearance="primary" icon={<Save20Regular />} disabled={!dirty || state !== 'ready'} onClick={() => void save(base)} data-testid="file-save">
              {state === 'saving' ? 'Saving…' : 'Save'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
