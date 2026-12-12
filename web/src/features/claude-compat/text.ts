/**
 * The words of the compatibility warning (server/src/services/compat/pin.ts Compat). It says what was tested and what is
 * installed; it never says a newer version is broken, only that it was not tested.
 */
export interface Compat {
  installed: string | null;
  tested: string;
  testedOn: string;
  expires: string;
  channel: 'stable' | 'latest';
  state: 'tested' | 'newer' | 'older' | 'unknown';
  expired: boolean;
  source: 'shipped' | 'owner';
  problem?: string;
}

export function isCompat(v: unknown): v is Compat {
  const c = v as Partial<Compat> | null;
  return !!c && typeof c === 'object' && typeof c.tested === 'string' && typeof c.testedOn === 'string'
    && (c.state === 'tested' || c.state === 'newer' || c.state === 'older' || c.state === 'unknown') && typeof c.expired === 'boolean';
}

export interface Warning { key: string; text: string; detail: string }

/** What to warn about, if anything: a Claude Code newer than tested, and (separately) a tested-version date that has passed. */
export function warningsFor(c: Compat | null): Warning[] {
  if (!c) return [];
  const out: Warning[] = [];
  if (c.state === 'newer' && c.installed) {
    out.push({
      key: `claude-compat:newer:${c.installed}`,
      text: `Claude Code ${c.installed} isn't tested yet`,
      detail: `This CodeWorks was tested with Claude Code ${c.tested} (on ${c.testedOn}); this server has ${c.installed}. A newer Claude Code can change what CodeWorks reads from it (its hooks, logs and screens). Nothing has been stopped: if sessions look wrong, that is the first thing to suspect.`,
    });
  }
  if (c.problem) {
    out.push({ key: `claude-compat:problem:${c.problem.length}:${c.problem.slice(0, 40)}`, text: 'The tested version you passed was ignored', detail: c.problem });
  }
  if (c.expired) {
    out.push({
      key: `claude-compat:expired:${c.expires}`,
      text: 'The tested Claude Code version is out of date',
      detail: `The version this CodeWorks was tested with (${c.tested}) was last confirmed on ${c.testedOn}, and its date (${c.expires}) has passed. It may be missing Claude Code's newer fixes.`,
    });
  }
  return out;
}
