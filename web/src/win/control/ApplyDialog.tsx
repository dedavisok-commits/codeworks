import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarBody, MessageBarTitle, Spinner, Text, tokens,
} from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { ApplyResult, Preview } from './types';
import { warningLines } from './lib';
import { Code, CopyButton, DiffView, errText, useUi } from './ui';
import { BOX } from '../../lib/box';

type Phase = 'previewing' | 'preview-error' | 'ready' | 'applying' | 'done' | 'apply-error';

/**
 * Every change on the Control tab goes through here: the preview route says exactly what would run (command, diff,
 * dry-run output) and what it does in plain words; nothing happens until Apply, which sends only the single-use token
 * for exactly that preview. The result (output) is shown before the dialog closes.
 */
export default function ApplyDialog({ title, preview, ready, applyUrl, applyLabel = 'Apply', danger, option, onClose }: {
  title: string;
  /** The preview request (POST url + body). Omit when `ready` already holds a preview (the OpenClaw patch editor). */
  preview?: { url: string; body: unknown };
  ready?: Preview;
  applyUrl: string;
  applyLabel?: string;
  /** Red Apply button (removing, uninstalling, restarting). */
  danger?: boolean;
  /** A checkbox that changes what would run (e.g. uninstall: "Also delete its saved data"); ticking it previews again. */
  option?: { key: string; label: string };
  /** applied = the apply route was called and answered ok (refresh what changed). */
  onClose: (applied: boolean) => void;
}) {
  const s = useUi();
  const [phase, setPhase] = useState<Phase>(ready ? 'ready' : 'previewing');
  const [pv, setPv] = useState<Preview | null>(ready ?? null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [opt, setOpt] = useState(false);
  /** Claude Code asked for a command to be accepted: the dialog now shows that command and Apply runs it. */
  const [confirmStep, setConfirmStep] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  /** One apply per preview, even on a double click before the button re-renders as disabled. */
  const inFlight = useRef(false);

  const runPreview = useCallback(async () => {
    if (!preview) return;
    setPhase('previewing'); setError(''); setResult(null); setPv(null); inFlight.current = false;
    try {
      const body = option && preview.body && typeof preview.body === 'object' ? { ...(preview.body as Record<string, unknown>), [option.key]: opt } : preview.body;
      const r = await api<Preview>(preview.url, { body });
      if (!live.current) return;
      if (!r || typeof r !== 'object' || typeof r.token !== 'string' || !r.token) throw new Error('The server sent no preview token, so nothing can be applied.');
      setPv(r); setPhase('ready');
    } catch (e) { if (live.current) { setError(errText(e)); setPhase('preview-error'); } }
  }, [preview, option, opt]);
  // Preview once when the dialog opens (the request is fixed for the dialog's life).
  const started = useRef(false);
  useEffect(() => { if (!ready && !started.current) { started.current = true; void runPreview(); } }, [ready, runPreview]);
  // The option changed what would run: preview again (the old preview's token is simply never used).
  const optSeen = useRef(opt);
  useEffect(() => { if (optSeen.current !== opt) { optSeen.current = opt; void runPreview(); } }, [opt, runPreview]);

  const apply = async () => {
    if (!pv || phase !== 'ready' || pv.ok === false || inFlight.current) return;
    inFlight.current = true;
    setPhase('applying'); setError('');
    try {
      const r = await api<ApplyResult>(applyUrl, { body: { token: pv.token } });
      if (!live.current) return;
      const res: ApplyResult = r && typeof r === 'object' ? r : { ok: false, output: String(r ?? '') };
      setResult(res);
      if (!res.ok && res.confirm && typeof res.confirm.token === 'string') {
        // Not refused for good: Claude Code wants this command accepted first. Show it; Apply now runs exactly it.
        setPv({ token: res.confirm.token, command: res.confirm.command, effect: res.confirm.effect });
        setConfirmStep(true);
        inFlight.current = false;
        setPhase('ready');
        return;
      }
      setPhase(res.ok ? 'done' : 'apply-error');
      if (!res.ok) setError(res.error ?? 'It did not succeed. See the output below.');
    } catch (e) {
      if (!live.current) return;
      setError(errText(e)); setPhase('apply-error');
    }
  };

  const applied = phase === 'done';
  const close = () => { if (phase !== 'applying') onClose(applied || (phase === 'apply-error' && !!result)); };
  const warnings = warningLines(result?.output);
  const blocked = pv?.ok === false;

  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => { if (!d.open) close(); }}>
      <DialogSurface style={{ maxWidth: 'min(1100px, calc(94vw / var(--cw-scale, 1)))', width: 'min(1100px, calc(94vw / var(--cw-scale, 1)))' }} data-testid="apply-dialog">
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 12, maxHeight: 'calc(72dvh / var(--cw-scale, 1))', overflowY: 'auto', paddingRight: 4 }}>
            {phase === 'previewing' && <Spinner size="small" label={`Asking ${BOX} what this would do… nothing changes yet.`} labelPosition="after" style={{ justifyContent: 'flex-start' }} />}
            {phase === 'preview-error' && (
              <MessageBar intent="error" layout="multiline"><MessageBarBody><MessageBarTitle>Couldn't preview this</MessageBarTitle>{error}</MessageBarBody></MessageBar>
            )}
            {pv && (
              <>
                {pv.effect && (
                  <MessageBar intent={danger || confirmStep ? 'warning' : 'info'} layout="multiline">
                    <MessageBarBody><MessageBarTitle>{confirmStep ? 'This needs your OK first' : 'What this does'}</MessageBarTitle><span data-testid="apply-effect">{pv.effect}</span></MessageBarBody>
                  </MessageBar>
                )}
                {pv.command && (
                  <div style={{ display: 'grid', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className={s.label}>{confirmStep ? 'The command it runs' : 'Exact command'}</span><span style={{ flex: 1 }} /><CopyButton text={pv.command} title="Copy the command" />
                    </div>
                    <Code testid={confirmStep ? 'apply-confirm-command' : 'apply-command'}>{pv.command}</Code>
                  </div>
                )}
                {option && !confirmStep && (phase === 'ready' || phase === 'previewing') && (
                  <Checkbox checked={opt} onChange={(_, d) => setOpt(!!d.checked)} label={option.label} data-testid="apply-option" />
                )}
                {pv.diff !== undefined && (
                  <div style={{ display: 'grid', gap: 4 }}>
                    <span className={s.label}>Change</span>
                    {pv.diff.trim() ? <DiffView diff={pv.diff} /> : <Text className={s.muted}>No difference: this would change nothing.</Text>}
                  </div>
                )}
                {pv.dryRunOutput !== undefined && (
                  <div style={{ display: 'grid', gap: 4 }}>
                    <span className={s.label}>Dry run output</span>
                    <Code maxHeight="calc(30dvh / var(--cw-scale, 1))" testid="apply-dryrun">{pv.dryRunOutput.trim() || '(no output)'}</Code>
                  </div>
                )}
                {blocked && (
                  <MessageBar intent="error" layout="multiline"><MessageBarBody><MessageBarTitle>The dry run failed</MessageBarTitle>Nothing can be applied. Fix it and preview again.</MessageBarBody></MessageBar>
                )}
                {(phase === 'ready' || phase === 'applying') && !blocked && (
                  <Text size={200} className={s.muted}>Nothing has changed yet. {applyLabel} runs exactly what is shown above, once. This preview expires 10 minutes after it was made.</Text>
                )}
              </>
            )}
            {phase === 'applying' && <Spinner size="small" label="Applying…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />}
            {phase === 'done' && (
              <MessageBar intent="success"><MessageBarBody><MessageBarTitle>Done</MessageBarTitle>The change was applied.</MessageBarBody></MessageBar>
            )}
            {phase === 'apply-error' && (
              <MessageBar intent="error" layout="multiline">
                <MessageBarBody><MessageBarTitle>Not applied</MessageBarTitle>{error}{/expired|token|unknown|already used/i.test(error) && preview ? ' Preview it again to get a fresh one.' : ''}</MessageBarBody>
              </MessageBar>
            )}
            {warnings.length > 0 && (
              <MessageBar intent="warning" layout="multiline" data-testid="apply-warnings">
                <MessageBarBody><MessageBarTitle>Warning</MessageBarTitle>{warnings.map((w, i) => <div key={i}>{w}</div>)}</MessageBarBody>
              </MessageBar>
            )}
            {result?.output !== undefined && result.output !== '' && (
              <div style={{ display: 'grid', gap: 4 }}>
                <span className={s.label}>Output</span>
                <Code maxHeight="calc(30dvh / var(--cw-scale, 1))" testid="apply-output">{result.output}</Code>
              </div>
            )}
          </DialogContent>
          <DialogActions>
            {(phase === 'preview-error' || phase === 'apply-error') && preview && <Button onClick={() => void runPreview()}>Preview again</Button>}
            {phase === 'done' || phase === 'apply-error'
              ? <Button appearance="primary" onClick={close}>Close</Button>
              : (
                <>
                  <Button onClick={close} disabled={phase === 'applying'}>Cancel</Button>
                  <Button appearance="primary" data-testid="apply-button" disabled={phase !== 'ready' || blocked}
                    style={(danger || confirmStep) && phase === 'ready' && !blocked ? { background: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand } : undefined}
                    onClick={() => void apply()}>
                    {phase === 'applying' ? 'Applying…' : confirmStep ? 'Run it' : applyLabel}
                  </Button>
                </>
              )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
