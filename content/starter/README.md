# FLH starter course (v1)

**Machine-written and unreviewed.** Fifteen days of original practice written for
this app on 2026-12-30. No provider or API generated them at run time, no teacher or
native speaker has reviewed them, and nothing here is adapted from an exam, a
textbook or any other published text. Levels (A2, A2+, B1) are authoring targets,
not certified CEFR levels. People, businesses and notices are fictional; real place
names (Montréal, Québec) are only settings.

| Path | What it is |
|---|---|
| `authoring/days_a.py`, `authoring/days_b.py` | Source of truth: days 1–8 and 9–15 (reading passage and questions, listening script and questions, writing task) |
| `authoring/helpers.py` | Small builders for the item shapes the Reading, Listening and Writing sections accept |
| `authoring/build.py` | Writes `internal/starter/pack/starter_course_v1.json`; `--check` exits 1 when it is stale |

To change content, edit an authoring module, then run from the repository root:

```bash
python3 -B content/starter/authoring/build.py
go test ./internal/starter ./internal/transport/http -run 'Starter|Parse|Pack'
```

The server embeds and validates the pack at startup. Home → Starter course imports
it (`POST /starter-course/import`, no model call; a second import adds nothing) and
removes the starter records the learner has not worked on
(`POST /starter-course/remove`). Listening scripts have no recording: the Listening
page reads them aloud with the device's French voice. See `docs/ARCHITECTURE.md`
§4.8.6.
