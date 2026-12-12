/**
 * One lock per session for everything that types into its terminal in steps (Send, Mode, Effort, Compact, answering a
 * question): a second one arriving mid-way would put its keys between the first one's.
 */
export const sessionLocks = new Set<string>();

/**
 * Who holds a session's lock, when it is worth telling the owner (his Send waits for the lock): 'handoff' while a fresh
 * handoff clears the session (services/handoffFresh.ts). The other holders are short and need no name.
 */
export const sessionLockWhy = new Map<string, string>();
