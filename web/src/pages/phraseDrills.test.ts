import { describe, expect, it } from "vitest";
import { ankiFile } from "./anki";
import { buildDictationRound, buildRound } from "./cloze";
import { ankiPhraseRows, phraseCandidates } from "./phraseDrills";
import type { SavedPhrase } from "../types/savedPhrases";

const p = (id: number, phrase: string, sentence: string, extra: Partial<SavedPhrase> = {}): SavedPhrase => ({
  id, phrase, sentence, source_kind: "reading", source_id: 3, source_position: "p2", saved: true, saved_at: "t", changed_at: "t", ...extra,
});

describe("saved phrases in practice", () => {
  it("blanks the phrase in its sentence, whatever its case, accent mark or apostrophe form", () => {
    const round = buildRound(phraseCandidates([
      p(1, "rendez-vous", "On a pris un Rendez-Vous pour jeudi."),
      p(2, "l’hiver", "Il aime l'hiver."), // curly in the phrase, straight in the sentence
      p(3, "café", "Un cafe chaud."), // the accent is dropped in the sentence: makeCloze compares letters, as the cloze round does
      p(4, "hiver", "Rien ici."), // not in its sentence: skipped, never guessed
    ]));
    expect(round.questions.map((q) => q.answer)).toEqual(["Rendez-Vous", "l'hiver", "cafe"]);
    expect(round.skipped).toBe(1);
  });
  it("dictates the saved sentences, each once", () => {
    const round = buildDictationRound(phraseCandidates([p(1, "jeudi", "On part jeudi."), p(2, "part", "On part jeudi.")]));
    expect(round.sentences.map((s) => s.text)).toEqual(["On part jeudi."]);
  });
  it("makes one Anki note per phrase, with every sentence it was saved in and where from", () => {
    const rows = ankiPhraseRows(
      [
        p(2, "Rendez-vous", "Le rendez-vous est annulé.", { source_kind: "listening", source_id: 9, source_position: "4" }),
        p(1, "rendez-vous", "On a pris un rendez-vous.", { source_position: "p2" }),
        p(3, "l’hiver", "Il aime l’hiver."),
      ],
      "Example",
      (x) => `${x.source_kind} ${x.source_id} ${x.source_position}`,
    );
    expect(rows).toEqual([
      { front: "rendez-vous", back: ["Example: On a pris un rendez-vous.", "reading 3 p2", "Example: Le rendez-vous est annulé.", "listening 9 4"] },
      { front: "l’hiver", back: ["Example: Il aime l’hiver.", "reading 3 p2"] },
    ]);
    const file = ankiFile({ deck: "French::Saved phrases", rows });
    expect(file.count).toBe(2);
    expect(file.repeated).toBe(0);
  });
});
