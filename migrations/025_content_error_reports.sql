-- 025_content_error_reports.sql: the learner's reports that a piece of Reading or Listening content
-- looks wrong (F22D-002). Additive only: one new table; no existing table, row or index changes.
--
-- A report is the learner's own words plus where they were looking. It never changes the lesson, an
-- answer, a score, the Mistake Notebook or a Concept, and it is never sent anywhere. Rows are only
-- appended; report_id is the client's idempotency key, so a resend adds nothing.

CREATE TABLE content_error_reports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id  TEXT    NOT NULL UNIQUE CHECK (length(report_id) BETWEEN 8 AND 80),
    kind       TEXT    NOT NULL CHECK (kind <> ''),
    content_id TEXT    NOT NULL CHECK (content_id <> ''),
    title      TEXT    NOT NULL,
    location   TEXT    NOT NULL,
    category   TEXT    NOT NULL CHECK (category IN ('wrong_answer', 'ambiguous', 'not_in_text', 'typo', 'bad_explanation', 'other')),
    note       TEXT    NOT NULL,
    excerpt    TEXT    NOT NULL,
    created_at TEXT    NOT NULL
);
CREATE INDEX idx_content_error_reports_content ON content_error_reports(kind, content_id, id);
CREATE TRIGGER content_error_reports_no_update BEFORE UPDATE ON content_error_reports
BEGIN SELECT RAISE(ABORT, 'content error reports are append-only'); END;
CREATE TRIGGER content_error_reports_no_delete BEFORE DELETE ON content_error_reports
BEGIN SELECT RAISE(ABORT, 'content error reports are append-only'); END;
