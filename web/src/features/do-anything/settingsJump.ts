import { go } from '../../win/nav';

/**
 * Take the person to a section of the Settings page. The page's sections have no anchors of their own, so this
 * opens Settings and waits (the page loads its sections a moment later) for the section whose heading reads `heading`, then
 * scrolls it into view and outlines it for a moment. Changes nothing on the page. Gives up quietly after about 3 seconds
 * (the person is then on the Settings page, which is still right).
 */
export function jumpToSetting(heading: string, doc: Document = document): void {
  go({ page: 'settings' });
  let tries = 0;
  const look = () => {
    const h = [...doc.querySelectorAll<HTMLElement>('[aria-label="Settings"] h3')].find((x) => x.textContent?.trim() === heading);
    const section = h?.closest<HTMLElement>('section') ?? h;
    if (section) {
      section.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      const was = section.style.outline;
      section.style.outline = '2px solid #f59e0b';
      setTimeout(() => { section.style.outline = was; }, 1800);
      return;
    }
    if (++tries < 30) setTimeout(look, 100);
  };
  setTimeout(look, 50);
}
