---
id: notices
title: Third-party notices
kind: feature
covers:
  - scripts/notices.ts
  - server/src/routes/notices.ts
screenshots: v2-notices-step-list.png, v2-notices-step-link.png
keywords: third-party notices, third party, notices, licence, licences, license, licenses, open source, copyright, credits, attribution, mit, apache, bsd, isc, ofl, gpl, mpl, monaco, excalidraw, fluent ui, xterm.js, fastify, react, fonts, about
stamp: 68d319953fda
---
# Third-party notices

CodeWorks is built with open-source parts made by other people: the code editor (Monaco), the drawing boards (Excalidraw) and their fonts, the buttons and menus (Fluent UI), the terminal (xterm.js), the web server (Fastify) and many smaller ones. Their licences let CodeWorks ship them as long as each one's copyright notice and licence text go with it. This page lists every part CodeWorks ships with its licence, and opens the full notices: every copyright line and licence text, word for word.

The list is made from the packages CodeWorks is built from and checked before every update. Each part is the work of its own authors and stays under its own licence.

## How to open it

- Click **Help** in the menu bar, then **Third-party notices** under Features in the contents.
- Or search Help for **notices**, **licence** or a part's name.
- On a new CodeWorks server, the Welcome page has a **Third-party notices** link at its foot, which opens the full notices.

## Walkthrough

1. Open this page (above). The table under **What ships** has one row per part: its name, its version, its licence, and where CodeWorks uses it.
   ![1: the What ships table, one row per part with its version, licence and where it is used](shot:v2-notices-step-list.png)
2. To find one part, search Help for its name, or use your browser's Find (Ctrl+F) on this page.
3. To read who holds each part's copyright and its licence text, open [the full notices](/third-party-notices.txt). They open in a new tab, as plain text: one section per part, with its copyright lines and its licence and notice files word for word.
   ![3: the link that opens the full notices as plain text](shot:v2-notices-step-link.png)

## What each part does

- **Licences**: how many of the 495 parts use each licence.
- **Shipped after a review**: the parts whose licence is not plainly permissive, and why they are fine to ship.
- **What ships**: every part, A to Z. **Used in** says where: *server* (the CodeWorks program on the server), *interface* (what your browser shows), or, for files that don't come from a package, such as fonts, the part's own words.
- **The full notices**: the same list with every copyright line and licence text. The same file is THIRD-PARTY-NOTICES.txt in CodeWorks' own folder on the server.

## Tips and limits

- A check run before every update fails when a shipped part is missing from this list or the list names a part that no longer ships, and when a part's licence is unknown or one that needs a closer look (GPL, AGPL, LGPL, MPL and the like). Such a part ships only after someone reviewed it and wrote down why it is fine (under **Shipped after a review**).
- A part whose package has no licence file of its own gets its licence's standard text in the full notices, with its author named in the package as the copyright holder (or "the authors of" the part when the package names none).
- These reviews are not legal advice.

## Licences

| Licence | Parts |
| --- | --- |
| MIT | 393 |
| ISC | 50 |
| BSD-3-Clause | 13 |
| Apache-2.0 | 12 |
| BlueOak-1.0.0 | 5 |
| OFL-1.1 | 5 |
| (MPL-2.0 OR Apache-2.0) | 2 |
| MPL-2.0 | 2 |
| (MIT AND Zlib) | 1 |
| 0BSD | 1 |
| CC0-1.0 | 1 |
| GPL-2.0-only WITH Font-exception-2.0 | 1 |
| LicenseRef-Microsoft-Font-OFL-based | 1 |
| MIT AND Apache-2.0 | 1 |
| MIT AND Apache-2.0 AND PSF-2.0 AND LGPL-2.1-or-later | 1 |
| MIT AND Apache-2.0 WITH LLVM-exception | 1 |
| MIT AND Apache-2.0 WITH LLVM-exception AND PSF-2.0 AND Apache-2.0 AND MPL-2.0 | 1 |
| MIT AND BSD-3-Clause AND Apache-2.0 | 1 |
| MIT AND EPL-1.0 AND (Apache-2.0 OR BSD-2-Clause) | 1 |
| MIT AND ISC AND BSD-2-Clause AND BlueOak-1.0.0 | 1 |
| Unlicense | 1 |

## Shipped after a review

