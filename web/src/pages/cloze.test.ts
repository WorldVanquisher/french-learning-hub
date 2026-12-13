// Cloze (pure): blanking a saved word out of a saved example sentence, and
// describing a typed answer against the removed word. Synthetic French only.
import { describe, expect, it } from "vitest";
import { MAX_CLOZE_QUESTIONS, buildRound, describeAnswer, makeCloze } from "./cloze";

describe("makeCloze", () => {
  it("blanks the whole word and keeps the rest of the sentence as written", () => {
    expect(makeCloze("Il va apporter du pain.", "apporter")).toEqual({
      before: "Il va ",
      answer: "apporter",
      after: " du pain.",
    });
  });

  it("finds a word that differs only by case or accent", () => {
    expect(makeCloze("Elle a été très contente.", "ete")).toEqual({
      before: "Elle a ",
      answer: "été",
      after: " très contente.",
    });
    expect(makeCloze("Apporte-moi ÇA, s'il te plaît.", "ça")?.answer).toBe("ÇA");
  });

  it("does not blank part of a longer word", () => {
    expect(makeCloze("Il apporte un gâteau.", "port")).toBeNull();
    expect(makeCloze("Un grand-père arrive.", "père")).toBeNull();
    expect(makeCloze("Il rapporte tout.", "apporte")).toBeNull();
  });

  it("does not guess an inflected form", () => {
    expect(makeCloze("Ils apportent du vin.", "apporter")).toBeNull();
  });

  it("finds a word next to an apostrophe or punctuation", () => {
    expect(makeCloze("J'amène mon frère.", "amène")?.before).toBe("J'");
    expect(makeCloze("« Viens ! » dit-il.", "viens")?.answer).toBe("Viens");
  });

  it("blanks a phrase of several words, whatever the spacing", () => {
    expect(makeCloze("Le dimanche, on fait  la grasse matinée.", "faire la grasse matinée")).toBeNull();
    expect(makeCloze("Le dimanche, on fait  la grasse matinée.", "fait la grasse matinée")).toEqual({
      before: "Le dimanche, on ",
      answer: "fait  la grasse matinée",
      after: ".",
    });
  });

  it("blanks the first occurrence only and rejects empty input", () => {
    expect(makeCloze("Oui, oui, oui.", "oui")).toEqual({ before: "", answer: "Oui", after: ", oui, oui." });
    expect(makeCloze("", "oui")).toBeNull();
    expect(makeCloze("Oui.", "  ")).toBeNull();
  });

  it("treats the word as text, not a pattern", () => {
    expect(makeCloze("Il dit (a+b) ici.", "(a+b)")).not.toBeNull();
    expect(makeCloze("Il dit aab ici.", "a+b")).toBeNull();
    expect(makeCloze("Il dit .* ici.", ".*")).toBeNull(); // no letters: nothing to blank
  });
});

describe("buildRound", () => {
  const cands = [
    { key: "a", terms: ["apporter"], sentence: "Il va apporter du pain." },
    { key: "b", terms: ["amener"], sentence: null },
    { key: "c", terms: ["amener"], sentence: "Elle amène son frère." }, // inflected: not found
    { key: "d", terms: ["Xyz", "pain"], sentence: "Le pain est bon." }, // second spelling found
  ];
  it("skips examples without a sentence or without the word, and counts them", () => {
    const r = buildRound(cands);
    expect(r.questions.map((q) => q.key)).toEqual(["a", "d"]);
    expect(r.questions[1].answer).toBe("pain");
    expect(r.skipped).toBe(2);
  });
  it("takes at most ten questions and counts the rest as left out, not skipped", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ key: `k${i}`, terms: ["mot"], sentence: `Un mot ${i}.` }));
    const r = buildRound(many);
    expect(MAX_CLOZE_QUESTIONS).toBe(10);
    expect(r.questions).toHaveLength(10);
    expect(r.questions[0].key).toBe("k0");
    expect(r.skipped).toBe(0);
    expect(r.leftOut).toBe(4);
  });
});

describe("buildRound: more than ten sentences", () => {
  const mk = (group: string, n: number) => Array.from({ length: n }, (_, i) => ({ key: `${group}${i}`, group, terms: ["mot"], sentence: `Un mot ${group}${i}.` }));
  it("takes the words in turn, so the first word does not fill the round", () => {
    const r = buildRound([...mk("a", 8), ...mk("b", 3), ...mk("c", 2)]);
    expect(r.questions.map((q) => q.key)).toEqual(["a0", "b0", "c0", "a1", "b1", "c1", "a2", "b2", "a3", "a4"]);
    expect(r.leftOut).toBe(3);
    expect(r.skipped).toBe(0);
  });
  it("is the same every time (no randomness)", () => {
    const c = [...mk("a", 8), ...mk("b", 5)];
    expect(buildRound(c).questions.map((q) => q.key)).toEqual(buildRound(c).questions.map((q) => q.key));
  });
});

describe("describeAnswer", () => {
  it("treats runs of spaces and line breaks in a saved phrase as one space", () => {
    expect(describeAnswer("tout  à\nfait", "tout à fait")).toBe("same");
    expect(describeAnswer("tout  à\nfait", "tout a fait")).toBe("accentOrCase");
    expect(describeAnswer("tout à fait", "tout  à fait")).toBe("same");
    expect(describeAnswer("tout  à\nfait", "toutàfait")).toBe("different");
  });
  it("says same only for the same letters", () => {
    expect(describeAnswer("apporter", "apporter")).toBe("same");
    expect(describeAnswer("apporter", "  apporter ")).toBe("same");
  });
  it("says accentOrCase when only accents or capitals differ", () => {
    expect(describeAnswer("été", "ete")).toBe("accentOrCase");
    expect(describeAnswer("Il", "il")).toBe("accentOrCase");
    expect(describeAnswer("ÇA", "ca")).toBe("accentOrCase");
  });
  it("keeps ou/où, a/à, la/là as an accent difference, not a homophone", () => {
    expect(describeAnswer("où", "ou")).toBe("accentOrCase");
    expect(describeAnswer("à", "a")).toBe("accentOrCase");
    expect(describeAnswer("là", "La")).toBe("accentOrCase");
  });
  it("does not call extra punctuation or spacing an accent difference", () => {
    expect(describeAnswer("maison", "maison.")).toBe("different");
    expect(describeAnswer("maison", "!maison")).toBe("different");
    expect(describeAnswer("maison", "mai son")).toBe("different");
  });
  it("does not call the kind of apostrophe an accent or capital difference (a keyboard types ', a phone types ’)", () => {
    expect(describeAnswer("aujourd’hui", "aujourd'hui")).toBe("same");
    expect(describeAnswer("l'été", "l\u02bcété")).toBe("same");
    expect(describeAnswer("l’été", "l'ete")).toBe("accentOrCase");
    expect(describeAnswer("aujourd’hui", "aujourdhui")).toBe("different");
  });
  it("says different otherwise, including an empty answer", () => {
    expect(describeAnswer("apporter", "amener")).toBe("different");
    expect(describeAnswer("apporter", "apportez")).toBe("different");
    expect(describeAnswer("apporter", "")).toBe("different");
    expect(describeAnswer("l'amène", "lamène")).toBe("different");
  });
});
