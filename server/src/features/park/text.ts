import { owner, ownerPossessive } from '../../lib/owner.js';

/**
 * The words Park the fleet puts in a session's Up next list, and the one that brings it back. Park asks for a safe stop and a
 * handoff file, and (only where it is safe) a commit on a branch of its own; it never asks the session to clear itself.
 */
/** A path put in words: control characters out, in backticks, so it can't break the sentence around it. */
const quoted = (file: string): string => `\`${file.replace(/[\u0000-\u001f\u007f-\u009f`]/g, '')}\``;

export function parkText(o: { file: string; commitBranch: string | null }): string {
  return [
    `Park, please (${owner()} pressed Park the fleet in CodeWorks, before a deploy, a reboot or going away): every session is being asked to stop at a safe point and leave its work findable.`,
    '',
    '1. Stop at a safe point: finish the step you are on if it takes only a few minutes, otherwise pause it cleanly. Leave no half-edited files, and no builds or background helpers running that nobody can find again. If background agents are running, ask them to stop at their next safe point and wait for their report; do not stop them. Do not cut off a running command.',
    `2. Write ${quoted(o.file)} for a session that remembers nothing of this conversation. In plain words: the goal in ${ownerPossessive()} own words where you have them; what is done (commits with ids, what was tested); what is in progress or uncommitted and exactly where it stands; the next steps as a checklist; decisions made and why; and anything that must not be touched.`,
    o.commitBranch
      ? `3. This folder is a git repository and no other session works in it, so commit your unfinished work on a new branch named ${o.commitBranch} (git switch -c ${o.commitBranch}, then commit what you changed; do not touch other branches, do not push). If a hook fails the commit, report it in the handoff file; don't fight it.`
      : '3. Do not commit or switch branches because of this request: list what is uncommitted in the handoff file instead.',
    '4. Bring the step checklist up to date.',
    '5. End your reply with the handoff file\'s full path, and stop there: start nothing new, and do not clear this session.',
  ].join('\n');
}

/** The first message after a parked session is brought back. */
export function backText(file: string, commitBranch: string | null, written = true): string {
  if (!written) return [
    `Welcome back (${owner()} pressed Bring back in CodeWorks).`,
    `No handoff was written (${quoted(file)} was not found). Check the step checklist and the folder to see where you were${commitBranch ? `, and the branch ${commitBranch}, where you were asked to commit` : ''}, and report to ${owner()} in one short message before you start anything.`,
  ].join('\n');
  return [
    `Welcome back (${owner()} pressed Bring back in CodeWorks).`,
    `Read ${quoted(file)}, the handoff you wrote before this session was parked, then carry on from it.${commitBranch ? ` Your unfinished work was committed on the branch ${commitBranch}; check where the folder is now before you change anything.` : ''} Check that the folder looks as the file says, and tell ${owner()} in one short message where you are before you start.`,
  ].join('\n');
}