| Part | Licence | Why it is fine |
| --- | --- | --- |
| @novnc/novnc | MPL-2.0 | MPL 2.0 is file-level copyleft: it asks that the MPL files' source stays available and that changes to those files are published. CodeWorks uses noVNC unmodified from its published npm package (which is its source), ships its licence and notices, and says where its source is (its home page). The HTML, CSS and image files carry permissive licences, as its LICENSE.txt says. |
| Liberation Sans (font) | GPL-2.0-only WITH Font-exception-2.0 | The strictest reading of an unverified licence: the font file names no licence of its own, and Liberation fonts before version 2 are remembered, not confirmed, to be GPL 2 with a font exception. It ships unmodified as a separate file the drawing boards load, so it does not reach CodeWorks' own code; the GPL 2 text goes with it. Its exception's own wording is not in hand. Better: replace it with Liberation Sans 2.x, which is under the SIL Open Font License, and drop this entry. |
| Cascadia Code (font) | LicenseRef-Microsoft-Font-OFL-based | The font's own licence field says it is a Microsoft supplied font, limits other use, and then applies a licence based on the SIL Open Font License, which allows bundling it with software as long as the copyright notice and licence go with it. That text ships word for word. It is not plain OFL, so it is listed here instead of passing as OFL-1.1. |
| Python (ms-python.python) | MIT AND Apache-2.0 AND PSF-2.0 AND LGPL-2.1-or-later | The add-on is MIT. One bundled Python library, docstring_to_markdown, is LGPL 2.1 or later: file-level weak copyleft that travels as unmodified Python source inside the add-on, which CodeWorks installs unchanged from its checked package and doesn't link into CodeWorks. The rest is permissive. |
| Python Debugger (ms-python.debugpy) | MIT AND EPL-1.0 AND (Apache-2.0 OR BSD-2-Clause) | The add-on is MIT. It bundles pydevd under EPL 1.0, weak copyleft that asks changed EPL files to be published. CodeWorks installs the package unchanged and the source is inside the package. |
| CodeLLDB (vadimcn.vscode-lldb) | MIT AND Apache-2.0 WITH LLVM-exception AND PSF-2.0 AND Apache-2.0 AND MPL-2.0 | The add-on is MIT. It bundles LLDB and a Python runtime with pip; the only weak copyleft is MPL 2.0 on certifi inside pip, file-level, unmodified. CodeWorks installs the author's package unchanged. |
| axe-core | MPL-2.0 | MPL 2.0 is file-level copyleft: it asks that the MPL files' source stays available and that changes to those files are published. CodeWorks uses axe-core unmodified from its published npm package (which is its source) and injects its minified script into the page being checked; it ships its licence and notices. It was already a development part of CodeWorks' own accessibility test; the Accessibility check feature makes it a shipped part. |

## What ships

