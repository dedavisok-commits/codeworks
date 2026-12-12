import { HOME_PROFILE } from '../src/profile/home.js';

/**
 * True in the clean source, whose home profile is the clean one: a test that only makes sense
 * with the owner's own profile values (his console sites, his folders) skips there with it.skipIf(IN_CLEAN_SOURCE).
 */
export const IN_CLEAN_SOURCE = HOME_PROFILE.edition === 'clean';
