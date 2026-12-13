// "Listen" on corrected sentences: the Mistake Notebook's reference (also in a
// retry card, only after Reveal) and a Writing correction's suggested wording.
// A fake speech engine records what is queued; nothing makes a sound and no
// request is made.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import { MistakeNotebook } from "../pages/MistakeNotebook";
import { CorrectionItem } from "../pages/Writing";
import { feedbackV1 } from "../test/writingFixture";
import { installSpeech, voice, type FakeSynth } from "../test/fakeSpeech";
import type { NotebookItem } from "../types/notebook";
import type { WritingDraft, WritingFeedback, WritingTaskView } from "../types/writing";
import { SectionShownContext } from "./frenchVoice";
import { SayButton } from "./SayButton";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const thomas = voice("Thomas", "fr-FR", true);
const remote = voice("Google français", "fr-FR", false, true);
const english = voice("Samantha", "en-US", true, true);
const say = (text: string) => `Listen to this sentence: ${text}`;
const texts = (s: FakeSynth) => s.spoken.map((u) => u.text);

const wrap = (ui: React.ReactElement, locale: "en" | "zh-CN" = "en") => {
  window.localStorage.setItem("flh.ui-locale.v1", locale);
  return render(<LocaleProvider>{ui}</LocaleProvider>);
};

