---
id: permissions
title: Permission prompts, Mode, Effort and Bypass
kind: feature
covers:
  - web/src/win/parts/Approval.tsx
  - web/src/win/Shell.tsx
  - web/src/win/parts/Composer.tsx
  - web/src/win/parts/modeRules.ts
  - web/src/lib/answer.ts
  - server/src/routes/v2.ts
  - server/src/lib/modeRules.ts
  - web/src/win/parts/options.ts
  - server/src/lib/prompt.ts
  - server/src/routes/sessions.ts
keywords: permission, permissions, allow, deny, approve, yes, no, prompt, needs you, mode, ask me first, accept edits, plan only, auto, bypass, restart with bypass, effort, thinking, trust this folder, stop claude, cancel
screenshots: v2-bypass-restarted.png, v2-permissions-step-card.png, v2-permissions-step-ribbon.png, v2-permissions-step-mode.png, v2-permissions-step-effort.png, v2-permissions-step-bypass.png
stamp: f73c6706e043
---
# Permission prompts, Mode, Effort and Bypass

Claude asks before it edits files or runs commands, unless you tell it not to. This topic covers answering those permission prompts (the card's buttons and the ribbon's **Allow**), choosing how much Claude asks (**Mode**), how hard it thinks (**Effort**), and **Bypass**, the mode in which it never asks.

## How to open it

- Permission prompts open by themselves, as a card at the bottom of the session's Conversation window. The session's worksheet tab flashes, and the title bar shows a flashing button with the session's name, "needs you" and how long it has waited (for example "myapp-1 needs you · waiting 2 min", or "2 sessions need you · oldest waiting 5 min"). Point at the button, or at the tab, to read what the session waits for, for example "Waiting for your OK 2 min: Running: npm test".
- **Allow**, **Deny** and **Stop Claude**: three small buttons at the right end of the **Sessions** tab's ribbon, after **Startup default**.
- **Mode: …** and **Effort: …**: the first two buttons in the Conversation window's toolbar, above the message box.
- For new sessions: the New session dialog ("How much should Claude ask you?", "Effort", and the "Allow Bypass mode" box), and the defaults in Settings ("New sessions start with" and "Allow Bypass mode in new and resumed sessions").

## Walkthrough

### Answering a permission prompt

1. Claude wants to do something that needs your OK, such as running a command or editing a file. Its worksheet tab flashes and the title bar shows the "… needs you" button: click it to go to the session.
2. In the Conversation window, the card shows Claude's question in bold (for example "Do you want to proceed?") and, in a grey box under it, what the question is about: the command, or the file and the change.
3. Click one of the buttons. They are Claude Code's own choices, read off the terminal, so they say exactly what the terminal says, for example "Yes", "Yes, and don't ask again for …" or "No, and tell Claude what to do differently". Choice 1 is blue (on the trust-this-folder question, **Yes, I trust this folder** is); choices that start with "No" are in red text.
4. **Cancel** (shown when the prompt allows it) is the same as Esc: Claude is told you declined.

   ![Answering a prompt. 2: the question in bold and, in the grey box, what it is about; 3: the choices (Yes is blue, No is red); 4: Cancel](shot:v2-permissions-step-card.png)
