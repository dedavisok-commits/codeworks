import { PROFILE } from '../profile';

/**
 * What wording calls the server CodeWorks runs on: "this server" at home, "this server" on a clean server (profile boxName).
 * A constant for the whole build, so module-level text may use it. BOX_CAP starts a sentence ("This server serves no
 * sites"); BOX_OWN is the possessive ("this server's", "this server's").
 */
export const BOX: string = PROFILE.boxName;
export const BOX_CAP: string = BOX.charAt(0).toUpperCase() + BOX.slice(1);
export const BOX_OWN: string = BOX.endsWith('s') ? `${BOX}'` : `${BOX}'s`;
