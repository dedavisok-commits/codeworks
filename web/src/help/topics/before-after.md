---
id: before-after
title: Before and after view
kind: feature
covers:
  - web/src/win/parts/BeforeAfter.tsx
  - web/src/win/parts/beforeAfter.ts
  - server/src/services/beforeAfter.ts
  - server/src/routes/compare.ts
  - web/src/win/parts/BrowserView.tsx
  - web/src/panels/Preview/index.tsx
  - web/src/win/browserRequests.ts
keywords: before and after, before / after, compare, comparison, snap before, looks right, not yet, slider, side by side, changed areas, outlined, what changed, spacing, colour, alignment, did it change, after picture, before picture
screenshots: v2-before-after-step-snap.png, v2-before-after-step-view.png, v2-before-after-step-slider.png, v2-before-after-step-notyet.png
stamp: 250dc19f663c
---
# Before and after view

Small changes in spacing, colour or alignment are hard to judge from memory once a page has reloaded. The Before / after view puts a picture of the page from before Claude's change next to one from after it, side by side or one over the other with a slider, and outlines the parts that changed. You then press **Looks right**, or **Not yet** to send Claude your note with both pictures.

The pictures are taken by CodeWorks' own browser, the real Chrome on this server that the [Browser window](help:browser) shows, and compared in your browser.

## How to open it

- **With Pick** in the Browser window: when you press **Send all N to Claude** (or **Send it to Claude**), CodeWorks also takes a picture of the whole window. When Claude's turn on your picks ends, the page reloads, is photographed again and the view opens by itself.
- **Snap before** in the Browser window's toolbar: the same without picking anything. It takes the picture now; ask Claude for the change in the Conversation window as usual, and when Claude's turn ends the view opens.
- **◧ Snap before** in the [Preview window](help:preview)'s toolbar: the same for the page the Preview shows.
- **Compare now** and **Show** in the bar under the toolbar, any time after a before picture was taken.

## Walkthrough

1. Open the page in a Browser window (or a Preview window) and scroll to the part that will change.
2. Press **Snap before**. The button says "Taking it…" for a moment, then a note says "Before picture taken. Now ask Claude for the change: when Claude's turn ends, this page reloads and the Before / after view shows both." A bar under the toolbar says when the picture was taken and "The after picture is taken when Claude's turn ends."

   ![2: Snap before in the Browser window's toolbar, and the bar under it saying when the picture was taken and that the after picture comes when Claude's turn ends](shot:v2-before-after-step-snap.png)
3. In the Conversation window, ask Claude for the change and press **Send**. (With Pick you skip steps 2 and 3: sending the picks takes the before picture, and pressing **Send** on the pick message is the request.)
4. When Claude's turn ends, the page reloads (when Claude handed the change to a helper working in the background, as a coordinator session always does, it waits for the turn that ends with that work finished), is scrolled back to where it was in the before picture, waits a moment to settle and is photographed again: "Claude finished: the page was reloaded and photographed again, so you can compare it with how it looked before." The Before / after view opens over the page.
5. Look at the two pictures. The parts that changed have pink outlines on both, and the bar at the top says how many, like "2 changed parts", or "No differences found: the two pictures are the same."

   ![5: the count of changed parts and the pink outlines on both pictures (the window was a different size for the two pictures here, so its bottom strip counts too); 6: Side by side and Slider; 7: Looks right; 8: Not yet](shot:v2-before-after-step-view.png)
6. Press **Slider** to see them one over the other: drag the slider under the picture; left of the pink line is before, right of it is after. **Side by side** puts them next to each other again.

   ![6: the slider under the picture: left of the pink line is before, right of it is after; Side by side brings the two pictures back next to each other](shot:v2-before-after-step-slider.png)
7. If it looks right, press **Looks right**: the view and the bar close.
8. If it isn't right yet, press **Not yet**, type what still isn't right (for example "the gap under the heading is still too big") and press **Put it in the message box**. The message box gets your note, both pictures' files and where the changed parts are; read it and press **Send**. When Claude's turn on it ends, the page is photographed again and the view compares the new picture with the same before picture.

   ![8: Not yet opens a box for your note; Put it in the message box sends the note and both pictures there](shot:v2-before-after-step-notyet.png)

