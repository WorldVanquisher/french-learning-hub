// Notebook to practice against a stateful fake of the notebook list and its
// retry save: preview shows source, draft question and action together; edits
// are kept; one mark per record however often approve is clicked or a second
// version is made; unreadable or vanished sources give an actionable message;
// a failed save keeps every draft; keyboard paths; an accent-rich synthetic
// workbook passes through unchanged.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import type { NotebookItem } from "../types/notebook";
import { NotebookPractice } from "./NotebookPractice";
import { accentItem } from "./practiceDraft.fixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Fail = { status: number; times: number };
function serve(items: NotebookItem[], fail: Record<number, Fail> = {}) {
  const puts: number[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method === "GET" && url.pathname === "/api/mistake-notebook/items") return json(200, { items, unlinked_notice: "n" });
    const m = /^\/api\/mistake-notebook\/items\/(\d+)\/retry$/.exec(url.pathname);
    if (method === "PUT" && m) {
      const id = Number(m[1]);
      puts.push(id);
      const f = fail[id];
      if (f && f.times > 0) {
        f.times--;
        return json(f.status, { error: f.status === 404 ? "notebook record not found" : "could not record the retry decision" });
      }
      const it = items.find((x) => x.entry_id === id)!;
      const changed = !it.retry.marked;
      it.retry = { marked: true, since: "2026-11-19T10:00:00Z" };
      return json(200, { item: it, changed });
    }
    return json(404, { error: "not found" });
  }) as unknown as typeof fetch;
  return puts;
}

const renderPage = () => {
  const props = { onOpenSource: vi.fn(), onOpenRecord: vi.fn(), onOpenToday: vi.fn() };
  render(
    <LocaleProvider>
      <NotebookPractice {...props} />
    </LocaleProvider>,
  );
  return props;
};

const checkbox = (entry: number) => document.querySelector<HTMLInputElement>(`li[data-entry="${entry}"] input[type=checkbox]`)!;
const drafts = () => [...document.querySelectorAll<HTMLElement>("li.practice-draft")];

