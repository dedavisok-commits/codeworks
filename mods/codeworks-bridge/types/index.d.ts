export type BridgeStatus = {
  /** Whether the last call to CodeWorks succeeded. */
  connected: boolean;
  /** Event count CodeWorks reported on the last status call. */
  events: number;
  /** Short reason for the last failure, '' when connected. */
  error: string;
};

declare module 'claude-code' {
  interface PluginState {
    'codeworks-bridge': { status: BridgeStatus | null };
  }
}
