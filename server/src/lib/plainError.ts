/**
 * An error whose message is a plain sentence written for the person using CodeWorks: it may go to the web as it is. Any other
 * error (a Node error with a path in it, a program's output) stays on the server: callers show a fixed sentence instead and
 * log the details.
 */
export class PlainError extends Error {
  constructor(message: string, public statusCode = 409) { super(message); }
}