describe("Notebook to practice", () => {
  it("previews source, draft question and action together, keeps edits, and adds each record to Review Today once", async () => {
    const items = [accentItem(1), accentItem(2, { prompt: "Où se trouve l'école ?", title: "Le trajet d'Éloïse" })];
    const puts = serve(items);
    const props = renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));
    fireEvent.click(screen.getByRole("button", { name: "Preview 2 drafts" }));
    const heading = await screen.findByRole("heading", { name: "2 practice drafts" });
    await waitFor(() => expect(heading).toHaveFocus());
    const [first] = drafts();
    const source = within(first).getByRole("group", { name: "Source" });
    expect(source).toHaveTextContent("Pourquoi Hélène choisit-elle le cours du soir à l'école Saint-Éloi ?");
    expect(source).toHaveTextContent("Parce qu'elle préfère l'été.");
    expect(source).toHaveTextContent("Workbook script, revision 1, question 1");
    const q = within(first).getByLabelText("Practice question (you can edit it)") as HTMLTextAreaElement;
    expect(q.value).toBe("Pourquoi Hélène choisit-elle le cours du soir à l'école Saint-Éloi ?");
    expect((within(first).getByLabelText("What you will do") as HTMLSelectElement).value).toBe("answer_again");
    const typed = "Pourquoi Hélène préfère-t-elle étudier le soir ?\n« Ça dépend… »";
    fireEvent.change(q, { target: { value: typed } });
    // Repeated clicks: one PUT per record.
    const approve = screen.getByRole("button", { name: "Approve and add 2 records to Review Today" });
    await act(async () => {
      fireEvent.click(approve);
      fireEvent.click(approve);
      fireEvent.click(approve);
    });
    await screen.findByRole("heading", { name: "Added to Review Today" });
    expect(puts).toEqual([1, 2]);
    expect(screen.getByRole("status")).toHaveTextContent("2 records are in Review Today.");
    fireEvent.click(screen.getByRole("button", { name: "Open Review Today" }));
    expect(props.onOpenToday).toHaveBeenCalled();
    // The edited wording is what the learner practises, line break included.
    fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
    const question = document.querySelector(".practice-question")!;
    expect(question.textContent).toBe(typed);
    expect(question).toHaveAttribute("lang", "fr");
  });

  it("makes a deliberate separate version without a second queue item", async () => {
    const items = [accentItem(1)];
    const puts = serve(items);
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(screen.getByRole("button", { name: "Preview 1 draft" }));
    await screen.findByRole("heading", { name: "1 practice draft" });
    fireEvent.click(screen.getByRole("button", { name: "Make a separate version" }));
    await waitFor(() => expect(drafts()).toHaveLength(2));
    const second = drafts()[1];
    expect(second).toHaveAttribute("data-key", "1:2");
    expect(second).toHaveTextContent("Version 2");
    const q2 = within(second).getByLabelText("Practice question (you can edit it)");
    await waitFor(() => expect(q2).toHaveFocus());
    fireEvent.change(q2, { target: { value: "Racontez la journée d'Hélène en deux phrases." } });
    fireEvent.change(within(second).getByLabelText("What you will do"), { target: { value: "say_corrected" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 1 record to Review Today" }));
    await screen.findByRole("heading", { name: "Added to Review Today" });
    expect(puts).toEqual([1]);
    expect(screen.getByText(/Review Today lists each record once/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
    expect(screen.getByRole("heading", { name: "Item 1 of 2" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
    fireEvent.click(screen.getByRole("button", { name: "Next item" }));
    expect(document.querySelector(".practice-question")!.textContent).toBe("Racontez la journée d'Hélène en deux phrases.");
    expect(screen.getByText("Say your sentence again aloud, corrected, then compare with the suggestion.")).toBeInTheDocument();
  });

  it("explains a source that disappeared or moved, and a record removed before approval", async () => {
    const items = [
      accentItem(1, { source_status: "missing", title: "", prompt: "" }),
      accentItem(2, { latest_version: 2 }),
      accentItem(3),
    ];
    serve(items, { 3: { status: 404, times: 1 } });
    const props = renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    expect(checkbox(1)).toBeDisabled();
    const missing = document.querySelector<HTMLElement>('li[data-entry="1"]')!;
    expect(missing).toHaveTextContent("This record's source can no longer be read (Listening item #900, item 1), so no draft can be made from it.");
    fireEvent.click(within(missing).getByRole("button", { name: "Open record #1" }));
    expect(props.onOpenRecord).toHaveBeenCalledWith(1);
    const moved = document.querySelector<HTMLElement>('li[data-entry="2"]')!;
    expect(moved).toHaveTextContent("Saved from an older version; the source now has version 2.");
    fireEvent.click(within(moved).getByRole("button", { name: "Open source" }));
    expect(props.onOpenSource).toHaveBeenCalledWith(expect.objectContaining({ skill: "listening", version: 1 }));
    fireEvent.click(checkbox(2));
    fireEvent.click(checkbox(3));
    fireEvent.click(screen.getByRole("button", { name: "Preview 2 drafts" }));
    await screen.findByRole("heading", { name: "2 practice drafts" });
    expect(drafts()[0]).toHaveTextContent("From version 1; the source now has version 2. This draft keeps version 1.");
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 2 records to Review Today" }));
    const gone = await screen.findByText(/Record #3 no longer exists, so it was not added/);
    expect(gone.closest("li")).toHaveAttribute("data-key", "3:1");
    fireEvent.click(within(gone.closest("li")!).getByRole("button", { name: "Open record #3" }));
    expect(props.onOpenRecord).toHaveBeenCalledWith(3);
  });

  it("keeps every draft and edit across a recoverable save error and resends only what failed", async () => {
    const items = [accentItem(1), accentItem(2)];
    const puts = serve(items, { 2: { status: 500, times: 1 } });
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));
    fireEvent.click(screen.getByRole("button", { name: "Preview 2 drafts" }));
    await screen.findByRole("heading", { name: "2 practice drafts" });
    const edited = "Qu'est-ce qu'Hélène fait à l'hôpital ?";
    fireEvent.change(within(drafts()[1]).getByLabelText("Practice question (you can edit it)"), { target: { value: edited } });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 2 records to Review Today" }));
    expect(await screen.findByText("1 record was not added. Nothing else changed.")).toBeInTheDocument();
    expect(within(drafts()[1]).getByText(/Not saved: \(500\) could not record the retry decision\. Your drafts and edits are kept/)).toBeInTheDocument();
    expect((within(drafts()[1]).getByLabelText("Practice question (you can edit it)") as HTMLTextAreaElement).value).toBe(edited);
    fireEvent.click(screen.getByRole("button", { name: "Approve again" }));
    await screen.findByRole("heading", { name: "Added to Review Today" });
    expect(puts).toEqual([1, 2, 2]);
  });

  it("supports a keyboard path: preview, move between questions, go back, approve", async () => {
    const items = [accentItem(1), accentItem(2)];
    const puts = serve(items);
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));
    const previewButton = screen.getByRole("button", { name: "Preview 2 drafts" });
    fireEvent.click(previewButton);
    const heading = await screen.findByRole("heading", { name: "2 practice drafts" });
    await waitFor(() => expect(heading).toHaveFocus());
    const [q1, q2] = drafts().map((d) => within(d).getByLabelText("Practice question (you can edit it)"));
    q1.focus();
    fireEvent.keyDown(q1, { key: "ArrowDown", altKey: true });
    expect(q2).toHaveFocus();
    fireEvent.keyDown(q2, { key: "ArrowUp", altKey: true });
    expect(q1).toHaveFocus();
    fireEvent.change(q1, { target: { value: "Hélène, où étudie-t-elle ?" } });
    fireEvent.keyDown(q1, { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview 2 drafts" })).toHaveFocus());
    // Back in the preview, the edit is still there.
    fireEvent.click(screen.getByRole("button", { name: "Preview 2 drafts" }));
    await screen.findByRole("heading", { name: "2 practice drafts" });
    const again = within(drafts()[0]).getByLabelText("Practice question (you can edit it)") as HTMLTextAreaElement;
    expect(again.value).toBe("Hélène, où étudie-t-elle ?");
    // A blank question blocks approval with an announced reason; the button
    // stays reachable and takes the learner to the field to fix.
    fireEvent.change(again, { target: { value: "   " } });
    expect(screen.getByRole("alert")).toHaveTextContent("Write a question before approving this draft.");
    expect(again).toHaveAttribute("aria-invalid", "true");
    const approveBlank = screen.getByRole("button", { name: "Approve and add 2 records to Review Today" });
    expect(approveBlank).toBeEnabled();
    screen.getByRole("button", { name: "Back to the selection" }).focus();
    fireEvent.click(approveBlank);
    expect(again).toHaveFocus();
    expect(screen.getByText("1 draft has no question yet. Write one, then approve: focus is on it.")).toBeInTheDocument();
    expect(puts).toEqual([]);
    fireEvent.change(again, { target: { value: "Hélène, où étudie-t-elle ?" } });
    await act(async () => {
      fireEvent.keyDown(again, { key: "Enter", ctrlKey: true });
    });
    const done = await screen.findByRole("heading", { name: "Added to Review Today" });
    await waitFor(() => expect(done).toHaveFocus());
    expect(puts).toEqual([1, 2]);
  });

  it("finishes a practice run and goes back to the approved drafts (regression: the button showed its catalog key)", async () => {
    serve([accentItem(1)]);
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(screen.getByRole("button", { name: "Preview 1 draft" }));
    await screen.findByRole("heading", { name: "1 practice draft" });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 1 record to Review Today" }));
    await screen.findByRole("heading", { name: "Added to Review Today" });
    fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
    fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await screen.findByRole("heading", { name: "Practice finished" });
    const back = screen.getByRole("button", { name: "Back to the approved drafts" });
    expect(document.body.textContent).not.toMatch(/notePractice\./);
    // F32B-004: nothing is listed below the summary here, so the page must not say "remove them below".
    expect(screen.getByText("Nothing about this session was saved.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/remove them below/);
    fireEvent.click(back);
    expect(await screen.findByRole("heading", { name: "Added to Review Today" })).toBeInTheDocument();
  });

  it("does not resend a record that is already in Review Today", async () => {
    const puts = serve([accentItem(1, { retry: { marked: true, since: "2026-11-18T10:00:00Z" } })]);
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(screen.getByRole("button", { name: "Preview 1 draft" }));
    await screen.findByRole("heading", { name: "1 practice draft" });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 1 record to Review Today" }));
    await screen.findByRole("heading", { name: "Added to Review Today" });
    expect(puts).toEqual([]);
    expect(screen.getByText(/was already in Review Today/)).toBeInTheDocument();
  });

  it("the accent bar writes into the draft question through its state: what is practised is what was inserted", async () => {
    const puts = serve([accentItem(1)]);
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(screen.getByRole("button", { name: "Preview 1 draft" }));
    await screen.findByRole("heading", { name: "1 practice draft" });
    const [draft] = drafts();
    const q = within(draft).getByLabelText("Practice question (you can edit it)") as HTMLTextAreaElement;
    fireEvent.change(q, { target: { value: "Ou est l" } });
    q.focus();
    q.setSelectionRange(1, 2); // the u is replaced
    const bar = within(draft).getByRole("toolbar", { name: "French characters" });
    fireEvent.click(within(bar).getByRole("button", { name: "Insert ù" }));
    expect(q).toHaveValue("Où est l");
    fireEvent.click(within(bar).getByRole("button", { name: "Insert é" }));
    expect(q).toHaveValue("Oùé est l"); // at the cursor (after the ù), not at the end
    expect(puts).toEqual([]);
    fireEvent.change(q, { target: { value: "Où est l'école ?" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 1 record to Review Today" }));
    await screen.findByRole("heading", { name: "Added to Review Today" });
    fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
    expect(document.querySelector(".practice-question")!.textContent).toBe("Où est l'école ?");
  });

  it("the accent bar writes into the answer box through its state, and the answer survives a reveal", async () => {
    serve([accentItem(1)]);
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(screen.getByRole("button", { name: "Preview 1 draft" }));
    await screen.findByRole("heading", { name: "1 practice draft" });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 1 record to Review Today" }));
    await screen.findByRole("heading", { name: "Added to Review Today" });
    fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
    const box = screen.getByLabelText("Try again (not saved)") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Parce qu'elle prefere l'" } });
    box.focus();
    box.setSelectionRange(16, 17); // the first e of "prefere"
    fireEvent.click(within(screen.getByRole("toolbar", { name: "French characters" })).getByRole("button", { name: "Insert é" }));
    expect(box).toHaveValue("Parce qu'elle préfere l'");
    fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
    expect(screen.getByLabelText("Try again (not saved)")).toHaveValue("Parce qu'elle préfere l'");
  });

  // OS-005 check: Make practice keeps one entry per page, not per version, and
  // an approval never drops it, so an edit made while the approval is on its
  // way is neither replaced nor lost.
  it("an edit made while the approval is on its way stays, in the practice and on this device", async () => {
    serve([accentItem(1)]);
    const online = globalThis.fetch;
    let release!: () => void;
    const answered = new Promise<void>((r) => (release = r));
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PUT") await answered;
      return online(input, init);
    }) as unknown as typeof fetch;
    renderPage();
    await screen.findByRole("heading", { name: "Make practice from your notes" });
    fireEvent.click(checkbox(1));
    fireEvent.click(screen.getByRole("button", { name: "Preview 1 draft" }));
    await screen.findByRole("heading", { name: "1 practice draft" });
    fireEvent.click(screen.getByRole("button", { name: "Approve and add 1 record to Review Today" }));
    fireEvent.change(screen.getByLabelText("Practice question (you can edit it)"), { target: { value: "Pourquoi Hélène étudie-t-elle le soir ?" } });
    await act(async () => release());
    await screen.findByRole("heading", { name: "Added to Review Today" });
    expect(window.localStorage.getItem("flh.kept.v1:notebook-practice")).toContain("Pourquoi Hélène étudie-t-elle le soir ?");
    fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
    expect(document.querySelector(".practice-question")!.textContent).toBe("Pourquoi Hélène étudie-t-elle le soir ?");
  });

  describe("after Reveal: differences, and practising only what is not yet right", () => {
    const REF = "Parce qu'elle travaille à l'hôpital la journée — « c'est ça » !";
    async function practise(items: NotebookItem[]) {
      const puts = serve(items);
      renderPage();
      await screen.findByRole("heading", { name: "Make practice from your notes" });
      items.forEach((it) => fireEvent.click(checkbox(it.entry_id)));
      fireEvent.click(screen.getByRole("button", { name: `Preview ${items.length} drafts` }));
      await screen.findByRole("heading", { name: `${items.length} practice drafts` });
      fireEvent.click(screen.getByRole("button", { name: `Approve and add ${items.length} records to Review Today` }));
      await screen.findByRole("heading", { name: "Added to Review Today" });
      fireEvent.click(screen.getByRole("button", { name: "Practise these drafts now" }));
      return puts;
    }
    const answer = (value: string) => fireEvent.change(screen.getByLabelText("Try again (not saved)"), { target: { value } });
    // Answers are kept on this device under one entry (W2D-001); nothing else is stored.
    const KEPT = "flh.kept.v1:notebook-practice";
    const storage = () => {
      const local = { ...window.localStorage };
      delete local[KEPT];
      return JSON.stringify([local, { ...window.sessionStorage }]);
    };
    const diffGroup = (name: string) => screen.queryByRole("group", { name });

    it("shows no difference before Reveal, none for an empty answer, and word-level differences after", async () => {
      await practise([accentItem(1, { title: "T1" }), accentItem(2, { title: "T2" })]);
      answer("Parce qu'elle travaille a l'hopital la journee");
      // Before Reveal the reference words are nowhere on the page.
      expect(document.body.textContent).not.toContain("hôpital");
      expect(diffGroup("Differences from the reference answer")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
      const group = screen.getByRole("group", { name: "Differences from the reference answer" });
      expect(group).toHaveTextContent("You typed:");
      expect(group).toHaveTextContent("In the reference:");
      expect(group).toHaveTextContent("May be");
      expect(group.querySelector("ins")).not.toBeNull();
      expect(group.querySelector("del")).not.toBeNull();
      expect(group.textContent).not.toMatch(/%|\d+ (of|out)/); // no score or count
      // The differences follow what is typed.
      answer(REF);
      expect(diffGroup("Differences from the reference answer")).toHaveTextContent("Same words as the reference.");
      // Next card: nothing typed, nothing compared.
      fireEvent.click(screen.getByRole("button", { name: "Next item" }));
      fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
      expect(diffGroup("Differences from the reference answer")).toBeNull();
      expect(diffGroup("Differences from the suggestion")).toBeNull();
    });

    it("calls the difference box a suggestion's for a generated reference", async () => {
      await practise([accentItem(1, { reference_origin: "generated" }), accentItem(2, { reference_origin: "generated" })]);
      answer("Parce que");
      fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
      expect(diffGroup("Differences from the suggestion")).not.toBeNull();
      expect(diffGroup("Differences from the reference answer")).toBeNull();
    });

    it("practises again only the cards marked Not yet, in order, with empty answers, and sends and stores nothing", async () => {
      const puts = await practise([accentItem(1, { title: "T1" }), accentItem(2, { title: "T2" }), accentItem(3, { title: "T3" }), accentItem(4, { title: "T4" })]);
      const fetched = () => (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
      const calls = fetched();
      const stored = storage();
      const finish = (typed: string, check: "I had it" | "Not yet" | null, last = false) => {
        answer(typed);
        fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
        if (check) fireEvent.click(screen.getByRole("button", { name: check }));
        fireEvent.click(screen.getByRole("button", { name: last ? "Finish" : "Next item" }));
      };
      finish("un", "Not yet");
      finish(REF, "I had it");
      finish("deux", "Not yet");
      finish("trois", null, true);
      await screen.findByRole("heading", { name: "Practice finished" });
      expect(screen.getByRole("status")).toHaveTextContent("4 drafts: 1 got it, 3 not yet.");
      expect(screen.getByText(/Cards without a self-check: 1\./)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Practise only the 2 not yet right" }));
      expect(screen.getByRole("heading", { name: "Item 1 of 2" })).toBeInTheDocument();
      expect(document.body.textContent).toContain("T1");
      expect(screen.getByLabelText("Try again (not saved)")).toHaveValue("");
      expect(screen.queryByRole("button", { name: "I had it" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
      expect(screen.getByRole("button", { name: "Not yet" })).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(screen.getByRole("button", { name: "I had it" }));
      fireEvent.click(screen.getByRole("button", { name: "Next item" }));
      expect(document.body.textContent).toContain("T3");
      answer("x");
      fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
      fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
      fireEvent.click(screen.getByRole("button", { name: "Finish" }));
      expect(screen.getByRole("status")).toHaveTextContent("2 drafts: 1 got it, 1 not yet.");
      fireEvent.click(screen.getByRole("button", { name: "Practise only the 1 not yet right" }));
      expect(document.body.textContent).toContain("T3");
      expect(fetched()).toBe(calls);
      expect(puts).toEqual([1, 2, 3, 4]);
      expect(storage()).toBe(stored);
      // The kept entry holds the answers of this round (a new round starts
      // empty), never the self-checks.
      const kept = JSON.parse(window.localStorage.getItem(KEPT) ?? "{}") as { value: { answers: Record<string, string> } };
      expect(kept.value.answers).toEqual({});
      expect(JSON.stringify(kept)).not.toMatch(/notyet|"got"/);
    });

    it("keeps the drafts and the answers on this device: a reload finds them, at the same stage", async () => {
      await practise([accentItem(1, { title: "T1" }), accentItem(2, { title: "T2" })]);
      answer("Parce qu'elle travaille à l'hôpi");
      cleanup();
      renderPage();
      expect(await screen.findByText(/Your practice drafts and answers from earlier on this device are back/)).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Item 1 of 2" })).toBeInTheDocument();
      expect(screen.getByLabelText("Try again (not saved)")).toHaveValue("Parce qu'elle travaille à l'hôpi");
    });

    // OS-005 check: a newer version of the source saved since (another device)
    // does not change the record's own link, so nothing kept is left out.
    it("keeps the drafts and the answers when a newer version of the source was saved since", async () => {
      const items = [accentItem(1, { title: "T1" }), accentItem(2, { title: "T2" })];
      await practise(items);
      answer("Parce qu'elle travaille à l'hôpi");
      cleanup();
      items[0].latest_version = 2;
      serve(items);
      renderPage();
      expect(await screen.findByText(/Your practice drafts and answers from earlier on this device are back/)).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Item 1 of 2" })).toBeInTheDocument();
      expect(screen.getByLabelText("Try again (not saved)")).toHaveValue("Parce qu'elle travaille à l'hôpi");
    });

    it("leaves out a kept draft whose record changed since, and never stage-skips an approval that is not on the server", async () => {
      const one = accentItem(1, { title: "T1" });
      serve([one, accentItem(2, { title: "T2" })]);
      renderPage();
      await screen.findByRole("heading", { name: "Make practice from your notes" });
      fireEvent.click(checkbox(1));
      fireEvent.click(checkbox(2));
      fireEvent.click(screen.getByRole("button", { name: "Preview 2 drafts" }));
      await screen.findByRole("heading", { name: "2 practice drafts" });
      cleanup();
      // Record 2 moved to a newer source version; neither is marked for retry.
      const two = accentItem(2, { title: "T2" });
      two.link = { ...two.link, listening_transcript_version: 2 };
      serve([one, two]);
      renderPage();
      expect(await screen.findByRole("heading", { name: "1 practice draft" })).toBeInTheDocument();
      expect(drafts()).toHaveLength(1);
    });

    it("offers nothing to repeat when no card was marked Not yet, and still goes back to the approved drafts", async () => {
      await practise([accentItem(1), accentItem(2)]);
      for (const last of [false, true]) {
        fireEvent.click(screen.getByRole("button", { name: "Reveal reference" }));
        fireEvent.click(screen.getByRole("button", { name: "I had it" }));
        fireEvent.click(screen.getByRole("button", { name: last ? "Finish" : "Next item" }));
      }
      await screen.findByRole("heading", { name: "Practice finished" });
      expect(screen.queryByRole("button", { name: /^Practise only/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back to the approved drafts" }));
      expect(await screen.findByRole("heading", { name: "Added to Review Today" })).toBeInTheDocument();
    });
  });
});

describe("Notebook to practice: a source type in words (F14A)", () => {
  afterEach(() => window.localStorage.clear());
  for (const [loc, status, word] of [["en", "missing", "Listening item #900"], ["zh-CN", "missing", "听力题 #900"], ["en", "unusable", "Listening item #900"], ["zh-CN", "unusable", "听力题 #900"]] as const)
    it(`${loc}: a ${status} source names its type in words`, async () => {
      window.localStorage.setItem("flh.ui-locale.v1", loc);
      serve([accentItem(1, { source_status: status, title: "", prompt: "" })]);
      renderPage();
      const row = await waitFor(() => {
        const r = document.querySelector<HTMLElement>('li[data-entry="1"]');
        if (!r) throw new Error("not yet");
        return r;
      });
      const banner = within(row).getByRole("status");
      expect(banner.textContent).toContain(word);
      expect(banner.textContent).not.toContain("listening_item");
    });

  it("shows a source type the catalog does not know as it came", async () => {
    serve([accentItem(1, { source_status: "missing", title: "", prompt: "", source: { type: "podcast_item" as never, record_id: 7, item: 1, attempt: null } })]);
    renderPage();
    const row = await waitFor(() => {
      const r = document.querySelector<HTMLElement>('li[data-entry="1"]');
      if (!r) throw new Error("not yet");
      return r;
    });
    expect(within(row).getByRole("status").textContent).toContain("podcast_item #7");
  });
});
