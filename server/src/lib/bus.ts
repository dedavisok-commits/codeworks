import { EventEmitter } from 'node:events';
import type { CwEvent } from './events.js';

/** In-process bus. Topics: 'event' (CwEvent), 'broadcast' (any JSON message for every /ws client). */
export class Bus extends EventEmitter {
  /** One long-lived 'event' listener per service that follows events (eleven since the console word, 2026-11-23): not a
   *  leak, so the default limit of 10 would only print a false MaxListenersExceededWarning at every start. */
  constructor() { super(); this.setMaxListeners(50); }
  emitEvent(e: CwEvent) { this.emit('event', e); }
  broadcast(msg: Record<string, unknown>) { this.emit('broadcast', msg); }
}
