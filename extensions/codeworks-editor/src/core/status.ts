// What the status bar item says.
export type Status = { kind: 'connected' } | { kind: 'off' } | { kind: 'not-connected'; reason: string } | { kind: 'starting' };

export const SEE_TOOLTIP = 'Claude can see this editor (file, selection, errors, breakpoints, debugger)';

export function statusView(s: Status): { text: string; tooltip: string } {
  switch (s.kind) {
    case 'connected': return { text: '$(eye) CodeWorks', tooltip: `${SEE_TOOLTIP}. Click to turn sharing off.` };
    case 'off': return { text: '$(eye-closed) CodeWorks', tooltip: 'sharing is off. Click to turn it on.' };
    case 'not-connected': return { text: '$(eye) CodeWorks: not connected', tooltip: `not connected: ${s.reason}. Click to turn sharing off.` };
    case 'starting': return { text: '$(eye) CodeWorks', tooltip: 'connecting to CodeWorks' };
  }
}
