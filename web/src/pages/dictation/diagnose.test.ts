// The dictation comparison: what differs between a French sentence and what the
// learner typed, as hints. Pure functions, table driven.
import { describe, expect, it } from "vitest";
import { compareDictation, splitSentences, type DictationCategory } from "./diagnose";

// The differences only, as [category, expected, typed].
const diffs = (expected: string, typed: string) =>
  compareDictation(expected, typed)
    .filter((w) => w.category !== null)
    .map((w) => [w.category, w.expected, w.typed] as [DictationCategory, string, string]);

describe("compareDictation", () => {
  it.each([
    ["identical", "Il est là.", "Il est là."],
    ["case and punctuation", "Bonjour ! Vous avez déjà passé le test ?", "bonjour vous avez déjà passé le test"],
    ["a curly apostrophe", "J’arrive à l’heure.", "j'arrive à l'heure"],
    ["a decomposed accent (NFC)", "été", "été"],
    ["guillemets, dashes and non-breaking spaces", "— « Oui », dit-il…", "oui dit-il"],
    ["oe typed for the ligature", "Ma sœur", "ma soeur"],
    ["a non-breaking hyphen", "Est\u2011ce", "est-ce"],
    ["a soft hyphen in pasted text", "Pre\u00ADnez", "prenez"],
  ])("finds no difference: %s", (_, expected, typed) => {
    expect(diffs(expected, typed)).toEqual([]);
  });

  it.each<[string, string, Array<[DictationCategory, string, string]>]>([
    ["Il va a Paris", "Il va à Paris", [["homophone", "a", "à"]]],
    ["à midi", "a midi", [["homophone", "à", "a"]]],
    ["Paul et Marie", "Paul est Marie", [["homophone", "et", "est"]]],
    ["Il est parti", "Il et parti", [["homophone", "est", "et"]]],
    ["ses clés", "c'est clés", [["homophone", "ses", "c'est"]]],
    ["un été chaud", "un ete chaud", [["accent", "été", "ete"]]],
    ["ça va", "ca va", [["accent", "ça", "ca"]]],
    ["J'ai parlé", "J'ai parler", [["eEnding", "parlé", "parler"]]],
    ["Vous allez bien", "Vous allé bien", [["eEnding", "allez", "allé"]]],
    ["Ils parlent vite", "Ils parle vite", [["silentEnding", "parlent", "parle"]]],
    ["Ils parle vite", "Ils parlent vite", [["silentEnding", "parle", "parlent"]]],
    ["la petite maison", "la petit maison", [["silentEnding", "petite", "petit"]]],
    ["il est petit", "il est petite", [["silentEnding", "petit", "petite"]]],
    ["à l'heure", "à lheure", [["joining", "l'heure", "lheure"]]],
    ["à l'heure", "à l heure", [["joining", "l'heure", "l heure"]]],
    ["Est-ce vrai", "est ce vrai", [["joining", "Est-ce", "est ce"]]],
    ["est ce vrai", "est-ce vrai", [["joining", "est ce", "est-ce"]]],
    ["peut-être demain", "peut etre demain", [["joining", "peut-être", "peut etre"]]],
    ["Va-t-il venir", "va t il venir", [["joining", "Va-t-il", "va t il"]]],
    ["j'ai 10 ans", "j'ai dix ans", [["number", "10", "dix"]]],
    ["j'ai dix ans", "j'ai 10 ans", [["number", "dix", "10"]]],
    ["page 21", "page vingt et un", [["number", "21", "vingt et un"]]],
    ["Je voudrais un café", "Je voudrai un café", [["silentEnding", "voudrais", "voudrai"]]],
    ["la bibliothèque ouvre", "la biblotèque ouvre", [["spelling", "bibliothèque", "biblotèque"]]],
    ["un appartement calme", "un apartement calme", [["spelling", "appartement", "apartement"]]],
    ["le chien dort", "le fromage dort", [["otherWord", "chien", "fromage"]]],
    ["page 10", "page chien", [["otherWord", "10", "chien"]]],
    // The voice reads « h » as "heures": writing the word is not another word.
    ["à 8 h 30", "à 8 heures 30", [["number", "h", "heures"]]],
    ["à 1 heure", "à 1 h", [["number", "heure", "h"]]],
    ["il ne vient pas", "il vient pas", [["missing", "ne", ""]]],
    ["il vient demain", "il vient pas demain", [["extra", "", "pas"]]],
    ["il sait où", "il sait ou", [["homophone", "où", "ou"]]],
    ["ils sont là", "ils son là", [["homophone", "sont", "son"]]],
    ["ils ont faim", "ils on faim", [["homophone", "ont", "on"]]],
    ["il se lève", "il ce lève", [["homophone", "se", "ce"]]],
    ["voilà la gare", "voilà là gare", [["homophone", "la", "là"]]],
    ["sa clé", "ça clé", [["homophone", "sa", "ça"]]],
    ["mes clés", "mais clés", [["homophone", "mes", "mais"]]],
    ["un peu", "un peut", [["homophone", "peu", "peut"]]],
    ["quant à moi", "quand à moi", [["homophone", "quant", "quand"]]],
    ["le chien", "le chein", [["spelling", "chien", "chein"]]],
    ["page 3,5", "page 35", [["otherWord", "3,5", "35"]]],
    ["il as", "il at", [["otherWord", "as", "at"]]],
    ["en 1999", "en mille neuf cent quatre vingt dix neuf", [["number", "1999", "mille neuf cent quatre vingt dix neuf"]]],
    ["page 190", "page cent quatre vingt dix", [["number", "190", "cent quatre vingt dix"]]],
    ["le livre", "les livre", [["otherWord", "le", "les"]]],
    ["de pommes", "des pommes", [["otherWord", "de", "des"]]],
    ["le 48 213", "le quarante-huit mille deux cent treize", [["number", "48 213", "quarante-huit mille deux cent treize"]]],
    ["au 01 99", "au zéro un quatre-vingt-dix-neuf", [["number", "01 99", "zéro un quatre-vingt-dix-neuf"]]],
  ])("%s ← %s", (expected, typed, want) => {
    expect(diffs(expected, typed)).toEqual(want);
  });

  it("reports every word as missing for empty or punctuation-only input", () => {
    for (const typed of ["", "   ", "…!"])
      expect(diffs("Il est là.", typed)).toEqual([
        ["missing", "Il", ""],
        ["missing", "est", ""],
        ["missing", "là", ""],
      ]);
  });

  it("keeps the words of both sides in order", () => {
    const all = compareDictation("Nous avons un petit chien.", "nous avon un grand petit chien");
    expect(all.map((w) => w.expected).filter(Boolean)).toEqual(["Nous", "avons", "un", "petit", "chien"]);
    expect(all.map((w) => w.typed).filter(Boolean)).toEqual(["nous", "avon", "un", "grand", "petit", "chien"]);
  });
});

describe("splitSentences", () => {
  it.each<[string, string[]]>([
    ["Bonjour ! Vous avez déjà passé le test ?", ["Bonjour !", "Vous avez déjà passé le test ?"]],
    ["Oui, la semaine dernière. Le professeur m'a dit que j'étais en A2.", ["Oui, la semaine dernière.", "Le professeur m'a dit que j'étais en A2."]],
    ["M. Dupont et Mme. Martin arrivent. Bien…", ["M. Dupont et Mme. Martin arrivent.", "Bien…"]],
    ["« Viens ! » dit-il. « Non. » Puis il part.", ["« Viens ! » dit-il.", "« Non. »", "Puis il part."]],
    ["Il coûte 3.50 euros", ["Il coûte 3.50 euros"]],
    ["Vraiment ?! … Oui.", ["Vraiment ?! …", "Oui."]],
    ["sans ponctuation", ["sans ponctuation"]],
    ["…", []],
    ["", []],
  ])("%s", (text, want) => {
    expect(splitSentences(text)).toEqual(want);
  });
});
