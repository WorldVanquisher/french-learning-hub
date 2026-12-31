import { describe, expect, it } from "vitest";
import { wordAt } from "./wordAt";

describe("wordAt", () => {
  const text = "Ils se sont rendus à l’eau, aujourd'hui peut-être.";
  const at = (needle: string, delta = 1) => text.indexOf(needle) + delta;

  it("takes the whole word under or next to the caret", () => {
    expect(wordAt(text, at("rendus"))).toBe("rendus");
    expect(wordAt(text, at("rendus", 0))).toBe("rendus"); // before the first letter
    expect(wordAt(text, at("rendus", 6))).toBe("rendus"); // after the last letter
    expect(wordAt(text, at("à"))).toBe("à");
  });

  it("keeps apostrophes and hyphens that join letters, and every apostrophe variant", () => {
    expect(wordAt(text, at("l’eau", 2))).toBe("l’eau");
    expect(wordAt(text, at("aujourd'hui", 3))).toBe("aujourd'hui");
    expect(wordAt(text, at("peut-être", 3))).toBe("peut-être");
    expect(wordAt("dʼabord", 2)).toBe("dʼabord");
    expect(wordAt("peut‑être", 2)).toBe("peut‑être");
  });

  it("gives null on spaces and punctuation, and does not take an edge apostrophe or comma", () => {
    expect(wordAt("a  b", 2)).toBeNull();
    expect(wordAt("« ? »", 2)).toBeNull();
    expect(wordAt("eau, mer", 3)).toBe("eau"); // caret right after the word, before the comma
    expect(wordAt("'eau'", 2)).toBe("eau");
    expect(wordAt("", 0)).toBeNull();
  });
});
