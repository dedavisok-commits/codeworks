import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionTools, feedLine, safeSettings, serverLabel } from '../src/services/sessionTools.js';

const delta = (o: Record<string, unknown>) => JSON.stringify({ type: 'attachment', attachment: { type: 'deferred_tools_delta', ...o } });
const call = (name: string, input: Record<string, unknown> = {}, ts = '2026-10-10T10:00:00.000Z') =>
  JSON.stringify({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', id: 'x', name, input }] } });

describe('session tools', () => {
  it('labels servers', () => {
    expect(serverLabel('claude_ai_Google_Calendar')).toEqual({ label: 'Google Calendar', kind: 'claude.ai' });
    expect(serverLabel('plugin_context7_context7')).toEqual({ label: 'context7', kind: 'plugin' });
    expect(serverLabel('playwright')).toEqual({ label: 'playwright', kind: 'local' });
  });
  it('never exposes command arguments, env values or URL credentials', () => {
    const s = safeSettings('user', { command: '/usr/bin/npx', args: ['-y', 'x', '--api-key=SECRET'], env: { TOKEN: 'SECRET', B: '1' } });
    expect(JSON.stringify(s)).not.toContain('SECRET');
    expect(s).toEqual({ scope: 'user', type: 'stdio', command: 'npx', envNames: ['B', 'TOKEN'] });
    const h = safeSettings('project', { type: 'http', url: 'https://user:pw@mcp.example.com/sse?token=SECRET', headers: { Authorization: 'Bearer SECRET' } });
    expect(JSON.stringify(h)).not.toContain('SECRET');
    expect(h.url).toBe('https://mcp.example.com/sse');
  });
  it('tracks available tools, connection state and use per connector, skill and agent', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tools-'));
    const main = path.join(root, 's1.jsonl');
    fs.writeFileSync(main, [
      delta({ addedNames: ['Read', 'mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__get_thread', 'mcp__playwright__browser_click'], pendingMcpServers: ['claude_ai_TomTom_Maps'], failedMcpServers: [] }),
      call('mcp__claude_ai_Gmail__search_threads'), call('mcp__claude_ai_Gmail__search_threads'), call('Skill', { skill: 'pdf' }), call('Agent', { subagent_type: 'Explore' }), call('Read'),
      delta({ addedNames: [], removedNames: ['mcp__playwright__browser_click'], pendingMcpServers: [], failedMcpServers: ['claude_ai_TomTom_Maps'] }),
    ].join('\n') + '\n');
    fs.mkdirSync(path.join(root, 's1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(root, 's1', 'subagents', 'agent-a.jsonl'), call('mcp__claude_ai_Gmail__get_thread') + '\n');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-home-'));
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ userID: 'SECRET-ID', mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp'], env: { K: 'SECRET' } } } }));
    const r = new SessionTools(home).report(main, '/srv/www/x');
    const gmail = r.servers.find((s) => s.name === 'claude_ai_Gmail')!;
    expect(gmail).toMatchObject({ label: 'Gmail', kind: 'claude.ai', status: 'connected', calls: 3, manage: 'https://claude.ai/settings/connectors' });
    expect(gmail.tools).toEqual(['get_thread', 'search_threads']);
    expect(r.servers.find((s) => s.name === 'claude_ai_TomTom_Maps')?.status).toBe('failed');
    expect(r.servers.find((s) => s.name === 'playwright')).toMatchObject({ status: 'configured', settings: { command: 'npx', envNames: ['K'] } });
    expect(r.skillsUsed).toEqual([{ name: 'pdf', calls: 1, lastAt: Date.parse('2026-10-10T10:00:00.000Z') }]);
    expect(r.agentsUsed[0]).toMatchObject({ name: 'Explore', calls: 1 });
    expect(JSON.stringify(r)).not.toContain('SECRET');
    fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true });
  });
  it('feedLine ignores junk', () => {
    const s = { offset: 0, partial: '', available: new Set<string>(), pending: new Set<string>(), failed: new Set<string>(), sawDelta: false, calls: new Map(), skills: new Map(), agents: new Map(), workflows: 0 };
    feedLine(s, '{not json "tool_use"');
    feedLine(s, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] } }));
    expect(s.calls.size).toBe(0);
  });
  it('a tool call whose input names the tools-delta attachment is counted as a call, and never throws (2.1.300 logs it twice)', () => {
    const s = { offset: 0, partial: '', available: new Set<string>(), pending: new Set<string>(), failed: new Set<string>(), sawDelta: false, calls: new Map(), skills: new Map(), agents: new Map(), workflows: 0 };
    const grep = call('Grep', { pattern: 'deferred_tools_delta' });
    const blob = JSON.stringify({ type: 'api-request-blob', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Grep', input: { pattern: 'deferred_tools_delta' } }] } });
    expect(() => { feedLine(s, blob); feedLine(s, grep); }).not.toThrow();
    expect(s.calls.get('Grep')?.calls).toBe(1);
    expect(s.sawDelta).toBe(false);
    feedLine(s, delta({ addedNames: ['mcp__a__b'] }));
    expect([...s.available]).toEqual(['mcp__a__b']);
  });
});
