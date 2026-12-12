import { Button, Popover, PopoverSurface, PopoverTrigger, Text } from '@fluentui/react-components';
import { openSheet } from '../../win/parts/actions';
import { useApp } from '../../store/app';
import { Raise } from './Raise';
import { HONEST, pillOf, standingLine } from './text';
import { useFuel } from './useFuel';

/**
 * The Hard fuel stop's pill in the top bar (slot topbar.item): nothing while every ceiling is comfortably clear; a calm
 * "Fuel" pill when one is within 20% of its ceiling; a flashing "Paused: over budget" pill once one is reached. It opens a
 * card with each account's reading, the Raise buttons and the plain limits of the whole idea.
 */
/** Open the session's worksheet with its Up next window in front, where the fuel hold and the Raise buttons are. */
async function openUpNext(s: { id: string; tmux?: string; cwd: string }) {
  await openSheet({ sessionId: s.id, tmux: s.tmux, cwd: s.cwd });
  (await import('../../win/pages/Workbook')).ensureWindow('upnext');
}

export default function FuelPill() {
  const { status, set } = useFuel();
  const sessions = useApp((a) => a.sessions);
  const pill = pillOf(status);
  if (!status || !pill) return null;
  const over = pill.level === 'over';
  return (
    <Popover positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <button type="button" className={over ? 'cw-credits cw-flash-red' : 'cw-credits'} style={over ? undefined : { background: '#b45309' }} data-testid="fuel-pill" aria-label={`Hard fuel stop: ${pill.text}. Open for details.`}>
          {over ? '⛔ ' : '⚠ '}{pill.text}
        </button>
      </PopoverTrigger>
      <PopoverSurface style={{ maxWidth: 420 }} data-testid="fuel-card">
        <div style={{ display: 'grid', gap: 8 }}>
          <Text weight="semibold">Hard fuel stop</Text>
          {status.accounts.map((a) => (
            <div key={a.id} style={{ display: 'grid', gap: 4 }} data-testid={`fuel-account-${a.id}`}>
              {status.accounts.length > 1 && <Text weight="semibold" size={200}>{a.name}</Text>}
              <Text size={200}>{a.ceiling === null ? 'No ceiling on this account.' : standingLine(a.standing)}</Text>
              {a.standing?.state === 'over' && <Raise target={{ scope: 'account', account: a.id }} onDone={set} label={a.name} />}
            </div>
          ))}
          {status.paused.length > 0 && (
            <div style={{ display: 'grid', gap: 4 }} data-testid="fuel-paused">
              <Text size={200}>Held or stopped now:</Text>
              {status.paused.map((p) => {
                const v = sessions.find((x) => x.id === p.sessionId);
                const name = v?.project || 'a session';
                return (
                  <div key={p.sessionId} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Text size={200}>{name} ({p.kind === 'account' ? "the account's ceiling" : "the session's own ceiling"})</Text>
                    {v && <Button size="small" data-testid="fuel-open-upnext" aria-label={`Open the Up next window of ${name} to raise its ceiling`} onClick={() => void openUpNext(v)}>Open to raise</Button>}
                  </div>
                );
              })}
            </div>
          )}
          <Text size={100} style={{ opacity: 0.8 }}>{HONEST}</Text>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