describe("SayButton", () => {
  it("reads the one sentence with a local French voice, names it, and stops", () => {
    const synth = installSpeech([english, remote, thomas]);
    wrap(<SayButton text="J'arriverai vers 20 heures" />);
    fireEvent.click(screen.getByRole("button", { name: say("J'arriverai vers 20 heures") }));
    expect(texts(synth)).toEqual(["J'arriverai vers 20 heures"]);
    expect(synth.spoken[0].voice).toBe(thomas);
    fireEvent.click(screen.getByRole("button", { name: "Stop reading: J'arriverai vers 20 heures" }));
    expect(synth.cancelCalls).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: say("J'arriverai vers 20 heures") })).toBeInTheDocument();
  });

  it("goes back to Listen when the sentence ends", () => {
    const synth = installSpeech([thomas]);
    wrap(<SayButton text="Bonjour." />);
    fireEvent.click(screen.getByRole("button", { name: say("Bonjour.") }));
    expect(screen.getByRole("button", { name: "Stop reading: Bonjour." })).toBeInTheDocument();
    act(() => synth.spoken[0].onend?.());
    return screen.findByRole("button", { name: say("Bonjour.") });
  });

  it("reads one sentence at a time: starting another stops the first", () => {
    const synth = installSpeech([thomas]);
    wrap(
      <>
        <SayButton text="Un." />
        <SayButton text="Deux." />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: say("Un.") }));
    fireEvent.click(screen.getByRole("button", { name: say("Deux.") }));
    expect(texts(synth)).toEqual(["Deux."]);
    expect(screen.getByRole("button", { name: say("Un.") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop reading: Deux." })).toBeInTheDocument();
  });

  it("stops when it is removed and when the page is left", () => {
    const synth = installSpeech([thomas]);
    const { unmount } = wrap(<SayButton text="Un." />);
    fireEvent.click(screen.getByRole("button", { name: say("Un.") }));
    const before = synth.cancelCalls;
    unmount();
    expect(synth.cancelCalls).toBeGreaterThan(before);
    expect(synth.spoken).toEqual([]);

    wrap(<SayButton text="Deux." />);
    fireEvent.click(screen.getByRole("button", { name: say("Deux.") }));
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(synth.spoken).toEqual([]);
  });

  it("says so, with the existing wording and no button, when no local French voice exists", () => {
    const synth = installSpeech([remote, english]);
    wrap(<SayButton text="Bonjour." />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/No local French voice was found in this browser/)).toBeInTheDocument();
    expect(synth.speakCalls).toBe(0);
  });

  it("says so when the browser has no speech synthesis at all", () => {
    wrap(<SayButton text="Bonjour." />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("This browser cannot read text aloud (it has no speech synthesis).")).toBeInTheDocument();
  });

  it("stops reading when the sentence it names changes", () => {
    const synth = installSpeech([thomas]);
    const ui = (text: string) => (
      <LocaleProvider>
        <SayButton text={text} />
      </LocaleProvider>
    );
    window.localStorage.setItem("flh.ui-locale.v1", "en");
    const { rerender } = render(ui("Un."));
    fireEvent.click(screen.getByRole("button", { name: say("Un.") }));
    const before = synth.cancelCalls;
    rerender(ui("Deux."));
    expect(synth.cancelCalls).toBeGreaterThan(before);
    expect(screen.getByRole("button", { name: say("Deux.") })).toBeInTheDocument();
  });

  it("is named in Chinese too, and reads nothing for an empty sentence", () => {
    installSpeech([thomas]);
    wrap(<SayButton text="Bonjour." />, "zh-CN");
    expect(screen.getByRole("button", { name: "听一遍这句话：Bonjour." })).toHaveTextContent("听一遍");
    cleanup();
    wrap(<SayButton text="  " />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

const notebookItem = (entry_id: number, reference: string, attempt: string | null): NotebookItem =>
  ({
    entry_id, capture_id: "c", saved_at: "t", skill: "writing", source: { type: "writing_correction", record_id: 5, item: 1, attempt },
    source_status: "resolved", reference_origin: "generated", generator: "openai:fake:feedback_v1", latest_version: null,
    title: `Carte ${entry_id}`, prompt: "Invitation…", category: "grammar", quote: "Je suis arrivé", reference,
    explanation_en: "Future tense.", explanation_zh: "将来时。", hint_en: null, hint_zh: null,
    retry: { marked: true, since: "t" }, link: { writing_task_id: 1, writing_draft_id: 1, writing_draft_version: 1, writing_feedback_id: 5 },
    record: { original_input: "x", original_context: "y" },
  }) as unknown as NotebookItem;

async function startRetry(items: NotebookItem[]) {
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ items, unlinked_notice: "n" }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
  wrap(<MistakeNotebook modeRequest={{ mode: "retry", nonce: 1 }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Start retry session" }));
}
const card = (n: number) => screen.getByRole("group", { name: `Retry item ${n}` });

describe("Mistake Notebook retry cards", () => {
  it("offers nothing to hear before Reveal, then reads only the reference and stops on Next", async () => {
    const synth = installSpeech([thomas]);
    await startRetry([notebookItem(1, "J'arriverai vers 20 heures", "Je suis arrivé"), notebookItem(2, "Je serai là.", null)]);
    fireEvent.change(within(card(1)).getByLabelText("Try again (not saved)"), { target: { value: "Je suis arrivé tôt" } });
    expect(screen.queryByRole("button", { name: /Listen to this sentence/ })).toBeNull();
    expect(card(1).textContent).not.toContain("J'arriverai");
    fireEvent.click(within(card(1)).getByRole("button", { name: "Reveal reference" }));
    fireEvent.click(within(card(1)).getByRole("button", { name: say("J'arriverai vers 20 heures") }));
    expect(texts(synth)).toEqual(["J'arriverai vers 20 heures"]);
    // Next card: playback stops and card 2 shows nothing to hear before Reveal.
    fireEvent.click(within(card(1)).getByRole("button", { name: "Next item" }));
    expect(synth.spoken).toEqual([]);
    expect(screen.queryByRole("button", { name: /Listen to this sentence/ })).toBeNull();
    expect(synth.speakCalls).toBe(1);
  });
});

describe("Writing correction", () => {
  const k = feedbackV1.corrections[0];
  const view = { task: { id: 1, title: "t", prompt: "p", prompt_id: null } } as unknown as WritingTaskView;
  const draft = { id: 1, version: 1, text: "x" } as unknown as WritingDraft;
  const report = { id: 5, generator: "g" } as unknown as WritingFeedback;

  it("hears the suggested wording only after it is shown, never the learner's own phrase", () => {
    const synth = installSpeech([thomas]);
    wrap(
      <ol>
        <CorrectionItem view={view} draft={draft} report={report} k={k} index={0} onHighlight={() => {}} />
      </ol>,
    );
    const item = screen.getByRole("group", { name: "Correction 1" });
    expect(within(item).queryByRole("button", { name: /Listen to this sentence/ })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Show suggested wording" }));
    fireEvent.click(within(item).getByRole("button", { name: say(k.suggestion) }));
    expect(texts(synth)).toEqual([k.suggestion]);
    expect(texts(synth)).not.toContain(k.quote);
  });
});

describe("SayButton without a local French voice", () => {
  const notice = /No local French voice was found in this browser/;
  it("explains once per page however many buttons there are", () => {
    installSpeech([remote, english]);
    wrap(
      <>
        <SayButton text="Un." />
        <SayButton text="Deux." />
        <SayButton text="Trois." kind="word" />
      </>,
    );
    expect(screen.getAllByText(notice)).toHaveLength(1);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("hands the explanation on when the one showing it leaves", () => {
    installSpeech([remote]);
    const ui = (n: number) => (
      <LocaleProvider>
        {n >= 1 ? <SayButton text="Un." /> : null}
        <SayButton text="Deux." />
      </LocaleProvider>
    );
    window.localStorage.setItem("flh.ui-locale.v1", "en");
    const { rerender } = render(ui(1));
    expect(screen.getAllByText(notice)).toHaveLength(1);
    rerender(ui(0));
    expect(screen.getAllByText(notice)).toHaveLength(1);
  });
  it("does not let a hidden section hold the explanation", () => {
    installSpeech([remote]);
    wrap(
      <>
        <SectionShownContext.Provider value={false}>
          <SayButton text="Caché." />
        </SectionShownContext.Provider>
        <SayButton text="Visible." />
      </>,
    );
    expect(screen.getAllByText(notice)).toHaveLength(1);
    expect(screen.getByText(notice).closest("[hidden]")).toBeNull();
  });
  it("says the browser has no speech once, too", () => {
    wrap(
      <>
        <SayButton text="Un." />
        <SayButton text="Deux." />
      </>,
    );
    expect(screen.getAllByText("This browser cannot read text aloud (it has no speech synthesis).")).toHaveLength(1);
  });
  it("names a word as a word, in Chinese too", () => {
    installSpeech([thomas]);
    wrap(<SayButton text="été" kind="word" />, "zh-CN");
    expect(screen.getByRole("button", { name: "听一遍这个词：été" })).toBeInTheDocument();
  });
});
