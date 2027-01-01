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

   With Docker Compose the same setting names the file **on this machine**
   (an absolute path outside the repository, readable by `FLH_UID`).
   `scripts/daily/flh-daily.sh` then also layers
   `scripts/daily/compose.dictionary.yaml`, which mounts that one file
   read-only at `/run/flh-dictionary/dictionary.jsonl`, and `compose.yaml`
   points the server there. By hand:
   `docker compose -f compose.yaml -f scripts/daily/compose.dictionary.yaml --env-file SETTINGS up -d`.
   When the setting is not set, nothing is mounted and the server reads
   nothing. A path that does not exist stops Compose with an error (the file is
   never created); with the setting set but without the layer, the server starts
   and the panel says the file does not exist. `flh-daily.sh check` checks that
   the file exists and that `FLH_UID` can read it, and names the path when it
   is not. `status` and `listening-status` only look: they print the same
   finding as one `flh-daily: warning:` line and still give the status. Every
   other `flh-daily.sh` command except `stop` and `logs` makes the same check
   first and, when it fails, refuses before stopping or starting anything, even
   while the service is running (`backup`, `restore` and the daily listening
   pull included).
4. Restart the server. The start-up log says `dictionary: N entries ...`,
   `dictionary: off ...` or `dictionary: not usable: <reason>`.

The file is read once, at start-up, into memory. Change the file, restart.

**Source and licence line.** If a file named `LICENCE.txt` (or `LICENSE.txt`)
sits next to the dictionary file, the server reads its first line starting
`Source:` (the text up to the first ` (` or comma) and its first line starting
`Licence:` or `License:` (the text up to the first comma, and the first
`https://` address on that line). The panel shows them in one line, with the
licence linked to that address. Without that file the line says that the
source and licence are those of your own file. With Docker Compose,
`scripts/daily/flh-daily.sh` mounts a `LICENCE.txt` that sits next to
`FLH_DICTIONARY_FILE` on this machine (that exact name) and that `FLH_UID` can
read: it sets `FLH_DICTIONARY_LICENCE` to that path and also layers
`scripts/daily/compose.dictionary-licence.yaml`, which mounts that one file
read-only at `/run/flh-dictionary/LICENCE.txt`. Without such a file nothing
more is mounted; one `FLH_UID` cannot read is not mounted either, and every
`flh-daily.sh` command prints one `flh-daily: note:` line about it. `check`
and `status` say `dictionary licence: LICENCE.txt mounted next to it` or
`dictionary licence: none mounted`. Without the mount the line shows the
"your own file" wording.
A container keeps the files it was created with: once `up` has mounted the
dictionary file or its `LICENCE.txt`, moving or removing either means Docker
cannot start that container again. `start`, `restart` and `backup` check this
first and refuse, naming the file, before they stop anything; `up` recreates
the service with the files that are there now.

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
apostrophe) removed from both ends. Accents are kept at this step. The page
does not send a query with no letter or digit at all (a selected comma or `«`);
it says that this is punctuation, not a word.

Then, in order, the first that finds anything wins:

1. the whole query, exactly (`match: "exact"`);
2. the whole query ignoring accents, and reading the ligatures `œ` `æ` as `oe` `ae`
   (`accent_folded`): `paques` finds `Pâques` and `coeur` finds `cœur`,
   but `ou` never finds `où` while `ou` itself is in the file, because step 1
   comes first. The page says when this step was used;
3. only if the query contains an apostrophe: the part after the last
   apostrophe, exactly then ignoring accents (`after_elision`), so `l’eau`
   shows `eau` when `l'eau` is not itself an entry. The page says so.
   Except an imperative with a pronoun joined by a hyphen and an apostrophe
   (`va-t'en`, `va-t’en`, `donne-m'en`): it is read as its verb first by the
   `hyphen` rule below (`va` → `aller`); only when the rules find nothing
   there is it read as the part after the apostrophe (`en`).

A hyphen is not split otherwise (`peut-être` is one word).

### Order of the answer

Lines for the same word come in file order, with one exception: when the word
comes **right after an article** — `le`, `la`, `les`, `un`, `une`, `des` with
only spaces between (`la tire`, `le reste`), or `l'` / `l’` inside the word
(`l’arrivée`) — the noun lines come first (a `pos` whose first word is `nom`,
`noun` or `n`); with word forms, a base word that has a noun line comes first.
Nothing is left out, only reordered, and the answer says `noun_first: true`.
The page sends the word in front of a clicked word as `before`; the server
decides whether it is an article. `d'` and every other word leave the order
as it is (so `je la tire` also shows the noun first: the rule does not read
the sentence).

## Word forms

