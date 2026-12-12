/**
 * Help pictures the clean edition leaves out (web/src/help/edition.ts): taken on the home edition's server, they show
 * something of that setup (its folders, the box's name or address, real accounts). The text around them still explains
 * each step. A picture comes back in the clean edition once it is retaken on a test copy with nothing of the home setup on
 * screen (then take its name off this list): as the one picture both editions show, or, when its window looks different in
 * the clean edition, as the clean edition's own copy in docs/screenshots/clean/ (shotsPlugin.ts shotFile).
 *
 * v2-mods-terminal-pane.png: its side pane is drawn by a real community mod inside a real Claude Code, which a sealed copy
 * (no network, a stand-in for claude) can't run, so it can't be retaken there; the clean Help's text describes the pane
 * without it.
 *
 * v2-accounts-gauge.png: the fuel gauge's rows carry the readings of real signed-in accounts (a second account and its
 * 5-hour and weekly use), which a sealed copy (no network, a stand-in for claude, no account) can't make; the clean Help's
 * text describes the gauge without it.
 *
 * v2-dark-activity.png: its Resources card shows the real machine's memory, swap and load; the dark-theme text around it
 * still explains the window.
 *
 * Pure data: the Vite build's help plugin reads it.
 */
export const CLEAN_HIDDEN_SHOTS: ReadonlySet<string> = new Set<string>(['v2-accounts-gauge.png', 'v2-dark-activity.png', 'v2-mods-terminal-pane.png']);
