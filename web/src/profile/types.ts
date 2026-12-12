/**
 * What differs between the two editions in the web app (server/src/profile/types.ts says why). Every value that names
 * the owner, their box, folders, devices or projects lives in home.ts and nowhere else in web/src. The clean build
 * (CW_EDITION=clean, scripts/pack-clean.sh) sets __CW_EDITION__ to 'clean', so profile/index.ts picks clean.ts and the
 * bundler drops home.ts altogether.
 *
 * Workers adding a field: add it here, give the owner's value in home.ts and a neutral one in clean.ts, each in its own area's
 * block so parallel changes merge cleanly.
 */
export type Edition = 'home' | 'clean';

export interface WebProfile {
  edition: Edition;
  /** The owner's name before the server says it (lib/owner.ts). Clean: null ("you" wording until setup names them). */
  ownerName: string | null;

  // --- web wording and home-only parts ---
  /** What wording calls the server CodeWorks runs on ("Connected to this server"). Clean: "this server". Lower case in the
   *  middle of a sentence; lib/box.ts makes the capitalised form for a sentence start. */
  boxName: string;
  /** Where the console helper sends the owner's sessions: the sites named in DevConsole's text. Clean: none named. */
  consoleSitesText: string;
  /** Notepad's delete warning after "This can't be undone": what the project folders' disk has no snapshots of. Clean: nothing. */
  noSnapshotsNote: string;
  /** The folder CodeWorks' own automatic tests start sessions in (Home's Show test sessions tooltip). Clean: none. */
  testProjectPath: string;
  /** Who else may start sessions on their own, in "not one that … ran on its own" (Continue last's tooltip). */
  autoRunners: string;
  /** Settings › Project roots: the sentence about which folders may be added, and an example folder. */
  projectRootsAllowed: string;
  projectRootExample: string;
  /** Preview: ports it never connects to beyond the system's own (22, 25, 3306), each with what it is ("Port N is <what>, a service
   *  Preview never connects to"). Clean: none. */
  previewDeniedPorts: ReadonlyArray<readonly [number, string]>;
  /** Preview's empty-state sentence: the other kind of app it shows after the dev-server example ("or <this>"). */
  previewExampleApp: string;
  /** New session's start-of-session snapshot (home only, snap): the disk it leaves out, as its checkbox says it. */
  snapshotLeavesOut: string;
  /** That snapshot's size, as its checkbox says it (for example "10 GB"). */
  snapshotSize: string;
  /** The example local-network address the Phone window shows (its Wi-Fi note, the IP field's placeholder, the address error). */
  lanExample: string;
  /** The Tools window's label for the gateway service shown under "On <box>" (while OpenClaw is switched on). */
  gatewayLabel: string;
  /** The command an Android project's session runs to build and publish (Builds window). Clean: none (the window says how a build is filed instead). */
  androidBuildCommand: string;
  /** The old names an older server still sends for one release (see server/src/profile/types.ts legacyOwnerFields). Clean: null. */
  legacyOwnerFields: { waits: string; holdCode: string } | null;
  /** Import page (Design board): the message under the address box when it isn't an address (with an example), and the Import page button's
   *  tooltip. Home keeps its own exact wording; clean says it neutrally. */
  importAddressHint: string;
  importTooltip: string;

  // --- clean sign-in and setup ---
  /** The user name the sign-in page fills in for the browser's password manager (server: profile loginUser). */
  loginUser: string;

  // --- client servers ---
}