5. Shortcut: in the Sessions tab's ribbon, **Allow** picks choice 1, but only if choice 1 is a "Yes" (on the trust-this-folder question, "Yes, I trust this folder"). **Deny** presses Esc.

   ![Answering a prompt, 5: Allow, Deny and Stop Claude at the right end of the Sessions tab's ribbon (Stop Claude is greyed out here because Claude is waiting, not working)](shot:v2-permissions-step-ribbon.png)

### Changing the mode

1. Click the **Mode** button in the Conversation window's toolbar. It shows the current mode, for example **Mode: Ask me first**.
2. Pick a mode. The current one has a ✓. Each line says what the mode means, or why it can't be picked right now.

   ![Changing the mode. 1: the Mode button; 2: the menu, with a tick on the current mode (Ask me first) and, on Bypass, why it can't be picked yet in this session](shot:v2-permissions-step-mode.png)

3. The button says "switching…" while CodeWorks changes it, then shows the new mode. (CodeWorks presses Shift+Tab in the terminal, which is Claude Code's own key for this, and reads the mode back off the screen after every press.)

### Changing the effort

1. Wait until Claude is idle, then click the **Effort** button beside it (for example **Effort: High**).
2. Pick Low, Medium, High, Extra high or Max. It applies to this session only: "For this session only; new sessions keep your default."

   ![Changing the effort. 1: the Effort button; 2: the five levels, with a tick on the current one](shot:v2-permissions-step-effort.png)

3. The button says "switching…" while CodeWorks types /effort into the session, moves its slider to your level and chooses "this session only"; then it shows the new level. CodeWorks remembers it, so if the session ends, Home › **Resume** brings it back at that level.

### Turning on Bypass

1. Most sessions are started with Bypass allowed, because "Allow Bypass mode" is on by default. Then just pick **Bypass** in the Mode menu.
2. If the session was started without it, the Bypass line in the Mode menu says "Not allowed in this session yet: click to restart it with Bypass allowed (same conversation)." Click it when Claude is idle.
3. Read the dialog "Restart this session with Bypass?" and click **Restart with Bypass**. CodeWorks closes the session and opens the same conversation again, in the folder it was started in, with Bypass allowed and switched on. Its model, effort, name, Remote Control and Claude account stay as they were ([Claude accounts](help:accounts)), and its worksheet opens again.

   ![Turning on Bypass, 3: the restart dialog: Cancel leaves the session as it is, Restart with Bypass closes it and opens the same conversation again](shot:v2-permissions-step-bypass.png)

![After a restart with Bypass: the Conversation window keeps the earlier answer, and its toolbar shows Mode: Bypass](shot:v2-bypass-restarted.png)

## What each part does

### The permission card

- Warning sign and question: Claude's question as the terminal shows it ("Claude needs your answer" when there is none to read).
- Grey box: what the prompt is about (the command, the file, the change).
- Choice buttons: one click answers. Right before pressing anything, CodeWorks reads the terminal again, and the server checks once more when the key arrives. If the prompt changed in the meantime, nothing is pressed and the card says "The question changed. Look again before answering." For the folder-trust question, the same words wrapped at another width don't count as a change (a Terminal window that resizes the session just before your click doesn't make you answer again). A permission prompt is compared exactly, spaces included, so a command that differs only in spacing ("rm -rf build /" against "rm -rf build/") always counts as a new question; after a resize you may be asked to look again.
- **Cancel**: presses Esc. Shown when the prompt says Esc cancels it. It is not shown on Claude Code's trust-this-folder question, where Esc would mean "No".
- "Reading the choices…": still reading the terminal.
- "Claude is asking something CodeWorks can't turn into buttons. This is what the terminal shows:" followed by the last lines of the terminal's screen, then "Cancel it here, or type your answer in the message box and press Send." with a **Cancel the question** button (it presses Esc: Claude is told you declined). This is for a question that is not a simple list of choices. It never leaves a card with nothing to push. (Claude Code's diff panel, which it draws to the right of the conversation in a wide terminal, doesn't cause this: CodeWorks reads the screen without it. See [Question cards](help:question-cards).)
- "This session is running in another window, so answer it there. To answer from here next time, start it from CodeWorks.": the session wasn't started from CodeWorks, so CodeWorks can't press keys in it.
- The trust-this-folder question: when Claude Code starts in a folder it hasn't been told to trust, the card shows Claude Code's question (or "Do you trust this folder?" when none can be read) with **Yes, I trust this folder** (blue) and **No, exit** (or **No, continue without these permissions**). "No, exit" closes Claude, and the session ends.

### The Allow, Deny and Stop Claude buttons (Sessions tab's ribbon)

- **Allow**: "Choose option 1, only if it is a Yes (or "Yes, I trust this folder")". It only answers what a Conversation window (or, in an interview, the Interview window) of that session is showing, on the main screen or on Screen 2 or 3. Without one, it says "Open the Conversation window to see what Claude is asking, then answer there."; when option 1 isn't a Yes, it says "Option 1 is not a "Yes". Answer it in the Conversation window."; and if the prompt changed since the card read it, "The question changed. Look at it in the Conversation window first."
- **Deny**: "Cancel the request (Esc)".
- **Stop Claude**: "Interrupt what Claude is doing (Esc). The session keeps running." The same as **Stop** beside Send.
- Allow and Deny are greyed out unless the open worksheet's session is waiting for you; Stop Claude unless it is working.

### Mode menu

- **Ask me first**: "Claude asks before edits and commands".
- **Accept edits**: "File edits go through; commands still ask".
- **Plan only**: "Research and plan; no changes".
- **Auto**: "Routine actions approved automatically".
- **Bypass**: "No questions at all (only if the session allows it)".
- Each mode has a coloured dot (blue, green, purple, amber, red), and the shield on the button takes the current mode's colour.
- While Claude is working, only the most permissive mode this session offers can be picked: Bypass, or Auto when Bypass isn't allowed. The others say "Claude is working: switch to this when it is idle (getting there steps through more permissive modes)." The reason: Shift+Tab steps through the modes in between, and while Claude is working a step could be approved in one of them for a moment.
- The Status & helpers window shows the session's mode in the same words. The Activity window uses Claude Code's own names for them: manual (Ask me first), acceptEdits, plan, auto and bypassPermissions.

### Effort menu

- **Low**: "Fastest; light thinking".
- **Medium**: "Balanced".
- **High**: "Thinks harder".
- **Extra high**: "Deeper reasoning than high".
- **Max**: "Most thinking; slow and token-hungry. For the hardest tasks".
- Higher effort is slower and uses more of your Claude limits.
- The button says **Effort: Default** until CodeWorks knows the level: "Claude Code's default for this model (it shows the exact level after Claude's next tool call)". Hover the button to see where the level shown comes from: "Set from here", "Reported by Claude's last tool call", "Read from the terminal" or "Set when this session started".
- Greyed out while Claude works: "Change the effort when Claude is idle".

### "Restart this session with Bypass?" dialog

- It explains that Claude Code can only offer Bypass to a session that was launched with it; that CodeWorks will open the same conversation again with Bypass allowed and on (no questions before edits or commands), keeping its model, effort, name, Remote Control and Claude account; and that anything Claude still runs in the background (a [subagent](help:glossary#subagent), a dev server or other background command, a /loop) would stop, so CodeWorks won't restart while one runs.
- **Cancel** and **Restart with Bypass** (red). The button is greyed out while a subagent runs: "A subagent is running right now: restart once it has finished."

### Where the defaults are set

- New session dialog: "How much should Claude ask you?" (Ask me first, Accept file edits, Auto, Plan only, Bypass), "Effort" (Low, Medium, High, Extra high, Max), and "Allow Bypass mode: lets you switch this session to Bypass later from the Mode menu (it still starts in the mode above)". See [New session](help:new-session).
- Settings: "New sessions start with" (model, mode and effort) and "Allow Bypass mode in new and resumed sessions". See [Settings](help:settings).

## Tips and limits

- Mode and Effort can't be changed while a question or permission prompt is open: "Answer Claude's question first, then change the mode." (or the effort).
- Effort, and the restart with Bypass, also refuse while there is unsent text in Claude's input line in the terminal: "There's unsent text in Claude's input line (Terminal window). Send or clear it first."
- If Claude Code doesn't offer a mode in this session, CodeWorks goes once round the modes, ends where it started and says so, for example "Claude doesn't offer that mode in this session; it is still in manual."
- If the model doesn't offer the effort level you picked, it says so and changes nothing, for example "This model doesn't offer max effort (it offers low, medium, high). Nothing was changed."
- The restart with Bypass is refused while Claude is working, while a helper, a background command or a /loop runs, while a question is open, or with unsent text in Claude's input line. Each refusal says which.
- Bypass means Claude edits files and runs commands without asking you first. Use it for work you trust on this box.
- **Allow** only ever says yes to choice 1, and only when it is a Yes. For anything else, use the card's buttons.
- Careful with **Deny** on Claude Code's trust-this-folder question: there Esc means "No", so with "No, exit" Claude closes and the session ends. That is why the card shows no **Cancel** on that question.


- Answering a question card, changing the Mode or Effort, compacting, restarting with Bypass, sending and an [Up next](help:upnext) job going take turns: CodeWorks types one thing at a time into a session. Send waits up to 8 seconds for the one before it; the others say so ("Already changing the mode.", "Already changing a setting in this session.", "Already answering in this session.", "CodeWorks is busy typing in this session; try again in a moment."), and you click again a moment later. An Up next job simply waits for its next look.
- Answering a prompt (the card's buttons, **Allow**, **Deny**) or a question card, and **Stop Claude**, count as typing in the session: its next [Up next](help:upnext) job waits at least a minute after.

## Related

- [Conversation window](help:conversation)
- [Question cards](help:question-cards)
- [New session](help:new-session)
- [Claude accounts](help:accounts)
- [Settings](help:settings)
- [Status & helpers window](help:status)
- [Terminal window](help:terminal)
- [The top bar](help:top-bar)
