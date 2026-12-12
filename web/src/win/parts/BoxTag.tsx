import { Badge, Text, tokens } from '@fluentui/react-components';
import { Server16Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import { boxLabel } from './boxes';

/** The label of a session's box from Settings, or null for a session on this server (no `host`). */
export function useBoxLabel(host: string | undefined): string | null {
  const boxes = useApp((a) => a.settings?.boxes);
  return host ? boxLabel(boxes, host) : null;
}

/**
 * A small "which box" label beside a session's project, for sessions on other boxes; nothing for this server's own.
 * `plain` is the text-only form for places too tight for a badge (the worksheet tabs).
 */
export function BoxTag({ host, plain }: { host?: string; plain?: boolean }) {
  const label = useBoxLabel(host);
  if (!label) return null;
  // The tab's own text colour (the owner's tab scheme, win.css › .cw-tab): never a colour or fade of its own.
  if (plain) return <Text size={100} data-testid="box-tag" title={`Runs on ${label}`} style={{ color: 'inherit', whiteSpace: 'nowrap' }}>· {label}</Text>;
  return (
    <Badge appearance="outline" color="informative" size="small" icon={<Server16Regular />} data-testid="box-tag" title={`Runs on ${label}`}
      style={{ whiteSpace: 'nowrap', marginLeft: 4, color: tokens.colorNeutralForeground2 }}>{label}</Badge>
  );
}
