# Local dictionary: click a word to see its meaning

In a Reading passage, and in the full transcript of a Listening lesson after you
have revealed the answers, you can click (tap) a word to see its meaning from a
dictionary **file you put on your own machine**. The repository ships no
dictionary data, the lookup never goes online, calls no model, and stores
nothing.

It is off until you set `FLH_DICTIONARY_FILE`. Without it the passage shows one
line saying that no dictionary file is set up, and links here.

## Setting it up

1. Get French dictionary data whose licence lets you use it (check the licence
   yourself; some open dictionaries require attribution or share-alike for what
   you redistribute, which does not arise for a file you keep for yourself).
2. Convert it to the format below (a few lines of script; the converter is not
   part of this repository).
3. Point the server at the file, in the process environment or `.env`:

   ```
   FLH_DICTIONARY_FILE=/path/outside/the/repository/fr-dictionary.jsonl
   ```

   With Docker Compose the file must be inside the container: mount it
   read-only (for example `./dictionary:/dictionary:ro`) and set
   `FLH_DICTIONARY_FILE=/dictionary/fr-dictionary.jsonl`.
4. Restart the server. The start-up log says `dictionary: N entries ...`,
   `dictionary: off ...` or `dictionary: not usable: <reason>`.

The file is read once, at start-up, into memory. Change the file, restart.

## File format: `dictionary_v1`

A UTF-8 text file, **one JSON object per line**:

```
{"word": "rendre", "pos": "verbe", "meanings": ["to give back", "to make (+ adjective)"]}
{"word": "se rendre", "pos": "verbe", "meanings": ["to go (to a place)"]}
{"word": "eau", "pos": "nom", "meanings": ["water"]}
```

| Field | Rule |
| --- | --- |
| `word` | required text, at most 100 characters, with at least one letter or digit; a word or a fixed phrase |
| `pos` | optional text (part of speech, shown as is) |
| `meanings` | required list of 1 to 50 non-empty texts, shown as is, in the language you chose |

- Blank lines, a leading byte order mark and Windows line endings are fine.
- Unknown fields are ignored, so a converter may keep extra data.
- Several lines may have the same `word` (one per part of speech or sense group);
  they are shown in file order.
- A line is at most 64 KiB; the file is at most 128 MiB. A larger or malformed
  file is refused whole, with the line number of the first bad line. A file with
  no entries is refused.

## Lookup rules

Both the file's words and the query are first **normalized**: Unicode NFC,
lower case, `’` `ʼ` `‘` read as `'`, the non-breaking hyphen as `-`, runs of
spaces as one space, and punctuation (quotes, commas, brackets, a stray
apostrophe) removed from both ends. Accents are kept at this step.

Then, in order, the first that finds anything wins:

1. the whole query, exactly (`match: "exact"`);
2. the whole query ignoring accents, and reading the ligatures `œ` `æ` as `oe` `ae`
   (`accent_folded`): `paques` finds `Pâques` and `coeur` finds `cœur`,
   but `ou` never finds `où` while `ou` itself is in the file, because step 1
   comes first. The page says when this step was used;
3. only if the query contains an apostrophe: the part after the last
   apostrophe, exactly then ignoring accents (`after_elision`), so `l’eau`
   shows `eau` when `l'eau` is not itself an entry. The page says so.

There is **no lemmatization**: `rendus`, `veulent` or `belles` find nothing
unless they are entries of the file. The page says that plurals, feminine forms
and conjugated verbs are not reduced; look up the base word in the box. A hyphen
is not split (`peut-être` is one word). Nothing is guessed.

## In the page

- Click (or tap) a word of the French text, or double-click it: the meaning
  appears in a panel under the text. Dragging over several words is choosing a
  phrase to save (Reading and Listening show a Save bar for it), so it does not
  open a lookup by itself: press "Look up the selected text" for that.
  Clicks on buttons, links and fields, on questions, answers and evidence
  quotes, and on text outside the passage or transcript do nothing.
- Keyboard and phones: type the word in the box and press Enter, or select a
  word or phrase and press "Look up the selected text".
- The answer for a word appears in under a second (it is a memory lookup).
- English and 简体中文 interfaces.

## Requests

- `GET /dictionary/status` answers `{state: "disabled" | "ready" | "error",
  entries, message, format}`. `message` says why when `state` is `error` and
  never contains the file's path.
- `GET /dictionary/lookup?word=…` answers `{word, normalized, found, match,
  entries: [{word, pos, meanings}]}` (`entries` is `[]`, never null, when not
  found). 400 for an empty word or one over 100 characters; 503 (with `state`
  and `message`) when there is no usable dictionary.

Both are private workbench routes (not in the public demo), read-only, with no
migration and no stored state.
