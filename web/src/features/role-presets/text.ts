/** The words of the role presets' cards, in one place so a test and the cards say the same. */
export const ROLE_QUESTION = 'How do you want to start?';
export const ROLE_NOTE = 'You can change this any time in Settings › Features. Every window is still one click away in Add window › Show all windows.';
export const NOT_SIGNED_IN = "Claude isn't signed in on this server yet, so a project can't start. Sign in under Settings › Sign in to Claude first.";
export const FIRST_PROJECT_TITLE = 'Your first project';
export const FIRST_PROJECT_TEXT = 'A small web page with one bug: the button does nothing. Claude will ask you a question, fix the page with you, and show it working in Preview. It takes about 15 minutes and uses a few turns of your own Claude plan.';

/** The folder name the first project tries first, and then with a number after it. */
export const firstProjectName = (n: number): string => (n <= 1 ? 'my-first-page' : `my-first-page-${n}`);
