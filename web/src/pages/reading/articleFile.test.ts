// A .txt or .md file becomes text for the "French passage" box.
import { describe, expect, it } from "vitest";
import { checkArticle, convertArticle } from "./articleFile";

const lines = (...l: string[]) => l.join("\n");

function converted(raw: string, name = "note.md") {
  const r = convertArticle(raw, name);
  if (!r.ok) throw new Error(`not converted: ${r.error}`);
  return r;
}

describe("convertArticle", () => {
  const cases: [string, string, string, string, string | null][] = [
    ["a text file: BOM and CRLF removed, nothing else", "a.txt", "﻿---\r\nx: 1\r\n---\r\n# Titre [[a]]\r\n\r\nFin.\r\n", "---\nx: 1\n---\n# Titre [[a]]\n\nFin.", null],
    [
      "Markdown: front matter removed, its title used",
      "a.md",
      lines("---", "title: \"Les abeilles\"", "tags:", "  - nature", "- libre", "# commentaire", "date created: 2026-01-01", "---", "", "# Autre titre", "", "Texte **gras** et [lien](https://example.org)."),
      "# Autre titre\n\nTexte **gras** et [lien](https://example.org).",
      "Les abeilles",
    ],
    ["Markdown: wikilinks become their words", "a.md", "Voir [[Les abeilles|les abeilles]] et [[Paris]] ; [[page#partie]] ; | [[a\\|b]] |", "Voir les abeilles et Paris ; page#partie ; | b |", null],
    ["Markdown: an embed is left as it is", "a.md", "![[photo.png]] puis [[photo]]", "![[photo.png]] puis photo", null],
    ["Markdown: the first level-1 heading is the title when the front matter has none", "A.MARKDOWN", lines("---", "tags: [a]", "---", "Intro.", "", "## Non", "", "# La [[mer|Mer]]", "", "Texte."), "Intro.\n\n## Non\n\n# La Mer\n\nTexte.", "La Mer"],
    ["Markdown: a title in single quotes", "a.md", lines("---", "title: 'L''été'", "---", "x"), "x", "L'été"],
    ["Markdown: a rule followed by prose is not front matter", "a.md", lines("---", "Voici : le début.", "---", "Suite."), "---\nVoici : le début.\n---\nSuite.", null],
    ["Markdown: an unclosed block is left as it is", "a.md", lines("---", "title: x", "Texte."), "---\ntitle: x\nTexte.", null],
    ["Markdown: later rules stay", "a.md", lines("Un.", "", "---", "key: value", "---"), "Un.\n\n---\nkey: value\n---", null],
    ["Markdown: an empty front matter", "a.md", lines("---", "---", "Un."), "Un.", null],
  ];
  it.each([
    ["a # comment in a fenced block", lines("```sh", "# installer", "npm ci", "```", "", "Texte."), null],
    ["a # comment in a tilde fence, before the real title", lines("~~~", "# faux", "~~~", "# Vrai titre", "", "Texte."), "Vrai titre"],
    ["a longer fence that a shorter line does not close", lines("````", "```", "# faux", "````", "", "Texte."), null],
    ["a fence that is never closed", lines("# Avant", "", "```", "# faux"), "Avant"],
    ["a fence under a front matter without a title", lines("---", "tags: [a]", "---", "```", "# faux", "```", "# Vrai"), "Vrai"],
  ])("Markdown: %s is not a title", (_name, raw, title) => {
    const r = converted(raw);
    expect(r.title).toBe(title);
    // Only the search for a title skips the block: the text stays as written.
    expect(r.text).toBe(raw.replace(/^---\ntags: \[a\]\n---\n/, "").trimEnd());
  });

  it.each(cases)("%s", (_name, file, raw, text, title) => {
    expect(converted(raw, file)).toEqual({ ok: true, text, title });
  });

  it.each([
    ["another kind of file", "a.pdf", "x", "wrongType"],
    ["bytes that were not UTF-8", "a.txt", "�t�", "notText"],
    ["control characters", "a.md", "a\u0000b", "notText"],
    ["nothing but front matter", "a.md", "---\ntitle: x\n---\n\n", "empty"],
  ])("refuses %s", (_name, file, raw, error) => {
    expect(convertArticle(raw, file)).toEqual({ ok: false, error });
  });
});

describe("checkArticle", () => {
  it("accepts the server's limits exactly", () => {
    const text = Array.from({ length: 30 }, () => "a").join("\n\n");
    expect(checkArticle(text)).toEqual({ chars: text.length, paragraphs: 30, extraChars: 0, extraParagraphs: 0, longParagraphs: [] });
    expect(checkArticle("é".repeat(1500)).longParagraphs).toEqual([]);
    expect(checkArticle(Array.from({ length: 4 }, () => "𝕒".repeat(1498)).join("\n\n"))).toMatchObject({ chars: 5998, extraChars: 0 });
  });

  it("names each limit that is exceeded, splitting paragraphs on blank lines as the server does", () => {
    expect(checkArticle(Array.from({ length: 33 }, () => "a").join("\n \t\n"))).toMatchObject({ paragraphs: 33, extraParagraphs: 3 });
    expect(checkArticle(`court\n\n${"é".repeat(1501)}\nsuite`)).toMatchObject({ paragraphs: 2, longParagraphs: [{ id: "p2", chars: 1507 }] });
    expect(checkArticle("a".repeat(6001)).extraChars).toBe(1);
    expect(checkArticle("a\r\n\r\nb").paragraphs).toBe(2);
    expect(checkArticle("")).toMatchObject({ chars: 0, paragraphs: 0 });
  });
});
