/**
 * The loader's time limits and the helper that applies them, in a file of their own so discover.ts (which imports a
 * feature's module) and loader.ts (migrate, routes set-up, services) share them without importing each other.
 */

/** The most a feature's module import, migrate, route set-up or service start (`step`) and a service's stop (`stop`) may
 *  take, in ms. The suite shortens them. */
export const loaderTimeouts = { step: 5000, stop: 3000 };

/** `p` or a rejection after `ms`. The work behind it can't be cancelled, so a feature that hangs is only left behind. */
export function within<T>(p: T | Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms); timer.unref(); });
  return Promise.race([Promise.resolve(p), late]).finally(() => clearTimeout(timer));
}
