import fs from 'node:fs';
import path from 'node:path';
import { PORT, STATE_DIR } from '../config.js';

/**
 * Claude Code's own telemetry (OpenTelemetry), asked for by the feature `usage-ledger` and nothing else. The launch merge adds all of it itself, from the fixed values below, when that feature's piece says `telemetry: true`:
 * a feature never names a variable or a command, so this can't be used to weaken hooks or permissions or to send anything
 * anywhere but this CodeWorks.
 *
 * - Only to this box: both endpoints are 127.0.0.1 on this CodeWorks' own port (/api/mod/usage-ledger/...), over plain http
 *   on the loopback address. Nothing names a third party.
 * - Prompts, tool content, tool details and raw API bodies stay off: the four switches are set to 0, so a value in the
 *   person's own shell or settings can't turn them on for a session CodeWorks starts.
 * - Everything goes in the session's settings file (`env`), not in the pane's environment, and a program Claude runs inherits those
 *   settings: a nested claude or the project's own OpenTelemetry app then sends to the same loopback address, keyless, and is turned
 *   away quietly (loader.ts quietRefusals, not Claude Code's hearing figures). NO_PROXY gets the loopback addresses so a proxy
 *   can't carry an export off the box.
 * - The session's key never sits in an environment: the helper below reads it from the file CODEWORKS_KEY_FILE names, when
 *   Claude Code asks for headers (settings key otelHeadersHelper).
 */
export const TELEMETRY_FEATURE = 'usage-ledger';
/** Where the helper script lives (CodeWorks' own state folder, mode 700 folder, 700 file). */
export const TELEMETRY_DIR = path.join(STATE_DIR, 'usage-ledger');
export const HELPER_NAME = 'otel-headers.sh';

/**
 * The helper: prints {"Authorization":"Bearer <key>"} from the first line of the session's key file ("Authorization: Bearer
 * <key>", the shape curl's -H @file reads). Anything that doesn't look like that prints nothing and fails, so no header goes out.
 */
export const HELPER_SCRIPT = `#!/bin/sh
f="\${CODEWORKS_KEY_FILE:-\${CODEWORKS_COPY_KEY_FILE:-}}"
[ -n "$f" ] && [ -f "$f" ] || exit 1
IFS= read -r line < "$f" || [ -n "$line" ] || exit 1
v=\${line#Authorization: }
case "$v" in
  "Bearer "*) ;;
  *) exit 1 ;;
esac
case "$v" in
  *[!A-Za-z0-9\\ ._-]*) exit 1 ;;
esac
printf '{"Authorization":"%s"}\\n' "$v"
`;

/**
 * Writes the helper (mode 700, in a folder of mode 700) unless it is already a regular file with exactly this text and mode;
 * returns its path. A link or anything else in its place is replaced (the temporary file is made new, `wx`, and renamed over it);
 * a link in place of the folder is refused. Honest limit: sessions run as the same user as CodeWorks and could rewrite the
 * helper, but it is written again at every launch.
 */
export function ensureHelper(dir = TELEMETRY_DIR): string {
  try { if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('the telemetry folder is a link'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* the folder is someone else's: the write below says */ }
  const file = path.join(dir, HELPER_NAME);
  let fine = false;
  try {
    const st = fs.lstatSync(file);
    fine = st.isFile() && (st.mode & 0o777) === 0o700 && fs.readFileSync(file, 'utf8') === HELPER_SCRIPT;
  } catch { /* none yet */ }
  if (!fine) {
    const tmp = path.join(dir, `.${HELPER_NAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
    try { fs.writeFileSync(tmp, HELPER_SCRIPT, { mode: 0o700, flag: 'wx' }); fs.chmodSync(tmp, 0o700); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing */ } throw e; }
  }
  return file;
}

/** The two addresses Claude Code posts to (this CodeWorks only). */
export const endpointOf = (signal: 'metrics' | 'logs', port = PORT): string => `http://127.0.0.1:${port}/api/mod/${TELEMETRY_FEATURE}/${signal}`;

/** The environment of a session that sends telemetry. Fixed; no value is a secret. */
export function telemetryEnv(port = PORT): Record<string, string> {
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_METRICS_EXPORTER: 'otlp',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_TRACES_EXPORTER: 'none',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: endpointOf('metrics', port),
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: endpointOf('logs', port),
    OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: 'delta',
    OTEL_LOG_USER_PROMPTS: '0',
    OTEL_LOG_TOOL_CONTENT: '0',
    OTEL_LOG_TOOL_DETAILS: '0',
    OTEL_LOG_RAW_API_BODIES: '0',
  };
}

/**
 * What the merge adds to the session's one settings file: the variables under `env` (and so over a value in the person's own
 * settings) with NO_PROXY, and the headers helper. `helper` is the script ensureHelper wrote.
 */
export function telemetrySettings(helper: string, port = PORT, noProxy: string | undefined = process.env.NO_PROXY ?? process.env.no_proxy): Record<string, unknown> {
  const np = withLoopback(noProxy);
  return { env: { ...telemetryEnv(port), NO_PROXY: np, no_proxy: np }, otelHeadersHelper: helper };
}

/** An existing NO_PROXY list with the loopback names added (once each). */
export function withLoopback(existing: string | undefined): string {
  const have = (existing ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const h of ['127.0.0.1', 'localhost']) if (!have.includes(h)) have.push(h);
  return have.join(',');
}
