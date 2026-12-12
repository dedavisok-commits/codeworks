import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFrontmatter, scanAllCommands, BUILTIN_COMMANDS } from '../src/services/commands.js';

let tmp: string; let home: string; let proj: string;
const w = (f: string, s: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-cmds-'));
  home = path.join(tmp, 'home'); proj = path.join(tmp, 'proj');
  w(path.join(home, '.claude/commands/deploy.md'), '---\ndescription: Deploy the app\n---\nbody');
  w(path.join(home, '.claude/commands/git/sync.md'), '# Sync with origin\nmore');
  w(path.join(home, '.claude/skills/pdf-tools/SKILL.md'), '---\nname: pdf-tools\ndescription: >\n  Work with PDFs\n  and forms\n---\nx');
  w(path.join(home, '.claude/plugins/cache/mk/myplug/aaa/skills/lint/SKILL.md'), '---\nname: lint\ndescription: Lint things\n---\n');
  w(path.join(home, '.claude/plugins/cache/mk/myplug/aaa/commands/go.md'), 'Go go go');
  w(path.join(proj, '.claude/commands/deploy.md'), '---\ndescription: Project deploy\n---\n');
  w(path.join(proj, '.claude/skills/local/SKILL.md'), '---\ndescription: Local skill\n---\n');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('parseFrontmatter', () => {
  it('reads simple, quoted and block values; passes through when absent', () => {
    expect(parseFrontmatter('---\nname: "x y"\ndescription: hi\n---\nbody').meta).toEqual({ name: 'x y', description: 'hi' });
    expect(parseFrontmatter('---\nd: >\n  a\n  b\n---\n').meta.d).toBe('a b');
    expect(parseFrontmatter('no frontmatter')).toEqual({ meta: {}, body: 'no frontmatter' });
  });
});

describe('scanAllCommands', () => {
  it('finds user commands, namespaced subdir commands, skills and plugin items', () => {
    const all = scanAllCommands({ home });
    const get = (n: string) => all.find((c) => c.name === n);
    expect(get('/deploy')).toMatchObject({ source: 'user', description: 'Deploy the app' });
    expect(get('/git:sync')).toMatchObject({ source: 'user', description: 'Sync with origin' });
    expect(get('/pdf-tools')).toMatchObject({ source: 'skill', description: 'Work with PDFs and forms' });
    expect(get('/myplug:lint')).toMatchObject({ source: 'plugin' });
    expect(get('/myplug:go')).toMatchObject({ source: 'plugin', description: 'Go go go' });
    expect(get('/compact')?.source).toBe('builtin');
  });
  it('adds project commands and skills, which win name clashes', () => {
    const all = scanAllCommands({ home, projectDir: proj });
    expect(all.find((c) => c.name === '/deploy')).toMatchObject({ source: 'project', description: 'Project deploy' });
    expect(all.find((c) => c.name === '/local')).toMatchObject({ source: 'skill' });
    expect(all.filter((c) => c.name === '/deploy')).toHaveLength(1);
  });
  it('tolerates missing directories and has the required built-ins', () => {
    const all = scanAllCommands({ home: path.join(tmp, 'nope') });
    expect(all.length).toBe(BUILTIN_COMMANDS.length);
    for (const n of ['/help', '/clear', '/compact', '/usage']) expect(all.some((c) => c.name === n)).toBe(true);
  });
});

describe('parseInit (Claude Code inventory)', () => {
  it('reads slash and terminal commands, drops internal ones, ignores other lines', async () => {
    const { parseInit } = await import('../src/services/commands.js');
    expect(parseInit('{"type":"assistant"}')).toBeNull();
    expect(parseInit('not json')).toBeNull();
    const inv = parseInit(JSON.stringify({ type: 'system', subtype: 'init', slash_commands: ['clear', '__remote-workflow', 'hookify:list'], terminal_slash_commands: ['doctor', 'clear'], plugins: [{ name: 'hookify', path: '/x' }, { bad: 1 }] }));
    expect(inv).toEqual({ names: ['clear', 'hookify:list', 'doctor'], plugins: [{ name: 'hookify', path: '/x' }], skills: [], agents: [] });
  });
});
