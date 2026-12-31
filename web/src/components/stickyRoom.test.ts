// The bar and the answer panel must not end up one over the other when the text starts at the fold (found on a 375x812 phone
// in the first-use walk). jsdom has no layout, so sizes are given.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureStickyRoom } from "./stickyRoom";

function page(opts: { barIdle?: boolean; panelIdle?: boolean; barH: number; panelH: number; hostTop: number }) {
  document.body.innerHTML = `<div class="word-lookup"><div class="save-phrase-bar${opts.barIdle ? " idle" : ""}"></div><section class="word-lookup-panel${opts.panelIdle ? " idle" : ""}"></section></div>`;
  const host = document.querySelector<HTMLElement>(".word-lookup")!;
  host.getBoundingClientRect = () => ({ top: opts.hostTop }) as DOMRect;
  Object.defineProperty(document.querySelector(".save-phrase-bar"), "offsetHeight", { value: opts.barH });
  Object.defineProperty(document.querySelector(".word-lookup-panel"), "offsetHeight", { value: opts.panelH });
  return host;
}
afterEach(() => vi.restoreAllMocks());

describe("ensureStickyRoom", () => {
  it("scrolls by what the stack lacks when the box starts near the bottom of the screen", () => {
    const by = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    Object.defineProperty(window, "innerHeight", { value: 812, configurable: true });
    ensureStickyRoom(page({ barH: 61, panelH: 276, hostTop: 743 })); // room 69, need 337 + 16 slack
    expect(by).toHaveBeenCalledWith(0, 284);
  });
  it("does nothing when they already fit, or when either one is idle", () => {
    const by = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    Object.defineProperty(window, "innerHeight", { value: 812, configurable: true });
    ensureStickyRoom(page({ barH: 61, panelH: 276, hostTop: 100 }));
    ensureStickyRoom(page({ barH: 61, panelH: 276, hostTop: 743, barIdle: true }));
    ensureStickyRoom(page({ barH: 61, panelH: 276, hostTop: 743, panelIdle: true }));
    ensureStickyRoom(null);
    expect(by).not.toHaveBeenCalled();
  });
});
