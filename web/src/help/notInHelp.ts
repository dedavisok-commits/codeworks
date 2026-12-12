/**
 * NOT_IN_HELP, in a file of its own (re-exported by manifest.ts): one entry per line, so lanes adding lines at once merge
 * cleanly (.gitattributes gives this file git's union merge, which keeps both sides' lines). Keep it that way: never an
 * entry over two lines, never a line that only closes or opens something besides the first and last.
 *
 * Pure data (no imports): the web app, the Vite build and the help check all read it.
 */

/**
 * Code in WATCHED that no topic describes, with why: pure plumbing (it decides nothing the owner sees and nothing Help
 * states), types, tests' helpers, code nothing uses, and the parts of the phone layout (MobileShell, under 600 px wide)
 * that Help says nothing about. A file whose behaviour the owner can see, or that a topic or a glossary term states (a
 * limit, a wait, a colour, a message, a refused port, a list of tabs or keys, which devices get a feature), belongs in
 * the covers of each topic that states it (for a glossary term, a topic the term links to) instead, even when it looks
 * like plumbing or like the phone layout's. Phone-layout files are listed one by one, never as a folder, so a new file
 * there is still reported. A folder ends in "/". An entry here is never in a topic's covers too, as a file or inside a
 * covered folder (format.test.ts checks it).
 */
