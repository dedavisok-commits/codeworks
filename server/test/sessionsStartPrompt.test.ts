import { describe, it, expect } from 'vitest';
import { Sessions } from '../src/services/sessions.js';
import { interviewPrompt } from '../src/services/interview.js';
import { testProject } from './testProject.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

// New session › "What should Claude work on? (optional)": the dialog posts it as `prompt`, and Sessions.start hands it
// to Claude Code as its first message, after `--` at the end of the argv. No real tmux: create() only records the argv.
const fake = () => {
  const argvs: string[][] = [];
  const tmux = { nextName: async () => `cw-test-${argvs.length + 30}`, create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); } };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [`${TP.root}`] }) } as never);
  return { s, argvs };
};
/** What follows `--` (Claude's first message), or null when there is no `--`. */
const firstMessage = (argv: string[]) => (argv.includes('--') ? argv.slice(argv.indexOf('--') + 1) : null);

describe('New session: the starting prompt', () => {
  it("a new session's starting prompt goes to Claude as its first message, after -- at the end of the command line", async () => {
    const { s, argvs } = fake();
    await s.start({ project: `${TP.project}`, prompt: 'Fix the login page', snapshot: false });
    expect(firstMessage(argvs[0])).toEqual(['Fix the login page']);
    expect(argvs[0].at(-2)).toBe('--');
    // It is never mistaken for a flag's value: the session id, model and appended notes all come before it.
    expect(argvs[0].indexOf('--append-system-prompt')).toBeLessThan(argvs[0].indexOf('--'));
  });

  it('a prompt that starts with a dash still reaches Claude as the message, not as an option', async () => {
    const { s, argvs } = fake();
    await s.start({ project: `${TP.project}`, prompt: '--help me tidy the README' });
    expect(firstMessage(argvs[0])).toEqual(['--help me tidy the README']);
  });

  it('with no prompt Claude starts with nothing typed (no --)', async () => {
    const { s, argvs } = fake();
    await s.start({ project: `${TP.project}` });
    await s.start({ project: `${TP.project}`, prompt: '' });
    expect(firstMessage(argvs[0])).toBeNull();
    expect(firstMessage(argvs[1])).toBeNull();
  });

  it('resuming a conversation never sends the prompt again', async () => {
    const { s, argvs } = fake();
    await s.start({ project: `${TP.project}`, resume: '0aaaaaaa-1111-4222-8333-444444444444', prompt: 'Fix the login page' });
    expect(argvs[0]).toContain('--resume');
    expect(firstMessage(argvs[0])).toBeNull();
  });

  it("an interview's opening message takes the place of a typed prompt", async () => {
    const { s, argvs } = fake();
    await s.start({ project: `${TP.project}`, prompt: 'Fix the login page', interview: { idea: 'A parts inventory screen' } });
    expect(firstMessage(argvs[0])).toEqual([interviewPrompt('A parts inventory screen')]);
  });
});
