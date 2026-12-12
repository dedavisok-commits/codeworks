import fs from 'node:fs';

/**
 * Finding this user's own processes by what they really are, not by a pattern over their command lines (pgrep -f is an
 * unanchored regex: a shell or a `ps | grep` that merely mentions a profile path would match, and so would a Chrome on a
 * profile whose path starts the same). A process counts only when its first argument is the program asked for and the
 * test on the whole argument list says yes. `ProcSource` is injectable so tests use fake /proc data.
 */

export interface ProcInfo { uid: number; argv: string[] }
export interface ProcSource {
  /** The process numbers now running. */
  list(): number[];
  /** One process's owner and arguments (NUL-split command line), or null when it is gone or can't be read. */
  read(pid: number): ProcInfo | null;
}

export const realProcs: ProcSource = {
  list: () => { try { return fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number); } catch { return []; } },
  read: (pid) => {
    try {
      const uid = fs.statSync(`/proc/${pid}`).uid;
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (argv.at(-1) === '') argv.pop();
      return argv.length ? { uid, argv } : null;
    } catch { return null; }
  },
};

/** A path's real location, or the path itself when it can't be resolved (a program that is not there). */
export function realPath(p: string): string {
  try { return fs.realpathSync(p); } catch { return p; }
}

/** Whether `argv0` is the program `program` (both compared by their real paths). */
export function isProgram(argv0: string | undefined, program: string): boolean {
  return !!argv0 && (argv0 === program || realPath(argv0) === realPath(program));
}

/**
 * This user's processes (other users' are never looked at) whose first argument is `program` and whose arguments pass `test`.
 * Never this process itself.
 */
export function findProcs(program: string, test: (argv: string[]) => boolean, src: ProcSource = realProcs, uid: number | undefined = process.getuid?.()): number[] {
  const out: number[] = [];
  for (const pid of src.list()) {
    if (pid <= 1 || pid === process.pid) continue;
    const p = src.read(pid);
    if (!p || (uid !== undefined && p.uid !== uid)) continue;
    if (isProgram(p.argv[0], program) && test(p.argv)) out.push(pid);
  }
  return out;
}
