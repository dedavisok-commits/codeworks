import { setOwner } from './owner';

/**
 * What GET /api/edition says (server/src/routes/setup.ts): the edition, the owner's name, the version, how far a clean
 * server's setup is (null when it is done, and always at home) and, on a clean server, the preview door's own address.
 */
/** `consent`: the school's notice, between the password and Sign in to Claude (only on a server that has one). */
export type SetupStage = 'welcome' | 'password' | 'consent' | 'claude' | 'name' | 'missing';
export interface EditionInfo {
  edition: 'home' | 'clean';
  owner: string;
  version: string;
  /** firstAccount: 'server' on a standalone install (the password is set on the server's command line); absent on a rented
   *  server (a temporary login the owner was given). */
  setup: null | { stage: SetupStage; user?: string; expired?: boolean; locked?: boolean; firstAccount?: 'server' | 'temporary'; consent?: true };
  previewOrigin: string | null;
}

let preview: string | null = null;
/** What a preview door's address may look like: https with a host (and a port), or http only on localhost (an SSH tunnel). */
export const PREVIEW_ORIGIN = /^(?:https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/localhost:\d{1,5})$/i;

/** The preview door's address on a clean server (https://name-preview.example.com behind Cloudflare, https://<tailnet
 *  name>:7444 or http://localhost:7444 behind a private door), or null (home: https://<host>:7444). */
export function cleanPreviewOrigin(): string | null { return preview; }

/** Keep what the server said: the owner's name for wording, and the preview door's address. */
export function applyEditionInfo(info: EditionInfo): void {
  setOwner(info.owner);
  preview = typeof info.previewOrigin === 'string' && PREVIEW_ORIGIN.test(info.previewOrigin) ? info.previewOrigin : null;
}
