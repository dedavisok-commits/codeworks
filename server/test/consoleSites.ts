import { profile } from '../src/profile/index.js';

/**
 * The console sites a test's jobs run on: the profile's own (null keeps them as the defaults), or, where the profile lists
 * none (the clean edition), three public ones the tests name, saved as the owner's list would be.
 */
export const TEST_SITES = [
  { name: 'Google Cloud Console', url: 'https://console.cloud.google.com/' },
  { name: 'Google Play Console', url: 'https://play.google.com/console/' },
  { name: 'Anthropic Console', url: 'https://platform.claude.com/' },
];
export const testSites = (): typeof TEST_SITES | null => (profile().consoleSites.length ? null : TEST_SITES);
