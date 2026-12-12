---
id: conversation
title: Conversation window
kind: window
covers:
  - web/src/win/views/conversation.tsx
  - web/src/win/parts/Composer.tsx
  - web/src/win/parts/StepRows.tsx
  - server/src/services/stepDetail.ts
  - web/src/win/parts/SentFiles.tsx
  - web/src/win/parts/shortWindow.ts
  - web/src/win/parts/ContextGauge.tsx
  - server/src/routes/history.ts
  - server/src/routes/commands.ts
  - server/src/services/contextGauge.ts
  - server/src/services/sentFiles.ts
  - server/src/lib/transcript.ts
slots: conversation.topCard, conversation.answer, conversation.header, conversation.strip
keywords: conversation, chat, tables, markdown, bold, lists, formatted, message, message box, send, stop, interrupt, toolbar, commands, slash, snippets, history, agent, subagent, copy, code block, send to, send to another session, pictures from Claude, files from Claude, context, compact, meters, draft, steps, fold, folded steps, time, new messages, jump to latest, waiting, sent, did it go, queued, read, track in ask claude, short window, tools button, show the message box, tablet keyboard, failed steps, step details, what came back, you answered, helpers at work, compacted, catch-up card, while you were away, got it, error cleanup, clean up errors, fix errors, rewrite, revert, rewrite my prompt, clearer prompt
screenshots: v2-conv-step-open.png, v2-fix-composer.png, v2-realsession.png, v2-sent-files.png, v2-context-gauge.png, v2-conv-step-box.png, v2-conv-step-fold.png, v2-conv-step-meters.png, v2-conv-toolbar.png, v2-conv-markdown.png, v2-conv-rewrite.png
stamp: 33f3aef9a24c
---
# Conversation window

The Conversation window is where you talk to Claude in a session: you type (or dictate) a message and press Send, and Claude's replies, the pictures it sends you and its questions appear above the box. It is a friendlier view of the same Claude that runs in the session's Terminal window.

## How to open it

- In the standard layout it is the top-left window of every session's [worksheet](help:glossary#worksheet), above the Inbox group. (A project whose layout you changed opens the way you left it, and a layout template you made the **Startup default** replaces the standard layout; see [Layouts and templates](help:layouts).)
- To add one, or bring it back after closing it: on the **Sessions** tab, click **Add window** in the ribbon and pick **Conversation**. The new window floats in front; drag it by its blue header to dock it where you want it.
- Any window can be switched to it: click the window's name at the left of its header and pick **Conversation**.
- A session that is not running in CodeWorks (started somewhere else) still shows its messages, but instead of the message box it says "This session isn't running in CodeWorks. Use Home › Bring into CodeWorks to talk to it here."

![The Conversation window: the meters, the messages and the toolbar above the message box](shot:v2-realsession.png)

## Walkthrough

1. Open a session from Home. Its worksheet opens on the **Sessions** tab, with the Conversation window top left.
2. Click in the message box. It says "Message Claude… (Enter sends · Shift+Enter new line · type / for commands · drop files anywhere on this worksheet)". Type your message. Shift+Enter starts a new line; drag the box's bottom-right corner to make it taller.
3. Press Enter or click **Send**. CodeWorks types your message into Claude's input line in the session's terminal and presses Enter for you, then checks that it went. Your message shows at once at the end of the list as a faint, light blue bubble with a dashed edge, saying "Sent 2:02 PM · waiting for Claude to read it" (and, while Claude is busy, what with and for how long: "…; it's busy with Running: npm test, 3 min"). When Claude takes it in, it turns into a normal blue bubble on the right.

   ![2: the message box, where you type; 3: Send (or press Enter)](shot:v2-conv-step-box.png)

