import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { normalizeHook, projectOf, describeTool, capPayload } from '../src/lib/normalize.js';
import { Tmux } from '../src/services/tmux.js';
import { hook, allHooks, SAMPLES_HERE } from './fixtures.js';

// The captured samples' own scratch folder (their project's parent), read from a sample rather than written here.
const ROOTS = SAMPLES_HERE ? ['/srv/www', '/home/sam/projects', path.dirname(String(hook('PreToolUse-Bash').cwd))] : [];

describe.skipIf(!SAMPLES_HERE)('normalizeHook (real samples)', () => {
  it('normalizes every captured event without throwing and keeps the session id', () => {
    for (const b of allHooks()) {
      const e = normalizeHook(b, ROOTS, 1);
      expect(e.session_id).toBe(b.session_id);
      expect(e.kind).toMatch(/^[a-z_]+$/);
      expect(e.summary.length).toBeGreaterThan(0);
      expect((e.payload as Record<string, unknown>).transcript_path).toBeUndefined();
    }
  });
  it('maps the project from cwd under a root', () => {
    expect(normalizeHook(hook('PreToolUse-Bash'), ROOTS).project).toBe('scratchproj');
  });
  it('summarizes tool calls in plain English', () => {
    expect(normalizeHook(hook('PreToolUse-Read'), ROOTS).summary).toBe('Reading notes.txt');
    expect(normalizeHook(hook('PreToolUse-Bash'), ROOTS).summary).toMatch(/^Running: /);
    expect(normalizeHook(hook('PermissionRequest-Bash'), ROOTS)).toMatchObject({ kind: 'permission_request' });
    expect(normalizeHook(hook('PostToolUseFailure-Read'), ROOTS).summary).toMatch(/^Read failed: File does not exist/);
    expect(normalizeHook(hook('Notification'), ROOTS).summary).toBe('Claude needs your permission');
    expect(normalizeHook(hook('SessionEnd'), ROOTS).summary).toBe('Session ended (prompt_input_exit)');
  });
  it('the session guard\'s refusal becomes a guard_refused event that names the command', () => {
    const e = normalizeHook({ hook_event_name: 'GuardRefused', session_id: 's', cwd: '/srv/www/scratchproj', tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'tmux   kill-server' }, rule: 'tmux-kill-server', reason: 'why' }, ROOTS);
    expect(e).toMatchObject({ kind: 'guard_refused', summary: 'Session guard refused: tmux kill-server', project: 'scratchproj', session_id: 's' });
    expect((e.payload as Record<string, unknown>).reason).toBe('why');
  });
  it('tags subagent events with type:id', () => {
    expect(normalizeHook(hook('SubagentStart'), ROOTS).agent).toBe('Explore:a439dc30a54c20f4b');
    const inner = allHooks().find((b) => b.hook_event_name === 'PreToolUse' && b.agent_id)!;
    expect(normalizeHook(inner, ROOTS).agent).toMatch(/^Explore:/);
  });
});

describe('helpers', () => {
  it('projectOf', () => {
    expect(projectOf('/srv/www/orders/app/x', ['/srv/www'])).toBe('orders');
    // Any other folder is named by its path: never '' and never a project's name.
    expect(projectOf('/srv/www', ['/srv/www'])).toBe('/srv/www');
    expect(projectOf('/elsewhere/proj', ['/srv/www'])).toBe('/elsewhere/proj');
    expect(projectOf('/home/sam', ['/srv/www'], '/home/sam')).toBe('~');
    expect(projectOf('/home/sam/', ['/srv/www'], '/home/sam')).toBe('~');
    expect(projectOf('/home/sam/wip/test', ['/srv/www'], '/home/sam')).toBe('~/wip/test');
    expect(projectOf('/home/sammy', ['/srv/www'], '/home/sam')).toBe('/home/sammy');
    expect(projectOf('/home/sam/projects/app/src', ['/srv/www', '/home/sam/projects'], '/home/sam')).toBe('app');
    expect(projectOf('/etc/apache2', ['/srv/www'], '/home/sam')).toBe('/etc/apache2');
    expect(projectOf('/', ['/srv/www'], '/home/sam')).toBe('/');
    // A hidden or dependency folder of a root is no project either: its path, never a project's name ("scratch").
    expect(projectOf('/srv/www/.scratch', ['/srv/www'], '/home/sam')).toBe('/srv/www/.scratch');
    expect(projectOf('/srv/www/.scratch/x', ['/srv/www'], '/home/sam')).toBe('/srv/www/.scratch/x');
    expect(projectOf('/srv/www/node_modules/x', ['/srv/www'], '/home/sam')).toBe('/srv/www/node_modules/x');
    expect(projectOf('/srv/www/vendor', ['/srv/www'], '/home/sam')).toBe('/srv/www/vendor');
    expect(projectOf('/home/sam/projects/.cache/x', ['/home/sam/projects'], '/home/sam')).toBe('~/projects/.cache/x');
    // …but a shallower root may still hold it in a project (the Android apps folder listed as a root as well).
    expect(projectOf('/srv/www/apphub/.foo', ['/srv/www', '/srv/www/apphub'], '/home/sam')).toBe('apphub');
    expect(projectOf('/srv/www/apphub/app/src', ['/srv/www', '/srv/www/apphub'], '/home/sam')).toBe('app');
  });
  it('tmux names for folders labelled by path', async () => {
    const t = new Tmux();
    (t as unknown as { list: () => Promise<unknown[]> }).list = async () => [{ name: 'cw-home-1' }]; // never the real tmux
    expect(await t.nextName('~')).toBe('cw-home-2');
    expect(await t.nextName('~/wip')).toBe('cw-home-wip-1');
    expect(await t.nextName('/etc/apache2')).toBe('cw-etc-apache2-1');
    expect(await t.nextName('/')).toBe('cw-root-1');
    expect(await t.nextName('webapp')).toBe('cw-webapp-1');
    expect(await t.nextName('/srv/www/.scratch')).toBe('cw-srv-www-scratch-1'); // never "scratch-2", a project's look
  });
  it('describeTool covers MCP and unknown tools', () => {
    expect(describeTool('mcp__claude_ai_Gmail__search_threads', {})).toBe('Using claude_ai_Gmail › search_threads');
    expect(describeTool('Grep', { pattern: 'foo', path: '/a/b' }, '/a')).toBe('Searching for "foo" in b');
  });
  it('capPayload keeps events under the cap', () => {
    const big = { tool_response: { stdout: 'x'.repeat(500_000) } };
    expect(JSON.stringify(capPayload(big)).length).toBeLessThanOrEqual(64 * 1024);
  });
});

describe('task notifications', () => {
  it.skipIf(!SAMPLES_HERE)('summarizes background-task notification prompts', () => {
    const b = allHooks().find((x) => String(x.prompt ?? '').startsWith('<task-notification>'))!;
    expect(normalizeHook(b, ROOTS).summary).toMatch(/^Background task (completed|update|\w+): /);
  });
});