| Part | Version | Licence | Used in |
| --- | --- | --- | --- |
| @antfu/install-pkg | 2.1.0 | MIT | interface |
| @babel/runtime | 7.29.10 | MIT | interface |
| @braintree/sanitize-url | 6.0.2 | MIT | interface |
| @braintree/sanitize-url | 7.1.2 | MIT | interface |
| @chevrotain/cst-dts-gen | 11.0.3 | Apache-2.0 | interface |
| @chevrotain/gast | 11.0.3 | Apache-2.0 | interface |
| @chevrotain/regexp-to-ast | 11.0.3 | Apache-2.0 | interface |
| @chevrotain/types | 11.0.3 | Apache-2.0 | interface |
| @chevrotain/types | 11.1.2 | Apache-2.0 | interface |
| @chevrotain/utils | 11.0.3 | Apache-2.0 | interface |
| @dagrejs/dagre | 1.1.8 | MIT | interface |
| @dagrejs/graphlib | 2.2.4 | MIT | interface |
| @emotion/hash | 0.9.2 | MIT | interface |
| @epic-web/invariant | 1.0.0 | MIT | server |
| @excalidraw/excalidraw | 0.18.1 | MIT | interface |
| @excalidraw/laser-pointer | 1.3.1 | MIT | interface |
| @excalidraw/markdown-to-text | 0.1.2 | MIT | interface |
| @excalidraw/mermaid-to-excalidraw | 2.2.2 | MIT | interface |
| @excalidraw/random-username | 1.1.0 | MIT | interface |
| @fastify/accept-negotiator | 2.1.0 | MIT | server |
| @fastify/ajv-compiler | 4.0.6 | MIT | server |
| @fastify/busboy | 3.2.2 | MIT | server |
| @fastify/cookie | 11.1.3 | MIT | server |
| @fastify/deepmerge | 3.2.2 | MIT | server |
| @fastify/error | 4.2.0 | MIT | server |
| @fastify/fast-json-stringify-compiler | 5.1.0 | MIT | server |
| @fastify/forwarded | 3.0.2 | MIT | server |
| @fastify/merge-json-schemas | 0.2.1 | MIT | server |
| @fastify/multipart | 10.1.3 | MIT | server |
| @fastify/proxy-addr | 5.1.1 | MIT | server |
| @fastify/rate-limit | 11.2.1 | MIT | server |
| @fastify/send | 4.1.1 | MIT | server |
| @fastify/static | 10.1.6 | MIT | server |
| @floating-ui/core | 1.8.0 | MIT | interface |
| @floating-ui/devtools | 0.2.3 | MIT | interface |
| @floating-ui/dom | 1.8.0 | MIT | interface |
| @floating-ui/react-dom | 2.1.9 | MIT | interface |
| @floating-ui/utils | 0.2.12 | MIT | interface |
| @fluentui/keyboard-keys | 9.0.9 | MIT | interface |
| @fluentui/priority-overflow | 9.4.3 | MIT | interface |
| @fluentui/react-accordion | 9.12.4 | MIT | interface |
| @fluentui/react-alert | 9.0.2-beta.1 | MIT | interface |
| @fluentui/react-aria | 9.17.15 | MIT | interface |
| @fluentui/react-avatar | 9.11.8 | MIT | interface |
| @fluentui/react-badge | 9.5.6 | MIT | interface |
| @fluentui/react-breadcrumb | 9.4.6 | MIT | interface |
| @fluentui/react-button | 9.11.1 | MIT | interface |
| @fluentui/react-card | 9.7.3 | MIT | interface |
| @fluentui/react-carousel | 9.9.14 | MIT | interface |
| @fluentui/react-checkbox | 9.6.5 | MIT | interface |
| @fluentui/react-color-picker | 9.3.1 | MIT | interface |
| @fluentui/react-combobox | 9.17.7 | MIT | interface |
| @fluentui/react-components | 9.74.9 | MIT | interface |
| @fluentui/react-context-selector | 9.2.20 | MIT | interface |
| @fluentui/react-dialog | 9.18.5 | MIT | interface |
| @fluentui/react-divider | 9.7.5 | MIT | interface |
| @fluentui/react-drawer | 9.13.4 | MIT | interface |
| @fluentui/react-field | 9.5.5 | MIT | interface |
| @fluentui/react-icons | 2.0.344 | MIT | interface |
| @fluentui/react-image | 9.4.5 | MIT | interface |
| @fluentui/react-infobutton | 9.0.1-beta.1 | MIT | interface |
| @fluentui/react-infolabel | 9.4.27 | MIT | interface |
| @fluentui/react-input | 9.8.7 | MIT | interface |
| @fluentui/react-jsx-runtime | 9.4.6 | MIT | interface |
| @fluentui/react-label | 9.4.5 | MIT | interface |
| @fluentui/react-link | 9.8.5 | MIT | interface |
| @fluentui/react-list | 9.6.19 | MIT | interface |
| @fluentui/react-menu | 9.25.6 | MIT | interface |
| @fluentui/react-message-bar | 9.7.7 | MIT | interface |
| @fluentui/react-motion | 9.16.4 | MIT | interface |
| @fluentui/react-motion-components-preview | 0.15.9 | MIT | interface |
| @fluentui/react-nav | 9.4.7 | MIT | interface |
| @fluentui/react-overflow | 9.9.4 | MIT | interface |
| @fluentui/react-persona | 9.7.10 | MIT | interface |
| @fluentui/react-popover | 9.14.9 | MIT | interface |
| @fluentui/react-portal | 9.8.16 | MIT | interface |
| @fluentui/react-positioning | 9.23.3 | MIT | interface |
| @fluentui/react-progress | 9.5.6 | MIT | interface |
| @fluentui/react-provider | 9.22.21 | MIT | interface |
| @fluentui/react-radio | 9.6.6 | MIT | interface |
| @fluentui/react-rating | 9.4.6 | MIT | interface |
| @fluentui/react-search | 9.4.7 | MIT | interface |
| @fluentui/react-select | 9.5.6 | MIT | interface |
| @fluentui/react-shared-contexts | 9.26.4 | MIT | interface |
| @fluentui/react-skeleton | 9.7.6 | MIT | interface |
| @fluentui/react-slider | 9.6.6 | MIT | interface |
| @fluentui/react-spinbutton | 9.6.7 | MIT | interface |
| @fluentui/react-spinner | 9.8.6 | MIT | interface |
| @fluentui/react-swatch-picker | 9.6.2 | MIT | interface |
| @fluentui/react-switch | 9.7.6 | MIT | interface |
| @fluentui/react-table | 9.19.22 | MIT | interface |
| @fluentui/react-tabs | 9.12.5 | MIT | interface |
| @fluentui/react-tabster | 9.26.18 | MIT | interface |
| @fluentui/react-tag-picker | 9.10.5 | MIT | interface |
| @fluentui/react-tags | 9.9.7 | MIT | interface |
| @fluentui/react-teaching-popover | 9.7.7 | MIT | interface |
| @fluentui/react-text | 9.6.20 | MIT | interface |
| @fluentui/react-textarea | 9.7.7 | MIT | interface |
| @fluentui/react-theme | 9.2.2 | MIT | interface |
| @fluentui/react-toast | 9.8.4 | MIT | interface |
| @fluentui/react-toolbar | 9.8.5 | MIT | interface |
| @fluentui/react-tooltip | 9.10.7 | MIT | interface |
| @fluentui/react-tree | 9.16.8 | MIT | interface |
| @fluentui/react-utilities | 9.26.7 | MIT | interface |
| @fluentui/react-virtualizer | 9.0.0-alpha.116 | MIT | interface |
| @fluentui/tokens | 1.0.0-alpha.24 | MIT | interface |
| @griffel/core | 1.21.4 | MIT | interface |
| @griffel/react | 1.7.8 | MIT | interface |
| @griffel/style-types | 1.4.3 | MIT | interface |
| @iconify/types | 2.0.0 | MIT | interface |
| @iconify/utils | 3.1.7 | MIT | interface |
| @lukeed/ms | 2.0.2 | MIT | server |
| @mermaid-js/parser | 0.6.3 | MIT | interface |
| @mermaid-js/parser | 1.2.1 | MIT | interface |
| @monaco-editor/loader | 1.7.0 | MIT | interface |
| @monaco-editor/react | 4.7.0 | MIT | interface |
| @novnc/novnc | 1.7.0 | MPL-2.0 | interface |
| @phc/format | 1.0.0 | MIT | server |
| @pinojs/redact | 0.4.0 | MIT | server |
| @radix-ui/primitive | 1.0.0 | MIT | interface |
| @radix-ui/primitive | 1.1.1 | MIT | interface |
| @radix-ui/react-arrow | 1.1.2 | MIT | interface |
| @radix-ui/react-collection | 1.0.1 | MIT | interface |
| @radix-ui/react-compose-refs | 1.0.0 | MIT | interface |
| @radix-ui/react-compose-refs | 1.1.1 | MIT | interface |
| @radix-ui/react-context | 1.0.0 | MIT | interface |
| @radix-ui/react-context | 1.1.1 | MIT | interface |
| @radix-ui/react-direction | 1.0.0 | MIT | interface |
| @radix-ui/react-dismissable-layer | 1.1.5 | MIT | interface |
| @radix-ui/react-focus-guards | 1.1.1 | MIT | interface |
| @radix-ui/react-focus-scope | 1.1.2 | MIT | interface |
| @radix-ui/react-id | 1.0.0 | MIT | interface |
| @radix-ui/react-id | 1.1.0 | MIT | interface |
| @radix-ui/react-popover | 1.1.6 | MIT | interface |
| @radix-ui/react-popper | 1.2.2 | MIT | interface |
| @radix-ui/react-portal | 1.1.4 | MIT | interface |
| @radix-ui/react-presence | 1.0.0 | MIT | interface |
| @radix-ui/react-presence | 1.1.2 | MIT | interface |
| @radix-ui/react-primitive | 1.0.1 | MIT | interface |
| @radix-ui/react-primitive | 2.0.2 | MIT | interface |
| @radix-ui/react-roving-focus | 1.0.2 | MIT | interface |
| @radix-ui/react-slot | 1.0.1 | MIT | interface |
| @radix-ui/react-slot | 1.1.2 | MIT | interface |
| @radix-ui/react-tabs | 1.0.2 | MIT | interface |
| @radix-ui/react-use-callback-ref | 1.0.0 | MIT | interface |
| @radix-ui/react-use-callback-ref | 1.1.0 | MIT | interface |
| @radix-ui/react-use-controllable-state | 1.0.0 | MIT | interface |
| @radix-ui/react-use-controllable-state | 1.1.0 | MIT | interface |
| @radix-ui/react-use-escape-keydown | 1.1.0 | MIT | interface |
| @radix-ui/react-use-layout-effect | 1.0.0 | MIT | interface |
| @radix-ui/react-use-layout-effect | 1.1.0 | MIT | interface |
| @radix-ui/react-use-rect | 1.1.0 | MIT | interface |
| @radix-ui/react-use-size | 1.1.0 | MIT | interface |
| @radix-ui/rect | 1.1.0 | MIT | interface |
| @swc/helpers | 0.5.23 | Apache-2.0 | interface |
| @types/d3 | 7.4.3 | MIT | interface |
| @types/d3-array | 3.2.2 | MIT | interface |
| @types/d3-axis | 3.0.6 | MIT | interface |
| @types/d3-brush | 3.0.6 | MIT | interface |
| @types/d3-chord | 3.0.6 | MIT | interface |
| @types/d3-color | 3.1.3 | MIT | interface |
| @types/d3-contour | 3.0.6 | MIT | interface |
| @types/d3-delaunay | 6.0.4 | MIT | interface |
| @types/d3-dispatch | 3.0.7 | MIT | interface |
| @types/d3-drag | 3.0.7 | MIT | interface |
| @types/d3-dsv | 3.0.7 | MIT | interface |
| @types/d3-ease | 3.0.2 | MIT | interface |
| @types/d3-fetch | 3.0.7 | MIT | interface |
| @types/d3-force | 3.0.10 | MIT | interface |
| @types/d3-format | 3.0.4 | MIT | interface |
| @types/d3-geo | 3.1.1 | MIT | interface |
| @types/d3-hierarchy | 3.1.7 | MIT | interface |
| @types/d3-interpolate | 3.0.4 | MIT | interface |
| @types/d3-path | 3.1.1 | MIT | interface |
| @types/d3-polygon | 3.0.2 | MIT | interface |
| @types/d3-quadtree | 3.0.6 | MIT | interface |
| @types/d3-random | 3.0.4 | MIT | interface |
| @types/d3-scale | 4.0.9 | MIT | interface |
| @types/d3-scale-chromatic | 3.1.0 | MIT | interface |
| @types/d3-selection | 3.0.12 | MIT | interface |
| @types/d3-shape | 3.2.0 | MIT | interface |
| @types/d3-time | 3.0.4 | MIT | interface |
| @types/d3-time-format | 4.0.3 | MIT | interface |
| @types/d3-timer | 3.0.2 | MIT | interface |
| @types/d3-transition | 3.0.9 | MIT | interface |
| @types/d3-zoom | 3.0.9 | MIT | interface |
| @types/geojson | 7946.0.16 | MIT | interface |
| @types/node | 26.6.5 | MIT | interface |
| @types/prop-types | 15.7.15 | MIT | interface |
| @types/qrcode | 1.5.5 | MIT | interface |
| @types/react | 18.3.31 | MIT | interface |
| @types/react-dom | 18.3.7 | MIT | interface |
| @types/trusted-types | 2.0.7 | MIT | interface |
| @upsetjs/venn.js | 2.0.0 | MIT | interface |
| @xterm/addon-clipboard | 0.2.0 | MIT | interface |
| @xterm/addon-fit | 0.11.0 | MIT | interface |
| @xterm/addon-search | 0.16.0 | MIT | interface |
| @xterm/addon-unicode11 | 0.9.0 | MIT | interface |
| @xterm/addon-web-links | 0.12.0 | MIT | interface |
| @xterm/addon-webgl | 0.19.0 | MIT | interface |
| @xterm/xterm | 6.0.0 | MIT | interface |
| @xyflow/react | 12.12.0 | MIT | interface |
| @xyflow/system | 0.0.83 | MIT | interface |
| Assistant (font) | 3.000 | OFL-1.1 | interface (drawing boards' fonts) |
| BasedPyright (detachhead.basedpyright) | 1.40.2 | MIT AND Apache-2.0 | Code window add-on, preinstalled by the code-server install tool |
| Cascadia Code (font) | 2005.150 | LicenseRef-Microsoft-Font-OFL-based | interface (drawing boards' fonts) |
| CodeLLDB (vadimcn.vscode-lldb) | 1.12.3 | MIT AND Apache-2.0 WITH LLVM-exception AND PSF-2.0 AND Apache-2.0 AND MPL-2.0 | Code window add-on, preinstalled by the code-server install tool (the author's linux-x64 package) |
| Comic Shanns (font) | 1.3.0 | MIT | interface (drawing boards' fonts) |
| Excalifont (font) | 1.000 | OFL-1.1 | interface (drawing boards' fonts) |
| Git Blame (waderyan.gitblame) | 14.0.0 | MIT | Code window add-on list (installed when the user presses Install; proposed for the list) |
| Liberation Sans (font) | 1.05 | GPL-2.0-only WITH Font-exception-2.0 | interface (drawing boards' fonts) |
| Lilita One (font) | 1.002 | OFL-1.1 | interface (drawing boards' fonts) |
| Nunito (font) | 3.602 | OFL-1.1 | interface (drawing boards' fonts) |
| PHP Debug (xdebug.php-debug) | 1.40.2 | MIT AND ISC AND BSD-2-Clause AND BlueOak-1.0.0 | Code window add-on, preinstalled by the code-server install tool |
| Phpactor (phpactor.vscode-phpactor) | 1.7.9 | MIT AND BSD-3-Clause AND Apache-2.0 | Code window add-on, preinstalled by the code-server install tool (proposed for the checked list) |
| Python (ms-python.python) | 2026.4.0 | MIT AND Apache-2.0 AND PSF-2.0 AND LGPL-2.1-or-later | Code window add-on, preinstalled by the code-server install tool |
| Python Debugger (ms-python.debugpy) | 2026.6.0 | MIT AND EPL-1.0 AND (Apache-2.0 OR BSD-2-Clause) | Code window add-on, preinstalled by the code-server install tool |
| Virgil (font) | 001.001 | OFL-1.1 | interface (drawing boards' fonts) |
| abstract-logging | 2.0.1 | MIT | server |
| ajv | 8.20.0 | MIT | server |
| ajv-formats | 3.0.1 | MIT | server |
| ansi-regex | 5.0.1 | MIT | interface |
| ansi-styles | 4.3.0 | MIT | interface |
| anymatch | 3.1.3 | ISC | interface |
| argon2 | 0.45.1 | MIT | server |
| aria-hidden | 1.2.6 | MIT | interface |
| atomic-sleep | 1.0.0 | MIT | server |
| avvio | 9.3.0 | MIT | server |
| axe-core | 4.14.0 | MPL-2.0 | server |
| balanced-match | 4.0.4 | MIT | server |
| better-sqlite3 | 13.0.3 | MIT | server |
| binary-extensions | 2.3.0 | MIT | interface |
| brace-expansion | 5.0.12 | MIT | server |
| braces | 3.0.3 | MIT | interface |
| browser-fs-access | 0.29.1 | Apache-2.0 | interface |
| camelcase | 5.3.1 | MIT | interface |
| canvas-roundrect-polyfill | 0.0.1 | MIT | interface |
| chevrotain | 11.0.3 | Apache-2.0 | interface |
| chevrotain-allstar | 0.3.1 | MIT | interface |
| chokidar | 3.6.0 | MIT | interface |
| chokidar | 5.0.0 | MIT | server |
| clangd (llvm-vs-code-extensions.vscode-clangd) | 0.6.0 | MIT AND Apache-2.0 WITH LLVM-exception | Code window add-on, preinstalled by the code-server install tool |
| classcat | 5.0.5 | MIT | interface |
| cliui | 6.0.0 | ISC | interface |
| clsx | 1.1.1 | MIT | interface |
| code-server | 4.144.0 | MIT | Code window (installed on a server by the code-server install tool and the client-server install script) |
| color-convert | 2.0.1 | MIT | interface |
| color-name | 1.1.4 | MIT | interface |
| commander | 7.2.0 | MIT | interface |
| commander | 8.3.0 | MIT | interface |
| content-disposition | 3.0.0 | MIT | server |
| cookie | 1.1.1 | MIT | server |
| cookie | 2.0.1 | MIT | server |
| cose-base | 1.0.3 | MIT | interface |
| cose-base | 2.2.0 | MIT | interface |
| crc-32 | 0.3.0 | Apache-2.0 | interface |
| cross-env | 10.1.0 | MIT | server |
| cross-env | 7.0.3 | MIT | interface |
| cross-spawn | 7.0.6 | MIT | interface, server |
| csstype | 3.2.3 | MIT | interface |
| cytoscape | 3.34.3 | MIT | interface |
| cytoscape-cose-bilkent | 4.1.0 | MIT | interface |
| cytoscape-fcose | 2.2.0 | MIT | interface |
| d3 | 7.9.0 | ISC | interface |
| d3-array | 2.12.1 | BSD-3-Clause | interface |
| d3-array | 3.2.4 | ISC | interface |
| d3-axis | 3.0.0 | ISC | interface |
| d3-brush | 3.0.0 | ISC | interface |
| d3-chord | 3.0.1 | ISC | interface |
| d3-color | 3.1.0 | ISC | interface |
| d3-contour | 4.0.2 | ISC | interface |
| d3-delaunay | 6.0.4 | ISC | interface |
| d3-dispatch | 3.0.1 | ISC | interface |
| d3-drag | 3.0.0 | ISC | interface |
| d3-dsv | 3.0.1 | ISC | interface |
| d3-ease | 3.0.1 | BSD-3-Clause | interface |
| d3-fetch | 3.0.1 | ISC | interface |
| d3-force | 3.0.0 | ISC | interface |
| d3-format | 3.1.2 | ISC | interface |
| d3-geo | 3.1.1 | ISC | interface |
| d3-hierarchy | 3.1.2 | ISC | interface |
| d3-interpolate | 3.0.1 | ISC | interface |
| d3-path | 1.0.9 | BSD-3-Clause | interface |
| d3-path | 3.1.0 | ISC | interface |
| d3-polygon | 3.0.1 | ISC | interface |
| d3-quadtree | 3.0.1 | ISC | interface |
| d3-random | 3.0.1 | ISC | interface |
| d3-sankey | 0.12.3 | BSD-3-Clause | interface |
| d3-scale | 4.0.2 | ISC | interface |
| d3-scale-chromatic | 3.1.0 | ISC | interface |
| d3-selection | 3.0.0 | ISC | interface |
| d3-shape | 1.3.7 | BSD-3-Clause | interface |
| d3-shape | 3.2.0 | ISC | interface |
| d3-time | 3.1.0 | ISC | interface |
| d3-time-format | 4.1.0 | ISC | interface |
| d3-timer | 3.0.1 | ISC | interface |
| d3-transition | 3.0.1 | ISC | interface |
| d3-zoom | 3.0.0 | ISC | interface |
| dagre-d3-es | 7.0.14 | MIT | interface |
| dayjs | 1.11.23 | MIT | interface |
| decamelize | 1.2.0 | MIT | interface |
| delaunator | 5.1.0 | ISC | interface |
| depd | 2.0.0 | MIT | server |
| dequal | 2.0.3 | MIT | server |
| detect-node-es | 1.1.0 | MIT | interface |
| dijkstrajs | 1.0.3 | MIT | interface |
| dompurify | 3.4.15 | (MPL-2.0 OR Apache-2.0) | interface |
| dompurify | 3.4.16 | (MPL-2.0 OR Apache-2.0) | interface |
| embla-carousel | 8.6.0 | MIT | interface |
| embla-carousel-autoplay | 8.6.0 | MIT | interface |
| embla-carousel-fade | 8.6.0 | MIT | interface |
| emoji-regex | 8.0.0 | MIT | interface |
| es-toolkit | 1.52.0 | MIT | interface |
| es6-promise-pool | 2.5.0 | MIT | interface |
| escape-html | 1.0.3 | MIT | server |
| fast-decode-uri-component | 1.0.1 | MIT | server |
| fast-deep-equal | 3.1.3 | MIT | server |
| fast-json-stringify | 7.0.1 | MIT | server |
| fast-querystring | 1.1.2 | MIT | server |
| fast-uri | 3.1.8 | BSD-3-Clause | server |
| fast-uri | 4.2.1 | BSD-3-Clause | server |
| fastdom | 1.0.12 | MIT | interface |
| fastify | 5.12.5 | MIT | server |
| fastify-plugin | 6.0.0 | MIT | server |
| fastq | 1.20.3 | ISC | server |
| fill-range | 7.1.1 | MIT | interface |
| find-my-way | 9.9.0 | MIT | server |
| find-up | 4.1.0 | MIT | interface |
| fractional-indexing | 3.2.0 | CC0-1.0 | interface |
| fuzzy | 0.1.3 | MIT | interface |
| get-caller-file | 2.0.5 | ISC | interface |
| get-nonce | 1.0.1 | MIT | interface |
| glob | 13.0.6 | BlueOak-1.0.0 | server |
| glob-parent | 5.1.2 | ISC | interface |
| glur | 1.1.2 | MIT | interface |
| hachure-fill | 0.5.2 | MIT | interface |
| http-errors | 2.0.1 | MIT | server |
| iconv-lite | 0.6.3 | MIT | interface |
| image-blob-reduce | 3.0.1 | MIT | interface |
| immutable | 4.3.9 | MIT | interface |
| import-meta-resolve | 4.2.0 | MIT | interface |
| inherits | 2.0.4 | ISC | interface, server |
| internmap | 1.0.1 | ISC | interface |
| internmap | 2.0.3 | ISC | interface |
| ip-address | 10.7.3 | MIT | server |
| ipaddr.js | 2.5.0 | MIT | server |
| is-binary-path | 2.1.0 | MIT | interface |
| is-extglob | 2.1.1 | MIT | interface |
| is-fullwidth-code-point | 3.0.0 | MIT | interface |
| is-glob | 4.0.3 | MIT | interface |
| is-number | 7.0.0 | MIT | interface |
| isexe | 2.0.0 | ISC | interface, server |
| jotai | 2.11.0 | MIT | interface |
| jotai-scope | 0.7.2 | MIT | interface |
| js-base64 | 3.9.4 | BSD-3-Clause | interface |
| js-tokens | 4.0.0 | MIT | interface |
| json-schema-ref-resolver | 3.0.0 | MIT | server |
| json-schema-traverse | 1.0.0 | MIT | server |
| katex | 0.16.47 | MIT | interface |
| keyborg | 2.14.1 | MIT | interface |
| keyborg | 3.498.0 | MIT | interface |
| khroma | 2.1.0 | MIT | interface |
| langium | 3.3.1 | MIT | interface |
| layout-base | 1.0.2 | MIT | interface |
| layout-base | 2.0.1 | MIT | interface |
| light-my-request | 6.6.0 | BSD-3-Clause | server |
| locate-path | 5.0.0 | MIT | interface |
| lodash-es | 4.17.21 | MIT | interface |
| lodash.debounce | 4.0.8 | MIT | interface |
| lodash.throttle | 4.1.1 | MIT | interface |
| loose-envify | 1.4.0 | MIT | interface |
| lru-cache | 11.5.3 | BlueOak-1.0.0 | server |
| marked | 14.0.0 | MIT | interface |
| marked | 16.4.2 | MIT | interface |
| mermaid | 11.17.2 | MIT | interface |
| mime | 3.0.0 | MIT | server |
| minimatch | 10.2.6 | BlueOak-1.0.0 | server |
| minipass | 7.1.3 | BlueOak-1.0.0 | server |
| monaco-editor | 0.57.0 | MIT | interface |
| multimath | 2.0.0 | MIT | interface |
| nanoid | 3.3.3 | MIT | interface |
| nanoid | 4.0.2 | MIT | interface |
| node-addon-api | 7.1.1 | MIT | server |
| node-addon-api | 8.9.2 | MIT | server |
| node-gyp-build | 4.8.4 | MIT | server |
| node-pty | 1.1.0 | MIT | server |
| normalize-path | 3.0.0 | MIT | interface |
| object-assign | 4.1.1 | MIT | interface |
| on-exit-leak-free | 2.1.2 | MIT | server |
| open-color | 1.9.1 | MIT | interface |
| p-limit | 2.3.0 | MIT | interface |
| p-locate | 4.1.0 | MIT | interface |
| p-try | 2.2.0 | MIT | interface |
| package-manager-detector | 1.9.0 | MIT | interface |
| pako | 2.0.3 | (MIT AND Zlib) | interface |
| path-data-parser | 0.1.0 | MIT | interface |
| path-exists | 4.0.0 | MIT | interface |
| path-key | 3.1.1 | MIT | interface, server |
| path-scurry | 2.0.2 | BlueOak-1.0.0 | server |
| perfect-freehand | 1.2.0 | MIT | interface |
| pica | 7.1.1 | MIT | interface |
| picomatch | 2.3.2 | MIT | interface |
| pino | 10.4.0 | MIT | server |
| pino-abstract-transport | 3.0.0 | MIT | server |
| pino-std-serializers | 7.1.0 | MIT | server |
| playwright-core | 1.64.0 | Apache-2.0 | server |
| png-chunk-text | 1.0.0 | MIT | interface |
| png-chunks-encode | 1.0.0 | MIT | interface |
| png-chunks-extract | 1.0.0 | MIT | interface |
| pngjs | 5.0.0 | MIT | interface |
| points-on-curve | 0.2.0 | MIT | interface |
| points-on-curve | 1.0.1 | MIT | interface |
| points-on-path | 0.2.1 | MIT | interface |
| process-warning | 4.0.1 | MIT | server |
| process-warning | 5.1.0 | MIT | server |
| pwacompat | 2.0.17 | Apache-2.0 | interface |
| qrcode | 1.5.4 | MIT | interface |
| quick-format-unescaped | 4.0.4 | MIT | server |
| react | 18.3.1 | MIT | interface |
| react-dom | 18.3.1 | MIT | interface |
| react-remove-scroll | 2.7.2 | MIT | interface |
| react-remove-scroll-bar | 2.3.8 | MIT | interface |
| react-resizable-panels | 2.1.7 | MIT | interface |
| react-style-singleton | 2.2.3 | MIT | interface |
| readdirp | 3.6.0 | MIT | interface |
| readdirp | 5.1.1 | MIT | server |
| real-require | 1.0.0 | MIT | server |
| require-directory | 2.1.1 | MIT | interface |
| require-from-string | 2.0.2 | MIT | server |
| require-main-filename | 2.0.0 | ISC | interface |
| ret | 0.5.0 | MIT | server |
| reusify | 1.1.0 | MIT | server |
| rfdc | 1.4.1 | MIT | server |
| robust-predicates | 3.0.3 | Unlicense | interface |
| rolldown | 1.2.13 | MIT | interface (build helpers) |
| roughjs | 4.6.4 | MIT | interface |
| roughjs | 4.6.6 | MIT | interface |
| rtl-css-js | 1.16.1 | MIT | interface |
| rw | 1.3.3 | BSD-3-Clause | interface |
| safe-regex2 | 5.1.1 | MIT | server |
| safe-stable-stringify | 2.5.0 | MIT | server |
| safer-buffer | 2.1.2 | MIT | interface |
| sass | 1.51.0 | MIT | interface |
| scheduler | 0.23.2 | MIT | interface |
| secure-json-parse | 4.1.0 | BSD-3-Clause | server |
| semver | 7.8.5 | ISC | server |
| set-blocking | 2.0.0 | ISC | interface |
| set-cookie-parser | 2.7.2 | MIT | server |
| setprototypeof | 1.2.0 | ISC | server |
| shebang-command | 2.0.0 | MIT | interface, server |
| shebang-regex | 3.0.0 | MIT | interface, server |
| sliced | 1.0.1 | MIT | interface |
| smol-toml | 1.9.1 | BSD-3-Clause | server |
| sonic-boom | 4.2.1 | MIT | server |
| source-map-js | 1.2.2 | BSD-3-Clause | interface |
| split2 | 4.2.0 | ISC | server |
| state-local | 1.0.7 | MIT | interface |
| statuses | 2.0.2 | MIT | server |
| strictdom | 1.0.1 | MIT | interface |
| string-width | 4.2.3 | MIT | interface |
| strip-ansi | 6.0.1 | MIT | interface |
| stylis | 4.4.0 | MIT | interface |
| tabster | 8.8.1 | MIT | interface |
| thread-stream | 4.2.0 | MIT | server |
| tinyexec | 1.3.1 | MIT | interface |
| to-regex-range | 5.0.1 | MIT | interface |
| toad-cache | 3.7.4 | MIT | server |
| toidentifier | 1.0.1 | MIT | server |
| ts-dedent | 2.3.0 | MIT | interface |
| tslib | 2.8.1 | 0BSD | interface |
| tunnel-rat | 0.1.2 | MIT | interface |
| undici-types | 8.9.0 | MIT | interface |
| use-callback-ref | 1.3.3 | MIT | interface |
| use-sidecar | 1.1.3 | MIT | interface |
| use-sync-external-store | 1.7.0 | MIT | interface |
| uuid | 14.0.3 | MIT | interface |
| vite | 8.3.4 | MIT | interface (build helpers) |
| vscode-jsonrpc | 8.2.0 | MIT | interface |
| vscode-languageserver | 9.0.1 | MIT | interface |
| vscode-languageserver-protocol | 3.17.5 | MIT | interface |
| vscode-languageserver-textdocument | 1.0.15 | MIT | interface |
| vscode-languageserver-types | 3.17.5 | MIT | interface |
| vscode-uri | 3.0.8 | MIT | interface |
| webworkify | 1.5.0 | MIT | interface |
| which | 2.0.2 | ISC | interface, server |
| which-module | 2.0.1 | ISC | interface |
| wrap-ansi | 6.2.0 | MIT | interface |
| ws | 8.22.0 | MIT | server |
| y18n | 4.0.3 | ISC | interface |
| yaml | 2.9.1 | ISC | server |
| yargs | 15.4.1 | MIT | interface |
| yargs-parser | 18.1.3 | ISC | interface |
| zod | 4.6.5 | MIT | server |
| zustand | 4.5.7 | MIT | interface |
| zustand | 5.0.15 | MIT | interface |

## Related

- [Help](help:help): how Help works.
