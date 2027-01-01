// The lookup panel on a phone (W2B-001..003): the meanings come first and the help, the box and the buttons fold away once
// there is an answer; the panel moves the page so the tapped line is not under it; the word in front is sent so the server
// can put nouns first after an article; one line names the dictionary's source and licence. Invented words only; fake server.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider, LOCALE_STORAGE_KEY } from "../i18n";
import type { DictionaryStatus } from "../types/dictionary";
import { WordLookup } from "./WordLookup";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
  delete (document as unknown as Record<string, unknown>).caretPositionFromPoint;
});

const TEXT = "Ils voient la tire rouge. Elle tire fort.";

function serve(extra: Partial<DictionaryStatus> = {}) {
  const calls: URL[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/dictionary/status")
      return json({ schema_version: "dictionary_lookup_v1", format: "dictionary_v1", state: "ready", entries: 3, message: "", ...extra });
    const word = url.searchParams.get("word") ?? "";
    return json({
      schema_version: "dictionary_lookup_v1",
      word,
      normalized: word,
      found: true,
      match: "exact",
      entries: [{ word, pos: "nom f.", meanings: ["car (informal)"] }],
      forms: [],
      noun_first: url.searchParams.get("before") === "la",
    });
  }) as unknown as typeof fetch;
  return calls;
}

function page() {
  return render(
    <LocaleProvider>
      <WordLookup>
        <p>
          <span lang="fr" data-testid="fr">
            {TEXT}
          </span>
        </p>
      </WordLookup>
    </LocaleProvider>,
  );
}

function tap(needle: string, from = 0, clientY = 100) {
  const node = screen.getByTestId("fr").firstChild as Text;
  (document as unknown as Record<string, unknown>).caretPositionFromPoint = () => ({ offsetNode: node, offset: TEXT.indexOf(needle, from) + 1 });
  fireEvent.click(screen.getByTestId("fr"), { clientY });
}

const lookups = (calls: URL[]) => calls.filter((u) => u.pathname === "/api/dictionary/lookup");

