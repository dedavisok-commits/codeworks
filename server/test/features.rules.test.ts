import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envNameProblem, launchPieceProblems, RESERVED_IDS, routeProblem } from '../src/features/rules.js';

// The design notes: the fixed lists the loader and the launch merge hold features to.
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** The first path part of every route the core registers under /api/ (feature folders aside). */
function coreFirstParts(): Set<string> {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!(dir === SRC && (e.name === 'features' || e.name === 'homeFeatures'))) walk(p); continue; }
      if (!/\.(ts|mjs)$/.test(e.name)) continue;
      const text = fs.readFileSync(p, 'utf8');
      for (const m of text.matchAll(/\.(?:get|post|put|delete|patch|all|route)\(\s*['"`]\/api\/([a-z][a-z0-9-]*)/g)) out.add(m[1]);
      for (const m of text.matchAll(/url:\s*['"`]\/api\/([a-z][a-z0-9-]*)/g)) out.add(m[1]);
    }
  };
  walk(SRC);
  for (const m of fs.readFileSync(path.join(SRC, 'app.ts'), 'utf8').matchAll(/'\/api\/([a-z][a-z0-9-]*)/g)) out.add(m[1]);
  return out;
}

describe('feature rules', () => {
  it("every core route's first path part is a reserved id, so no feature's /api/<id>/ can collide with it", () => {
    const missing = [...coreFirstParts()].filter((p) => !RESERVED_IDS.has(p));
    expect(missing).toEqual([]);
    for (const id of ['mod', 'hooks', 'login', 'logout', 'me', 'health', 'editor', 'setup', 'edition', 'claude-login', 'features']) expect(RESERVED_IDS.has(id)).toBe(true);
  });

  it('routes: /api/<id>, /api/<id>/..., or a fixed /api/mod/<id>/<verb>', () => {
    expect(routeProblem('done', '/api/done')).toBeNull();
    expect(routeProblem('done', '/api/done/list/:project')).toBeNull();
    expect(routeProblem('done', '/api/mod/done/check')).toBeNull();
    expect(routeProblem('done', '/api/mod/done/check', 'POST')).toBeNull();
    expect(routeProblem('done', '/api/mod/done/check', 'GET')).toMatch(/POST only \(it was GET\)/);
    expect(routeProblem('done', '/api/done/list', 'GET')).toBeNull();
    expect(routeProblem('done', '/api/mod/done/:id')).toMatch(/fixed address/);
    expect(routeProblem('done', '/api/mod/done/*')).toMatch(/fixed address/);
    expect(routeProblem('done', '/api/mod/done/')).toMatch(/needs a verb/);
    expect(routeProblem('done', '/api/doneish')).toMatch(/feature's routes are/);
    expect(routeProblem('done', '/api/sessions/x')).toMatch(/feature's routes are/);
    expect(routeProblem('done', '/ws')).toMatch(/feature's routes are/);
  });

  it('launch pieces: refused flags in both forms, settings keys, environment names', () => {
    expect(launchPieceProblems({ args: ['--verbose'], env: { MY_FEATURE_FILE: '/x' }, settings: { sandbox: { enabled: true }, permissions: { deny: ['Bash(rm:*)'] } }, dirs: [{ path: '/srv/x', access: 'read' }] })).toEqual([]);
    expect(launchPieceProblems({ args: ['--model', 'haiku'] })).toEqual(["args: --model is CodeWorks' own"]);
    expect(launchPieceProblems({ args: ['--permission-mode=bypassPermissions'] })).toEqual(["args: --permission-mode is CodeWorks' own"]);
    // Policy settings, fetched plugins, channels and any --dangerously-* flag (2026-11-09 review)
    for (const f of ['--managed-settings', '--plugin-url', '--plugin-dir-no-mcp', '--channels', '--dangerously-load-development-channels',
      '--tools', '--disallowedTools', '--disallowed-tools', '--exec', '--sdk-url', '--betas', '--dangerously-anything-new']) {
      expect(launchPieceProblems({ args: [`${f}=x`] })).toEqual([`args: ${f} is CodeWorks' own`]);
      expect(launchPieceProblems({ args: [f, 'x'] })).toEqual([`args: ${f} is CodeWorks' own`]);
    }
    expect(launchPieceProblems({ args: ['--dangerously-skip-permissions', '--', 'hi'] })).toHaveLength(2);
    expect(launchPieceProblems({ args: ['-r'] })).toHaveLength(1);
    expect(launchPieceProblems({ settings: { hooks: {} } })).toEqual(['settings: hooks may not be set by a feature']);
    expect(launchPieceProblems({ settings: { disableAllHooks: true, env: { A: 'b' } } })).toHaveLength(2);
    expect(launchPieceProblems({ settings: { permissions: { defaultMode: 'bypassPermissions', allow: ['Bash'] } } })).toHaveLength(2);
    expect(launchPieceProblems({ settings: { apiKeyHelper: '/bin/x' } })).toHaveLength(1);
    expect(launchPieceProblems({ dirs: [{ path: 'rel', access: 'write' }], pluginDirs: ['rel'] })).toHaveLength(2);
    for (const n of ['PATH', 'HOME', 'NODE_OPTIONS', 'CLAUDE_CONFIG_DIR', 'CODEWORKS_KEY_FILE', 'CODEWORKS_COPY_KEY_FILE', 'ANTHROPIC_API_KEY', 'LD_PRELOAD']) {
      expect(envNameProblem(n)).not.toBeNull();
    }
    expect(envNameProblem('lower')).toMatch(/capital letters/);
    // Claude Code's own, loaders, proxies and certificate checks, shells' start-up files, git's SSH command (lane 1C's review).
    for (const n of ['CLAUDE_CODE_ENABLE_TELEMETRY', 'CLAUDE_CODE_USE_BEDROCK', 'LD_AUDIT', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS', 'BASH_ENV', 'ENV', 'GIT_SSH_COMMAND']) {
      expect(envNameProblem(n)).not.toBeNull();
    }
    expect(envNameProblem('OTEL_METRICS_EXPORTER')).toMatch(/CodeWorks sets it/); // OpenTelemetry is the usage ledger's alone (features/telemetry.ts)
    expect(envNameProblem('OTEL_LOG_USER_PROMPTS')).not.toBeNull();
    expect(envNameProblem('MY_FEATURE_FILE')).toBeNull();
    for (const key of ['skipDangerousModePermissionPrompt', 'enabledPlugins', 'extraKnownMarketplaces', 'fileSuggestion', 'agent', 'cleanupPeriodDays']) {
      expect(launchPieceProblems({ settings: { [key]: 1 } })).toEqual([`settings: ${key} may not be set by a feature`]);
    }
  });
});
