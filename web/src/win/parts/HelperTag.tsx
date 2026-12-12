import { Badge, Text, tokens } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

type Helper = NonNullable<SessionView['helper']>;

/** What a helper is called beside its name: which session opened it, and ", kept" once it is the owner's. */
export const helperText = (h: Helper) => `helper of ${h.of}${h.kept ? ', kept' : ''}`;

/** The tooltip: what the label means, and what CodeWorks will do with this session. */
export function helperTitle(h: Helper): string {
  if (h.closedAt) return `Claude session ${h.of} opened this one. CodeWorks closed it once it had finished; its work is in History, and Resume reopens it.`;
  if (h.kept) return `Claude session ${h.of} opened this one, and it became yours, so CodeWorks will not close it.`;
  return `Claude session ${h.of} opened this one. CodeWorks closes it once it has finished and sat idle.`;
}

/** How long Home's "closed" line remembers a closing. */
const SHOWN_MS = 24 * 3600_000;

/** The helpers CodeWorks closed in the last day, newest first. */
export function closedHelpers(sessions: SessionView[], now: number): SessionView[] {
  return sessions.filter((x) => x.helper?.closedAt && now - x.helper.closedAt < SHOWN_MS).sort((a, b) => b.helper!.closedAt! - a.helper!.closedAt!);
}

/**
 * A small "helper of cw-shop-1" label beside a session a Claude session opened, nothing for the owner's own, the way
 * AccountTag shows nothing for Main. It stays on one line and cuts off rather than widening its row (tablet size). `plain`
 * is the short text-only form for the worksheet tabs, in the tab's own text colour (win.css › .cw-tab); a helper that
 * became his no longer says so on its tab.
 */
export function HelperTag({ helper, plain }: { helper?: SessionView['helper']; plain?: boolean }) {
  if (!helper) return null;
  if (plain) return helper.kept ? null : <Text size={100} data-testid="helper-tag" title={helperText(helper)} style={{ color: 'inherit', whiteSpace: 'nowrap' }}>· helper</Text>;
  return (
    <Badge appearance="outline" color="informative" size="small" data-testid="helper-tag" title={helperTitle(helper)}
      style={{ marginLeft: 4, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', color: tokens.colorNeutralForeground2 }}>{helperText(helper)}</Badge>
  );
}
