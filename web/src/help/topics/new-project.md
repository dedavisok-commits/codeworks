---
id: new-project
title: New project
kind: feature
covers:
  - web/src/win/parts/NewProjectDialog.tsx
  - web/src/win/parts/newAndroidApp.ts
  - server/src/routes/newProject.ts
  - server/src/services/newProject.ts
  - server/src/services/androidProject.ts
  - server/src/lib/safeTree.ts
  - server/src/services/rulesIndex.ts
  - web/src/win/parts/rulesPointer.ts
slots: newProject.row
keywords: start from, recipe, new project, create project, make a project, folder, git, first commit, claude.md, memory, memory entries, project notes, sections, app name, package id, interview, starter app
screenshots: v2-new-project-dialog.png, v2-new-project-step-form.png, v2-new-project-step-memory.png
stamp: ab31937d575a
---
# New project

New project makes a new project folder on this server, with its own CLAUDE.md (the instructions Claude reads in that folder), Claude's [memory](help:glossary#memory) for it, [git](help:glossary#git) and a first commit, then starts a session in it.


## How to open it

- Home, the Projects card's header: **New project**.

## Walkthrough

**A plain project**

1. Click **New project**. The box is called "New project": the form on the left, and on the right the project's CLAUDE.md exactly as it will be written, updated as you type.
   ![New project: the form on the left, the CLAUDE.md preview on the right](shot:v2-new-project-dialog.png)


3. **In**: pick the project root it goes in (the list is Settings › Project roots).
4. **Folder name**: letters, numbers, dots, dashes or underscores, starting with a letter or number, up to 64 characters. The hint under it shows the folder it will make, for example "Creates ~/projects/partsapp with git and a first commit".
5. **From your main CLAUDE.md**: your main CLAUDE.md is split into its sections, each with a box. Tick a section to copy it into the project word for word; you don't have to, because your main CLAUDE.md already applies in every folder. Nothing is copied unless you tick it.

   ![3: In; 4: Folder name; 5: the sections of your main CLAUDE.md. On the right, the CLAUDE.md as it will be written](shot:v2-new-project-step-form.png)
