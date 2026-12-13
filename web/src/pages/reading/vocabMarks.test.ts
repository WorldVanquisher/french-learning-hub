import { describe, expect, it } from "vitest";
import { findMarks, MAX_MARK_TERMS, type MarkTerm } from "./vocabMarks";

const t = (term: string, id = term): MarkTerm => ({ term, id });
const found = (text: string, terms: MarkTerm[]) => findMarks(text, terms).map((m) => text.slice(m.start, m.end));

describe("findMarks (K1)", () => {
  it("matches whole words only", () => {
    expect(found("un rendez-vous important", [t("rendez-vous")])).toEqual(["rendez-vous"]);
    expect(found("la chaudières et chaud", [t("chaud")])).toEqual(["chaud"]);
    expect(found("préchaud", [t("chaud")])).toEqual([]);
    expect(found("rendez-vousx et xrendez vous", [t("rendez-vous")])).toEqual([]);
    expect(found("rendez-vous", [t("rendez-vous")])).toEqual(["rendez-vous"]);
  });
  it("ignores case and accents in both directions", () => {
    expect(found("Il a été là. ETE.", [t("été")])).toEqual(["été", "ETE"]);
    expect(found("l'ete", [t("Été")])).toEqual(["ete"]);
  });
  it("treats both apostrophes and hyphen/space as the same separator", () => {
    expect(found("c’est l'hiver", [t("l'hiver")])).toEqual(["l'hiver"]);
    expect(found("l’hiver", [t("l'hiver")])).toEqual(["l’hiver"]);
    expect(found("un rendez vous, un rendez-vous", [t("rendez-vous")])).toEqual(["rendez vous", "rendez-vous"]);
  });
  it("does not bridge punctuation or line breaks across words", () => {
    expect(found("rendez. vous", [t("rendez vous")])).toEqual([]);
    expect(found("rendez, vous", [t("rendez vous")])).toEqual([]);
  });
  it("matches multi-word phrases", () => {
    expect(found("Il faut prendre rendez-vous demain", [t("prendre rendez-vous")])).toEqual(["prendre rendez-vous"]);
  });
  it("keeps the longest on overlap, then the earliest", () => {
    const m = findMarks("prendre rendez-vous", [t("rendez-vous", "a"), t("prendre rendez-vous", "b"), t("prendre", "c")]);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ start: 0, end: 19, ids: ["b"] });
  });
  it("lists every term with the same text under one mark", () => {
    const m = findMarks("été", [t("été", "1"), t("ete", "2")]);
    expect(m).toHaveLength(1);
    expect(m[0].ids).toEqual(["1", "2"]);
  });
  it("does no lemmatisation: plurals and conjugations are not matched", () => {
    expect(found("les chevaux, il mangeait, des rendez-vous", [t("cheval"), t("manger")])).toEqual([]);
  });
  it("skips one-letter terms, empty terms and empty text", () => {
    expect(found("à a y", [t("à"), t("a"), t(""), t("  "), t("-")])).toEqual([]);
    expect(findMarks("", [t("été")])).toEqual([]);
    expect(findMarks("   ", [t("été")])).toEqual([]);
  });
  it("returns marks sorted, non-overlapping, with indexes into the original text", () => {
    const text = "Été, été; ÉTÉ";
    const m = findMarks(text, [t("été")]);
    expect(m.map((x) => text.slice(x.start, x.end))).toEqual(["Été", "été", "ÉTÉ"]);
  });
  it("is bounded: more than the cap of terms are ignored beyond the cap", () => {
    const many = Array.from({ length: MAX_MARK_TERMS + 5 }, (_, i) => t(`mot${i}x`, String(i)));
    expect(findMarks(`mot${MAX_MARK_TERMS + 2}x`, many)).toEqual([]);
    expect(findMarks("mot3x", many)).toHaveLength(1);
  });
  it("matches decomposed (NFD) and composed (NFC) accents alike, in text and in terms", () => {
    expect(found("la chaudie\u0300re ici", [t("chaudière")])).toEqual(["chaudie\u0300re"]);
    expect(found("la chaudière ici", [t("chaudie\u0300re")])).toEqual(["chaudière"]);
    expect(found("e\u0301te\u0301", [t("été")])).toEqual(["e\u0301te\u0301"]);
  });
  it("treats the modifier-letter apostrophe U+02BC as an apostrophe too (as the cloze round and the Anki file do)", () => {
    expect(found("Il aime l\u02bchiver.", [t("hiver")])).toEqual(["hiver"]);
    expect(found("l\u02bchiver", [t("l'hiver")])).toEqual(["l\u02bchiver"]);
    expect(found("c'est l'hiver", [t("l\u02bchiver")])).toEqual(["l'hiver"]);
  });
  it("treats the ligatures œ and æ as oe and ae", () => {
    expect(found("mon cœur, un tæ", [t("coeur"), t("tae")])).toEqual(["cœur", "tæ"]);
    expect(found("mon coeur", [t("cœur")])).toEqual(["coeur"]);
  });
});
