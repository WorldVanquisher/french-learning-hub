// Select-to-save rules (pure and jsdom). Synthetic French only.
import { afterEach, describe, expect, it } from "vitest";
import {
  markRanges,
  MAX_PHRASE_CHARS,
  MAX_PHRASE_WORDS,
  phraseKey,
  phraseProblem,
  pickSelection,
  sentenceAround,
  trimSelection,
  wordCount,
} from "./phraseSelection";

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("phraseKey (the server's phrase_key_v1)", () => {
  it("reads both apostrophe marks, other curly marks and the straight one as one", () => {
    const k = phraseKey("l'hiver");
    expect(phraseKey("l’hiver")).toBe(k);
    expect(phraseKey("lʼhiver")).toBe(k);
    expect(phraseKey("l‘hiver")).toBe(k);
    expect(phraseKey("l′hiver")).toBe(k);
  });
  it("ignores case, spacing and the Unicode form, but keeps accents", () => {
    expect(phraseKey("  Rendez-VOUS \n")).toBe("rendez-vous");
    expect(phraseKey("un   peu\tde")).toBe("un peu de");
    expect(phraseKey("café")).toBe(phraseKey("café")); // NFD is NFC
    expect(phraseKey("café")).not.toBe(phraseKey("cafe"));
    expect(phraseKey("été")).not.toBe(phraseKey("ete"));
  });
});

describe("limits", () => {
  it("accepts six words and refuses seven", () => {
    expect(phraseProblem("un deux trois quatre cinq six")).toBeNull();
    expect(wordCount("un deux trois quatre cinq six sept")).toBe(MAX_PHRASE_WORDS + 1);
    expect(phraseProblem("un deux trois quatre cinq six sept")).toBe("words");
  });
  it("accepts 120 characters and refuses 121", () => {
    expect(MAX_PHRASE_CHARS).toBe(120);
    expect(phraseProblem("a".repeat(120))).toBeNull();
    expect(phraseProblem("a".repeat(121))).toBe("chars");
    expect(phraseProblem("é".repeat(120))).toBeNull(); // characters, not bytes
  });
});

describe("trimSelection", () => {
  it("cuts blanks and punctuation from the two ends only", () => {
    const text = "  « rendez-vous », dit-il.";
    const r = trimSelection(text, 0, text.indexOf("»") + 2)!; // the learner selected «, the phrase, » and the comma
    expect(text.slice(r.start, r.end)).toBe("rendez-vous");
    const inner = "un peu, beaucoup";
    const k = trimSelection(inner, 0, inner.length)!;
    expect(inner.slice(k.start, k.end)).toBe(inner); // punctuation inside stays
    expect(trimSelection("...", 0, 3)).toBeNull();
    expect(trimSelection("  ", 0, 2)).toBeNull();
  });
});

describe("sentenceAround", () => {
  const text = "Il pleut. On a pris un rendez-vous pour jeudi ! Puis nous sommes partis.";
  it("returns the sentence that holds the selection", () => {
    const s = text.indexOf("rendez-vous");
    expect(sentenceAround(text, s, s + "rendez-vous".length)).toBe("On a pris un rendez-vous pour jeudi !");
  });
  it("does not stop at a stop inside a word such as an abbreviation without a blank after it", () => {
    const t = "Voir www.exemple.fr pour le rendez-vous demain.";
    const s = t.indexOf("rendez");
    expect(sentenceAround(t, s, s + 11)).toBe(t);
  });
  it("stops at a line break", () => {
    const t = "premier vers\nle rendez-vous\ntroisième";
    const s = t.indexOf("rendez");
    expect(sentenceAround(t, s, s + 11)).toBe("le rendez-vous");
  });
  it("cuts a very long sentence to a window that still holds the phrase and stays inside the limit", () => {
    const long = `${"mot ".repeat(400)}rendez-vous ${"mot ".repeat(400)}`;
    const s = long.indexOf("rendez-vous");
    const out = sentenceAround(long, s, s + 11);
    expect(out).toContain("rendez-vous");
    expect(out.length).toBeLessThanOrEqual(600);
  });
});

function build(html: string): HTMLElement {
  document.body.innerHTML = `<div id="root">${html}</div>`;
  return document.getElementById("root")!;
}
function select(from: Node, a: number, to: Node, b: number) {
  const sel = window.getSelection()!;
  sel.setBaseAndExtent(from, a, to, b);
  return sel;
}

describe("pickSelection", () => {
  it("returns the phrase, its sentence and the unit's position", () => {
    const root = build(`<p><span data-phrase-unit data-phrase-position="p2">On a pris un rendez-vous pour jeudi. Fin.</span></p>`);
    const text = root.querySelector("span")!.firstChild!;
    const sel = select(text, 12, text, 24); // " rendez-vous" with a leading blank
    const r = pickSelection(root, sel);
    expect(r).toEqual({ ok: true, picked: { phrase: "rendez-vous", sentence: "On a pris un rendez-vous pour jeudi.", position: "p2" } });
  });
  it("offsets are right when the unit holds a saved-word mark button before the selection", () => {
    const root = build(
      `<span data-phrase-unit data-phrase-position="3">Il <button>aime</button> le <b>vieux</b> château. Autre.</span>`,
    );
    const b = root.querySelector("b")!.firstChild!;
    const r = pickSelection(root, select(b, 0, b, 5));
    expect(r.ok && r.picked.phrase).toBe("vieux");
    expect(r.ok && r.picked.sentence).toBe("Il aime le vieux château.");
  });
  it("refuses a selection across two units, and one outside any unit", () => {
    const root = build(`<span data-phrase-unit data-phrase-position="1">Un mot.</span><span data-phrase-unit data-phrase-position="2">Deux mots.</span><i id="x">dehors</i>`);
    const [a, b] = [...root.querySelectorAll("[data-phrase-unit]")].map((e) => e.firstChild!);
    expect(pickSelection(root, select(a, 0, b, 4))).toEqual({ ok: false, reason: "several" });
    const x = root.querySelector("#x")!.firstChild!;
    expect(pickSelection(root, select(x, 0, x, 3))).toEqual({ ok: false, reason: "outside" });
    window.getSelection()!.removeAllRanges();
    expect(pickSelection(root, window.getSelection())).toEqual({ ok: false, reason: "none" });
  });
  it("leaves a saved-word detail card out of the text and cannot select inside it", () => {
    const root = build(
      `<span data-phrase-unit data-phrase-position="1">Le chat dort<span class="saved-mark-detail">chat — cat, sa phrase</span></span>`,
    );
    const card = root.querySelector(".saved-mark-detail")!.firstChild!;
    expect(pickSelection(root, select(card, 0, card, 4))).toEqual({ ok: false, reason: "outside" });
    const text = root.querySelector("[data-phrase-unit]")!.firstChild!;
    const r = pickSelection(root, select(text, 3, text, 7));
    expect(r.ok && r.picked.sentence).toBe("Le chat dort"); // the card's own text is not the learner's sentence
  });
});

describe("markRanges", () => {
  it("finds a saved phrase whatever its apostrophe, case or accent form, as a whole word only", () => {
    const root = build(`<span data-phrase-unit>Il aime L’HIVER, mais pas l'hivernal. Un Café chaud, un cafétéria.</span>`);
    const found = markRanges(root, ["l'hiver", "café"]).map((r) => r.toString());
    expect(found).toEqual(["L’HIVER", "Café"]);
  });
});
