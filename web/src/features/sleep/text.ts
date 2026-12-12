/** Sleep's words, one place (the Help topic says the same). */
export const WAKE_COST = 'Waking re-reads the whole conversation once, which uses some of your Claude usage (more if the pause was long).';

/** What the Asleep label's tooltip says. */
export function asleepTitle(at: number, auto: boolean): string {
  return `Asleep since ${new Date(at).toLocaleString()}${auto ? ' (the timer put it to sleep)' : ''}. Its memory is free; the conversation is on disk. Wake it, or send it a message, to carry on. ${WAKE_COST}`;
}

/** The label of the idle-time box's validation, or null when the number is fine. */
export function idleProblem(text: string): string | null {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= 5 && n <= 1440 ? null : 'A whole number of minutes from 5 to 1440.';
}
export function memoryProblem(text: string): string | null {
  if (text.trim() === '') return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? null : 'A whole percent from 1 to 90, or leave it blank.';
}
