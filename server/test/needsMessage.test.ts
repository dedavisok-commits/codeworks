import { describe, it, expect } from 'vitest';
import { normalizeHook } from '../src/lib/normalize.js';
import { applyEvent, newSession } from '../src/lib/state.js';

// Carried over from the 1.x e2e specs (dashboard / realsession): the "needs you" message a session shows for a
// permission prompt reads "Allow: ...", not the event log's "Asking permission: ...".
const ROOTS = ['/srv/www'];

describe('needs-you message for a permission prompt', () => {
  it('a Bash permission request, fed through the real hook normaliser, asks "Allow: Running: ..." with the command as detail', () => {
    const hook = {
      hook_event_name: 'PermissionRequest', session_id: 's1', cwd: '/srv/www/test',
      tool_name: 'Bash', tool_input: { command: 'rm -rf build', description: 'Remove the build folder' },
    };
    const e = { ...normalizeHook(hook, ROOTS, 5000), id: 1 };
    expect(e.kind).toBe('permission_request');
    expect(e.summary).toBe('Asking permission: Running: Remove the build folder');
    const s = applyEvent(newSession('s1', {}, 0), e);
    expect(s.status).toBe('needs_input');
    expect(s.needs).toMatchObject({ kind: 'permission_request', message: 'Allow: Running: Remove the build folder', tool: 'Bash', detail: 'rm -rf build', at: 5000 });
    expect(s.needs?.message).not.toContain('Asking permission');
  });

  it('an Edit permission request asks "Allow: Editing <file>" with the file path as detail', () => {
    const hook = {
      hook_event_name: 'PermissionRequest', session_id: 's2', cwd: '/srv/www/test',
      tool_name: 'Edit', tool_input: { file_path: '/srv/www/test/index.html', old_string: 'a', new_string: 'b' },
    };
    const s = applyEvent(newSession('s2', {}, 0), { ...normalizeHook(hook, ROOTS, 7000), id: 2 });
    expect(s.needs?.message).toMatch(/^Allow: Editing .*index\.html$/);
    expect(s.needs?.detail).toBe('/srv/www/test/index.html');
  });
});
