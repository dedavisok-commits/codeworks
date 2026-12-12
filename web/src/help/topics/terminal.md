---
id: terminal
title: Terminal window
kind: window
covers:
  - web/src/panels/Terminal/
  - web/src/win/views/terminal.tsx
  - web/src/lib/keyboard.ts
  - web/src/lib/links.ts
  - server/src/services/termBridge.ts
  - server/src/routes/sessions.ts
  - server/src/ws.ts
  - server/src/services/tmux.ts
  - server/src/services/tmuxHeal.ts
  - mods/codeworks-bridge/hooks/lib.ts
keywords: terminal, console, command line, claude code, tmux, typing, copy, paste, ctrl+shift+c, ctrl+shift+v, ctrl+c, ctrl+v, paste like windows terminal, send ctrl+v to the program, sign-in helper, login code, right-click, right click menu, clipboard history, links, url, localhost, file path, open file, search, find, ctrl+shift+f, scrollback, export, download, clear screen, fit here, sized for another screen, two screens, tablet, touch, touch keys, swipe, scroll, scrolling, flick, page up, page down, pgup, pgdn, bottom, jump to bottom, ctrl+end, full screen, alternate screen, keyboard button, on-screen keyboard, arrow keys, enter, esc, tab, pc, size, width, garbled, text size, font, image paste, drop files
screenshots: v2-terminal-step-scroll.png, v2-terminal-touch-keys.png, v2-terminal-typing.png, v2-terminal-search.png, v2-terminal-two-viewers-pc.png, v2-terminal-two-viewers-tablet.png, v2-terminal-step-type.png, v2-terminal-step-copy.png, v2-terminal-step-menu.png, v2-terminal-step-links.png, v2-terminal-step-search.png, v2-terminal-step-header.png, v2-terminal-step-fit.png
stamp: 40c243967d35
---
# Terminal window

Claude Code's own screen for this session, live. What you type goes straight to Claude, and everything Claude Code shows (its replies, each step it takes, its permission prompts and question boxes, the status lines at the bottom) appears here just as it would in a terminal on this server.

