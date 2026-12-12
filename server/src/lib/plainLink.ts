/** A sign-in link without its query string and fragment (where one-time codes live): what is kept once the question is over. */
export function plainLink(url: string): string {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url.split(/[?#]/)[0]; }
}

