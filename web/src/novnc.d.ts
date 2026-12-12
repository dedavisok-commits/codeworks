// noVNC ships no types. Only what the Dev Console's wheel view (win/parts/WheelView.tsx) uses.
declare module '@novnc/novnc' {
  export interface RfbOptions { shared?: boolean; credentials?: { username?: string; password?: string; target?: string }; wsProtocols?: string[] }
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RfbOptions);
    scaleViewport: boolean;
    clipViewport: boolean;
    viewOnly: boolean;
    focusOnClick: boolean;
    background: string;
    disconnect(): void;
    focus(options?: FocusOptions): void;
  }
}
