import { describe, it, expect } from 'vitest';
import { absPath, claudeEditing, localSession, resolveOpen } from './Files/logic';
import { detectMentions, detectPorts } from './Preview/ports';
import { previewUrl } from './Preview';
import type { CwEvent } from '../lib/types';

const ev = (id: number, kind: string, payload: unknown, ts = 1_000_000, session = 's1'): CwEvent => ({ id, ts, session_id: session, project: 'p', agent: 'main', kind, summary: '', payload });

describe('Files logic', () => {
  it("follows no active session when it runs on another box (its folder is on the box), and a this server one as before", () => {
    const onBox = { id: 'B1', host: 'lamp2', cwd: '/srv/www/a' };
    const here: { id: string; cwd: string; host?: string } = { id: 'S1', cwd: '/srv/www/a' };
    expect(localSession(onBox)).toBeUndefined();
    expect(localSession(here)?.id).toBe('S1');
    expect(localSession(undefined)).toBeUndefined();
  });
  it('resolves relative and absolute terminal paths to a project', () => {
    const projects = [{ path: '/srv/www/a' }, { path: '/srv/www/a/sub' }, { path: '/srv/www/b' }];
    expect(absPath('/srv/www/a', './x/../src/app.ts')).toBe('/srv/www/a/src/app.ts');
    expect(resolveOpen({ cwd: '/srv/www/a', path: 'src/app.ts', line: 7 }, projects)).toEqual({ project: '/srv/www/a', rel: 'src/app.ts', line: 7 });
    expect(resolveOpen({ cwd: '/x', path: '/srv/www/a/sub/z.ts' }, projects)?.project).toBe('/srv/www/a/sub');
    expect(resolveOpen({ cwd: '/srv/www/a', path: '../../../etc/passwd' }, projects)).toBeNull();
  });
  it('detects Claude editing the same file in the last two minutes while working', () => {
    const now = 1_000_000 + 60_000;
    const events = [ev(1, 'pre_tool_use', { tool_name: 'Edit', tool_input: { file_path: '/p/f.ts' } })];
    const s = { id: 's1', status: 'working' as const };
    expect(claudeEditing(s, events, '/p/f.ts', now)).toBe(true);
    expect(claudeEditing(s, events, '/p/other.ts', now)).toBe(false);
    expect(claudeEditing({ ...s, status: 'idle' }, events, '/p/f.ts', now)).toBe(false);
    expect(claudeEditing(s, events, '/p/f.ts', now + 120_000)).toBe(false);
    expect(claudeEditing(s, [ev(1, 'pre_tool_use', { tool_name: 'Read', tool_input: { file_path: '/p/f.ts' } })], '/p/f.ts', now)).toBe(false);
  });
});

describe('Preview logic', () => {
  it('detects ports in Bash output, newest first, skipping reserved ports', () => {
    const out = (stdout: string) => ev(1, 'post_tool_use', { tool_name: 'Bash', tool_response: { stdout } });
    const events = [out('Local: http://localhost:5173/'), { ...out('listening on 127.0.0.1:3000 and 0.0.0.0:8080, api at localhost:7600'), id: 2 }, ev(3, 'post_tool_use', { tool_name: 'Read', tool_response: { stdout: 'localhost:4000' } })];
    expect(detectPorts(events)).toEqual([3000, 8080, 5173]);
  });
  it('keeps the address each port was mentioned with: the path and query of its newest mention, without the sentence around it', () => {
    const out = (id: number, stdout: string) => ev(id, 'post_tool_use', { tool_name: 'Bash', tool_response: { stdout } });
    const events = [
      out(1, 'Local: http://localhost:5173/ and the docs at http://localhost:4000/guide/intro. Sign in at http://localhost:4000/login'),
      out(2, 'Open http://127.0.0.1:53682/auth?state=abc123, then wait (or try http://localhost:5173/admin).'),
      out(3, 'odd: http://localhost:8080//twice and "http://localhost:9000/x?y=1" and localhost:7600/codeworks and 0.0.0.0:3000'),
    ];
    expect(detectMentions(events)).toEqual([
      { port: 8080, path: '/twice' }, { port: 9000, path: '/x?y=1' }, { port: 3000, path: '/' }, // newest output first (7600: CodeWorks' own)
      { port: 53682, path: '/auth?state=abc123' }, { port: 5173, path: '/admin' }, // 5173's newest mention, not "/" before it
      { port: 4000, path: '/login' }, // within one output, its last mention
    ]);
    expect(detectPorts(events)).toEqual([8080, 9000, 3000, 53682, 5173, 4000]);
  });
  it('builds the preview URL for https and for the http dev fallback', () => {
    expect(previewUrl(5173, '/a', { protocol: 'https:', hostname: 'box' }, null)).toBe('https://box:7444/__cw/port/5173?to=%2Fa');
    expect(previewUrl(5173, '/', { protocol: 'http:', hostname: 'localhost' }, 7642)).toBe('http://localhost:7642/__cw/port/5173?to=%2F');
    expect(previewUrl(5173, '/', { protocol: 'http:', hostname: 'localhost' }, null)).toBeNull();
  });
});
