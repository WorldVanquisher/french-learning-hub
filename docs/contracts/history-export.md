# Learning history export

Contract for `learning_history_export_v1` and `cmd/history-export`.
Moved unchanged from `AGENTS.md` (lines 750–753 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Review Today (private workbench)

- `learning_history_export_v1` (`/learning-history/*`, `cmd/history-export`):
  never export audio or credentials; texts only on request; the import
  preview never writes (there is no import). Keep `cmd/history-export`
  writing only plain names inside the chosen directory, without overwriting.