4. While Claude works, a small spinner under the last message says what it is doing right now ("Running: npm test"), or, while it is only thinking about your message, "Working 40 s" (it never repeats your message there). Each reply appears on the left beside a round orange **C**. Under a reply, small blue chips with a wrench list the tools Claude used (tap or click a chip to open it: what Claude was asked to do and what came back). When Claude does several things in a row without writing anything, those steps fold into one row such as "8 steps: Writing one.txt, Running: Sleep 2 seconds, … 1:31 PM to 1:33 PM"; click it to see every step.

   ![4: two steps Claude did in a row, folded into one row (click it to see every step); 7: Copy under your message, and Copy message under Claude's reply](shot:v2-conv-step-fold.png)

   Claude's replies show formatted: tables are real tables (a wide one scrolls sideways in its own box), and lists, headings, **bold**, *italics*, `code` and web links show without their Markdown marks. Your own messages stay exactly as you typed them.

   ![A reply with a table, a list and bold text, shown formatted](shot:v2-conv-markdown.png)

5. To stop Claude in the middle of something, click **Stop** beside Send. It is the same as pressing Esc in the terminal: Claude stops, and the session keeps running so you can give a new instruction.
6. If Claude asks you something, a card appears at the bottom of the list: a multiple-choice question ([Question cards](help:question-cards)) or a permission prompt ([Permission prompts, Mode, Effort and Bypass](help:permissions)). A question card is always scrolled into view; a permission card shows at the bottom, so scroll down if you were reading further up. If you reload the page or leave a question waiting, the card comes back while the question is still open. Once you have answered, the question stays in the list with your answer.
7. To reuse text, click **Copy** under your own message, **Copy message** under Claude's, or the **Copy** button in the corner of any code block. To hand a code block to another session (a prompt Claude wrote for it), click **Send to** beside that Copy button and pick the session. To hear a reply, click **Read aloud**.
8. Keep an eye on the three meters at the top: **Current task**, **Whole plan** and **Context**. Click **Context** at any time (above all when it turns yellow or red) to see how much room Claude has left in this conversation, and to compact it.

   ![8: the three meters at the top of the window: Current task, Whole plan and Context (click Context for the details)](shot:v2-conv-step-meters.png)

## What each part does

### The header

- **Conversation** with a small arrow: the window's name. Click it to switch this window to another kind, or use **Move to** at the bottom of that menu to move it to Main, Screen 2 or Screen 3 (a screen that isn't open yet says "(opens it)"; a second main CodeWorks window in the same browser has no **Move to**; see [Extra screens](help:screens)).
- **−**, the percentage, **+**: text size of this window only ("Smaller text in this window", "Bigger text in this window").
- **✕**: "Close this window (the session keeps running)".
- Drag the header to move or dock the window. More in [Windows in a worksheet](help:windows).

### The three meters

In a short window (a tablet with its on-screen keyboard up, or a window in a small spot) the three meters hide to give the room to the messages. They come back when the window is tall again.

