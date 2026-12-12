import { describe, it, expect } from 'vitest';
import { Sessions } from '../src/services/sessions.js';
import { testProject } from './testProject.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

// Handoff in one flow: a session's handoff (asked, written, carried on in) belongs to the run it was asked of. Resume
// reuses the same id and view, so a launch or resume clears it: otherwise a resumed old session kept "Handed off: carried
// on in <new>", stayed out of the red context alert for good, and Home offered to End it again. No real tmux here.
const fake = () => {
  const tmux = { nextName: async () => 'cw-test-41', create: async () => undefined };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  return new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [`${TP.root}`] }) } as never);
};
const ID = '0aaaaaaa-1111-4222-8333-555555555555';

describe('a resumed session starts with no handoff', () => {
  it('Resume clears a handoff that was carried on in another session', async () => {
    const s = fake();
    s.ingest({ ts: Date.now() - 60_000, session_id: ID, project: 'test', agent: 'main', kind: 'note', summary: '', payload: null });
    s.setHandoff(ID, { file: `${TP.project}/.codeworks/handoff-2026-10-14-0900.md`, askedAt: Date.now() - 50_000, writtenAt: Date.now() - 40_000, next: 'bbbbbbbb-0000' });
    expect(s.get(ID)?.handoff?.next).toBe('bbbbbbbb-0000');
    await s.start({ project: `${TP.project}`, resume: ID, snapshot: false });
    expect(s.get(ID)?.tmux).toBe('cw-test-41');
    expect(s.get(ID)?.handoff).toBeUndefined();
    expect('handoff' in s.get(ID)!).toBe(false); // gone from the saved view too, not kept as an empty key
  });

  it('a fresh launch under a known id clears an old request still waiting for its file', async () => {
    const s = fake();
    s.ingest({ ts: Date.now() - 60_000, session_id: ID, project: 'test', agent: 'main', kind: 'note', summary: '', payload: null });
    s.setHandoff(ID, { file: `${TP.project}/.codeworks/handoff-2026-10-14-0901.md`, askedAt: Date.now() - 50_000 });
    await s.start({ project: `${TP.project}`, sessionId: ID, snapshot: false });
    expect(s.get(ID)?.handoff).toBeUndefined();
  });
});
