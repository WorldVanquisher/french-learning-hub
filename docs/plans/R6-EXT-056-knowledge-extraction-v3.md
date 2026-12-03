# R6-EXT-056/058/059: knowledge_extraction_v3 (depuis / pendant)

Owner: extraction lane, R6-20261122 batch 2. Owner decision 3, option A. It is the recommended default and still
needs the owner's confirmation; until then v3 stays opt-in and v2 stays the default.

## Contract

- `knowledge_extraction_v3` = the v2 developer instruction, byte for byte, plus one appended section,
  "Classification rules (knowledge_extraction_v3)":
  - depuis, pendant and the related duration expressions (il y a … que, ça fait … que) are kind **grammar**,
    never usage, vocabulary or expression.
  - depuis means an ongoing action: the present tense with a present reference, the imparfait with a past one,
    and a starting point after a date or an event.
  - pendant means a bounded duration that is over or planned: passé composé, imparfait or futur.
  - A contrast question ("depuis ou pendant ?") is **one** grammar unit whose canonical names both, for example
    `depuis vs pendant`.
  - Extract no unit when depuis or pendant merely appears in an interaction about something else.
- Output schema, strict decoding, normalization and admission are unchanged. Only the instruction and the
  provenance name differ: `anthropic:<model>:knowledge_extraction_v3` or `openai:<model>:knowledge_extraction_v3`.
- Selection: `EXTRACTOR_CONTRACT=knowledge_extraction_v3`. When the variable is unset or set to
  `knowledge_extraction_v2`, nothing changes. Any other value is refused at startup, even while extraction is
  disabled. It works with both providers and in `extraction-render budget-run`.
- v2 is pinned: `TestV2InstructionIsUnchanged` checks the sha256 of the base instruction
  (`988f4655…`).

## Release-side changes

`daily.env.example`, `compose.yaml`, `flh-daily.sh` and `test_wrapper.sh` belong to release. Their edits are in
`bin/rel_edits.py` in the handoff directory and in the regenerated release patch (R6-EXT-064):
- compose forwards `EXTRACTOR_CONTRACT` with default v2, which the compose forwarding guard requires;
- the wrapper check accepts v2 and v3 and refuses anything else;
- two wrapper cases test this.

## Fixtures and tests (R6-EXT-058, fake provider)

`internal/extractor/testdata/depuis_pendant_v3.json` (`flh_depuis_pendant_fixtures_v1`) holds 6 synthetic
interactions:
- 4 positive, which need exactly one grammar unit about depuis/pendant whose canonical names the word in
  question;
- 2 negative, where the word is only incidental and no depuis/pendant unit is expected.

Tests in `internal/extractor/depuis_pendant_test.go`, against httptest fake APIs:
- the judge passes v3-style answers and fails v2-style ones (usage kind, two units, vocabulary, an incidental
  unit);
- v2 vs v3 on the same answers: identical decoded units, different instruction and provenance;
- the v2 request is exactly the v2 instruction;
- OpenAI's v3 developer text and provenance;
- factory and config selection, and refusal of unknown contracts.

What the fake tests do **not** show: whether a real model follows the rules. That is R6-EXT-059.

## Real acceptance (R6-EXT-059, for mastermind, not run here: no key on the NAS)

`tools/extraction/scripts/accept_v3_depuis_pendant.sh` and `depuis_pendant_check.py`:
- one v3 extraction per fixture: 6 requests, budget cap $0.50 via `budget-run`;
- the same judge as the Go tests.

The commands are in the script's header and in HANDOFF.
