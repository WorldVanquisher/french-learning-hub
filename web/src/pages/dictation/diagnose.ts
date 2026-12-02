// Sentence dictation: split a French transcript line into sentences, and
// describe what differs between a sentence and what the learner typed. Pure
// functions: nothing here is sent, stored or scored. A category is a hint about
// the kind of difference ("may be…"), never a verdict on the learner.

// In priority order: the first that fits a pair of words names it.
export type DictationCategory =
  | "number" // one side is written in digits, or « h » stands for heure(s)
  | "homophone" // a common pair that sounds alike
  | "joining" // apostrophe, hyphen, or written together / apart
  | "accent" // only accents or the cedilla
  | "shortForm" // an abbreviation or an ordinal: Mme / madame, 3e / troisième
  | "eEnding" // -é / -ée / -és / -ées / -er / -ez
  | "silentEnding" // a possibly silent ending: agreement or verb ending
  | "spelling" // the words look close
  | "otherWord"
  | "missing"
  | "extra";

export interface WordDiff {
  // null: the same word (capitals and punctuation are not compared).
  category: DictationCategory | null;
  // The word(s) as written on each side; "" for a side that has none.
  expected: string;
  typed: string;
}

interface Word {
  raw: string;
  key: string;
}

// words keeps apostrophes and hyphens inside a word; every other mark only
// separates. Curly and straight apostrophes are the same. The ligatures count
// as their two letters, which is what most keyboards can type.
function words(text: string): Word[] {
  const plain = text
    .normalize("NFC")
    .replace(/\u00AD/g, "") // soft hyphens in pasted text are invisible
    .replace(/[’‘ʼ′´`]/g, "'")
    .replace(/[‐‑]/g, "-");
  return (plain.match(/\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{M}\p{N}'-]+/gu) ?? [])
    .map((w) => (w.startsWith("'") && w.endsWith("'") ? w.slice(1, -1) : w))
    .map((w) => w.replace(/^['-]+|-+$/g, ""))
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .map((raw) => ({ raw, key: raw.toLocaleLowerCase("fr").replace(/œ/g, "oe").replace(/æ/g, "ae") }));
}

const noAccent = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");
// The letters alone: no accent, apostrophe or hyphen.
const skeleton = (s: string) => noAccent(s).replace(/['-]/g, "");

// A fixed, small table of words French learners often confuse by ear.
const HOMOPHONES: ReadonlyArray<readonly string[]> = [
  ["a", "à"],
  ["et", "est"],
  ["ou", "où"],
  ["son", "sont"],
  ["on", "ont"],
  ["ce", "se"],
  ["ces", "ses", "c'est", "s'est"],
  ["la", "là"],
  ["ça", "sa"],
  ["mais", "mes"],
  ["peu", "peut", "peux"],
  ["quand", "quant"],
];
const homophones = (a: string, b: string) => HOMOPHONES.some((g) => g.includes(a) && g.includes(b));

const NUMBER_WORDS = new Set(
  (
    "zero un une deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize " +
    "vingt vingts trente quarante cinquante soixante septante huitante octante nonante cent cents mille million millions milliard milliards"
  ).split(" "),
);
const isDigits = (s: string) => /^\p{N}+(?:[.,]\p{N}+)*$/u.test(s);
// A run of French number words ("vingt et un", "quatre-vingt-dix").
function isNumberWords(keys: string[]): boolean {
  const parts = keys.flatMap((k) => noAccent(k).split("-"));
  return parts.every((p) => p === "et" || NUMBER_WORDS.has(p)) && NUMBER_WORDS.has(parts[0]) && NUMBER_WORDS.has(parts[parts.length - 1]);
}

// Titles and address words as written short. Only these pairs.
const ABBREVIATIONS = new Map<string, readonly string[]>([
  ["m", ["monsieur"]],
  ["mm", ["messieurs"]],
  ["mme", ["madame"]],
  ["mmes", ["mesdames"]],
  ["mlle", ["mademoiselle"]],
  ["mlles", ["mesdemoiselles"]],
  ["dr", ["docteur", "docteure"]],
  ["pr", ["professeur", "professeure"]],
  ["st", ["saint"]],
  ["ste", ["sainte"]],
  ["av", ["avenue"]],
  ["bd", ["boulevard"]],
  ["env", ["environ"]],
  ["ex", ["exemple"]],
]);
const abbreviates = (short: string, long: string) => ABBREVIATIONS.get(short)?.includes(long) ?? false;
// Part by part, so that « St-Denis » matches « Saint-Denis ».
function abbreviation(a: string, b: string): boolean {
  const x = a.split("-");
  const y = b.split("-");
  return x.length === y.length && x.every((p, i) => p === y[i] || abbreviates(p, y[i]) || abbreviates(y[i], p));
}

// « 1er », « 1re », « 2nd », « 3e », « 3ème »: the number and the kind of ending.
// NFKC turns the raised letters of « 3ᵉ » into plain ones.
function ordinalSign(key: string): { n: string; kind: "first" | "second" | "nth" } | null {
  const m = /^(\p{N}+)(?:(er|re|ère)|(nde?)|(e|è|ème|eme|ième|ieme))s?$/u.exec(key.normalize("NFKC"));
  if (!m) return null;
  const [, n, first, second] = m;
  if (first) return n === "1" ? { n, kind: "first" } : null;
  if (second) return n === "2" ? { n, kind: "second" } : null;
  return n === "1" ? null : { n, kind: "nth" };
}
const ORDINAL_WORDS = new Set(
  (
    "unieme deuxieme troisieme quatrieme cinquieme sixieme septieme huitieme neuvieme dixieme onzieme douzieme treizieme " +
    "quatorzieme quinzieme seizieme vingtieme trentieme quarantieme cinquantieme soixantieme centieme millieme millionieme milliardieme"
  ).split(" "),
);
// Whether these words may be how the ordinal sign is said. As with numbers, the
// value of an « -ième » word is not checked.
function saysOrdinal(sign: string, keys: string[]): boolean {
  const ordinal = ordinalSign(sign);
  if (!ordinal) return false;
  const parts = keys.flatMap((k) => noAccent(k).split("-"));
  const head = parts.slice(0, -1);
  const last = parts[parts.length - 1].replace(/s$/, "");
  if (ordinal.kind === "first") return head.length === 0 && (last === "premier" || last === "premiere");
  if (ordinal.n === "2" && head.length === 0 && (last === "second" || last === "seconde")) return true;
  return ordinal.kind === "nth" && ORDINAL_WORDS.has(last) && (head.length === 0 || (NUMBER_WORDS.has(head[0]) && head.every((p) => p === "et" || NUMBER_WORDS.has(p))));
}
// Two signs for one ordinal: « 3e » and « 3ème ».
function sameOrdinal(a: string, b: string): boolean {
  const x = ordinalSign(a);
  const y = ordinalSign(b);
  return !!x && !!y && x.n === y.n && x.kind === y.kind;
}

const shortForm = (a: string, b: string) => abbreviation(a, b) || saysOrdinal(a, [b]) || saysOrdinal(b, [a]) || sameOrdinal(a, b);

const E_ENDINGS = ["é", "ée", "és", "ées", "er", "ez"];
const sameEEnding = (a: string, b: string) =>
  E_ENDINGS.some((x) => {
    if (!a.endsWith(x) || a.length <= x.length) return false;
    const stem = a.slice(0, -x.length);
    return b.startsWith(stem) && E_ENDINGS.includes(b.slice(stem.length));
  });

const SILENT_ENDINGS = ["", "e", "s", "es", "x", "t", "d", "ent", "nt"];
// Short words whose added letters change what is heard (le / les, de / des).
const AUDIBLE_PAIRS = new Set(["le les", "de des", "ce ces", "me mes", "te tes", "se ses", "des dent", "de dent"]);
function silentEnding(a: string, b: string): boolean {
  if (AUDIBLE_PAIRS.has(`${a} ${b}`) || AUDIBLE_PAIRS.has(`${b} ${a}`)) return false;
  // A shared stem of at least two letters, with a different possibly silent
  // ending (or none) on each side.
  for (let n = Math.min(a.length, b.length); n >= 2; n--)
    if (a.slice(0, n) === b.slice(0, n) && SILENT_ENDINGS.includes(a.slice(n)) && SILENT_ENDINGS.includes(b.slice(n))) return true;
  return false;
}

// Edit distance, counting a swap of two neighbouring letters as one edit.
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

// « 8 h 30 » is read « huit heures trente ».
const hourSign = (a: string, b: string) => a === "h" && (b === "heure" || b === "heures");

function classify(a: string, b: string): DictationCategory {
  if ((isDigits(a) && isNumberWords([b])) || (isDigits(b) && isNumberWords([a])) || hourSign(a, b) || hourSign(b, a)) return "number";
  if (homophones(a, b)) return "homophone";
  if (noAccent(a) === noAccent(b)) return "accent";
  if (skeleton(a) === skeleton(b)) return "joining";
  if (shortForm(a, b)) return "shortForm";
  if (AUDIBLE_PAIRS.has(`${a} ${b}`) || AUDIBLE_PAIRS.has(`${b} ${a}`)) return "otherWord";
  if (sameEEnding(a, b)) return "eEnding";
  if (silentEnding(a, b)) return "silentEnding";
  const longest = Math.max(a.length, b.length);
  const edits = distance(a, b);
  if (!isDigits(a) && !isDigits(b) && ((longest >= 3 && edits <= 1) || (longest >= 6 && edits <= 2))) return "spelling";
  return "otherWord";
}

// One word on one side against several on the other.
function merged(one: Word, many: Word[]): DictationCategory | null {
  if (many.length <= 3 && skeleton(many.map((w) => w.key).join("")) === skeleton(one.key)) return "joining";
  if (isDigits(one.key) && isNumberWords(many.map((w) => w.key))) return "number";
  if (saysOrdinal(one.key, many.map((w) => w.key))) return "shortForm"; // « 21e »
  return null;
}

const LONGEST_RUN = 9; // "deux mille neuf cent quatre vingt dix neuf"

// compareDictation aligns the two word sequences at the lowest cost (dynamic
// programming): a recognisably related pair is cheaper than an unrelated one,
// which is still cheaper than one missing plus one extra word.
export function compareDictation(expected: string, typed: string): WordDiff[] {
  const e = words(expected);
  const t = words(typed);
  type Step = { cost: number; de: number; dt: number; category: DictationCategory | null };
  const best: Step[][] = Array.from({ length: e.length + 1 }, () => []);
  best[0][0] = { cost: 0, de: 0, dt: 0, category: null };
  for (let i = 0; i <= e.length; i++)
    for (let j = 0; j <= t.length; j++) {
      if (i === 0 && j === 0) continue;
      let step: Step | undefined;
      const consider = (de: number, dt: number, cost: number, category: DictationCategory | null) => {
        const total = best[i - de][j - dt].cost + cost;
        if (!step || total < step.cost) step = { cost: total, de, dt, category };
      };
      if (i > 0 && j > 0) {
        const a = e[i - 1].key;
        const b = t[j - 1].key;
        if (a === b) consider(1, 1, 0, null);
        else {
          const category = classify(a, b);
          consider(1, 1, category === "otherWord" ? 1.5 : 0.5, category);
        }
        for (let k = 2; k <= LONGEST_RUN; k++) {
          const many = k <= j ? merged(e[i - 1], t.slice(j - k, j)) : null;
          if (many) consider(1, k, 0.5, many);
          const few = k <= i ? merged(t[j - 1], e.slice(i - k, i)) : null;
          if (few) consider(k, 1, 0.5, few);
        }
      }
      if (i > 0) consider(1, 0, 1, "missing");
      if (j > 0) consider(0, 1, 1, "extra");
      best[i][j] = step!;
    }
  const out: WordDiff[] = [];
  for (let i = e.length, j = t.length; i > 0 || j > 0; ) {
    const { de, dt, category } = best[i][j];
    const text = (list: Word[]) => list.map((w) => w.raw).join(" ");
    out.push({ category, expected: text(e.slice(i - de, i)), typed: text(t.slice(j - dt, j)) });
    i -= de;
    j -= dt;
  }
  // Neighbouring number differences are one difference: which digits go with
  // which words is not checked, so they are not paired off one by one.
  const joined: WordDiff[] = [];
  for (const w of out.reverse()) {
    const last = joined[joined.length - 1];
    if (w.category === "number" && last?.category === "number")
      joined[joined.length - 1] = { category: "number", expected: `${last.expected} ${w.expected}`, typed: `${last.typed} ${w.typed}` };
    else joined.push(w);
  }
  return joined;
}

// A period after one of these, or after a single capital, does not end a
// sentence.
const ABBREVIATION = /(?:^|[\s(«'’-])(?:M|MM|Mme|Mmes|Mlle|Dr|Pr|St|Ste|av|bd|cf|ex|env|p|\p{Lu})$/u;

// splitSentences cuts one transcript line at sentence-ending punctuation. A cut
// needs white space after it and no lower-case letter next ("« Viens ! » dit-il"
// stays whole). A piece without a word is dropped.
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of text.matchAll(/[.!?…]+(?:\s*[.!?…]+)*(?:\s*[»”"')\]])?\s+/gu)) {
    const end = m.index + m[0].length;
    if (/^\p{Ll}/u.test(text.slice(end))) continue;
    if (m[0].trim() === "." && ABBREVIATION.test(text.slice(0, m.index))) continue;
    out.push(text.slice(start, end));
    start = end;
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}
