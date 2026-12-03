// What a retry card compares after Reveal: the learner's typed answer against
// the revealed reference, with the dictation comparison. Pure and table driven.
import { describe, expect, it } from "vitest";
import { compareDictation } from "./dictation/diagnose";
import { diffSide, retryDiff } from "./retryDiff";

describe("retryDiff", () => {
  it.each([
    ["nothing typed", "Le mardi.", ""],
    ["only spaces", "Le mardi.", "  \n "],
    ["only punctuation", "Le mardi.", " … ! « » - ' "],
    ["a reference without a word", "—", "mardi"],
  ])("shows nothing: %s", (_, reference, typed) => {
    expect(retryDiff(reference, typed)).toEqual({ status: "none" });
  });

  it.each([
    ["identical", "Le mardi.", "Le mardi."],
    ["capitals and punctuation only", "J'arriverai vers midi !", "j’arriverai vers midi"],
  ])("finds the same words: %s", (_, reference, typed) => {
    expect(retryDiff(reference, typed)).toEqual({ status: "same" });
  });

  it("returns only the differing words, aligned by the dictation comparison with the reference as the expected side", () => {
    const reference = "J'arriverai à midi et demi";
    const typed = "J'arrivera a midi demi";
    expect(retryDiff(reference, typed)).toEqual({ status: "differs", differences: compareDictation(reference, typed).filter((d) => d.category !== null) });
    expect(retryDiff(reference, typed)).toEqual({
      status: "differs",
      differences: [
        { category: "spelling", expected: "J'arriverai", typed: "J'arrivera" },
        { category: "homophone", expected: "à", typed: "a" },
        { category: "missing", expected: "et", typed: "" },
      ],
    });
  });
});

describe("diffSide", () => {
  it("calls only an authored reference a reference answer; anything else is a suggestion", () => {
    expect(diffSide("authored")).toBe("authored");
    expect(diffSide("generated")).toBe("suggestion");
    expect(diffSide("")).toBe("suggestion");
  });
});