export const NOT_IN_HELP: Readonly<Record<string, string>> = {
  // The web app
  'web/src/win/screens/testkit.ts': 'tests only',
  'web/src/test/': 'tests only (the temp folder each test file gets)',
  'web/src/profile/': "the edition's fixed values (one codebase with an edition switch): each is stated by the topic of the code that uses it",
  'server/src/lib/retention.ts': 'plumbing: where the stores read their keeping times; the Data and retention topic (retention) explains them',
  'web/src/lib/owner.ts': "plumbing: the owner's name for wording",
  'web/src/lib/box.ts': "plumbing: what wording calls the server (the home server's name at home, \"this server\" in the clean edition)",
  'web/src/edition.d.ts': 'types only',
  'web/src/novnc.d.ts': 'types only (the noVNC module the Dev Console\'s Take the wheel loads)',
  'web/src/win/parts/SessionCard.tsx': 'nothing uses it',
  'web/src/win/parts/SessionList.tsx': 'nothing shows it: Wrapped.tsx\'s history page is never opened (Shell.tsx sends that address to Home)',
  'web/src/panels/Placeholder.tsx': 'nothing uses it',
  'web/src/components/NewSessionDialog.tsx': 'nothing uses it (New session is web/src/win/parts/NewSessionDialog.tsx)',
  'web/src/components/useNow.ts': 'a ticking clock for the phone layout\'s Dashboard and Needs you panels',
  'web/src/lib/channel.ts': 'how the CodeWorks windows of one browser tell each other things; the code that sends and hears a message decides what it does',
  'web/src/lib/types.ts': 'types only: the shapes of what the server sends',
  'web/src/panels/Dashboard/index.tsx': 'the phone layout\'s Dashboard panel (its More menu), which Help doesn\'t describe; dashboard.css is also the desktop\'s, so the Activity topics cover it',
  'web/src/panels/Dashboard/Section.tsx': 'a part of the phone layout\'s Dashboard panel',
  'web/src/panels/Dashboard/logic.ts': 'what the phone layout\'s Dashboard panel shows',
  'web/src/panels/History/index.tsx': 'the phone layout\'s Sessions panel (its More menu), which Help doesn\'t describe',
  'web/src/panels/NeedsYou/index.tsx': 'shown only in the phone layout (logic.ts and dismissed.ts also count for the desktop\'s window title and notifications)',
  'web/src/panels/NeedsYou/PromptButtons.tsx': 'answer buttons only the phone layout shows (its Needs you list and the Terminal\'s quick bar)',
  // The feature kit: listed file by file, never as the folders, so each feature's own folder
  // under web/src/features/ and server/src/features/ still needs its own topic.
  'web/src/features/types.ts': 'types only: the shape every web feature is written to',
  'web/src/features/discover.ts': 'plumbing: turns the feature folders Vite found into the list of web features',
  'web/src/win/viewKinds.ts': "the window list: one line per kind of window (its name and header colour); each window's own topic says what it shows",
  'web/src/features/Slot.tsx': "plumbing: draws the entries features add to the screens' slots (each in its own error boundary) and finds the windows features add; what an entry shows is its feature's topic's, and the shared topic of a screen lists what plugs in",
  'web/src/win/views/index.ts': "plumbing: the list of which file draws which window kind (one file per window, under web/src/win/views/); what a window shows is its own topic's, and a window the list lacks shows the Windows topic's \"needs a newer CodeWorks\" note",
  'web/src/win/boardRequests.ts': "the one-shot store of \"open this board\" requests (the Browser window's To Design board, /cw-board); the Design board window that takes them is web/src/win/views/design.tsx, which the Design board topic covers",
  'web/src/win/views/phone.tsx': "a few lines that hand the session to the Phone panel (the Phone topic covers the panel)",
  'web/src/win/parts/slotProject.ts': "plumbing: the project folder a window hands to the parts features add",
  'web/src/features/all.ts': "plumbing: finds the web features' folders; what each feature shows is its own topic's",
  // Shared parts: used by features, shown by none of them yet; each feature's own
  // topic says what its window does with them.
  'web/src/lib/sessionLabel.ts': "plumbing: how a session is named in tabs, lists and alerts (moved unchanged out of win/Shell.tsx; the Sessions and Home topics say how a label reads)",
  'web/src/lib/alerts.ts': "plumbing: the list of alerts features raise for the top bar; the top bar's topic and each feature's say what an alert means",
  'web/src/components/AlertButton.tsx': 'the top bar\'s shared alert button for features: draws nothing until a feature raises an alert',
  'server/src/lib/commandRunner.ts': "plumbing: the one runner of shell commands for the features that run a project's commands (the Done gate's topic states its time limit, its output cap and its cleaned environment)",
  'server/src/lib/tmpSweep.ts': "plumbing: removes a run's scratch folder that a CodeWorks restart left in the temp folder, once it is six hours old (the Autograding topic says so for its project copies)",
  'server/src/lib/viaApache.ts': "plumbing: whether a request came through Apache, by who owns the other end of its connection (the Done gate's topic states what it protects)",
  'server/src/lib/personCheck.ts': "plumbing: the one check that a call is the person's own, from their browser (the Done gate's and Rewind's topics state what it protects and its limit)",
  'server/src/lib/redactCut.ts': "plumbing: masks text line by line before it is cut, for the work journal and the decision log (their topics state what is hidden)",
  'server/src/lib/safeFs.ts': "plumbing: the one way features read and write project files without following a link out of the project (the features' topics state what they refuse)",
  'server/src/lib/safeGit.ts': "plumbing: the one way features run git on a project without running a filter, textconv, hook or fsmonitor it names (Session blame's and Explain it back's topics state it)",
  'server/src/services/fuelReadings.ts': "plumbing: the trusted record and history of each account's 5-hour readings, shared by the Hard fuel stop and the Fuel forecast (both topics say which readings they trust)",
  'server/src/lib/csv.ts': 'plumbing: one CSV cell and table writer for every export',
  'server/src/lib/mailto.ts': 'plumbing: the mailto: link every email draft uses',
  'server/src/lib/maskedSession.ts': 'plumbing: the one reader that takes secrets out of a session before anything outside the Conversation window shows it',
  'server/src/lib/memoryReading.ts': "plumbing: one reading of this server's memory for the features that need it",
  'server/src/lib/headroom.ts': "plumbing: the arithmetic and sentences of the memory headroom check; the Memory headroom check topic says how they read",
  'server/src/routes/heartbeat.ts': "plumbing: the one address a scheduled job with no login calls; the Watch my site topic says how the heartbeat works and who may call",
  'web/src/components/ServerAlert.tsx': "plumbing: the top-bar alert button that features with their own alert lists share; each feature's topic says what its alerts mean",
  'server/src/lib/moments.ts': 'plumbing: which message was in force at a moment, for the features that join messages to files and commits',
  'server/src/lib/schedule.ts': 'plumbing: a cron line or plain words to the next time something is due, for the features that repeat',
  // The server
  'mods/codeworks-bridge/hooks/homeDefaults.ts': "the edition's fixed values for the bridge mod (the owner's name and folders when owner.json can't be read): the wording they give is the same as before",
  'server/src/profile/': "the edition's fixed values (one codebase with an edition switch): each is stated by the topic of the code that uses it",
  'server/src/lib/plainError.ts': "a five-line error type whose message may go to the web as written; the sentences it carries are the callers' (the Dev Console's Take the wheel, the Browser window), which their topics cover",
  'server/src/lib/owner.ts': "plumbing: the owner's name for wording, and the copy of it the bridge mod reads",
  'server/src/index.ts': 'starts the server: opens the database, builds the app, starts the background services, shuts down cleanly; what it starts decides nothing a topic states (the events\' 30 days are EventStore.prune\'s default in lib/db.ts, which the Activity and Timeline topics cover; the usage-limits reading a restart brings back is restoreLimits in routes/mod.ts, which the top-bar topic covers)',
  'server/src/plugins.ts': 'the list of the server\'s routes and background services',
  'server/src/ctx.ts': 'types only: the shared parts every route and service is handed',
  'server/src/lib/bus.ts': 'how the server\'s parts pass events and messages to each other',
  'server/src/lib/events.ts': 'types only: the shape of an event record',
  'server/src/lib/helperUsage.ts': 'a developer tool, not a window: the numbers behind scripts/helper-usage.ts (docs/HELPER-USAGE.md), which adds up the helpers\' token use from the session logs; nothing in CodeWorks shows it',
  'server/src/lib/systemdSockets.ts': 'takes the ports systemd holds for CodeWorks through restarts; nothing Help describes',
  'server/src/services/sessionLocks.ts': 'the lock that keeps two typing actions apart; the routes that use it (sessions.ts, v2.ts) say what the owner sees',
  'server/src/features/types.ts': 'types only: the shape every server feature is written to',
  'server/src/features/discover.ts': "plumbing: finds the server features' folders at start; what each feature does is its own topic's",
  'server/src/features/launchFiles.ts': "plumbing: where a session's merged launch-part settings file is written, and removing it when the session ends; what launch parts do is new-session's (features/launch.ts)",
  'server/src/services/databases.ts': "shared plumbing for the features that use a project's declared databases (the Database window, and database restore points after it): what each does with them is its own topic's (database.md)",
  'server/src/features/rules.ts': "plumbing: the fixed lists features are held to (reserved ids, routes, launch flags and settings); what a feature does is its own topic's",
  // The bridge mod
  'mods/codeworks-bridge/README.md': 'the mod\'s notes for developers, not code',
  'mods/codeworks-bridge/package.json': 'the mod\'s package name and test command',
  'mods/codeworks-bridge/tsconfig.json': 'TypeScript settings for the mod\'s code',
  'mods/codeworks-bridge/types/index.d.ts': 'types only',
  'mods/codeworks-bridge/hooks/hooks.json': 'names the module Claude Code loads (register.tsx)',
  'mods/codeworks-bridge/hooks/register.tsx': 'plumbing: registers the two bridge parts lists, the parts every edition has, then the home edition\'s own',
  'mods/codeworks-bridge/hooks/parts/index.ts': 'plumbing: the list of bridge parts every edition has, and the order their hooks stand in; each part\'s own file is in the topics of what it does',
  'mods/codeworks-bridge/hooks/homeParts/index.ts': 'plumbing: the list of the home edition\'s own bridge parts (empty in the clean edition)',
  'mods/codeworks-bridge/hooks/parts/askClaude.ts': 'plumbing: puts askClaude.ts\'s hooks (which topics cover) in the parts list',
  'mods/codeworks-bridge/hooks/parts/artifacts.ts': 'plumbing: puts artifacts.ts\'s hooks (which topics cover) in the parts list',
  'mods/codeworks-bridge/hooks/parts/dbRestore.ts': "Database restore points' hold before a database change (its Help topic, db-restore, says what it holds and that it never lets a command through)",
  'mods/codeworks-bridge/hooks/parts/doneGate.ts': "the Done gate's Stop handler (its Help topic, done-gate, says what it does and when it stands aside)",
  'mods/codeworks-bridge/hooks/parts/fuelStop.ts': "the Hard fuel stop's prompt block and turn stop (its Help topic, fuel-stop, says what they do and their limits)",
  'mods/codeworks-bridge/hooks/parts/geminiTools.ts': "the Gemini tools make_image and watch_video (their Help topic, gemini-tools, says what they do, where pictures go and the daily caps)",
  'mods/codeworks-bridge/hooks/parts/handoffDesk.ts': "the Handoff Desk's handoff_request tool (its Help topic, handoffdesk, says what a request holds and what is refused)",
  'mods/codeworks-bridge/hooks/parts/keyRing.ts': "the Key ring's console_key tool (its Help topic, key-ring, says what the helper records and what is refused)",
  'mods/codeworks-bridge/hooks/parts/packageCheck.ts': "the New-package check's hold before a command that adds a package (its Help topic, package-check, says what it holds and that it fails shut)",
  'mods/codeworks-bridge/hooks/packages.ts': "the New-package check's reader of install commands (its Help topic, package-check, lists what it reads and what it does not catch)",
  'mods/codeworks-bridge/hooks/parts/secondLook.ts': "Second look's report_findings tool (its Help topic, second-look, says how a helper reports and what is kept)",
  'mods/codeworks-bridge/hooks/parts/riskApprovals.ts': "Risk-tiered approvals' hold before a risky command (its Help topic, risk-approvals, says what it holds, who can approve and that it fails shut)",
  'mods/codeworks-bridge/hooks/risk.ts': "Risk-tiered approvals' classifier of shell commands (its Help topic, risk-approvals, lists the classes and what it does not catch)",
  'mods/codeworks-bridge/hooks/parts/secretScan.ts': "the Secret scan's check before a git commit or push (its Help topic, secret-scan, says what it reads, what it refuses and what it does not catch)",
  'mods/codeworks-bridge/hooks/parts/logMonitors.ts': "the Log monitors' note added to a tool result (its Help topic, log-monitors, says what the note holds and when it is sent)",
  'mods/codeworks-bridge/hooks/parts/securityLane.ts': "the Security lane's pattern check after an edit and its security_finding_add tool (its Help topic, security-lane, says what they do and what they do not catch)",
  'server/src/lib/secretLine.ts': "the always-on check that keeps a key out of a console job's text (the devconsole and key-ring topics say what it refuses and lets through)",
  'mods/codeworks-bridge/hooks/kit/changesFiles.mjs': "a generated copy of server/src/guard/kit/changesFiles.mjs (which tool calls change files; moved out of lib.ts, shared by the checklist, the Done gate and the Learning dial; the learning-dial topic says what the dial refuses)",
  'mods/codeworks-bridge/hooks/parts/learningDial.ts': "the Learning dial's refusals at the Coach and Off levels (its Help topic, learning-dial, says what is refused and that it is not a lock)",
  'mods/codeworks-bridge/hooks/kit/bashWords.mjs': 'a generated copy of server/src/guard/kit/bashWords.mjs (the session guard\'s topic covers it) for the bridge parts',
};
