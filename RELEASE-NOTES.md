# CodeWorks 3.1

CodeWorks 3.1 is the first open-source release. It builds on 3.0 with a clearer Conversation window, two new tools for Claude (pictures and video), a Rewrite button for your messages, a safer Exam mode and Share, and a lot of careful fixing. Some 45 bugs found in a full review pass are fixed across Backups, Delete project, the safety tools, the teaching tools and more. The tools for Android, OpenClaw and other machines are included but switched off until you turn them on. Every Help topic and picture was re-checked, so Help matches what you see.

## New features

- **Rewrite button.** In the Conversation window, press **Rewrite** (the sparkle icon above Dictate) and Claude turns what you typed into a clearer message. It is never sent for you. Read it, change it, then press Send. **Revert** puts your own words back, and you can press Rewrite again.
- **Gemini images and video (optional add-on).** Every session gets two tools: `make_image` makes a picture, and `watch_video` lets Claude look at a video. They use your own Gemini subscription, so there is no API key and no extra bill. Each job runs in a sealed sandbox. It sees only its own scratch folder, not your files or keys, and a strict gate refuses everything else, so a video with hidden instructions has nothing to steal. It is off on a new server. Turn it on in **Settings > Features > Add-ons**. It needs bubblewrap installed and `agy` (Google's Antigravity command-line tool) signed in with your Google account.
- **Markdown in the Conversation window.** Claude's replies now show tables, lists, headings, bold, italics, code and web links as formatted text.
- **Blue and green messages.** Blue messages are the ones you sent. Messages you did not send (helper replies, notices, other sessions) are green, so you can tell them apart. Help explains the colours.
- **Coordinator sessions as the default, if you want.** A setting (Settings › Start sessions as Coordinator sessions) starts new sessions as Coordinator sessions: you talk to a coordinator that hands the work to background helpers, so you can keep asking questions while work runs. Off unless you turn it on.

## Sessions and windows

- Long window menus always fit on the screen. They open on the side with more room and scroll inside.
- Home keeps a sensible left column, and **New project** and **New session** stay in view. Row buttons wrap instead of running off the edge.
- Windows behave better: one pointer per drag, swapped windows land in front, menus never dock under a maximized window, and `/clear` keeps your stack.
- Question cards read the newer Claude Code "Review your answers" screen correctly.
- Take the wheel (taking over the server's browser) now fits the screen exactly, and taps and clicks land where you press at any text size.
- The Browser window no longer shows sites that it is automated, and runs Chrome with graphics acceleration.
- A message box that is not open keeps what was typed in its saved draft.
- Own copies, Share and Dev servers now treat a helper's own copy as part of its project.
- The light theme's status colours are a shade darker, so status text meets WCAG AA contrast on every background.
- Plain names: the Ask Claude window is now **Ask AI**, Claude Code compatibility is **Compatibility check**, "Is it me or Anthropic?" is **Is it me or the service?**, and the editor extension is **CodeWorks editor add-on**. Saved layouts and settings carry over.
- The Phone window's example network address is a general one (192.168.x.x).

## Safety and review tools

- **Exam mode.** Everyone is signed out when an exam starts. If the study session cannot be set up safely, it fails closed and does not start. Sessions on other machines are refused during an exam. The prompt editor and `!` shell commands are blocked. One bad hook event no longer drops a person's other hooks. An exam can no longer get stuck.
- **Share.** Fixed after a test on a real server: the check that a shared link is really protected now recognises the answer a real protected link gives, so links no longer fail that check. A link stopped while it starts is cleaned up. Share retries a failed first load.
- **Session guard** lets programs run by their path and `bash -n` through, and the rule guard keeps its settings when you save without changes.
- **Done gate, Second look, Code check, Handoff check, Secret scan, Security scan, Security lane, Outbound ledger, Risk approvals.** Many fixes so scans count correctly, nothing is skipped silently, damaged saved state is never overwritten, cards are not lost, and numbers in the cards match what was checked.
- **Console text check** accepts ordinary names, paths and dates, and still refuses text that looks like a real key.

## Data, backups and Delete project

- **Backups:** the last ticked project cannot be unticked. A smaller copy never replaces older copies until you accept it. A backup that could not read some files never clears older whole copies. Turning Backups off stops a backup already running.
- **Database copies and put-back:** a put-back is refused while Claude waits on a question in that project. It names any files left out. Copies show their real keeping time.
- **Delete project** now also removes the project's scratch and copy-database logins and its usage-ledger rows. It counts unpushed commits on every branch. A failed git check never lets Remove delete uncommitted work.
- **Take everything with me** includes conversations from sessions started in a subfolder, and names its archive by your local day.
- **Rewind and Replay** follow the Restore points keep period, and say why a copy was skipped.
- **Recovery** starts at most 50 sessions at a time, and says so.

## Teaching and classes

- **Exam mode** (above), **Course kit**, **Explain it back**, **Autograding**, **Proof packet**, **Finished work**, **Learning dial**, **School sign-in** and **Hand in** all got fixes (see Fixes). Dates now use the local day. Hand in refuses work on no branch.
- Course projects whose starter could not be marked can still get one.

## Optional tools (switched off until you turn them on)

Android tools, OpenClaw and Other boxes (sessions on other machines) are in the package. They appear in **Settings > Features > Add-ons**, off by default. Turning Android tools off stops a screen recording or a running Mobile flow. Their Help topics have pictures of their own.

## Fixes

About 45 bugs from a full bug pass are fixed. The main ones, by area:

- **Backups and data:** older copies kept until a smaller one is accepted; cut-off drill and export folders are cleared within minutes; a new backup place starts with a fresh record; large queries show their first rows instead of an error.
- **Sessions:** Handoff Desk refuses over-long prompts and warns correctly about newer edits; helper memory counts and Force stop show the whole command line; env file links and journal wording are right; copies of the live database are never left behind; a copy whose session is still starting is not taken back.
- **Cost and usage:** the Usage ledger sums whole periods, so a busy period never loses its newest days; hidden sessions are left out of "Where the usage went"; Fuel forecast rounding, Park messages and Session blame are corrected.
- **Engineering tools:** Dependency updates, New-package check, API client (more ports refused, three runs really is the limit), Pull request strip, Fleet search and the toolchain card show the right rows and counts.
- **Teaching tools:** Course kit, Autograding, Proof, Portfolio, Explain it back, Bake-off, Flows, Repeating jobs, Recipes, Decision log and Triage Run now handle long text, local dates, leftover scratch folders and stopped runs correctly.
- **Servers:** Work health, the Accessibility check and Box Doctor list the newest items and say when a list was cut.
- **Display:** the light theme's status colours are readable.

## Known limits

- The rented-server tools (Client servers) are not part of this edition.
- The Class policy, Teacher board, Watch links, school system (LMS) link and Test bench windows are not in this edition.
- Gemini images and video need bubblewrap, a signed-in `agy` tool and a Gemini subscription, and Gemini may answer "busy" or stop at its daily allowance.
- Android tools, OpenClaw and Other boxes need their own setup before they do anything.
- Exam mode and Share are checked on a real server, but no tool can promise a protected link or exam setup on every network.
- A restart of CodeWorks (for an update) briefly disconnects windows; open tabs and unsent drafts come back.
