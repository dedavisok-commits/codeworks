/**
 * The site list grouped by project (GET /api/local/sites, server/src/services/localSites.ts siteGroups), shared by the
 * Browser window (its empty list and Project pages) and the Design board's Import dialog, so both show the same list.
 */

/** One row of a page list: its name, its address, and what pointing at it says. */
export interface PageLink { title: string; url: string; detail: string }

/**
 * A group of the site list: a project's Apache sites and web pages on ports ('project'), the Apache sites whose folder is
 * in no project ('none'), or the web pages on ports in no project ('ports'). `own`: the session's own project, which
 * comes first.
 */
export interface SiteGroup { key: string; kind: 'project' | 'none' | 'ports'; title: string; project?: { name: string; path: string }; own?: boolean; links: PageLink[] }

/**
 * The groups that show for a filter (`needle`, lower case), with their rows: a row matches on its name or its address, a
 * project's name matches its whole group, and a group with nothing left hides. `above`: addresses listed already above
 * the list (the session's own project's part), left out of the session's own group.
 */
export function visibleGroups(groups: SiteGroup[], needle: string, above: ReadonlySet<string> = new Set()): Array<{ g: SiteGroup; rows: PageLink[] }> {
  const f = (l: PageLink) => !needle || (l.title + ' ' + l.url).toLowerCase().includes(needle);
  return groups.map((g) => {
    const rows = g.own ? g.links.filter((l) => !above.has(l.url)) : g.links;
    return { g, rows: needle && !g.title.toLowerCase().includes(needle) ? rows.filter(f) : rows };
  }).filter((x) => x.rows.length > 0);
}