- **Current task**: how far Claude is through its [step checklist](help:glossary#step-checklist) for the task at hand ("3 of 5 · 60%"), and under the bar the work time left and how that was worked out (hover that line to read all of it). Before Claude writes a checklist it says "no checklist yet" and "Appears when Claude lists its steps". Details in the [To-do & plan window](help:todo).
- **Whole plan**: the same for the project's PLAN.md (or docs/PLAN.md). "Add PLAN.md to the project" when there is none.
- **Context**: how full Claude's [context window](help:glossary#context-window) is (everything Claude holds in mind for this conversation), measured against the point where Claude Code [auto-compacts](help:glossary#auto-compact) it into a summary. It shows, for example, "55K of 967K · 6%" and one of these words: "plenty of room" (green, under 70%), "getting full" (yellow, from 70%), "close to auto-compacting" (red, from 90%). Before Claude's first reply it says "not measured yet" and "Shows after Claude replies". Click it to open the details:
  - a fuel gauge from E (empty) to F (full), with the needle at now;
  - **Context window**: the tokens in use, where it auto-compacts ("Auto-compacts at 967,000 (window 1,000,000)", with "about" when that point is an estimate, and "· auto-compact is off" when it is switched off), how many turns are left ("About 4 more turns before it auto-compacts", "It may auto-compact on the next turn", or "Not enough turns yet to estimate how many are left") and "Recent turns added about 20K each";
  - a chart of how it filled over time, with the dashed **auto-compact** line and purple **compacted** marks ("compacted (you)" where you compacted it yourself);
  - **Show breakdown** / **Hide breakdown**: what fills it. Instructions (system prompt, CLAUDE.md, memory); Tools, agents and skills; Files Claude read (estimate); The conversation itself; Kept free for compacting; Free;
  - **Compact now**: Claude summarizes the conversation so far and carries on from the summary (the full transcript is kept). A box lets you say what the summary should keep, for example the open bugs and file names (optional; one line, up to 500 characters); then click **Compact**, or **Cancel**. Only when Claude is idle ("Wait until Claude is idle (or press Stop)"), no question is open, and nothing is half-typed in Claude's input line in the terminal.
- The same Context gauge also shows as a small bar on the session's worksheet tab. When it turns red, the [top bar](help:top-bar) shows a flashing red button such as "myapp-1: context 93% full" (or "2 sessions nearly full"). Click it for a menu with, for each of those sessions, **Handoff** (continue here, fresh), **Handoff to a new session**, **Compact now…** (the same question about what to keep, in a small box) and **Open**; once its handoff file is written, **Start the new session** shows above its **Handoff** (see [Handoff to a fresh session](help:handoff)). A session a new one already carries on from no longer lights it. With Browser notifications on in Settings you also get a "CodeWorks: context nearly full" notification. CodeWorks' own [test sessions](help:glossary#test-session) never light that button or send that notification.

![The Context details: the fuel gauge, the fill history and the breakdown](shot:v2-context-gauge.png)

### The catch-up card

When you come back to the session's tab after 15 minutes or more away, a card just under the meters says what CodeWorks saw the session do meanwhile: "While you were away · 2:10 PM to 4:35 PM (2 h 25 min)", then the steps it ticked, how many files changed (**Show names** lists them), its commits, the helpers that ran, Ask AI answers, errors (with "· passed later" when the same test or build command passed again afterwards), and **Now:** what it is doing at this moment. **Got it** folds it away. Claude isn't asked anything for it, and when nothing happened there is no card. Details in [Catching up after time away](help:catch-up).

### The messages

- **Blue: what you sent.** Your messages are blue bubbles on the right, each with **Copy** ("Copy what you wrote") and the time you sent it in small pale text beside it. Blue covers everything you send: what you type, files and pastes, and what a CodeWorks button sends for you (a Pick, a Mark up, Error cleanup, an Up next job, a Waiting On You button, an approved or declined console job and so on).
- **Green: what you didn't send.** The same bubble with a green background, in the same place. Green covers messages from Claude's helpers and from your other sessions that arrive while Claude is working, notices about messages to other sessions that arrive then, anything else whose saved sender is one Claude Code uses only for messages that aren't yours, Claude Code's own "[Request interrupted by user]" line when it stands alone, and CodeWorks' automatic [Waiting On You](help:waitingonyou) reminder (it stays blue when it repeats what you typed in the Waiting On You window, or comes together with a console job you just decided; the item's own text, such as its title, details, steps and links, doesn't count, even where it has words you wrote). CodeWorks goes by the sender Claude Code saves with each message, so pasting or quoting a helper's message doesn't turn yours green. Where Claude Code saved nothing that shows who sent it (older conversations), only the interrupted line and a message that is nothing but Claude Code's own wrapping are green: a helper's or another session's message, or the output of a shell line (one starting with !), saved as plain text. So there, one of those wrapped messages you pasted with nothing else in your message is green too. When CodeWorks can't tell who sent a message (one from a channel or from another add-on, for example), it stays blue.
- Messages waiting for Claude: right after **Send**, your message shows at the end of the list as a faint, light blue bubble with a dashed edge, so you can see it went even while Claude is busy with something long. The line under it says when you sent it and why it is waiting:
  - "Sent 2:02 PM · waiting for Claude to read it" (Claude is between turns; this lasts a moment);
  - "…; it's busy with Running: npm test, 3 min": what Claude is doing now, and how long it has been at it ("under a minute" at first), or just "…; it's busy" when it isn't saying what. Claude reads your message when that step finishes;
  - "…; Claude is waiting on you first (a question or a permission prompt)", or "…; this session isn't running".
  - The moment your message shows up in Claude's [transcript](help:glossary#transcript) (which is when Claude takes it in), the faint bubble turns into a normal blue one in its place in the conversation (when Claude takes in several waiting messages at once, as one message, each of them clears). A message with pictures in it clears too: Claude Code keeps "[Image #1]" in the transcript where your message had the picture's path, so CodeWorks compares every picture's path (.png, .jpg, .jpeg, .gif, .webp, in quotes or not) and every "[Image #n]" as the same thing, and only the words around them have to match. Several waiting messages can show at once, oldest first. Each has **Copy** and an **✕** ("Stop showing this waiting message here (it doesn't take it back from Claude)"). Waiting bubbles are kept in this browser, so a reload or a second Conversation window of the session shows them too; they are dropped a day after you sent them, and when the session ends. A very long message is kept as its first 4,000 characters or so (ending in "…[truncated]"), which is enough to know it by. This browser keeps them for the 30 sessions you sent to most recently, and tidies them when CodeWorks opens and every hour, so they never fill its storage (when that is full, unsent drafts stop being saved). Commands (starting with /), shell lines (starting with !) and a message that didn't send get no waiting bubble.
- **Track in Ask AI**: under a message you sent from here that asks something (it has a question mark ending a word or sentence), on the faint bubble and still on the normal bubble afterwards. Hover: "Add this question to the Ask AI list, so Claude can't drop it: CodeWorks hands it to Claude after its next step and reminds it until it is answered". One click puts it on the session's [Ask AI](help:askclaude) list in your words (without the "@agent-…" when it went to a helper), and the button turns into "In Ask AI as q4". It shows only for a session CodeWorks started on this server (those have an Ask AI list); if adding fails it says "Couldn't add it: …".
- Claude's messages: grey bubbles on the left beside the orange **C**, each with its time in small grey text at the bottom. Code blocks sit in a box with their own **Copy** button ("Copy this block"), handy for commands, or for a prompt meant for another session. Under each message with text: **Read aloud** and **Copy message** ("Copy Claude's whole message").
- **Send to**, beside each code block's **Copy** button ("Put this block in another session's message box (not sent) and switch to it"): pick another running session and the block goes into its message box, not sent, and CodeWorks switches to its tab, so you read it there and press **Send** yourself. A session waiting on your answer is left alone. See [Send a code block to another session](help:send-to).
- A Copy button shows "Copied" for a moment (or "Couldn't copy"). Everything you copy also goes into [Clipboard history](help:clipboard).
- Blue chips with a wrench: the tools Claude used in that reply, in short ("Writing notes.txt", "Running: Sleep 2 seconds"). Tap or click a chip (a touch screen has no hover) and it opens under the row, one at a time, showing what Claude was asked to do (the command, the file, the address, the words it searched for) and **What came back**. A long result shows its start and its end with "(the middle is left out)". "Still running: nothing has come back yet." and "Nothing came back." say what they say. A chip that failed turns red and starts with "Failed:", and its result is headed **It failed with**. A step from a tool CodeWorks doesn't know (a connector, say) shows that it is hidden instead.
  - Anything that looks like a key or a password is hidden before you see it: a line that looks like one is replaced with "[hidden: this line looks like it holds a key or password]". A file's new contents are never shown, only what Claude was asked to do with it.
  - A step that touched a file that can hold keys or passwords shows nothing of what came back: "Hidden: this step touched a file that can hold keys or passwords, so CodeWorks doesn't show what came back."
- Questions and what came of them: each question Claude asked stays in the list, in a small box with an orange edge: "Claude asked", the question, and then **You answered:** with your answer, "You didn't answer it" if you declined or it was closed, or "Waiting for your answer" while it is open. The question's own chip is not repeated among the steps. See [Question cards](help:question-cards). With Decision log on, an answered question also has a **Keep as decision** button on that row ([Decision log](help:decision-log)).
- Helpers' notices: when a helper Claude started reports back, a small grey line shows what it said, in the place it happened. A notice with more to it opens with a tap and shows the helper's full report (with keys and passwords hidden the same way).
- "Claude compacted the conversation here" (with "(automatically)" or "(you asked)"): a small grey line where the conversation was compacted.
- A red row, "Claude stopped with an error: …", with the reason (or "no reason was given"), at the end of the list when the session stopped because of an error.
- **Helpers at work**: when Claude has helpers running, a strip just above the message box says "1 helper at work" (or "3 helpers at work") with what the session is doing. Tap it to list each helper, what it is doing and for how long.
- Folded steps: when Claude does two or more things in a row without writing anything in between, those replies show as one grey row with a wrench and a small arrow, for example "8 steps: Writing one.txt, Running: Sleep 2 seconds, …", then the time of the first and the last ("1:31 PM to 1:33 PM", or one time when they fall in the same minute; a row that runs past midnight says both days, "Oct 14, 11:58 PM to Oct 15, 12:02 AM"). The row names the first two steps; the "…" means there are more. Click the row (hover: "Show all 8 steps") to open it: every one of those replies shows under it with its chips and its time, as before. Click it again ("Fold these steps back into one row") to fold it. A row you opened stays open while Claude adds more steps to it, and on a long session too, where the window shows only the newest 2000 messages and the oldest ones drop off the top as new ones come in. A single reply of steps on its own, or a reply with words, a file or a picture, is never folded, and an Ask AI note between steps starts a new row.
- Times: today's messages say just the time ("1:31 PM"); older ones also say the day ("Oct 14, 1:31 PM"). Hover a time to see the full date. These are the same times the Ask AI notes use.
- Pictures and files Claude sends you (with its SendUserFile tool, the way it shows you a sketch or a screenshot): a picture shows right in the message under its caption; click it to open it full size in a new browser tab. Under it are its file name, **Open** and **Save**. Any other file shows as a small box with its name, plus **Open** and **Save**. CodeWorks keeps its own copy of each file the first time it shows it, because the original usually sits in Claude's scratch folder, which gets cleared. A picture that was cleared before that shows its name and "is no longer on this server (it was in Claude's scratch folder and was cleared before CodeWorks kept a copy)." instead.
- Ask AI notes: a small centred line such as "Ask AI · Claude answered q3: "…". The answer is in the Ask AI window." (or "A helper found the answer to q3") at the time an answer came in, and "Ask AI handed your question to Claude." where CodeWorks started a turn for one of your questions. See [Ask AI window](help:askclaude).
- The console job card at the end of the list, when this session has asked to set something up on a developer console website: the site, the title and the numbered steps with **Approve** and **Decline**; then "Working · Step 3 of 4". When the job ends (done, declined or stopped) the card goes at once; what it did is in the [Dev Console window](help:devconsole).
- "Loading the conversation…" while it loads, and "No messages yet. Type below to talk to Claude." in a new session.
- The list follows new messages while you are at the bottom. Scroll up to read and it stays where you are; a new question from Claude is always brought into view.
- While you are scrolled up and new messages come in, a blue pill at the bottom of the list says how many, for example "3 new messages, jump to latest" (or "5 new steps, jump to latest" when Claude only did things, or "2 new messages and 4 steps, jump to latest"). Click it to jump to the end. It goes away on its own when you scroll back down to the end. It counts right on a long session too, where the oldest messages drop off the top as new ones come in.

