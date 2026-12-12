import os from 'node:os';
import path from 'node:path';
import type { Profile } from './types.js';

/** The installable clean edition (see types.ts): nothing of the owner's. */
export const CLEAN_PROFILE: Profile = {
  edition: 'clean',
  ownerName: null,
  loginUser: 'owner',
  projectRoots: [path.join(os.homedir(), 'projects')],
  restoreDir: path.join(os.homedir(), '.codeworks-restore'),
  clientsDir: null,
  modsDir: path.join(os.homedir(), '.codeworks-mods'),
  copiesDir: path.join(os.homedir(), 'codeworks-copies'),
  secretFileNames: [],

  // --- server wording and literals ---
  offLimitsHosts: { names: [], domains: [], addresses: [], message: null },
  boxName: 'this server',
  ownerFullName: null,
  ownerActor: 'owner',
  skipSnapshotNote: '',
  dataRoot: '',
  allowedRootAreas: ['srv'],
  diskList: [{ path: '/', label: 'Root' }],
  restoreBases: [path.join(os.homedir(), 'projects')],
  restoreRefusal: 'Restore points are only for project folders under your projects folder.',
  snapshotCleanup: 'remove old snapshots before that (a cron job can do it).',
  signinFolder: os.homedir(),
  interviewBashLines: ['  interrupted by prompts (Write creates the folders it needs).'],
  rulesIndex: null,
  androidRoot: path.join(os.homedir(), 'projects'),
  androidHome: path.join(os.homedir(), 'android'),
  lanExample: '192.168.x.x',
  neverOpenAppDirs: [],
  assistantDir: '',
  assistantLabel: '',
  testFolder: path.join(os.homedir(), 'projects', 'test'),
  automaticFolders: [],
  automaticSessionPrefix: '',
  lockedConfigFolders: [],
  lockedStateFolders: [],
  lockedKeyFolders: [],
  lockedBackupFolders: [],
  extraUnitGlobs: [],
  extraRestartableUnits: [],
  openclawControlUrl: '',
  assistantDashboards: [],
  openclawPatchesDir: '',
  // As the clean install's OpenClaw step puts it (deploy/install/steps/120-openclaw.sh): for the working user, in its own npm folder.
  openclaw: {
    user: (() => { try { return os.userInfo().username; } catch { return path.basename(os.homedir()); } })(),
    node: '/usr/bin/node',
    entry: path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', 'openclaw', 'dist', 'index.js'),
    configPath: path.join(os.homedir(), '.openclaw', 'openclaw.json'),
    healthPort: 18789,
    gatewayUnit: 'openclaw-gateway.service',
    pinned: null,
    phonePin: null,
  },

  // --- home-only parts ---
  consoleSites: [],
  legacyOwnerFields: null,

  // --- clean sign-in and setup ---

  // --- client servers ---
  clientServers: null,

  // --- coordinator sessions by default ---
  coordinatorByDefault: false,
};
