/**
 * What differs between the two editions of CodeWorks: the clean edition is the installable
 * one, with nothing of anyone's in it; the home edition is the build its first owner runs on their own server.
 *
 * Every value that names the home edition's owner, box, folders, devices or projects lives in home.ts, never anywhere
 * else in the code. The clean package (scripts/pack-clean.sh) replaces the built home.js with clean.js, so none of it
 * ships, and its cleanliness check refuses a package in which any of those details still turn up.
 *
 * To add a field: add it here, give the home value in home.ts and a neutral one in clean.ts, each in its own area's
 * block so changes made side by side merge cleanly.
 */
export type Edition = 'home' | 'clean';

export interface Profile {
  edition: Edition;
  /** The owner's first name in wording ("Tell the owner in your reply"). Clean: null until setup names the owner (owner.json). */
  ownerName: string | null;
  /** What the sign-in answers as the user name (routes/auth.ts). */
  loginUser: string;
  /** Folders projects are found in, by default (services/settings.ts; `~` is the home folder). */
  projectRoots: string[];
  /** Restore points' stores (config.ts RESTORE_DIR) when no override is set. Clean: under the home folder. */
  restoreDir: string;
  /**
   * Own-copy sessions' copies (config.ts COPIES_DIR) when no override is set. Never a dot-folder made 0700 straight in the home
   * folder: the folder browser locks those as private settings (lib/folderSafety.ts privateLock), and sessions start in copies.
   */
  copiesDir: string;
  /** Client server records (Client servers window, home only): null turns the window off. */
  clientsDir: string | null;
  /** The Mods window's frozen mods, check reports and caches (config.ts MODS_DIR) when no override is set. Clean: under the home folder. */
  modsDir: string;
  /** File names the Mods window's check treats as secrets wherever a mod names them (home: one project's key files). Clean: none. */
  secretFileNames: string[];

  // --- server wording and literals ---

  /** Boxes CodeWorks never connects to (home only; names live in offLimitsList.ts, not in the clean package). `message` is the
   *  refusal as the home edition has always worded it; null: the neutral wording in services/remote/offLimits.ts. */
  offLimitsHosts: { names: string[]; domains: string[]; addresses: string[]; message: string | null };
  /** This server's name in wording (lib/owner.ts boxName): "this server" / "this server". */
  boxName: string;
  /** The owner's full name in rules text ("the owner"); null: the first name is used. */
  ownerFullName: string | null;
  /**
   * Who a stored Waiting On You entry says wrote it when the owner did ('owner' at home, so the files and the web app
   * keep working). Compared as a plain word, never shown.
   */
  ownerActor: string;
  /** What a session is told when the owner skipped "Take a snapshot at start"; {owner} stands for the owner's name. */
  skipSnapshotNote: string;
  /** The separate data disk's mount point (an absolute folder); empty when there is none. */
  dataRoot: string;
  /** Top-level areas (besides homes) project roots may sit under, by their first folder's name ('srv' allows /srv/...). */
  allowedRootAreas: string[];
  /** Disks the System tab shows. */
  diskList: { path: string; label: string }[];
  /** Folders restore points work under, and what is said about a folder outside them. */
  restoreBases: string[];
  restoreRefusal: string;
  /** How old system snapshots go, in the Control page's snapshot preview (after "A snapshot that fills to 100% becomes unusable;"). */
  snapshotCleanup: string;
  /** The folder the sign-in terminal starts in. */
  signinFolder: string;
  /** The interview note's lines about running Bash (the start-of-session snapshot is home only). */
  interviewBashLines: string[];
  /**
   * A rules index, which new projects point to (services/rulesIndex.ts): `pointerFile` holds the short block
   * every new project's CLAUDE.md gets near its top, the lines from `<!-- <marker>:start ... -->` to `<!-- <marker>:end -->`,
   * copied exactly when the project is made; `refresh` is what this server's node runs (in the background) to put the new
   * project in the index. null: no index, so no block and nothing run.
   */
  rulesIndex: { pointerFile: string; marker: string; refresh: string[] } | null;
  /** Folder new Android apps go in by default (Settings). */
  androidRoot: string;
  /** Android tools' root: SDK, emulators, scrcpy and the apps' build folders live under it. */
  androidHome: string;
  /** A phone's address must look like this (an example in the message shown when it doesn't). */
  lanExample: string;
  /** Folders (absolute) the Android tools never open files from (a project's secrets and keys). */
  neverOpenAppDirs: string[];
  /**
   * The folder of a project that runs always-on sessions of its own, looked after by another session: never given restore
   * points, its .codeworks folder never tightened. Empty: none.
   */
  assistantDir: string;
  /** How messages call that project (for example "the always-on project"). */
  assistantLabel: string;
  /** CodeWorks' own automatic tests' throwaway project. */
  testFolder: string;
  /** Folders (absolute) whose sessions are started by machines, not typed in. */
  automaticFolders: string[];
  /** The name prefix of such sessions. Empty: none. */
  automaticSessionPrefix: string;
  /** Other private folders under ~/.config, ~/.local/state, and absolute key and backup folders, locked in the folder browser. */
  lockedConfigFolders: string[];
  lockedStateFolders: string[];
  lockedKeyFolders: string[];
  lockedBackupFolders: string[];
  /** Name patterns of the home-only services the Control tab lists (systemctl list-units), and the ones it may restart. */
  extraUnitGlobs: string[];
  extraRestartableUnits: string[];
  /** Links the Control tab and Tools page show for OpenClaw's control page and that project's dashboards. */
  openclawControlUrl: string;
  assistantDashboards: { name: string; url: string }[];
  /** Where OpenClaw config patches are saved a copy of. Empty: they aren't saved. */
  openclawPatchesDir: string;
  /** This server's OpenClaw, for the OpenClaw feature (features/openclaw, services/control/openclaw.ts). */
  openclaw: OpenClawProfile;

