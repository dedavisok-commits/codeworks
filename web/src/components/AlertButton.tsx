import { useEffect, useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text } from '@fluentui/react-components';
import { clearAlert, useAlertStore, type RaisedAlert } from '../lib/alerts';

/**
 * The top bar's alert button for features: it draws nothing until a feature raises an alert (lib/alerts.ts raiseAlert),
 * then one button with the first alert's words (and "+ n more"), flashing red for an error and steady amber for a warning.
 * Click it for the list, each with its detail and, when the feature gave them, Open and Dismiss. A feature registers it in
 * the `topbar.item` slot with `render: () => <AlertButton source="<its id>" />`; without `source` it shows every feature's
 * alerts, so only one such button belongs in the bar. It never acts by itself.
 */
export default function AlertButton({ source }: { source?: string }) {
  const all = useAlertStore((s) => s.alerts);
  const [show, setShow] = useState(false);
  const alerts = source ? all.filter((a) => a.source === source) : all;
  const none = alerts.length === 0;
  // The list closes with the last alert, so the next one doesn't open it by itself.
  useEffect(() => { if (none) setShow(false); }, [none]);
  if (none) return null;
  // Errors first, then the order they were raised in.
  const sorted = [...alerts].sort((a, b) => Number((b.level ?? 'error') === 'error') - Number((a.level ?? 'error') === 'error'));
  const first = sorted[0];
  const words = alerts.length > 1 ? `${first.text} + ${alerts.length - 1} more` : first.text;
  const error = (first.level ?? 'error') === 'error';
  return (
    <Popover open={show} onOpenChange={(_, d) => setShow(d.open)} positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Button
          size="small"
          className={error ? 'cw-flash-red' : undefined}
          data-testid="alert-button"
          aria-label={`${alerts.length === 1 ? 'Alert' : `${alerts.length} alerts`}: ${words}`}
          title={sorted.map((a) => a.text).join('\n')}
          style={{
            color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0, maxWidth: 420,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            ...(error ? {} : { background: '#b45309' }),
          }}
        >
          {words}
        </Button>
      </PopoverTrigger>
      <PopoverSurface style={{ maxWidth: 520 }} aria-label="Alerts" data-testid="alert-list">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Text weight="semibold">{alerts.length === 1 ? 'An alert' : `${alerts.length} alerts`}</Text>
          {sorted.map((a) => <AlertRow key={a.key} a={a} close={() => setShow(false)} />)}
        </div>
      </PopoverSurface>
    </Popover>
  );
}

function AlertRow({ a, close }: { a: RaisedAlert; close: () => void }) {
  return (
    <div data-testid="alert-row" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Text weight="semibold">{a.text}</Text>
      {a.detail && <Text size={200}>{a.detail}</Text>}
      {(a.onOpen || a.dismissible) && (
        <div style={{ display: 'flex', gap: 6 }}>
          {a.onOpen && <Button size="small" appearance="primary" onClick={() => { close(); a.onOpen?.(); }}>{a.openLabel ?? 'Open'}</Button>}
          {a.dismissible && <Button size="small" appearance="subtle" onClick={() => clearAlert(a.key)}>Dismiss</Button>}
        </div>
      )}
    </div>
  );
}
