import { SshBox, type BoxStatus, type SshBoxOptions, type SshTarget } from './ssh.js';

/**
 * Every box's SshBox, by box id (build contracts). Settings' box list is the truth: sync() is
 * handed the list after every save, starts tracking new boxes, and ends the held connection of a box that was taken off
 * the list or whose address, user or ports changed (a changed box gets a fresh SshBox, so nothing keeps talking to the
 * old address). It connects nothing by itself; callers ensureConnected() when they need a box.
 */
export class Connections {
  private boxes = new Map<string, SshBox>();
  /** Boxes on the list whose SshBox couldn't be made (a bad user, a state path too long), with why and since when. */
  private failed = new Map<string, BoxStatus>();

  constructor(private make: (box: SshTarget) => SshBox = (box) => new SshBox(box)) {}

  get(id: string): SshBox | undefined { return this.boxes.get(id); }

  ids(): string[] { return [...this.boxes.keys()]; }

  /**
   * Match the registry to this box list. Resolves once every removed or changed box's connection has been told to end. A
   * box that can't be made doesn't stop the others: its error is kept for status(), and the next sync tries it again.
   */
  async sync(list: SshTarget[]): Promise<void> {
    const ending: Promise<void>[] = [];
    const wanted = new Map(list.map((b) => [b.id, b]));
    for (const [id, old] of this.boxes) {
      const next = wanted.get(id);
      if (!next || !sameTarget(old.box, next)) {
        this.boxes.delete(id);
        ending.push(old.disconnect().catch(() => undefined));
      }
    }
    for (const id of this.failed.keys()) if (!wanted.has(id)) this.failed.delete(id);
    for (const [id, box] of wanted) {
      if (this.boxes.has(id)) continue;
      try {
        this.boxes.set(id, this.make(box));
        this.failed.delete(id);
      } catch (e) {
        const lastError = e instanceof Error ? e.message : String(e);
        const prev = this.failed.get(id);
        this.failed.set(id, { connected: false, lastError, since: prev?.since ?? Date.now() });
      }
    }
    await Promise.all(ending);
  }

  /**
   * Whether the box's held connection is up, the last error it hit, and since when; for a box that couldn't be made,
   * not connected with the reason; undefined for an unknown box.
   */
  status(id: string): BoxStatus | undefined {
    const box = this.boxes.get(id);
    if (box) return box.status();
    const f = this.failed.get(id);
    return f ? { ...f } : undefined;
  }
}

function sameTarget(a: SshTarget, b: SshTarget): boolean {
  return a.address === b.address && a.user === b.user && a.sshPort === b.sshPort;
}

/** The one registry CodeWorks uses (wired into index.ts and ctx separately). */
export const connections = new Connections();

/** For a test copy or tests: a registry whose boxes share these SshBox options. */
export function makeConnections(opts: SshBoxOptions): Connections {
  return new Connections((box) => new SshBox(box, opts));
}