  // --- home-only parts ---
  /** The console helper's site list when nothing is saved yet (services/consoleJobs.ts). Clean: none. */
  consoleSites: Array<{ name: string; url: string }>;
  /**
   * For one release after the owner-wording rename, the old names the home edition's server still sends beside the new ones, so a
   * browser tab opened before the update keeps working: `waits` (the to-do step flag) and `holdCode` (Up next's hold code for a
   * checklist step that is the owner's). Clean: null (no old tabs exist).
   */
  legacyOwnerFields: { waits: string; holdCode: string } | null;

  // --- clean sign-in and setup ---

  // --- client servers ---
  /** The Client servers window's fixed picks (homeFeatures/clients/). Clean: null (with clientsDir null the window is off). */
  clientServers: ClientServersProfile | null;

  // --- coordinator sessions by default ---
  /**
   * New sessions start as Coordinator sessions unless the box is unticked (Settings › Start sessions as Coordinator
   * sessions starts on; services/coordinator.ts). Home: on. Clean: off (an Opus coordinator plus an Opus coder is the
   * costly way to start, not decided for others).
   */
  coordinatorByDefault: boolean;
}

/** Where this server's OpenClaw lives and what it is held to (the OpenClaw feature). */
export interface OpenClawProfile {
  /** The user OpenClaw runs as; its command line is run as that user (sudo -n -H -u). */
  user: string;
  /** The Node program and OpenClaw's entry file that make its command line. */
  node: string;
  entry: string;
  /** Its settings file, named in what a change says it writes. */
  configPath: string;
  /** The loopback port its gateway answers /healthz on. */
  healthPort: number;
  /** The systemd --user unit of that user that runs the gateway. */
  gatewayUnit: string;
  /** The release it is held to and why (said when a change would move it); null: no release is held. */
  pinned: { version: string; why: string } | null;
  /** The first and last 3 bytes of the gateway certificate's SHA-256 fingerprint a phone pins; null: no pin is checked. */
  phonePin: { prefix: string; suffix: string } | null;
}

/** Client servers: where the rented servers' addresses live and the defaults for a new one. */
export interface ClientServersProfile {
  /** The domain at Cloudflare the addresses are under: "<name>.<domain>" and "<name>-preview.<domain>". */
  domain: string;
  /**
   * DigitalOcean regions suggested for a new server, in order: the first that offers the size picked (live list) is the
   * default. A size isn't offered in every region, so the
   * suggestion follows the size; when none of these offers it, the first region that does.
   */
  regions: string[];
  /** IANA time zone the new server is set to. */
  timezone: string;
  /** Tailscale tag a client server joins with, when tailscale.json gives none. */
  tailscaleTag: string;
  /** Put before the address name for the DigitalOcean server, its project, firewall, the Tunnel and the Tailscale name. */
  namePrefix: string;
  /** Address names that are never given to a client (the domain's own names, words that would confuse). */
  reservedNames: string[];
}