6. **Add to this project's CLAUDE.md (under Project notes)**: what the project is, its rules, anything Claude should always know there. Type, or click **Dictate** and talk.
7. **Memory entries for this project**: click **Add a memory entry** for each thing Claude should remember: a title, what kind it is, and the text (typed or dictated). The bin button removes an entry.
8. **Then start a session in it**: pick the model and how much Claude should ask you, type what Claude should start on if you like, pick the **Claude account** if you have two (it starts on Main), and tick **Coordinator** to make it a [Coordinator session](help:glossary#coordinator-session).

9. Click **Create and start** (it says "Creating…"). CodeWorks makes the folder, writes the CLAUDE.md and the memory, runs git init with a first commit, starts the session and opens its worksheet. The new project shows on Home at once.

   ![6: the notes for the project's CLAUDE.md; 7: Add a memory entry (one is filled in); 8: the model, how much Claude should ask you and the Coordinator box; 9: Create and start](shot:v2-new-project-step-memory.png)

**An Android app**

With **Settings › Features › Android tools** switched on (it starts off), New project has a **Type** choice: **Plain project** or **Android app**. An Android app gets its own folder in the Android apps folder (your projects folder unless Settings says otherwise), with its own git history; you give it an **App name** (the name under its icon on the phone) and a **Package id** (its permanent id on Google Play, written like a web address backwards, for example com.yourname.partsapp), and its session can start with an interview about the app. See [Android tools](help:android).

## What each part does

**The form (left)**

- **Start from** (only while the [Project recipes](help:recipes) feature is on, for plain projects): **Plain project**, or a saved recipe that adds its files, CLAUDE.md, memory entries and window layout. See [Project recipes](help:recipes). Other features can add rows here too; Help's "What plugs in here" lists the ones that are on.
- **Get an assignment from a course** (only while the Education group, with [Course kit](help:course-kit), is on, for plain projects): type a teacher's course address, press **Show**, pick an assignment and read what it adds. The project gets its starter files, tests, CLAUDE.md and Plan. See [Course kit](help:course-kit).


- **In** (plain projects): the project root the folder goes in.
- **Folder name**: becomes the project's name on Home. A name with other characters is refused as you type.
- **From your main CLAUDE.md (~/.claude/CLAUDE.md)**: one box per section of your main CLAUDE.md. "Your main CLAUDE.md already applies everywhere; tick a section to copy it into this project too."
- **Add to this project's CLAUDE.md (under Project notes)**: your own text, with **Dictate**. It goes in at the end, under a "Project notes" heading.
- **Memory entries for this project**: each entry has a title ("Title, e.g. Customers are billed monthly"), a kind (**About the project**, **About you**, **How to work**, **Where to find things**), the text ("What Claude should remember") with **Dictate**, and a bin button. "Saved where Claude Code keeps this folder's memory." An entry missing its title or its text is outlined in red and holds up Create and start until it is finished or removed.
- **Then start a session in it**: the model (**Opus**, **Sonnet**, **Haiku**), how much Claude should ask (**Auto**, **Ask me first**, **Accept file edits**, **Plan only**, **Bypass**), **What should Claude start on? (optional)**, **Claude account** (**Main** or **claude2**, or the names you gave them in Settings), and **Coordinator: an Opus coordinator you talk to, an Opus main coder that does the coding** (off to begin with, unless Settings › **Start sessions as Coordinator sessions** is on; unticked, it is a plain session). Coordinator works as it does in [New session](help:new-session): ticking it picks Opus and shows "Coordinator sessions run on Opus" under the models, and picking another model unticks it. The effort, Remote Control and Allow Bypass come from your Settings defaults. The **Claude account** choice shows only while the second account exists; an account that isn't signed in is greyed out ("not signed in"), and it starts on Main, or on the first signed-in account when Main isn't ([Claude accounts](help:accounts)).



**The preview (right)**: "CLAUDE.md as it will be written": a title line with the name, then the ticked sections in the order your main CLAUDE.md has them, then your Project notes.


**The buttons**

- **Cancel**, and **Create and start** (it can't be clicked until everything is in order; the reason shows beside it, for example "Type a folder name." or "Memory entry 2 needs some text.").
- When everything worked, the box closes and the session opens. When the project was made but something was left undone (no git, a session that didn't start), the box stays open with a bar at the top: "Made *folder* (first commit *id*)." and what is missing. The project's own fields can't be changed any more; the buttons become **Close** and **Open the session**, or **Start the session** when the session didn't start: change the session settings if needed and click it.


## Tips and limits

- New project never reuses a folder: a name whose folder already exists is refused ("… already exists"), and so is a name another project already uses, because CodeWorks tells projects apart by folder name. Names the project list skips (node_modules, vendor, lost+found) are refused too.
- Claude Code keeps a folder's memory and conversations in ~/.claude/projects, under the folder's path with every character that isn't a letter or digit turned into "-". New project refuses a name whose memory folder another folder would share (parts-app and parts_app, for example), saying so.
- Each memory entry becomes its own file in that memory folder, with a line in its MEMORY.md list, in the format Claude Code reads.
- The first commit holds only the CLAUDE.md, plus the files of a recipe when you start from one, or the `mise.toml` a Toolchain choice writes. If git fails, the project is still made, and the bar says it isn't under git yet and why.
- If git doesn't know a name and email for commits yet, the new project gets its own (set in that project only, never for all of git), so the first commit still goes through: your name from setup and the email you sign in with (else "CodeWorks user" and this server's account). A name or email git already has is never changed. A server set up for you (or set up again) after this change already has your name and email in git. To change the ones a project got this way, run `git config user.name "Your Name"` and `git config user.email you@example.com` in that project's folder; with `--global` instead, they are set for every project that has none of its own, including the ones made after that.
- An existing folder needs no New project: any folder directly inside a project root already is a project. To start a session in a folder elsewhere, use New session › Browse… ([New session](help:new-session)).
- To change the CLAUDE.md or add memory later, use the Rules & memory window ([Rules & memory](help:rules)).


- Options from features (a recipe, say) can add files, but never Claude Code's settings, hooks or MCP servers, `CLAUDE.local.md`, or anything under a `.claude` or `.codeworks` folder; a recipe's skills and Plan files are the narrow exception it writes itself.
- Interview me and New project are for projects only; New session can also work in any other folder.

## Related

- [The Home page](help:home)
- [New session](help:new-session)
- [Rules & memory](help:rules)
- [Project recipes](help:recipes)
- [Interview](help:interview)

