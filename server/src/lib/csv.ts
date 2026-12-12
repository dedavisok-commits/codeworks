/**
 * One CSV cell: a cell whose text, after any leading whitespace (any Unicode space, tab or line end), starts with = + - @,
 * a tab, a return or a line feed gets a leading quote so a spreadsheet won't run it (some spreadsheets skip leading spaces).
 * Shared by every export that writes CSV (the rented-server list today, a score file later); it lives here, not in
 * the rented-server tools (the home-only feature homeFeatures/clients), which the clean edition leaves out.
 */
export function csvCell(v: unknown): string {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^\s*[=+\-@\t\r\n]/u.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A table as CSV text: one line per row, CRLF line ends and a closing line end, every cell through csvCell. */
export function csvText(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