![The Terminal window: Claude Code's screen, with a command typed and its output](shot:v2-terminal-typing.png)

## How to open it

- The standard layout has one in the second column, on top. Sessions ribbon › **Layout** › **Reset to standard layout** puts that layout back.
- To add one: Sessions ribbon › **Add window** › **Terminal**. It appears floating in the middle of the [worksheet](help:glossary#worksheet), marked "floating · drag me to dock". Drag it by its coloured header onto another window's edge to dock it there.
- To turn a window you already have into a Terminal: click the window's name at its top left (the name with ⌄) and pick **Terminal**.
- On Screen 2 or Screen 3: **Add window** on that screen's top bar, or any window's menu › **Move to**.
- It needs a session CodeWorks runs. For a session started somewhere else it says "No terminal: this session isn't running in CodeWorks." Home › **Bring into CodeWorks** continues that conversation inside CodeWorks, and then it has a terminal.

Behind the window, every CodeWorks session runs in [tmux](help:glossary#tmux), a program on this server that keeps the session running when no browser is looking at it. The Terminal window is a live view of it, so closing the window, reloading the page or closing the browser never stops Claude.

## Walkthrough

1. **Type to Claude.** Click inside the window and type. The keys go to Claude Code's input line (the one starting with ❯); Enter sends. The window you are typing in has a blue frame. The Conversation window and the Terminal are two views of the same session: a message sent from either one shows in both.

   ![1: Claude Code's input line (the one starting with ❯) with a message typed in it; Enter sends it to Claude](shot:v2-terminal-step-type.png)

2. **Answer Claude here if you like.** Claude Code's permission prompts and question boxes appear in the terminal; the arrow keys and Enter pick an answer. Esc interrupts Claude, the same as **Stop Claude** in the Sessions ribbon. On a touch screen use the strip of keys under the terminal (step 11).
3. **Scroll back.** With a mouse, turn the wheel. On a tablet or phone, swipe up or down with one finger, like on a web page: the text follows your finger, so a swipe down brings back older lines and a swipe up goes forward again. A quick flick keeps scrolling for a moment and slows to a stop; touch the screen to stop it sooner. Or use the strip's **Page up**, **Page down** and **Bottom** (step 11): push and release each one, and Bottom goes back to the newest lines. Bottom turns blue while you are scrolled back from the bottom of the window's own history.
   - Claude Code runs full screen, so in a Claude session what you scroll is Claude Code's own view of the conversation: the wheel and a swipe tell Claude Code to scroll (as the wheel does in any terminal), and Page up, Page down and Bottom send it the keys it names for this at the foot of its screen (PgUp, PgDn and Ctrl+End). It shows "Jump to bottom (ctrl+End)" while you are scrolled back there; Bottom doesn't turn blue for it.
   - A program that takes the whole screen without the mouse (vim or less, say) isn't scrolled by a swipe: there the wheel's steps would arrive as arrow keys and move things. Use Page up, Page down and Bottom.
   - A touch that stops a flick only stops it: it isn't a tap, so it doesn't click in Claude Code or take the size. A finger on the scrollbar at the right drags the scrollbar.
   - In a plain shell (a program that doesn't take the whole screen), you scroll the window's own history: the last 10,000 lines (its [scrollback](help:glossary#scrollback)). The scrollbar at the right works there too.
   - Scrolling never takes the session's size (step 10) and isn't you typing (Tips): only a tap or a key does that. A one-finger swipe never brings up the on-screen keyboard; two fingers still zoom the page.

   ![3: on a tablet, swipe up or down with one finger in the terminal, or push and release Page up, Page down or Bottom in the key strip (Bottom is blue while you are scrolled back)](shot:v2-terminal-step-scroll.png)
4. **Copy.** Drag across text to select it. With Settings › **Copy on select** on (it is on unless you switched it off), the selection is copied at once. Or press **Ctrl+Shift+C**, or right-click › **Copy**: a short "Copied" note confirms those two.

   ![4: text selected by dragging across it; with Copy on select it is copied at once](shot:v2-terminal-step-copy.png)

5. **Paste.** Press **Ctrl+V** (as in Windows Terminal) or **Ctrl+Shift+V**, or right-click › **Paste**. Each pastes once. (Ctrl+V uses the browser's own paste. Ctrl+Shift+V and **Paste** read the clipboard themselves, so the browser may ask once to allow clipboard access for this site; if it is blocked, the terminal says "Clipboard blocked: allow clipboard access for this site".) An image on your clipboard is uploaded to this server and its file path is typed in instead ("Uploading image…", then "Image saved: …"), so Claude can look at it. Very long text (over 256 KB) is handed to tmux in one piece instead of being typed ("Pasting 300 KB…"). Right-click › **Clipboard history…** pastes something you copied earlier in CodeWorks. If a program needs Ctrl+V as a key of its own, set Settings › **Ctrl+V in the Terminal** to **Send to the program**: then Ctrl+V goes to the program and **Ctrl+Shift+V** still pastes.

   ![The right-click menu: 4: Copy (greyed out here: nothing is selected now); 5: Paste and Clipboard history…; 8: Search…](shot:v2-terminal-step-menu.png)

6. **Drop files.** Drag files from a desktop computer onto the Terminal window. They are saved in this session's uploads folder on this server and their paths are typed into Claude's input line, not sent: add your words and press Enter.
7. **Follow links.** Point at a web address and it is underlined; click it to open it in a new window or tab (Settings › **Open links in**). An address on this server itself, like `http://localhost:5173/`, is rewritten to go through CodeWorks' preview port (`https://<CodeWorks address>:7444/...`), so it opens on your PC. File paths are links too, like `web/src/App.tsx:42` or `/var/www/site/index.php`: a click opens that file in this session's Files window, at that line.

   ![7 marks the two links in the output: the web address (the pointer is on it and it is underlined) and the file path below it](shot:v2-terminal-step-links.png)

8. **Search.** Press **Ctrl+Shift+F** or right-click › **Search…**. Type in the "Find in scrollback" box: a match is selected as you type (one match at a time is highlighted, not every match). Enter or **↓** goes to the next match, Shift+Enter or **↑** to the previous one. Esc or **✕** closes the bar.

   ![The search bar over the terminal, with a match highlighted](shot:v2-terminal-search.png)

   ![8: the search bar: the Find in scrollback box, ↑ (previous match), ↓ (next match) and ✕ (close)](shot:v2-terminal-step-search.png)

9. **Change the text size.** Use the **−** and **+** in the window's header. In the Terminal they change the font size, so more or fewer characters fit on a line. Settings › **Terminal font family** and **Terminal font size** set the starting font for every terminal.

   ![9: the window's menu name at the left, and the − and + that change the terminal's text size](shot:v2-terminal-step-header.png)

10. **One session, two places.** The same session's terminal can be open in more than one place at once: on the PC and the tablet, in the main window and on Screen 2, or in two Terminal windows. Only one of them sets the session's size (its width in characters and its number of lines): the one you last used, meaning typed in (a key from the touch strip counts), clicked or tapped in, or pressed Fit here in. Scrolling doesn't count: the wheel, a swipe, or the touch strip's Page up, Page down and Bottom. (A key pressed on a keyboard does count, PgUp included.) (Opening a terminal can take charge too: when none is in charge, or when the one in charge is in this same browser window, for example a second Terminal window on the worksheet.) Every other one draws the session at that size, never squeezed into its own width (which would garble the lines). When that size isn't the one that fits it, it shows **Sized for another screen** with a **Fit here** button at the top right.
    - Bigger than this window: the whole session is shrunk to fit, so the text is small.
    - Smaller than this window: it sits in the top left corner with empty space around it.
    - Click **Fit here** (or click, tap or type in the terminal) to make the session fit this window. You can scroll the shrunk view (swipe, or the scroll keys) without taking the size. The other place then shows the note instead. Reloading, turning the tablet, waking it up or bringing a window to the front never takes the size from another place.
    - One exception, for a moment: while a [question card](help:question-cards) answers Claude's multiple-choice picker, CodeWorks makes the session at least 100 characters wide and 40 lines tall (it only grows it, never shrinks) so Claude Code doesn't wrap or scroll the picker, and a Terminal window refitting meanwhile can't shrink it. Afterwards the session goes back to the size the window in charge wants, or the size it had. If the picker is still too tall, CodeWorks tries a bigger size still. A short terminal never makes a question card refuse your answer.
    - Another exception: the on-screen keyboard opening while a question is open does not shrink the session. Nobody took charge and nothing was typed, so who is in charge stays as it was. This terminal goes on asking for the size the session had and draws it scaled to fit, and asks for what fits once the keyboard is down or the question is gone.

    ![On the tablet: the PC's wider session shrunk to fit, with Fit here](shot:v2-terminal-two-viewers-tablet.png)

    ![On the PC: the tablet's narrower session in the top left corner, with Fit here](shot:v2-terminal-two-viewers-pc.png)

    ![10: on the tablet, the PC's wider session shrunk to fit its window, with the note Sized for another screen and the Fit here button](shot:v2-terminal-step-fit.png)

11. **On a touch screen, use the keys.** A tablet or phone shows a strip of keys under the terminal: **1**, **2**, **3**, **4**, **↑**, **↓**, **Tab**, **Enter** and **Esc**, then, after a thin line, **Page up**, **Page down** and **Bottom** for scrolling (step 3), and a **Keyboard** button at the right end. In a narrow window the strip takes two rows, and the three scroll keys move to the second row together. Tap the keys to answer Claude's pickers: for a question, tap a number to choose that option, or **↓** or **↑** to move and **Enter** to choose. **Esc** interrupts Claude or cancels a question. Tapping the terminal itself no longer brings up the on-screen keyboard, because on a tablet the keyboard covers the very thing you are answering. To type words, tap **Keyboard** (it turns blue while the keyboard is on) and tap it again to put the keyboard away. If you close the keyboard with the tablet's own button, the next tap on the terminal does not bring it back. Tapping a key does not open or close the keyboard: it stays as it was.

## What each part does

**The window's header** (the same on every window)

- **Terminal ⌄**: the window's menu. Pick another kind of window to show in this spot, or (where extra screens are available) **Move to** › **Main**, **Screen 2** or **Screen 3** to send this window to another CodeWorks screen.
- **−**, the percentage, **+**: this window's text size ("Smaller text in this window", "Bigger text in this window"), as on every window ([Windows in a worksheet](help:windows) gives the range).
- **✕**: "Close this window (the session keeps running)". It stops nothing. Sessions are ended from Home (**End**).
- Drag the header to move the window: onto another window's edge to dock it, onto its middle to swap the two, anywhere else to float it.

**Right-click menu** (in this order)

- **Copy** (Ctrl+Shift+C): copies the selected text. Greyed out when nothing is selected.
- **Paste** (Ctrl+V, or Ctrl+Shift+V when Settings sends Ctrl+V to the program): pastes your PC's clipboard. An image is uploaded and its path typed instead.
- **Paste as plain text**: pastes only the clipboard's text, with Windows line breaks turned into plain ones and invisible characters and terminal colour codes taken out. Never an image.
- **Clipboard history…**: the list of things you copied in CodeWorks; picking one pastes it here.
- **Select all**: selects everything in the window. With Copy on select on, that also copies it all.
- **Search…** (Ctrl+Shift+F): opens the search bar.
- **Clear screen**: empties this window's copy of the scrollback. Nothing is sent to Claude, and a reload brings the history back.
- **Export scrollback**: downloads the session's last 10,000 lines as a plain text file, named after the session and the time.

**Search bar**: the **Find in scrollback** box, **↑** (previous match), **↓** (next match), **✕** (closes the bar).

![The key strip under the terminal on a tablet: 1, the number keys that pick an answer; 2, the keys that move and choose; 3, Keyboard, which opens the on-screen keyboard.](shot:v2-terminal-touch-keys.png)

**Touch keys** (touch screens only, a strip under the terminal): **1 2 3 4**, **↑**, **↓**, **Tab**, **Enter**, **Esc**; then **Page up** (back a screen), **Page down** (forward a screen) and **Bottom** (to the newest lines; blue while the window's own history is scrolled back); then **Keyboard** at the right end. See steps 3 and 11. (The picture above was taken before the scroll keys were added: they sit after Esc.)

**Sized for another screen** · **Fit here**: see step 10. While this shows, the first click on the terminal only takes the size for this window (and lets you type in it); click again to select text or follow a link.

**Short notes** (at the bottom middle of the page, for a couple of seconds): "Copied", "Clipboard blocked: use HTTPS", "Clipboard blocked: allow clipboard access for this site", "Uploading image…", "Image saved: <name>", "Image upload failed: <reason>", "Pasting <size> KB…", "Paste failed: <reason>".

**Inside Claude Code's screen**: the line "● CodeWorks: connected · <number> events" near the bottom is the CodeWorks [bridge mod](help:glossary#bridge-mod), the add-on that connects the session to CodeWorks (it reports usage, carries your Ask AI questions and step checklist reminders, and adds /cw-note and /cw-board). "○ … disconnected" there means the session can't reach CodeWorks right now; Claude keeps working regardless.

## Tips and limits

- **What counts as you typing.** Keys you send to Claude in the Terminal window, the touch strip's keys included, count as you typing in that session: Up next waits a minute after them, the session becomes the one **Continue last** opens, and after a [Handoff](help:handoff)'s turn ends they stop its fresh start. A mouse click there only makes Up next wait the minute: it isn't you typing. The terminal's own automatic replies to Claude Code (answers to "what are you?" and "where is the cursor?"), a window coming to the front, the mouse moving and scrolling don't count. Scrolling includes a swipe, the strip's Page up, Page down and Bottom, and the PgUp, PgDn and Ctrl+End keys on their own.


- **Ctrl+V pastes; Ctrl+C is not copy here.** Ctrl+V pastes your PC's clipboard, as in Windows Terminal (so a login code pastes at Claude Code's "Paste code here if prompted >"). Ctrl+C goes to Claude Code as a key, like in any terminal: it is Claude Code's cancel key (pressed twice in a row it can end Claude Code). Copy with **Ctrl+Shift+C**, by selecting (Copy on select) or with the right-click menu. To send Ctrl+V to Claude Code as a key instead, set Settings › **Ctrl+V in the Terminal** to **Send to the program**; **Ctrl+Shift+V** pastes either way.
- **Signing in to Claude.** In the session that Settings › Claude accounts › **Sign in** opens, a yellow bar over the terminal shows while Claude Code waits for a login code: **Open sign-in page** and a **Login code** box with **Paste** and **Send** ([Claude accounts](help:accounts#signing-in-again-with-the-sign-in-button)).
- The keyboard shortcuts sheet (**?**) lists Ctrl+=, Ctrl+- and Ctrl+0 for the terminal's font. In a worksheet's Terminal window they don't change the font (the browser may zoom the whole page instead; Ctrl+0 undoes that): use the header's **−** and **+**.
- Copy on select copies every selection, so selecting text replaces what was on your clipboard. Switch it off in Settings › **Copy on select** if that gets in the way.
- Search selects each match it finds, so with Copy on select on, every match also lands on your PC's clipboard (it isn't added to Clipboard history).
- The window shows no connection notice of its own. When CodeWorks restarts or the network drops, it reconnects by itself and redraws the session's last 10,000 lines, with colours; the session keeps running in tmux the whole time.
- Each open Terminal window is one connection to tmux. When CodeWorks stops it closes them, and when it starts (and every minute after) it ends any left over from an earlier run, since a leftover one can keep tmux from finishing its exit, and then no session can start ([New session](help:new-session), Fix tmux).
- Clear screen and the window's ✕ change nothing in the session.
- Maximizing, restoring or snapping a Terminal window, or resizing it from an edge, is a change of its size like dragging a column bar: the terminal redraws, and Claude Code's width changes only when this window is the one in charge of the size (Fit here). Minimizing it and bringing it back never change the size, and the session keeps running meanwhile. Maximizing another docked window hides this one without changing its size.
- A localhost link only works while that program (a [dev server](help:glossary#dev-server) Claude started, for example) is running on this server. The Preview window shows the same pages inside CodeWorks. Opening a localhost link takes over this browser's preview address (one port at a time), so afterwards no Preview window brings its last page back by itself until you open a page in one (see [Preview window](help:preview#the-page-it-remembers)).
- A file path is a link when it starts with `/`, `./` or `../`, or has a folder and a file ending (`src/app.ts`); a bare file name needs a common ending such as `.md`, `.ts`, `.php` or `.json` (`README.md`). It also has to fit on one line of the terminal. Files outside every CodeWorks project don't open: the Files window says "<path> is not inside a known project".
- A file dropped on the Terminal window has its path typed into Claude's input line here; dropped anywhere else on the worksheet, the path goes into the Conversation window's message box instead (into Claude's input line here only when no Conversation window is open for the session).
- Typing, pasting, dropping a file, tapping one of the touch keys or clicking in the Terminal window holds the session's next [Up next](help:upnext) job for a minute, so a job never lands in the middle of what you are writing. Moving the mouse over it or scrolling doesn't (the wheel, a swipe, Page up, Page down or Bottom). Text you leave unsent in Claude's input line holds the jobs until you send or clear it.
- To look at the same session from an SSH connection: `tmux -L codeworks attach -t cw-<project>-<n>` (detach with Ctrl-b d). That never changes the size CodeWorks set.

## Related

- [Conversation window](help:conversation)
- [Up next window](help:upnext)
- [Windows in a worksheet](help:windows)
- [Extra screens](help:screens)
- [Clipboard history](help:clipboard)
- [Upload, drag and drop, paste](help:upload)
- [Files window](help:files)
- [Preview window](help:preview)
- [Keyboard shortcuts](help:shortcuts)
- [Settings](help:settings)