![A step opened on a tablet: 1, a failed step in red, tapped to open; 2, what came back; 3, the question Claude asked, with your answer.](shot:v2-conv-step-open.png)

![A picture Claude sent, shown in the conversation under its caption](shot:v2-sent-files.png)

### The toolbar (the row of buttons above the message box)

![The toolbar's buttons, numbered in the order this list names them: 1 Mode, 2 Effort, 3 Agent, 4 Commands, 5 Snippets, 6 History, 7 Clipboard, 8 Upload, 9 Handoff, 10 Error cleanup](shot:v2-conv-toolbar.png)

- **Mode: Ask me first** (or the current mode), with a menu: how much Claude asks before it acts: Ask me first, Accept edits, Plan only, Auto, Bypass. See [Permission prompts, Mode, Effort and Bypass](help:permissions).
- **Effort: Default** (or the current level), with a menu: how hard Claude thinks, for this session only. Same topic.
- **Account: Main** (or **Account: claude2**; the names are the ones you gave the accounts in Settings): which Claude account this session runs on. Click or tap it for its menu, then **Move to claude2** (or **Move to Main**) to move the session to the other account when one is running low on usage: a box asks "Move this session to claude2?" (or "to Main"); **Move to claude2** in that box restarts the same conversation on the other account, in the same tab, with the same model, mode, effort, name and Remote Control (a Coordinator session stays one, and the box says so). The button itself is never greyed out: while Claude is working, or when the other account isn't signed in, the menu item is greyed and says why under it ("Claude is working: you can move it once Claude is idle."). A move is refused while background work (a helper, a dev server, a /loop) is running. The button shows only for sessions on this server when the second account exists. See [Claude accounts](help:accounts).
- **The usage banner** (just above the message box; this server sessions, when the second account exists): shows only when the account this session runs on is nearly out or used up. From 90% it says, quietly, "Main is nearly out: 5-hour 93%". At 100% it turns red: "Main has used up its 5-hour limit (back at 6:20pm). Claude keeps going only on paid usage credits, if you have them turned on.", with a **Move to claude2** button (the same question as the Account button) and how much room claude2 has. If the other account is used up too, or isn't signed in, it says so instead, and when the first one is back. It goes away by itself when the limit resets. See [Claude accounts](help:accounts).
- **Agent: Main**, with a menu (hover: "Send your next messages to one of Claude's subagents"). A [subagent](help:glossary#subagent) is a helper Claude can hand work to; this menu lets you talk to one directly. Pick one from the list (say Explore) and your next messages go to it, sent as "@agent-Explore …". While one is picked, the button reads **Agent: Explore** with its robot icon in purple, a blue **to Explore** chip with an ✕ sits at the right end of the toolbar, and the box says "Message the Explore agent…". Click the chip, or pick **Main (no agent)**, to go back. Commands (starting with /), shell lines (starting with !) and messages that already name an agent are sent as typed. The choice is remembered for this session in this browser. "No subagents in this project" when there are none.
- **Commands**, with a list: every [slash command](help:glossary#slash-command) and [skill](help:glossary#skill) this session can use, asked from Claude Code itself, with a search box ("Filter commands and skills…"). Click one to put it in the message box; it replaces what you typed there. A [folder session](help:glossary#folder-session) gets your own and the plugins' commands, not a project's.
- Typing / at the start of the message box does the same without the menu: a list of matching commands opens right above the box. Up and Down move through it; Tab or Enter picks the highlighted one.
- **Snippets**, with a menu: text you use often. Click one to add it to the end of what you typed. **Save what I typed as a snippet** asks for a name and saves the box's text (a snippet with the same name is replaced). Snippets are kept in CodeWorks' settings, so all your devices share them; rename, edit or delete them in [Settings](help:settings), under Snippets. "No snippets yet" until you save one.
- **History**, with a menu: the last 30 messages you sent from this browser (from any session), newest first. Clicking one puts it back in the box, replacing what is there. "Nothing sent yet" when it is empty.
- **Clipboard**: opens [Clipboard history](help:clipboard) just above the button; the item you click is pasted at the cursor in the message box.
- **Upload**: pick files from your computer to send to Claude. See [Upload, drag and drop, paste](help:upload).
- **Handoff** (a split button): sends Claude a ready-made request to stop at a safe point and write a handoff file, so the work can carry on with an empty context. Clicking the button itself is **Continue here, fresh**: once the file is written and Claude's turn has ended, CodeWorks clears this same session (`/clear`) and sends it the file as its first message, in the same tab. The small arrow beside it also offers **Start a new session**, the older way. It is sent at once, always to the main Claude, and anything you had typed stays in the box. CodeWorks then watches for the file: a line above the message box says "Handoff asked at … · waiting for Claude to write *file*", then **Handoff written** with **Show** and, for the older way, **Start the new session** (New session on Home, filled in from this session), and once a new session carries on, "Handed off: carried on in *new*" with **Open it**. For Continue here, fresh the line reads "Handoff written — clearing and continuing here…" and then "Continued fresh in this session". See [Handoff to a fresh session](help:handoff).
- **Error cleanup** (red bug icon), right after Handoff: sends Claude a ready-made request to clean up its project's errors in the [Error inbox](help:errors). Claude lists the open errors of this session's project (only that project's: other projects' errors are never shown to it or touched), checks each one (the code, the git log, whether it still happens), fixes the ones that aren't fixed yet and checks the fix, then marks the fixed ones, and the ones that were already fixed, as fixed, so they leave the inbox's open list. An error it can't fix stays open, and it ends with a short list: fixed now, already fixed, left open and why. Like Handoff, it is sent at once, always to the main Claude, and anything you had typed stays in the box. Each batch Claude marks shows on the session's [Timeline](help:timeline) with its note of what fixed it. Greyed out while a message is going, and for a [folder session](help:glossary#folder-session) (the inbox files errors by project); hover it to see why. See [Error cleanup](help:error-cleanup).
- **Temp cleanup** (broom icon), right after Error cleanup: sends Claude a ready-made request to clean up its temp files in /tmp: remove what it no longer needs from its own temp folder (and this project's ended sessions' folders unchanged for 3 days), check whether this project's tests made the loose temp files the request lists and remove only those, and make the project's tests clean up after themselves. Like Error cleanup, it is sent at once, always to the main Claude, and anything you had typed stays in the box. Greyed out while a message is going and for a folder session; hover it to see why. See [Temp space gauge, list and Temp cleanup](help:temp-space).
- **Temp gauge**, right after Temp cleanup: how full /tmp is against your user's limit (green, amber from 70%, red from 90%) and how much this session holds. Click it for the Temp space list: every session across all projects, biggest first, each with a **Clean up** button, the loose temp files, and **Measure now**; its **This session** tab has this session's biggest temp items and this project's sessions. See [Temp space gauge, list and Temp cleanup](help:temp-space).
- In a short window the toolbar folds behind one **Tools** button above the message box (tap it again to fold them away), and the toolbar's notes show beside that button in one line. The message box is one line, and **Rewrite**, **Dictate** and **Send** sit beside it.
- Notes at the end of the toolbar, in red: what went wrong ("Not sent: …", "Couldn't upload: …"), and also progress such as "Uploading report.pdf…". In amber, while a question or permission prompt is open and there is no other note: "Claude is asking you something. Sending a message answers it with your words when it has a box for them; otherwise it closes the question and sends your message. You're told which." In green, after a message went while one of Claude's questions was open: what CodeWorks did with the question (see [Question cards](help:question-cards)).

![The toolbar and the message box, with the / command list open over the box](shot:v2-fix-composer.png)

### The message box and its buttons

- The box keeps what you typed for each session: switching tabs, going to Home or reloading the page never loses it. A Conversation window of the same session on Screen 2 or 3 shows the same text. The draft is thrown away when the session ends.
- Pasting a screenshot or a file into the box (Ctrl+V) saves it on this server and puts its path in the box. See [Upload, drag and drop, paste](help:upload).
- **Thumbnails** right above the box: one for each picture whose path is in it (pasted, dropped, uploaded, from the phone or the Browser window), so you can check them before Send. **Mark up** under a thumbnail opens it in a small editor: pen, arrow, box, circle, text, crop and blur. **Save** puts the marked copy in the box in the picture's place. When the window is short (a tablet with its on-screen keyboard up), the row of thumbnails gives up its room first and scrolls, so the message box stays in view. See [Mark up pictures before they go to Claude](help:markup).
- Other windows also put text in this box for you to read and then send yourself: **Send to** on a code block in another session's Conversation window, **Fix with Claude** (Error inbox), **Give to Claude** (Notepad), **Send to Claude** (Browser window, Style guide, Future ideas), **Hand to Claude**, **Check the work** and **Check this one** ([Plan](help:plan)), the Browser window's Pick (**Send it to Claude** or **Send all 3 to Claude**), and **Build this** and **Send changes to Claude** (Design board). When the session has no Conversation window open, most of them type it into Claude's input line in the Terminal window instead.


- **Show the message box**: with a question open and very little room (a window under about 340 pixels tall, a tablet with its keyboard up and the card taking the rest), even the one-line box steps aside and leaves a thin bar with these words. Push it to bring the box back. The box never steps aside while you are typing in it, and it goes back to normal when the question is gone or the window is taller. **Send** on a question card sits in a bar that stays stuck at the bottom of the list, so you can always answer.
- **Rewrite** (sparkle icon, above Dictate): Claude rewrites what is in the box more clearly and puts it back in the box. Nothing is sent: edit it, press **Send**, press **Revert**, or press **Rewrite** again. Only the box's text goes to Claude. Greyed out while the box is empty, and hidden while an exam is on. See [Rewrite a message](help:rewrite).
- **Revert** (beside Rewrite, after a rewrite): puts back your own words from before your first **Rewrite**; edits you made to a rewrite are dropped too. See [Rewrite a message](help:rewrite).
- In a short window (a tablet with its keyboard up) **Rewrite** and **Revert** are icon-only buttons to the left of **Dictate** and **Send**.

- **Dictate** (above Send): talk instead of typing. The words land in the box; nothing is sent. See [Dictate and Read aloud](help:dictation).
- **Stop** (only while Claude is working): "Interrupt Claude (Esc). The session keeps running."
- **Send**: sends what is in the box. It is greyed out while the box is empty.

![The message box after a rewrite: 1, Rewrite and 2, Revert, above Dictate and Send](shot:v2-conv-rewrite.png)

## Tips and limits

- While you are [presenting](help:projector) the Context meter, the account banner, the **Account** button and the **Clipboard** button are not drawn, so no token count, account name or copied text shows on the projector. They come back when you exit.

- Typing in the message box holds the session's next [Up next](help:upnext) job for a minute (the window tells CodeWorks at most every 15 seconds while you type), so a lined-up job never goes while you are writing your own message. So does a Send or an answer to a question card.


- Your message is never left unsent because Claude asked something. If one of Claude's multiple-choice questions is open, your message goes in as your answer when the question has a box for your own words; otherwise CodeWorks closes the question ("Chat about this", or Esc when the question can't be read) and then sends your message. A green note under the box says which happened ([Question cards](help:question-cards) has the details). If a permission prompt is open, Send first presses Esc on it (Claude is told you declined) and your message becomes the reply. The amber note above the box warns you. The one exception is Claude Code's question whether to trust the folder: answer that first ("Claude Code is asking whether to trust this folder, so nothing was typed. Answer it in the Conversation window first.").
- You can send while Claude is working. Claude Code holds the message in its queue until Claude can take it, usually after the step it is on; until then it shows as a faint waiting bubble, and it turns into a normal message when Claude takes it in. If it never gets to Claude (for example it was still waiting when you pressed **Stop**), the faint bubble stays: look in the Terminal window, and click **✕** to stop showing it.
- If your message landed in Claude's input line but did not go, the toolbar says "Your message is in Claude's input line but didn't send (Claude may have opened a question or prompt first). Look at the Terminal window." The message box is emptied, since your text is already in the terminal: press Enter there. If it could not be typed at all, it says "Not sent: …" and your text stays in the box.
- Hidden control characters (the invisible codes a terminal reads as keys, such as Escape, which can come along in pasted text) are taken out before your message is typed; line breaks and tabs stay. The waiting bubble shows the message as it was typed, without them. When the box holds nothing else, nothing is typed and no Enter is pressed, and the toolbar says "Nothing to send: the message box holds only control characters, which are never typed. Clear it and type your message."
- For a moment, while CodeWorks changes the Mode or Effort, compacts, answers a question card, restarts the session with Bypass (it stays on the same Claude account) or moves it to the other account, it is busy typing in the session. Send waits up to 8 seconds for that; after that it says "CodeWorks is busy typing in this session (a setting change or an answer). Your message is still in the box; try again in a moment." While Continue here, fresh clears the session for a handoff, it says instead "CodeWorks is clearing this session for the handoff (/clear, then the handoff file). Your message is still in the box; try again in a few seconds."
- Picking from **Commands** or **History**, **Rewrite** and **Revert** replace what is in the box; **Snippets**, **Clipboard**, **Upload** and **Dictate** add to it.
- **History** lives in this browser only, so your laptop has its own. Snippets are shared by every device.
- The conversation is read from Claude Code's own [transcript](help:glossary#transcript) of the session (its saved record of every message), so messages typed straight into the Terminal window show here too. The window also reads it again every 15 seconds, so it keeps moving when CodeWorks has not been told about new messages.
- While the on-screen keyboard is up on a tablet, the page's top bar and the session tabs step aside, and they come back when it closes. That gives the Conversation window about as much room again.
- After a compaction the Context meter says it is measuring until Claude's next reply.
- The message box needs the session to be running in CodeWorks. A session started elsewhere can be brought in from Home with **Bring into CodeWorks**.

## Related

- [Question cards](help:question-cards)
- [Permission prompts, Mode, Effort and Bypass](help:permissions)
- [Claude accounts](help:accounts)
- [Upload, drag and drop, paste](help:upload)
- [Mark up pictures before they go to Claude](help:markup)
- [Dictate and Read aloud](help:dictation)
- [Rewrite a message](help:rewrite)
- [Clipboard history](help:clipboard)
- [Send a code block to another session](help:send-to)
- [Ask AI window](help:askclaude)
- [Catching up after time away](help:catch-up)
- [Up next window](help:upnext)
- [To-do & plan window](help:todo)
- [Handoff to a fresh session](help:handoff)
- [Terminal window](help:terminal)
- [Windows in a worksheet](help:windows)
- [Layouts and templates](help:layouts)
