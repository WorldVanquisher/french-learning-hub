// The save bar and the lookup answer are both stuck to the bottom edge inside the same box (.word-lookup). A sticky element
// cannot rise above the top of its box, so where the text starts near the fold of a phone the two are clamped onto the same
// few pixels and lie over each other: the Save word button is hidden behind the answer. When both show, the page is
// scrolled by just enough for the two to stack on the screen (the box top moves up, they come loose and sit at the edge).
// The bar has an 8px top margin inside its box; a little more keeps the two from touching.
const SLACK = 16;

export function ensureStickyRoom(host: HTMLElement | null | undefined): void {
  if (!host) return;
  const bar = host.querySelector<HTMLElement>(".save-phrase-bar:not(.idle)");
  const panel = host.querySelector<HTMLElement>(".word-lookup-panel:not(.idle)");
  if (!bar || !panel) return;
  const need = bar.offsetHeight + panel.offsetHeight + SLACK;
  const room = window.innerHeight - host.getBoundingClientRect().top;
  if (need > room) window.scrollBy(0, Math.ceil(need - room));
}