## What each part does

The toolbar buttons:

- **Snap before** (Browser window) and **◧ Snap before** (Preview window): take the before picture now. Greyed out until a page is open, and while a picture is being taken. A new before picture starts a new comparison.

The bar under the toolbar, while there is a before picture and the view is closed:

- "Before picture taken at 14:05", with ", after picture at 14:20" once there is one, and "The after picture is taken when Claude's turn ends." while it waits for Claude.
- **Show**: opens the view again (once there is an after picture).
- **Compare now**: takes the after picture now, without waiting for Claude, and opens the view. In the Browser window it reloads the page first.
- **Discard**: ends the comparison. After a Pick, the page still reloads when Claude finishes, as it always did.

The view, along its top:

- **Side by side** and **Slider**: how the two pictures are shown.
- **Outline the changes**: switch the pink outlines off to see the pictures plain.
- What the comparison found: "Comparing the two pictures…", "1 changed part", "3 changed parts", "No differences found: the two pictures are the same.", or why the pictures couldn't be read ("That picture is gone." after CodeWorks restarted). When there are more than 30 changed parts, the 30 biggest are outlined and the count says so.
- **Take the after picture again**: for a page that was still changing when it was photographed (an animation, something loading late). It says "Taking it…" while it works.
- **Not yet**: opens the box "What still isn't right?" with **Put it in the message box** and **Cancel**. If the message box refuses it (for example while Claude is asking you something), the view says "It couldn't go in the message box:" and why, and keeps your note.
- **Looks right**: ends the comparison.
- **✕**: closes the view; the comparison stays, and **Show** in the bar brings it back.

Over the pictures:

- "Before · 14:05" and "After · 14:20": when each was taken.
- A note when the window was a different size for the two pictures ("… 1280×800 before, 1000×800 after"): then the part only one picture has counts as changed. Another note says when the page went on to another address after loading.

## Tips and limits

- While you are [presenting](help:projector) Preview's **Snap before** button is not drawn.

- **Where the pictures go**: both are saved in the session's uploads folder, as before- and after- with the date and time in world time (UTC), next to the Pick pictures. They stay there after **Looks right** and **Discard**, but not for ever, since every Pick takes one: each window keeps its newest 3 before pictures and newest 3 after pictures, and each uploads folder at most 24 of each; older ones are deleted when a new one is taken. The pictures a window's comparison shows are never deleted, and no other file in the folder is touched (only CodeWorks' own before-/after- pictures). A pick message names the before picture: "The whole window before the change:" and its file.
- **What counts as a change**: the pictures are compared in squares of 8 by 8 pixels; a square counts as changed when a colour in it moves more than a slight shade (text smoothing doesn't count). Changed squares close together make one outlined part.
- **The Browser window's pictures** are exactly what the window shows, at its size and where it was scrolled to, without Pick's outlines. The after picture reloads the page (or opens the before picture's address again if the window went elsewhere), so anything you typed into the page is gone in it.
- **The Preview window's pictures** are taken by CodeWorks' own browser opening the same port and path at the Preview window's size, not by the Preview itself (the Preview runs in your browser, where CodeWorks can't photograph it). So they show the top of the page, logged in as the Browser window is, and the page is opened with its reading-only guards, as the Design board's **Import page** does: it may not send forms or anything that looks like an action. When Claude's turn ends the Preview reloads too, so you see the change there as well.
- **Which turn counts**: after **Snap before**, the next request you send this session and the end of Claude's turn on it. After Pick or **Not yet**, only the message that carries them. A turn that fails ends the wait without a picture; so does half an hour without that message.
- **One comparison per window.** CodeWorks keeps one for each Browser and Preview window, and up to 16 at once; a restart of CodeWorks forgets them (the files stay, within the folder's limit of 24 of each).
- **Picking again** while a comparison waits cancels the wait: the next pick message takes a new before picture.

- **Counted later:** the note you type after **Not yet:** is one of the lines the Rules & memory window's [Said more than once](help:remember-this) block counts, so a correction you make here more than once can be offered back to you as a rule.

## Related

- [Browser window](help:browser)
- [Preview window](help:preview)
- [Conversation window](help:conversation)
