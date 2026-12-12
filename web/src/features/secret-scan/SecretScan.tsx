import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Text, tokens } from '@fluentui/react-components';
import { ShieldKeyhole20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openHelp } from '../../help/open';
import { ago } from '../../win/parts/actions';
import type { SlotProps } from '../types';
import { blockedLine, buttonLabel, cleanScanStatus, cleanTracked, type ScanStatus } from './text';

/**
 * The Secret scan button in the Error inbox's button row (server: server/src/features/secret-scan/). It opens a list of
 * what the scan stopped lately in this project (rule, file, line and fingerprint, never a value), the key files git already
 * tracks, and what the owner allowed. To allow a false alarm the owner types that finding's fingerprint, so an Allow is tied to
 * one exact finding. Fixing a real one is Fix with Claude on its row under Security.
 */
export default function SecretScan({ project }: SlotProps['errors.button']) {
  const version = useApp((a) => a.errorsVersion);
  const [status, setStatus] = useState<ScanStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [tracked, setTracked] = useState<{ readable: boolean; files: string[]; total: number } | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    if (!project) { setStatus(null); setLoadError(''); return; }
    try { setStatus(cleanScanStatus(await api<unknown>(`/api/secret-scan/status?project=${encodeURIComponent(project)}`))); setLoadError(''); } catch (e) { setStatus(null); setLoadError((e as Error).message || 'no reason given'); }
  }, [project]);
  useEffect(() => { setNote(null); setStatus(null); setTracked(null); setTyped({}); setOpen(false); }, [project]);
  useEffect(() => { void load(); }, [load, version]);
  useEffect(() => {
    if (!open || !project) return;
    let alive = true;
    api<unknown>(`/api/secret-scan/tracked?project=${encodeURIComponent(project)}`).then((r) => { if (alive) setTracked(cleanTracked(r)); }).catch(() => { if (alive) setTracked(null); });
    return () => { alive = false; };
  }, [open, project]);

  const allow = async (fingerprint: string) => {
    if (!project) return;
    setNote(null);
    try {
      await api('/api/secret-scan/allow', { body: { project, fingerprint, typed: typed[fingerprint] ?? '' } });
      setNote({ ok: true, text: `Allowed ${fingerprint}: that exact finding no longer stops a commit or push.` });
      setTyped((t) => { const n = { ...t }; delete n[fingerprint]; return n; });
      await load();
    } catch (e) { setNote({ ok: false, text: (e as Error).message }); }
  };
  const remove = async (fingerprint: string) => {
    if (!project) return;
    setNote(null);
    try { await api('/api/secret-scan/unallow', { body: { project, fingerprint } }); await load(); } catch (e) { setNote({ ok: false, text: (e as Error).message }); }
  };

  return (
    <span data-testid="secret-scan">
      <Button size="small" icon={<ShieldKeyhole20Regular />} disabled={!project} onClick={() => setOpen(true)} data-testid="secret-scan-open" aria-label={buttonLabel(status)}>{buttonLabel(status)}</Button>
      <Dialog open={open} onOpenChange={(_, d) => setOpen(d.open)}>
        <DialogSurface aria-label="Secret scan" style={{ maxWidth: 'min(720px, 90%)' }}>
          <DialogBody>
            <DialogTitle>Secret scan</DialogTitle>
            <DialogContent>
              <div style={{ display: 'grid', gap: 10 }} data-testid="secret-scan-body">
                <Text size={200}>Before Claude commits or pushes in this project, CodeWorks reads what would go out and stops it if it holds what looks like a real key, password or key file. The values are never shown here.</Text>
                {status && !status.sandbox && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>The sandbox (bubblewrap) is not installed, so the scan cannot read git and commits and pushes are refused until it is.</Text>}
                {loadError && <Text size={200} role="alert" data-testid="secret-scan-unread" style={{ color: tokens.colorPaletteRedForeground1 }}>CodeWorks could not load what the scan stopped in this project, or what you allowed: {loadError}</Text>}
                {!loadError && <Text weight="semibold" size={300}>Stopped lately</Text>}
                {status && status.recent.length === 0 && <Text size={200} data-testid="secret-scan-none">Nothing stopped lately. That means the scan found nothing in the commits and pushes it saw, not that the project holds no secret.</Text>}
                {status?.recent.map((b) => (
                  <div key={b.fingerprint} data-testid={`blocked-${b.fingerprint}`} style={{ display: 'grid', gap: 4, padding: 8, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: 6 }}>
                    <Text size={200}>{blockedLine(b)} <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>(git {b.action}, {ago(b.at)})</Text></Text>
                    <Text size={200}>Fingerprint: <code>{b.fingerprint}</code></Text>
                    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Input size="small" aria-label={`Type ${b.fingerprint} to allow this finding`} placeholder="Type the fingerprint to allow it" value={typed[b.fingerprint] ?? ''} onChange={(_, d) => setTyped((t) => ({ ...t, [b.fingerprint]: d.value }))} style={{ minWidth: 220 }} />
                      <Button size="small" disabled={(typed[b.fingerprint] ?? '').trim() !== b.fingerprint} onClick={() => void allow(b.fingerprint)} data-testid={`allow-${b.fingerprint}`}>Allow this finding</Button>
                    </span>
                  </div>
                ))}
                {tracked && !tracked.readable && <Text size={200}>Git's list of tracked files could not be read here.</Text>}
                {tracked && tracked.files.length > 0 && (
                  <div data-testid="secret-scan-tracked">
                    <Text weight="semibold" size={300}>Key files git already tracks</Text>
                    <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{tracked.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul>
                    {tracked.total > tracked.files.length && <Text size={200} as="p" style={{ margin: '0 0 4px' }}>…and {tracked.total - tracked.files.length} more not listed here (<code>git ls-files</code> in the project lists them all).</Text>}
                    <Text size={200}>Files like these stay in git's history once committed. Stop tracking them (git rm --cached) and treat any key in them as exposed.</Text>
                  </div>
                )}
                {status && status.allowed.length > 0 && (
                  <div data-testid="secret-scan-allowed">
                    <Text weight="semibold" size={300}>Allowed by you</Text>
                    {status.allowed.map((a) => (
                      <div key={a.fingerprint} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Text size={200}><code>{a.fingerprint}</code> in {a.file} ({a.rule}, {ago(a.at)})</Text>
                        <Button size="small" appearance="subtle" onClick={() => void remove(a.fingerprint)} aria-label={`Stop allowing ${a.fingerprint}`}>Stop allowing</Button>
                      </div>
                    ))}
                  </div>
                )}
                {note && <Text size={200} role="status" style={{ color: note.ok ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{note.text}</Text>}
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => openHelp('secret-scan')}>What it does not catch</Button>
              <Button appearance="primary" onClick={() => setOpen(false)}>Close</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </span>
  );
}