Only when the three steps above find nothing, **local spelling rules** try to
read the word as a form of a word the file has. They run on this machine and
know nothing about the sentence:

| Rule (`rules` value) | Example |
| --- | --- |
| `plural` | `clés` → `clé`, `journaux` → `journal`, `travaux` → `travail` |
| `feminine`, `feminine_plural` | `bonne` → `bon`, `heureuse` → `heureux`, `froides` → `froid` |
| `verb_er`, `verb_ir`, `verb_re` | present, imperfect, future, conditional, subjunctive, simple past and participles: `parlez`, `montrera` → `parler`; `remplissez` → `remplir`; `attend` → `attendre` (with `mangeons`, `commençons`, `appelle`, `paie`, `achète`) |
| `irregular_verb` | a table of common irregular verbs: être, avoir, aller, faire, pouvoir, vouloir, devoir, savoir, venir, tenir, prendre, mettre, dire, voir, écrire, lire, partir, sortir, ouvrir, offrir, recevoir, suivre… and derived verbs (`comprenons` → `comprendre`) |
| `irregular_adjective` | `nouvel` → `nouveau`, `tous` → `tout`, `vieille` → `vieux` |
| `elision` | `j'habite` read as `habite` → `habiter` |
| `hyphen` | `avez-vous` read as `avez` → `avoir`; `mois-ci` → `mois` |

- A form the irregular table knows gets only the table's answer (`peux` is
  `pouvoir`, never a plural of `peu`), except that a plural whose singular
  is another form of the same verb is also read as a plural (`parties`:
  `partir` and `partie`; `vues`: `voir` and `vue`).
- **Nothing is guessed:** every base word the rules lead to and the file has
  is shown, each under "A form of “…”" with the rules used. When there are
  several (`suis`: `être` and `suivre`), the page says so and shows them all
  (at most 6). `match` is `"inflected"`.
- A word found by the plain steps keeps that answer. If the irregular table
  also knows it (`a`, found as `à` without accents, is also `avoir`), the page
  adds "may also be a form of" with that verb. A found word ending in `-é`,
  `-ée`, `-és` or `-ées` whose `-er` verb the file has, spelled with the same
  accents and with a verb line (`arrivée`: `arriver`; not `fée`: the noun
  `fer`, nor `côté`: `coter`), gets that verb the same way, never from how
  the word's lines are written; a word the irregular table knows gets only
  the table's verbs.
- Accents are ignored only for an `-er` stem's accent change (`achète` →
  `acheter`), never for the other rules.
- What the rules do not cover: names, numbers written with hyphens
  (`quarante-cinq`), abbreviations, and verbs missing from the table. Measured
  coverage: [F38B-wordforms-coverage.md](validation/F38B-wordforms-coverage.md).

## In the page

- Click (or tap) a word of the French text, or double-click it: the meaning
  appears in a panel under the text. Dragging over several words is choosing a
  phrase to save (Reading and Listening show a Save bar for it), so it does not
  open a lookup by itself: press "Look up the selected text" for that.
  Clicks on buttons, links and fields, on questions, answers and evidence
  quotes, and on text outside the passage or transcript do nothing.
- Keyboard and phones: type the word in the box and press Enter, or select a
  word or phrase and press "Look up the selected text".
- With an answer shown, the meanings are the first thing in the panel; the
  help, the box and the two buttons fold behind one "Type or select a word"
  button (they are shown while there is no answer, and stay open after a word
  typed in the box). When the panel, stuck to the bottom of the screen, lies
  over the line just tapped, the page moves up just enough to show that line,
  after a moment (600 ms) so that a double-click still selects the word.
- The last line of the panel names the dictionary's source and licence (see
  "Source and licence line" above).
- The answer for a word appears in under a second (it is a memory lookup).
- English and 简体中文 interfaces.

## Requests

- `GET /dictionary/status` answers `{state: "disabled" | "ready" | "error",
  entries, message, format, source, licence, licence_url}`. `message` says why when `state` is `error` and
  never contains the file's path; `source`, `licence` and `licence_url` are
  empty without a `LICENCE.txt`.
- `GET /dictionary/lookup?word=…&before=…` (`before` optional, at most 100
  characters: the word in front on the page) answers `{word, normalized, found, match,
  entries: [{word, pos, meanings}], forms: [{lemma, of, rules, entries}], noun_first}`
  (`entries` and `forms` are `[]`, never null, when not found). `match` is
  `exact`, `accent_folded`, `after_elision`, `inflected` or empty; with
  `inflected`, `entries` holds every form's entries in order. 400 for an empty word or one over 100 characters; 503 (with `state`
  and `message`) when there is no usable dictionary.

Both are private workbench routes (not in the public demo), read-only, with no
migration and no stored state.
