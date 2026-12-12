/**
 * The rules index's pointer block in a new project's CLAUDE.md, as the server puts it (server/src/services/rulesIndex.ts
 * withPointer): right after the "# " title line, at the top when there is none. The New project dialog's previews use it
 * with the block the template route sends (null when this server has no index or its block can't be read).
 */
export function withPointer(md: string, block: string | null | undefined): string {
  if (!block) return md;
  const nl = md.indexOf('\n');
  const first = nl < 0 ? md : md.slice(0, nl);
  if (!first.startsWith('# ')) return `${block}\n\n${md}`;
  const rest = (nl < 0 ? '' : md.slice(nl + 1)).replace(/^\n+/, '');
  return `${first}\n\n${block}\n${rest ? `\n${rest}` : ''}`;
}
