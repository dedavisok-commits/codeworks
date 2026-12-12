import type { WebProfile } from './types';

/** The installable clean edition (see types.ts): nothing of the owner's. */
export const CLEAN_PROFILE: WebProfile = {
  edition: 'clean',
  ownerName: null,

  // --- web wording and home-only parts ---
  boxName: 'this server',
  consoleSitesText: 'Google Cloud, Anthropic Console, or another',
  noSnapshotsNote: '.',
  testProjectPath: '',
  autoRunners: 'a helper or a test',
  projectRootsAllowed: 'Allowed: absolute folders on this server.',
  projectRootExample: '/home/dev/projects',
  previewDeniedPorts: [],
  previewExampleApp: 'another web app you run on a port',
  snapshotLeavesOut: 'the projects folder',
  snapshotSize: '',
  lanExample: '192.168.x.x',
  gatewayLabel: 'OpenClaw gateway',
  androidBuildCommand: '',
  legacyOwnerFields: null,
  importAddressHint: 'Type a web address, e.g. http://localhost/myapp/',
  importTooltip: 'Bring a live page (a local site or one of your servers) onto the board as shapes you can rearrange',

  // --- clean sign-in and setup ---
  loginUser: 'owner',

  // --- client servers ---
};