describe("WordLookup on a phone", () => {
  it("shows the help and the box while idle, and once there is an answer puts the meanings first and folds the rest", async () => {
    serve();
    page();
    const panel = await screen.findByRole("region", { name: "Look up a word" });
    expect(await screen.findByRole("textbox", { name: "Word to look up" })).toBeTruthy();
    tap("tire");
    const card = await screen.findByRole("group", { name: "Meaning of tire" });
    expect(within(card).getByText("car (informal)")).toBeTruthy();
    // the box, the two buttons and the help are folded away behind one toggle
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Look up the selected text" })).toBeNull();
    expect(screen.queryByText(/Click or tap a word/)).toBeNull();
    const toggle = screen.getByRole("button", { name: "Type or select a word" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // nothing stands before the answer in the panel
    expect(panel.firstElementChild?.contains(card)).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const box = screen.getByRole("textbox", { name: "Word to look up" });
    expect(card.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/Click or tap a word/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the box open for a word typed in it (the keyboard path does not lose its field)", async () => {
    serve();
    page();
    const box = await screen.findByRole("textbox", { name: "Word to look up" });
    fireEvent.change(box, { target: { value: "tire" } });
    fireEvent.submit(box.closest("form")!);
    await screen.findByRole("group", { name: "Meaning of tire" });
    expect(screen.getByRole("textbox", { name: "Word to look up" })).toBe(box);
    // Close goes back to idle: the help and the box are shown again
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText(/Click or tap a word/)).toBeTruthy();
  });

  it("sends the word in front of the tapped word, so the server can put nouns first after an article", async () => {
    const calls = serve();
    page();
    await screen.findByRole("textbox");
    tap("tire");
    await screen.findByRole("group", { name: "Meaning of tire" });
    expect(lookups(calls).at(-1)?.searchParams.get("before")).toBe("la");
    tap("tire", TEXT.indexOf("Elle"));
    await waitFor(() => expect(lookups(calls).at(-1)?.searchParams.get("before")).toBe("Elle"));
    // the first word of the text has nothing in front: no parameter
    tap("Ils");
    await waitFor(() => expect(lookups(calls).at(-1)?.searchParams.get("word")).toBe("Ils"));
    expect(lookups(calls).at(-1)?.searchParams.has("before")).toBe(false);
    // a word after a full stop has no article in front
    tap("Elle");
    await waitFor(() => expect(lookups(calls).at(-1)?.searchParams.get("word")).toBe("Elle"));
    expect(lookups(calls).at(-1)?.searchParams.has("before")).toBe(false);
  });

  it("moves the page once the answer has settled when the panel lies over the tapped line, and not otherwise", async () => {
    serve();
    page();
    const panel = await screen.findByRole("region", { name: "Look up a word" });
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({ top: 500 } as DOMRect);
    const scrollBy = vi.fn();
    window.scrollBy = scrollBy as unknown as typeof window.scrollBy;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // a line at 600 px: under the panel's top (500)
    tap("tire", 0, 600);
    await vi.waitFor(() => expect(screen.getByRole("group", { name: "Meaning of tire" })).toBeTruthy());
    // not during the double-click moment: the second click must still reach the word
    expect(scrollBy).not.toHaveBeenCalled();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(scrollBy).toHaveBeenCalledTimes(1);
    const top = (scrollBy.mock.calls[0][0] as ScrollToOptions).top ?? 0;
    expect(top).toBeGreaterThan(100); // the tapped line ends above the panel
    // a line well above the panel: the page stays
    scrollBy.mockClear();
    tap("rouge", 0, 200);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("moves the passage's own scroll box, not the window, when the text scrolls inside one (Reading on a wide screen)", async () => {
    serve();
    render(
      <LocaleProvider>
        <section data-testid="passage" style={{ overflowY: "auto", maxHeight: "300px" }}>
          <WordLookup>
            <p>
              <span lang="fr" data-testid="fr">
                {TEXT}
              </span>
            </p>
          </WordLookup>
        </section>
      </LocaleProvider>,
    );
    const passage = screen.getByTestId("passage");
    Object.defineProperty(passage, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(passage, "clientHeight", { configurable: true, value: 300 });
    const boxScroll = vi.fn();
    passage.scrollBy = boxScroll as unknown as typeof passage.scrollBy;
    const panel = await screen.findByRole("region", { name: "Look up a word" });
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({ top: 500 } as DOMRect);
    const winScroll = vi.fn();
    window.scrollBy = winScroll as unknown as typeof window.scrollBy;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    tap("tire", 0, 600);
    await vi.waitFor(() => expect(screen.getByRole("group", { name: "Meaning of tire" })).toBeTruthy());
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(winScroll).not.toHaveBeenCalled();
    expect(boxScroll).toHaveBeenCalledTimes(1);
    expect((boxScroll.mock.calls[0][0] as ScrollToOptions).top ?? 0).toBeGreaterThan(100);
  });

  it("names the dictionary's source and links its licence, in one line", async () => {
    serve({ source: "Some Wiki", licence: "CC BY-SA 4.0", licence_url: "https://creativecommons.org/licenses/by-sa/4.0/" });
    page();
    const line = await screen.findByText("Dictionary: Some Wiki.");
    const link = screen.getByRole("link", { name: "Licence: CC BY-SA 4.0" });
    expect(link.getAttribute("href")).toBe("https://creativecommons.org/licenses/by-sa/4.0/");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(line.parentElement?.contains(link)).toBe(true);
    // still there with an answer shown
    tap("tire");
    await screen.findByRole("group", { name: "Meaning of tire" });
    expect(screen.getByRole("link", { name: "Licence: CC BY-SA 4.0" })).toBeTruthy();
  });

  it("without a licence file says the source and licence are the file's own", async () => {
    serve();
    page();
    expect(await screen.findByText(/Dictionary: your own file/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("is in Chinese when the interface is", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
    serve({ source: "Some Wiki", licence: "CC BY-SA 4.0", licence_url: "https://creativecommons.org/licenses/by-sa/4.0/" });
    page();
    expect(await screen.findByText("词典：Some Wiki。")).toBeTruthy();
    expect(screen.getByRole("link", { name: "许可：CC BY-SA 4.0" })).toBeTruthy();
    tap("tire");
    await screen.findByRole("group", { name: /tire/ });
    expect(screen.getByRole("button", { name: "输入或选中要查的词" }).getAttribute("aria-expanded")).toBe("false");
  });
});
